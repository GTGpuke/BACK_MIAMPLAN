import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  ALIMENT_INTROUVABLE,
  type CorpsCreationAliment,
  createFood,
  getAllFoods,
  getFoodById,
  updateFood,
  VALEURS_CIQUAL,
} from '../../src/controllers/food/food.controller';
import { AUCUN_CHAMP_VALIDE, ERREUR_INTERNE } from '../../src/routes/schemas';
import { contientSansAccents } from '../../src/services/db/recherche.service';

jest.mock('../../src/models/index', () => ({
  Food: { findAndCountAll: jest.fn(), findByPk: jest.fn(), create: jest.fn() },
  FoodConversion: {},
}));

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

import { Food, FoodConversion } from '../../src/models/index';
import logger from '../../src/services/logger.service';

/* Contrôleur des aliments. Ce que ces cas figent, au-delà du patron des contrôleurs : un aliment
   Ciqual ne se modifie que par ses allergènes et son régime, toute écriture de ceux-ci les date
   comme vérifiés, et les listes reçues sont remises dans l'ordre de référence. */

type RequeteListe = FastifyRequest<{
  Querystring: { page?: number; limit?: number; search?: string };
}>;
type RequeteFiche = FastifyRequest<{ Params: { id: string } }>;
type RequeteCreation = FastifyRequest<{ Body: CorpsCreationAliment }>;
type RequeteModification = FastifyRequest<{
  Params: { id: string };
  Body: Record<string, unknown>;
}>;

const ID = '3b2f6c1e-8d4a-4f1b-9c2e-5a6b7c8d9e0f';
const MAINTENANT = new Date('2026-12-08T10:00:00.000Z');

const AVEC_CONVERSIONS = {
  include: [{ model: FoodConversion, as: 'conversions' }],
  order: [
    ['conversions', 'created_at', 'ASC'],
    ['conversions', 'id', 'ASC'],
  ],
};

function fausseReponse() {
  return {
    send: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
  } as unknown as FastifyReply;
}

// Une requête de l'administrateur connecté « admin-1 ».
function fausseRequete<T>(contenu: object): T {
  return { user: { id: 'admin-1' }, ...contenu } as unknown as T;
}

// Un aliment tel que le modèle le rend : update() applique les champs à l'instance.
function aliment(surcharges: Record<string, unknown> = {}) {
  const instance: Record<string, unknown> & { update: jest.Mock } = {
    id: ID,
    name: 'Abricot, cru',
    source: 'ciqual',
    source_code: '13000',
    source_version: '2025-11-03',
    kcal_100g: '42.200',
    allergens: [],
    diet_markers: [],
    allergens_checked_at: null,
    conversions: [],
    update: jest.fn(),
    ...surcharges,
  };
  instance.update.mockImplementation(async (champs: Record<string, unknown>) => {
    Object.assign(instance, champs);
    return instance;
  });
  return instance;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: MAINTENANT, doNotFake: ['nextTick', 'setImmediate'] });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('getAllFoods', () => {
  function lister(query: Record<string, unknown> = {}) {
    const reply = fausseReponse();
    return getAllFoods(fausseRequete<RequeteListe>({ query }), reply).then(() => ({ reply }));
  }

  it('rend la première page de 25 aliments par défaut, triés par nom', async () => {
    const lignes = [aliment()];
    (Food.findAndCountAll as jest.Mock).mockResolvedValue({ count: 3484, rows: lignes });

    const { reply } = await lister();

    expect(Food.findAndCountAll).toHaveBeenCalledWith({
      where: undefined,
      order: [
        ['name', 'ASC'],
        ['id', 'ASC'],
      ],
      limit: 25,
      offset: 0,
    });
    expect(reply.send).toHaveBeenCalledWith({ data: lignes, total: 3484, page: 1, limit: 25 });
  });

  it('cherche le terme dans le nom, sans casse ni accents, sur la page demandée', async () => {
    (Food.findAndCountAll as jest.Mock).mockResolvedValue({ count: 0, rows: [] });

    await lister({ page: 3, limit: 20, search: '  crème ' });

    expect(Food.findAndCountAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: contientSansAccents('name', 'crème'),
        limit: 20,
        offset: 40,
      })
    );
  });

  it('ne filtre pas sur une recherche faite d’espaces', async () => {
    (Food.findAndCountAll as jest.Mock).mockResolvedValue({ count: 0, rows: [] });

    await lister({ search: '   ' });

    expect(Food.findAndCountAll).toHaveBeenCalledWith(
      expect.objectContaining({ where: undefined })
    );
  });

  it('répond 500 sans cause, et journalise la panne', async () => {
    const panne = new Error('base perdue');
    (Food.findAndCountAll as jest.Mock).mockRejectedValue(panne);

    const { reply } = await lister();

    expect(reply.status).toHaveBeenCalledWith(500);
    expect(reply.send).toHaveBeenCalledWith({ error: ERREUR_INTERNE });
    expect(logger.error).toHaveBeenCalledWith('Erreur getAllFoods.', { error: panne });
  });
});

describe('getFoodById', () => {
  function lire() {
    const reply = fausseReponse();
    return getFoodById(fausseRequete<RequeteFiche>({ params: { id: ID } }), reply).then(() => ({
      reply,
    }));
  }

  it('rend la fiche avec ses conversions, dans l’ordre où elles ont été ajoutées', async () => {
    const fiche = aliment();
    (Food.findByPk as jest.Mock).mockResolvedValue(fiche);

    const { reply } = await lire();

    expect(Food.findByPk).toHaveBeenCalledWith(ID, AVEC_CONVERSIONS);
    expect(reply.send).toHaveBeenCalledWith(fiche);
  });

  it('répond 404 pour un aliment absent', async () => {
    (Food.findByPk as jest.Mock).mockResolvedValue(null);

    const { reply } = await lire();

    expect(reply.status).toHaveBeenCalledWith(404);
    expect(reply.send).toHaveBeenCalledWith({ error: ALIMENT_INTROUVABLE });
  });

  it('répond 500 sans cause, et journalise la panne', async () => {
    const panne = new Error('base perdue');
    (Food.findByPk as jest.Mock).mockRejectedValue(panne);

    const { reply } = await lire();

    expect(reply.status).toHaveBeenCalledWith(500);
    expect(reply.send).toHaveBeenCalledWith({ error: ERREUR_INTERNE });
    expect(logger.error).toHaveBeenCalledWith('Erreur getFoodById.', { error: panne });
  });
});

describe('createFood', () => {
  function creer(body: Record<string, unknown>) {
    const reply = fausseReponse();
    return createFood(fausseRequete<RequeteCreation>({ body }), reply).then(() => ({ reply }));
  }

  beforeEach(() => {
    (Food.create as jest.Mock).mockImplementation(async (valeurs: Record<string, unknown>) => ({
      id: ID,
      ...valeurs,
      toJSON: () => ({ id: ID, ...valeurs }),
    }));
  });

  it('crée un aliment personnel, ses allergènes vérifiés et remis dans l’ordre, sans conversion', async () => {
    const { reply } = await creer({
      name: '  Pâte à tartiner maison ',
      kcal_100g: 540,
      sugars_100g: 48.5,
      allergens: ['milk', 'nuts'],
      diet_markers: ['animal_product'],
    });

    const valeurs = {
      name: 'Pâte à tartiner maison',
      source: 'personal',
      kcal_100g: 540,
      protein_100g: null,
      carbs_100g: null,
      sugars_100g: 48.5,
      fat_100g: null,
      saturated_fat_100g: null,
      fiber_100g: null,
      salt_100g: null,
      allergens: ['milk', 'nuts'],
      diet_markers: ['animal_product'],
      allergens_checked_at: MAINTENANT,
    };
    expect(Food.create).toHaveBeenCalledWith(valeurs);
    expect(reply.status).toHaveBeenCalledWith(201);
    expect(reply.send).toHaveBeenCalledWith({ id: ID, ...valeurs, conversions: [] });
    expect(logger.info).toHaveBeenCalledWith('Aliment créé.', { id: ID, userId: 'admin-1' });
  });

  it('remet les allergènes et le régime dans l’ordre de référence', async () => {
    await creer({
      name: 'Saucisse',
      allergens: ['mustard', 'gluten'],
      diet_markers: ['animal_product', 'pork', 'meat'],
    });

    expect(Food.create).toHaveBeenCalledWith(
      expect.objectContaining({
        allergens: ['gluten', 'mustard'],
        diet_markers: ['meat', 'pork', 'animal_product'],
      })
    );
  });

  it('crée un aliment sans allergène ni régime', async () => {
    await creer({ name: 'Eau' });

    expect(Food.create).toHaveBeenCalledWith(
      expect.objectContaining({ allergens: [], diet_markers: [] })
    );
  });

  it('refuse un nom fait d’espaces (400)', async () => {
    const { reply } = await creer({ name: '   ' });

    expect(reply.status).toHaveBeenCalledWith(400);
    expect(reply.send).toHaveBeenCalledWith({ error: "Le nom de l'aliment est obligatoire." });
    expect(Food.create).not.toHaveBeenCalled();
  });

  it('répond 500 sans cause, et journalise la panne', async () => {
    const panne = new Error('base perdue');
    (Food.create as jest.Mock).mockRejectedValue(panne);

    const { reply } = await creer({ name: 'Eau' });

    expect(reply.status).toHaveBeenCalledWith(500);
    expect(reply.send).toHaveBeenCalledWith({ error: ERREUR_INTERNE });
    expect(logger.error).toHaveBeenCalledWith('Erreur createFood.', { error: panne });
  });
});

describe('updateFood', () => {
  function modifier(body: Record<string, unknown>) {
    const reply = fausseReponse();
    return updateFood(fausseRequete<RequeteModification>({ params: { id: ID }, body }), reply).then(
      () => ({ reply })
    );
  }

  it('écrit les allergènes et le régime d’un aliment Ciqual, remis dans l’ordre et datés', async () => {
    const fiche = aliment();
    (Food.findByPk as jest.Mock).mockResolvedValue(fiche);

    const { reply } = await modifier({ allergens: ['milk', 'gluten'], diet_markers: [] });

    expect(Food.findByPk).toHaveBeenCalledWith(ID, AVEC_CONVERSIONS);
    expect(fiche.update).toHaveBeenCalledWith({
      allergens: ['gluten', 'milk'],
      diet_markers: [],
      allergens_checked_at: MAINTENANT,
    });
    expect(reply.send).toHaveBeenCalledWith(fiche);
    expect(logger.info).toHaveBeenCalledWith('Aliment mis à jour.', { id: ID, userId: 'admin-1' });
  });

  // Les valeurs de Ciqual viennent de l'ANSES : les modifier ferait mentir la provenance.
  it.each([[{ kcal_100g: 50 }], [{ name: 'Abricot' }], [{ allergens: [], salt_100g: 1 }]])(
    'refuse de modifier les valeurs d’un aliment Ciqual (400) : %j',
    async (body) => {
      const fiche = aliment();
      (Food.findByPk as jest.Mock).mockResolvedValue(fiche);

      const { reply } = await modifier(body);

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: VALEURS_CIQUAL });
      expect(fiche.update).not.toHaveBeenCalled();
    }
  );

  it('modifie en entier un aliment personnel, sans dater ses allergènes s’ils ne changent pas', async () => {
    const fiche = aliment({ source: 'personal', source_code: null, source_version: null });
    (Food.findByPk as jest.Mock).mockResolvedValue(fiche);

    await modifier({ name: '  Granola maison ', kcal_100g: 450, fiber_100g: null });

    expect(fiche.update).toHaveBeenCalledWith({
      name: 'Granola maison',
      kcal_100g: 450,
      fiber_100g: null,
    });
  });

  it('date les allergènes d’un aliment personnel quand ils sont écrits', async () => {
    const fiche = aliment({ source: 'personal', source_code: null });
    (Food.findByPk as jest.Mock).mockResolvedValue(fiche);

    await modifier({ diet_markers: ['fish', 'animal_product'] });

    expect(fiche.update).toHaveBeenCalledWith({
      diet_markers: ['fish', 'animal_product'],
      allergens_checked_at: MAINTENANT,
    });
  });

  it('refuse un nom fait d’espaces (400)', async () => {
    const fiche = aliment({ source: 'personal', source_code: null });
    (Food.findByPk as jest.Mock).mockResolvedValue(fiche);

    const { reply } = await modifier({ name: '  ' });

    expect(reply.status).toHaveBeenCalledWith(400);
    expect(reply.send).toHaveBeenCalledWith({ error: "Le nom de l'aliment est obligatoire." });
    expect(fiche.update).not.toHaveBeenCalled();
  });

  it('refuse un corps sans aucun champ permis (400)', async () => {
    const fiche = aliment();
    (Food.findByPk as jest.Mock).mockResolvedValue(fiche);

    const { reply } = await modifier({ source: 'personal', allergens_checked_at: null });

    expect(reply.status).toHaveBeenCalledWith(400);
    expect(reply.send).toHaveBeenCalledWith({ error: AUCUN_CHAMP_VALIDE });
    expect(fiche.update).not.toHaveBeenCalled();
  });

  it('répond 404 pour un aliment absent', async () => {
    (Food.findByPk as jest.Mock).mockResolvedValue(null);

    const { reply } = await modifier({ allergens: [] });

    expect(reply.status).toHaveBeenCalledWith(404);
    expect(reply.send).toHaveBeenCalledWith({ error: ALIMENT_INTROUVABLE });
  });

  it('répond 500 sans cause, et journalise la panne', async () => {
    const panne = new Error('base perdue');
    (Food.findByPk as jest.Mock).mockRejectedValue(panne);

    const { reply } = await modifier({ allergens: [] });

    expect(reply.status).toHaveBeenCalledWith(500);
    expect(reply.send).toHaveBeenCalledWith({ error: ERREUR_INTERNE });
    expect(logger.error).toHaveBeenCalledWith('Erreur updateFood.', { error: panne });
  });
});
