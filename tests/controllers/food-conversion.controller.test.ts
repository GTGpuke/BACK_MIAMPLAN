import type { FastifyReply, FastifyRequest } from 'fastify';
import { UniqueConstraintError } from 'sequelize';
import { ALIMENT_INTROUVABLE } from '../../src/controllers/food/food.controller';
import {
  CONVERSION_EXISTANTE,
  CONVERSION_INTROUVABLE,
  type CorpsConversion,
  createFoodConversion,
  deleteFoodConversion,
  TAILLE_HORS_PIECE,
  updateFoodConversion,
} from '../../src/controllers/food/food-conversion.controller';
import { ERREUR_INTERNE } from '../../src/routes/schemas';

jest.mock('../../src/models/index', () => ({
  Food: { findByPk: jest.fn() },
  FoodConversion: { count: jest.fn(), create: jest.fn(), findOne: jest.fn() },
}));

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

import { Food, FoodConversion } from '../../src/models/index';
import logger from '../../src/services/logger.service';

/* Contrôleur des conversions d'un aliment. Ce que ces cas figent : une conversion se cherche
   toujours par son identifiant ET celui de l'aliment de l'adresse, une seule par unité et par
   taille, et seule une pièce a une taille. */

type ParamsConversion = { id: string; conversionId: string };

const ID_ALIMENT = '3b2f6c1e-8d4a-4f1b-9c2e-5a6b7c8d9e0f';
const ID_CONVERSION = '6d5c4b3a-2f1e-4d0c-8b9a-7f6e5d4c3b2a';

function fausseReponse() {
  return {
    send: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
  } as unknown as FastifyReply;
}

function fausseRequete<T>(contenu: object): T {
  return { user: { id: 'admin-1' }, ...contenu } as unknown as T;
}

function conversion(surcharges: Record<string, unknown> = {}) {
  const instance: Record<string, unknown> & { update: jest.Mock; destroy: jest.Mock } = {
    id: ID_CONVERSION,
    id_food: ID_ALIMENT,
    unit: 'tbsp',
    size: null,
    grams: '13.00',
    update: jest.fn(),
    destroy: jest.fn().mockResolvedValue(undefined),
    ...surcharges,
  };
  instance.update.mockImplementation(async (champs: Record<string, unknown>) => {
    Object.assign(instance, champs);
    return instance;
  });
  return instance;
}

const PARAMS: ParamsConversion = { id: ID_ALIMENT, conversionId: ID_CONVERSION };
const RECHERCHE = { where: { id: ID_CONVERSION, id_food: ID_ALIMENT } };

beforeEach(() => {
  jest.clearAllMocks();
});

describe('createFoodConversion', () => {
  function ajouter(body: CorpsConversion) {
    const reply = fausseReponse();
    return createFoodConversion(
      fausseRequete<FastifyRequest<{ Params: { id: string }; Body: CorpsConversion }>>({
        params: { id: ID_ALIMENT },
        body,
      }),
      reply
    ).then(() => ({ reply }));
  }

  beforeEach(() => {
    (Food.findByPk as jest.Mock).mockResolvedValue({ id: ID_ALIMENT });
    (FoodConversion.count as jest.Mock).mockResolvedValue(0);
    (FoodConversion.create as jest.Mock).mockImplementation(async (valeurs) => ({
      id: ID_CONVERSION,
      ...valeurs,
    }));
  });

  it('ajoute la conversion à l’aliment, sans taille hors d’une pièce', async () => {
    const { reply } = await ajouter({ unit: 'tbsp', grams: 13 });

    expect(FoodConversion.count).toHaveBeenCalledWith({
      where: { id_food: ID_ALIMENT, unit: 'tbsp', size: null },
    });
    expect(FoodConversion.create).toHaveBeenCalledWith({
      id_food: ID_ALIMENT,
      unit: 'tbsp',
      size: null,
      grams: 13,
    });
    expect(reply.status).toHaveBeenCalledWith(201);
    expect(reply.send).toHaveBeenCalledWith({
      id: ID_CONVERSION,
      id_food: ID_ALIMENT,
      unit: 'tbsp',
      size: null,
      grams: 13,
    });
    expect(logger.info).toHaveBeenCalledWith('Conversion ajoutée.', {
      id: ID_CONVERSION,
      foodId: ID_ALIMENT,
      userId: 'admin-1',
    });
  });

  it('ajoute une pièce avec sa taille', async () => {
    await ajouter({ unit: 'piece', size: 'large', grams: 63 });

    expect(FoodConversion.create).toHaveBeenCalledWith({
      id_food: ID_ALIMENT,
      unit: 'piece',
      size: 'large',
      grams: 63,
    });
  });

  it('refuse une taille sur une autre unité qu’une pièce (400), sans rien chercher', async () => {
    const { reply } = await ajouter({ unit: 'bunch', size: 'small', grams: 30 });

    expect(reply.status).toHaveBeenCalledWith(400);
    expect(reply.send).toHaveBeenCalledWith({ error: TAILLE_HORS_PIECE });
    expect(Food.findByPk).not.toHaveBeenCalled();
  });

  it('répond 404 pour un aliment absent', async () => {
    (Food.findByPk as jest.Mock).mockResolvedValue(null);

    const { reply } = await ajouter({ unit: 'tbsp', grams: 13 });

    expect(reply.status).toHaveBeenCalledWith(404);
    expect(reply.send).toHaveBeenCalledWith({ error: ALIMENT_INTROUVABLE });
    expect(FoodConversion.create).not.toHaveBeenCalled();
  });

  it('refuse une seconde conversion pour la même unité et la même taille (409)', async () => {
    (FoodConversion.count as jest.Mock).mockResolvedValue(1);

    const { reply } = await ajouter({ unit: 'tbsp', grams: 14 });

    expect(reply.status).toHaveBeenCalledWith(409);
    expect(reply.send).toHaveBeenCalledWith({ error: CONVERSION_EXISTANTE });
    expect(FoodConversion.create).not.toHaveBeenCalled();
  });

  // Deux ajouts simultanés : l'index unique de la base tranche, et le refus reste le même.
  it('répond 409 quand la base refuse le doublon', async () => {
    (FoodConversion.create as jest.Mock).mockRejectedValue(new UniqueConstraintError({}));

    const { reply } = await ajouter({ unit: 'tbsp', grams: 14 });

    expect(reply.status).toHaveBeenCalledWith(409);
    expect(reply.send).toHaveBeenCalledWith({ error: CONVERSION_EXISTANTE });
  });

  it('répond 500 sans cause, et journalise la panne', async () => {
    const panne = new Error('base perdue');
    (Food.findByPk as jest.Mock).mockRejectedValue(panne);

    const { reply } = await ajouter({ unit: 'tbsp', grams: 13 });

    expect(reply.status).toHaveBeenCalledWith(500);
    expect(reply.send).toHaveBeenCalledWith({ error: ERREUR_INTERNE });
    expect(logger.error).toHaveBeenCalledWith('Erreur createFoodConversion.', { error: panne });
  });
});

describe('updateFoodConversion', () => {
  function modifier(grams: number) {
    const reply = fausseReponse();
    return updateFoodConversion(
      fausseRequete<FastifyRequest<{ Params: ParamsConversion; Body: { grams: number } }>>({
        params: PARAMS,
        body: { grams },
      }),
      reply
    ).then(() => ({ reply }));
  }

  it('change le poids de la conversion de cet aliment', async () => {
    const ligne = conversion();
    (FoodConversion.findOne as jest.Mock).mockResolvedValue(ligne);

    const { reply } = await modifier(12.5);

    expect(FoodConversion.findOne).toHaveBeenCalledWith(RECHERCHE);
    expect(ligne.update).toHaveBeenCalledWith({ grams: 12.5 });
    expect(reply.send).toHaveBeenCalledWith(ligne);
    expect(logger.info).toHaveBeenCalledWith('Conversion mise à jour.', {
      id: ID_CONVERSION,
      userId: 'admin-1',
    });
  });

  it('répond 404 pour une conversion absente, ou d’un autre aliment', async () => {
    (FoodConversion.findOne as jest.Mock).mockResolvedValue(null);

    const { reply } = await modifier(12.5);

    expect(reply.status).toHaveBeenCalledWith(404);
    expect(reply.send).toHaveBeenCalledWith({ error: CONVERSION_INTROUVABLE });
  });

  it('répond 500 sans cause, et journalise la panne', async () => {
    const panne = new Error('base perdue');
    (FoodConversion.findOne as jest.Mock).mockRejectedValue(panne);

    const { reply } = await modifier(12.5);

    expect(reply.status).toHaveBeenCalledWith(500);
    expect(reply.send).toHaveBeenCalledWith({ error: ERREUR_INTERNE });
    expect(logger.error).toHaveBeenCalledWith('Erreur updateFoodConversion.', { error: panne });
  });
});

describe('deleteFoodConversion', () => {
  function supprimer() {
    const reply = fausseReponse();
    return deleteFoodConversion(
      fausseRequete<FastifyRequest<{ Params: ParamsConversion }>>({ params: PARAMS }),
      reply
    ).then(() => ({ reply }));
  }

  it('supprime la conversion de cet aliment, et répond 204 sans corps', async () => {
    const ligne = conversion();
    (FoodConversion.findOne as jest.Mock).mockResolvedValue(ligne);

    const { reply } = await supprimer();

    expect(FoodConversion.findOne).toHaveBeenCalledWith(RECHERCHE);
    expect(ligne.destroy).toHaveBeenCalled();
    expect(reply.status).toHaveBeenCalledWith(204);
    expect(reply.send).toHaveBeenCalledWith();
    expect(logger.info).toHaveBeenCalledWith('Conversion supprimée.', {
      id: ID_CONVERSION,
      userId: 'admin-1',
    });
  });

  it('répond 404 pour une conversion absente, ou d’un autre aliment', async () => {
    (FoodConversion.findOne as jest.Mock).mockResolvedValue(null);

    const { reply } = await supprimer();

    expect(reply.status).toHaveBeenCalledWith(404);
    expect(reply.send).toHaveBeenCalledWith({ error: CONVERSION_INTROUVABLE });
  });

  it('répond 500 sans cause, et journalise la panne', async () => {
    const panne = new Error('base perdue');
    (FoodConversion.findOne as jest.Mock).mockRejectedValue(panne);

    const { reply } = await supprimer();

    expect(reply.status).toHaveBeenCalledWith(500);
    expect(reply.send).toHaveBeenCalledWith({ error: ERREUR_INTERNE });
    expect(logger.error).toHaveBeenCalledWith('Erreur deleteFoodConversion.', { error: panne });
  });
});
