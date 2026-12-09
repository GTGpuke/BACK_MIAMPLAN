import type { FastifyReply, FastifyRequest } from 'fastify';
import { Op } from 'sequelize';
import { TAILLE_HORS_PIECE } from '../../src/controllers/food/food-conversion.controller';
import {
  ALIMENT_INCONNU,
  CONGELATEUR_SANS_CONGELATION,
  type CorpsRecette,
  createRecipe,
  ETAPE_VIDE,
  type FiltresRecettes,
  getAllRecipes,
  getRecipeById,
  RECETTE_INTROUVABLE,
  TEMPS_ACTIF_TROP_LONG,
  TITRE_OBLIGATOIRE,
  updateRecipe,
} from '../../src/controllers/recipe/recipe.controller';
import { AUCUN_CHAMP_VALIDE, ERREUR_INTERNE } from '../../src/routes/schemas';
import { contientSansAccents } from '../../src/services/db/recherche.service';

jest.mock('../../src/models/index', () => ({
  Food: { count: jest.fn() },
  FoodConversion: {},
  Recipe: { count: jest.fn(), findAll: jest.fn(), findByPk: jest.fn(), create: jest.fn() },
  RecipeIngredient: { findAll: jest.fn(), destroy: jest.fn(), bulkCreate: jest.fn() },
  RecipeStep: { destroy: jest.fn(), bulkCreate: jest.fn() },
}));

jest.mock('../../src/services/db/database.service', () => ({
  __esModule: true,
  default: { transaction: jest.fn() },
}));

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

jest.mock('../../src/services/recettes/trace-recette.service', () => ({
  tracerLignesDeRecette: jest.fn(),
}));

import { Food, Recipe, RecipeIngredient, RecipeStep } from '../../src/models/index';
import sequelize from '../../src/services/db/database.service';
import logger from '../../src/services/logger.service';
import { tracerLignesDeRecette } from '../../src/services/recettes/trace-recette.service';
import {
  aliment,
  CREE_LE,
  ID_ALIMENT,
  ID_ETAPE,
  ID_INGREDIENT,
  ID_RECETTE,
  ligneDIngredient,
  MODIFIE_LE,
  recette,
} from '../integration/doublures';

/* Contrôleur des recettes. Ce que ces cas figent, au-delà du patron des contrôleurs : ce qu'une
   recette contient se calcule à la lecture, ses lignes s'écrivent avec elle dans une transaction,
   une liste reçue remplace la précédente seulement si elle diffère, et les règles qui croisent
   plusieurs champs se contrôlent sur l'état final de la recette. */

type RequeteListe = FastifyRequest<{ Querystring: FiltresRecettes }>;
type RequeteFiche = FastifyRequest<{ Params: { id: string } }>;
type RequeteCreation = FastifyRequest<{ Body: CorpsRecette }>;
type RequeteModification = FastifyRequest<{
  Params: { id: string };
  Body: Partial<CorpsRecette>;
}>;

const TRANSACTION = { transaction: 'factice' };
const AUTRE_ALIMENT = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

const modeles = { Food, Recipe, RecipeIngredient, RecipeStep } as unknown as Record<
  string,
  Record<string, jest.Mock>
>;
const transaction = sequelize.transaction as unknown as jest.Mock;
const journal = logger as unknown as Record<'error' | 'info', jest.Mock>;

function fausseReponse() {
  return { send: jest.fn().mockReturnThis(), status: jest.fn().mockReturnThis() };
}

// Une requête de l'administrateur connecté « admin-1 ».
function fausseRequete<T>(contenu: object): T {
  return { user: { id: 'admin-1' }, ...contenu } as unknown as T;
}

// Ce que la réponse a envoyé.
const envoye = (reponse: { send: jest.Mock }) => reponse.send.mock.calls[0][0];

// Les champs de la recette de référence, tels que la réponse les rend.
const CHAMPS = {
  id: ID_RECETTE,
  title: 'Ratatouille',
  description: 'Les légumes du soleil, mijotés doucement.',
  dish_type: 'main',
  servings: 4,
  prep_minutes: 20,
  cook_minutes: 45,
  rest_minutes: null,
  active_minutes: 30,
  fridge_days: 4,
  freezable: true,
  freezer_days: 90,
  tags: ['été', 'légumes'],
  created_at: CREE_LE,
  updated_at: MODIFIE_LE,
};

beforeEach(() => {
  jest.clearAllMocks();
  for (const modele of Object.values(modeles)) {
    for (const methode of Object.values(modele)) methode.mockReset();
  }
  transaction.mockReset();
  transaction.mockImplementation(async (travail: (t: object) => Promise<unknown>) =>
    travail(TRANSACTION)
  );
  modeles.Food.count.mockResolvedValue(1);
});

describe('getAllRecipes', () => {
  async function lister(query: FiltresRecettes = {}) {
    const reponse = fausseReponse();
    await getAllRecipes(fausseRequete<RequeteListe>({ query }), reponse as unknown as FastifyReply);
    return reponse;
  }

  // Les conditions passées à la base, telles qu'elles ont été demandées.
  const conditions = () => modeles.Recipe.count.mock.calls[0][0].where[Op.and];

  it('rend la première page de 24, triée par titre, avec l’énergie d’une portion', async () => {
    modeles.Recipe.count.mockResolvedValue(1);
    modeles.Recipe.findAll.mockResolvedValue([recette()]);

    const reponse = await lister();

    expect(conditions()).toEqual([]);
    expect(modeles.Recipe.findAll).toHaveBeenCalledWith({
      where: { [Op.and]: [] },
      include: [expect.objectContaining({ as: 'ingredients', separate: true })],
      order: [
        ['title', 'ASC'],
        ['id', 'ASC'],
      ],
      limit: 24,
      offset: 0,
    });
    // Deux cuillères d'huile (13 g l'une) à 899 kcal les 100 g, pour quatre portions.
    expect(envoye(reponse)).toEqual({
      data: [{ ...CHAMPS, kcal_per_serving: expect.closeTo(58.435), kcal_complete: true }],
      total: 1,
      page: 1,
      limit: 24,
    });
    expect(modeles.RecipeIngredient.findAll).not.toHaveBeenCalled();
  });

  it('saute les recettes des pages précédentes', async () => {
    modeles.Recipe.count.mockResolvedValue(0);
    modeles.Recipe.findAll.mockResolvedValue([]);

    await lister({ page: 3, limit: 10 });

    expect(modeles.Recipe.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 10, offset: 20 })
    );
  });

  // « Ce que j'ai : poireau » : la recherche porte sur le titre ET sur les ingrédients.
  it('cherche dans le titre et dans le nom des aliments, sans casse ni accents', async () => {
    modeles.RecipeIngredient.findAll.mockResolvedValue([
      { id_recipe: ID_RECETTE },
      { id_recipe: ID_RECETTE },
    ]);
    modeles.Recipe.count.mockResolvedValue(0);
    modeles.Recipe.findAll.mockResolvedValue([]);

    await lister({ search: '  Poireau ' });

    expect(modeles.RecipeIngredient.findAll).toHaveBeenCalledWith({
      attributes: ['id_recipe'],
      include: [
        {
          model: modeles.Food,
          as: 'food',
          attributes: [],
          where: contientSansAccents('food.name', 'Poireau'),
        },
      ],
    });
    expect(conditions()).toEqual([
      { [Op.or]: [contientSansAccents('title', 'Poireau'), { id: [ID_RECETTE] }] },
    ]);
  });

  it('ignore une liste de types vide', async () => {
    modeles.Recipe.count.mockResolvedValue(0);
    modeles.Recipe.findAll.mockResolvedValue([]);

    await lister({ dish_type: [] });

    expect(conditions()).toEqual([]);
  });

  it('ignore une recherche faite d’espaces', async () => {
    modeles.Recipe.count.mockResolvedValue(0);
    modeles.Recipe.findAll.mockResolvedValue([]);

    await lister({ search: '   ' });

    expect(modeles.RecipeIngredient.findAll).not.toHaveBeenCalled();
    expect(conditions()).toEqual([]);
  });

  it('filtre par type de plat, congélation, temps total et étiquette', async () => {
    modeles.Recipe.count.mockResolvedValue(0);
    modeles.Recipe.findAll.mockResolvedValue([]);

    await lister({
      dish_type: ['starter', 'salad'],
      freezable: false,
      max_minutes: 30,
      tag: 'été',
    });

    const [type, congelation, unTemps, total, etiquette] = conditions();
    // Plusieurs types : l'un ou l'autre.
    expect(type).toEqual({ dish_type: ['starter', 'salad'] });
    // « Non congelable » est un filtre, pas une absence de filtre.
    expect(congelation).toEqual({ freezable: false });
    // Une recette sans aucun temps ne répond pas à « moins de 30 minutes ».
    expect(unTemps).toEqual({
      [Op.or]: [{ prep_minutes: { [Op.ne]: null } }, { cook_minutes: { [Op.ne]: null } }],
    });
    expect(JSON.stringify(total)).toContain(
      'COALESCE(prep_minutes, 0) + COALESCE(cook_minutes, 0)'
    );
    expect(total.logic).toEqual({ [Op.lte]: 30 });
    expect(etiquette).toEqual({ tags: { [Op.contains]: ['été'] } });
  });

  // Sans poids, l'énergie ne se devine pas : l'écran affiche « — ».
  it('rend une énergie nulle quand aucun ingrédient n’a de poids, et incomplète', async () => {
    modeles.Recipe.count.mockResolvedValue(2);
    modeles.Recipe.findAll.mockResolvedValue([
      recette({ ingredients: [ligneDIngredient({ unit: 'bunch' })] }),
      recette({ id: 'sans-ingredient', ingredients: [] }),
    ]);

    const { data } = envoye(await lister());

    expect(data.map((r: Record<string, unknown>) => [r.kcal_per_serving, r.kcal_complete])).toEqual(
      [
        [null, false],
        [null, false],
      ]
    );
  });

  // Une énergie partielle se donne, mais se dit incomplète : un ingrédient manque, ou sa valeur.
  it('dit l’énergie incomplète quand un ingrédient manque de poids ou de calories', async () => {
    const sansCalories = aliment({ kcal_100g: null });
    modeles.Recipe.count.mockResolvedValue(2);
    modeles.Recipe.findAll.mockResolvedValue([
      recette({ ingredients: [ligneDIngredient(), ligneDIngredient({ unit: 'bunch' })] }),
      recette({ ingredients: [ligneDIngredient({ food: sansCalories })] }),
    ]);

    const { data } = envoye(await lister());

    expect(data.map((r: Record<string, unknown>) => [r.kcal_per_serving, r.kcal_complete])).toEqual(
      [
        [expect.closeTo(58.435), false],
        [0, false],
      ]
    );
  });

  it('répond 500 et journalise quand la base échoue', async () => {
    modeles.Recipe.count.mockRejectedValue(new Error('connexion perdue'));
    modeles.Recipe.findAll.mockResolvedValue([]);

    const reponse = await lister();

    expect(reponse.status).toHaveBeenCalledWith(500);
    expect(envoye(reponse)).toEqual({ error: ERREUR_INTERNE });
    expect(journal.error).toHaveBeenCalledWith('Erreur getAllRecipes.', {
      error: expect.any(Error),
    });
  });
});

describe('getRecipeById', () => {
  async function lire() {
    const reponse = fausseReponse();
    await getRecipeById(
      fausseRequete<RequeteFiche>({ params: { id: ID_RECETTE } }),
      reponse as unknown as FastifyReply
    );
    return reponse;
  }

  // Les lignes se chargent à part : jointes, elles se multiplieraient entre elles.
  it('rend la fiche avec ses lignes, leur poids et ce que la recette contient', async () => {
    modeles.Recipe.findByPk.mockResolvedValue(recette());

    const reponse = await lire();

    expect(modeles.Recipe.findByPk).toHaveBeenCalledWith(ID_RECETTE, {
      include: [
        expect.objectContaining({ as: 'ingredients', separate: true }),
        expect.objectContaining({ as: 'steps', separate: true }),
      ],
    });
    expect(envoye(reponse)).toEqual({
      ...CHAMPS,
      ingredients: [
        {
          id: ID_INGREDIENT,
          id_food: ID_ALIMENT,
          food: { id: ID_ALIMENT, name: "Huile d'olive vierge extra", source: 'ciqual' },
          quantity: '2.000',
          unit: 'tbsp',
          size: null,
          note: null,
          grams: 26,
        },
      ],
      steps: [{ id: ID_ETAPE, text: "Faire revenir les légumes dans l'huile.", timer_minutes: 10 }],
      nutrition: expect.objectContaining({
        total: expect.objectContaining({ kcal_100g: expect.closeTo(233.74) }),
        per_serving: expect.objectContaining({ kcal_100g: expect.closeTo(58.435) }),
        missing_grams: 0,
        unknown: ['fiber_100g'],
      }),
      allergens: [],
      diet: { vegetarian: true, vegan: true, pork_free: true },
      allergens_to_check: ["Huile d'olive vierge extra"],
    });
  });

  it('répond 404 pour une recette inconnue', async () => {
    modeles.Recipe.findByPk.mockResolvedValue(null);

    const reponse = await lire();

    expect(reponse.status).toHaveBeenCalledWith(404);
    expect(envoye(reponse)).toEqual({ error: RECETTE_INTROUVABLE });
  });

  it('répond 500 et journalise quand la base échoue', async () => {
    modeles.Recipe.findByPk.mockRejectedValue(new Error('connexion perdue'));

    const reponse = await lire();

    expect(reponse.status).toHaveBeenCalledWith(500);
    expect(envoye(reponse)).toEqual({ error: ERREUR_INTERNE });
    expect(journal.error).toHaveBeenCalledWith('Erreur getRecipeById.', {
      error: expect.any(Error),
    });
  });
});

describe('createRecipe', () => {
  const MINIMAL: CorpsRecette = { title: 'Ratatouille', dish_type: 'main', servings: 4 };

  async function creer(corps: CorpsRecette) {
    const reponse = fausseReponse();
    await createRecipe(
      fausseRequete<RequeteCreation>({ body: corps }),
      reponse as unknown as FastifyReply
    );
    return reponse;
  }

  function creationReussie(): void {
    modeles.Recipe.create.mockResolvedValue({ id: ID_RECETTE });
    modeles.Recipe.findByPk.mockResolvedValue(recette());
  }

  it('crée la recette nettoyée et ses lignes dans une transaction, puis rend sa fiche', async () => {
    creationReussie();
    modeles.Food.count.mockResolvedValue(2);

    const reponse = await creer({
      title: '  Ratatouille ',
      description: '   ',
      dish_type: 'main',
      servings: 4,
      prep_minutes: 20,
      cook_minutes: 45,
      active_minutes: 65,
      fridge_days: 4,
      freezable: true,
      freezer_days: 90,
      tags: ['  Été ', 'été', '', 'Légumes'],
      ingredients: [
        { id_food: ID_ALIMENT, quantity: 2, unit: 'tbsp' },
        { id_food: AUTRE_ALIMENT, quantity: 3, unit: 'piece', size: 'large', note: ' bien mûres ' },
        { id_food: ID_ALIMENT, quantity: 1, unit: 'tsp', note: '  ' },
      ],
      steps: [{ text: '  Couper les légumes. ' }, { text: 'Cuire.', timer_minutes: 45 }],
    });

    // Un aliment cité deux fois ne se compte qu'une fois.
    expect(modeles.Food.count).toHaveBeenCalledWith({ where: { id: [ID_ALIMENT, AUTRE_ALIMENT] } });
    expect(modeles.Recipe.create).toHaveBeenCalledWith(
      {
        title: 'Ratatouille',
        description: null,
        dish_type: 'main',
        servings: 4,
        prep_minutes: 20,
        cook_minutes: 45,
        rest_minutes: null,
        active_minutes: 65,
        fridge_days: 4,
        freezable: true,
        freezer_days: 90,
        // Sans espaces de bord ni vides, une fois chacune, à la casse près.
        tags: ['Été', 'Légumes'],
      },
      { transaction: TRANSACTION }
    );
    expect(modeles.RecipeIngredient.bulkCreate).toHaveBeenCalledWith(
      [
        {
          id_food: ID_ALIMENT,
          quantity: 2,
          unit: 'tbsp',
          size: null,
          note: null,
          id_recipe: ID_RECETTE,
          position: 0,
        },
        {
          id_food: AUTRE_ALIMENT,
          quantity: 3,
          unit: 'piece',
          size: 'large',
          note: 'bien mûres',
          id_recipe: ID_RECETTE,
          position: 1,
        },
        {
          id_food: ID_ALIMENT,
          quantity: 1,
          unit: 'tsp',
          size: null,
          note: null,
          id_recipe: ID_RECETTE,
          position: 2,
        },
      ],
      { transaction: TRANSACTION }
    );
    expect(modeles.RecipeStep.bulkCreate).toHaveBeenCalledWith(
      [
        { text: 'Couper les légumes.', timer_minutes: null, id_recipe: ID_RECETTE, position: 0 },
        { text: 'Cuire.', timer_minutes: 45, id_recipe: ID_RECETTE, position: 1 },
      ],
      { transaction: TRANSACTION }
    );
    expect(reponse.status).toHaveBeenCalledWith(201);
    expect(envoye(reponse)).toMatchObject({ id: ID_RECETTE, title: 'Ratatouille' });
    expect(journal.info).toHaveBeenCalledWith('Recette créée.', {
      id: ID_RECETTE,
      userId: 'admin-1',
    });
  });

  it('crée une recette sans ingrédient ni étape, sans interroger les aliments', async () => {
    creationReussie();

    await creer(MINIMAL);

    expect(modeles.Food.count).not.toHaveBeenCalled();
    expect(modeles.Recipe.create).toHaveBeenCalledWith(
      expect.objectContaining({ freezable: false, tags: [], prep_minutes: null }),
      { transaction: TRANSACTION }
    );
    expect(modeles.RecipeIngredient.bulkCreate).toHaveBeenCalledWith([], {
      transaction: TRANSACTION,
    });
    expect(modeles.RecipeStep.bulkCreate).toHaveBeenCalledWith([], { transaction: TRANSACTION });
  });

  it.each([
    ['un titre fait d’espaces', { ...MINIMAL, title: '   ' }, TITRE_OBLIGATOIRE],
    [
      'un temps actif plus long que la préparation et la cuisson',
      { ...MINIMAL, prep_minutes: 10, active_minutes: 11 },
      TEMPS_ACTIF_TROP_LONG,
    ],
    [
      'un temps actif sans aucun temps de préparation ni de cuisson',
      { ...MINIMAL, active_minutes: 5 },
      TEMPS_ACTIF_TROP_LONG,
    ],
    [
      'une durée au congélateur pour une recette non congelable',
      { ...MINIMAL, freezer_days: 30 },
      CONGELATEUR_SANS_CONGELATION,
    ],
    [
      'une taille pour une unité qui n’est pas une pièce',
      {
        ...MINIMAL,
        ingredients: [
          { id_food: ID_ALIMENT, quantity: 1, unit: 'tbsp' as const, size: 'large' as const },
        ],
      },
      TAILLE_HORS_PIECE,
    ],
    ['une étape vide', { ...MINIMAL, steps: [{ text: '  ' }] }, ETAPE_VIDE],
  ] as Array<[string, CorpsRecette, string]>)('refuse %s (400)', async (_cas, corps, motif) => {
    const reponse = await creer(corps);

    expect(reponse.status).toHaveBeenCalledWith(400);
    expect(envoye(reponse)).toEqual({ error: motif });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('refuse un ingrédient dont l’aliment n’existe pas (400)', async () => {
    modeles.Food.count.mockResolvedValue(1);

    const reponse = await creer({
      ...MINIMAL,
      ingredients: [
        { id_food: ID_ALIMENT, quantity: 1, unit: 'g' },
        { id_food: AUTRE_ALIMENT, quantity: 1, unit: 'g' },
      ],
    });

    expect(reponse.status).toHaveBeenCalledWith(400);
    expect(envoye(reponse)).toEqual({ error: ALIMENT_INCONNU });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('répond 500 et journalise quand l’écriture échoue', async () => {
    modeles.Recipe.create.mockRejectedValue(new Error('contrainte violée'));

    const reponse = await creer(MINIMAL);

    expect(reponse.status).toHaveBeenCalledWith(500);
    expect(envoye(reponse)).toEqual({ error: ERREUR_INTERNE });
    expect(journal.error).toHaveBeenCalledWith('Erreur createRecipe.', {
      error: expect.any(Error),
    });
  });
});

describe('updateRecipe', () => {
  async function modifier(corps: Partial<CorpsRecette>) {
    const reponse = fausseReponse();
    await updateRecipe(
      fausseRequete<RequeteModification>({ params: { id: ID_RECETTE }, body: corps }),
      reponse as unknown as FastifyReply
    );
    return reponse;
  }

  // La recette chargée, puis la même relue après l'écriture.
  function charger(avant = recette(), apres = recette()) {
    modeles.Recipe.findByPk.mockResolvedValueOnce(avant).mockResolvedValueOnce(apres);
    return avant;
  }

  it('écrit les champs nettoyés sur l’instance, sans toucher aux lignes', async () => {
    const fiche = charger(recette(), recette({ title: 'Ratatouille niçoise' }));

    const reponse = await modifier({
      title: ' Ratatouille niçoise ',
      description: '  Au four. ',
      tags: ['Été', 'été '],
    });

    expect(fiche.set).toHaveBeenCalledWith({
      title: 'Ratatouille niçoise',
      description: 'Au four.',
      tags: ['Été'],
    });
    expect(fiche.changed).not.toHaveBeenCalled();
    expect(fiche.save).toHaveBeenCalledWith({ transaction: TRANSACTION });
    for (const methode of ['destroy', 'bulkCreate']) {
      expect(modeles.RecipeIngredient[methode]).not.toHaveBeenCalled();
      expect(modeles.RecipeStep[methode]).not.toHaveBeenCalled();
    }
    expect(envoye(reponse)).toMatchObject({ id: ID_RECETTE, title: 'Ratatouille niçoise' });
    expect(journal.info).toHaveBeenCalledWith('Recette mise à jour.', {
      id: ID_RECETTE,
      userId: 'admin-1',
    });
  });

  // L'écran renvoie toute la recette : une liste inchangée ne se réécrit pas.
  it('ne remplace que la liste qui a changé, et date alors la recette', async () => {
    const fiche = charger();

    await modifier({
      // La quantité lue « 2.000 » et renvoyée 2 : la même.
      ingredients: [{ id_food: ID_ALIMENT, quantity: 2, unit: 'tbsp', size: null, note: null }],
      steps: [{ text: 'Laisser mijoter.', timer_minutes: 30 }],
    });

    expect(fiche.set).toHaveBeenCalledWith({});
    expect(fiche.changed).toHaveBeenCalledWith('updated_at', true);
    expect(modeles.RecipeIngredient.destroy).not.toHaveBeenCalled();
    expect(modeles.RecipeStep.destroy).toHaveBeenCalledWith({
      where: { id_recipe: ID_RECETTE },
      transaction: TRANSACTION,
    });
    expect(modeles.RecipeStep.bulkCreate).toHaveBeenCalledWith(
      [{ text: 'Laisser mijoter.', timer_minutes: 30, id_recipe: ID_RECETTE, position: 0 }],
      { transaction: TRANSACTION }
    );
  });

  it('remplace les ingrédients quand ils changent', async () => {
    charger();

    await modifier({ ingredients: [{ id_food: AUTRE_ALIMENT, quantity: 500, unit: 'g' }] });

    expect(modeles.RecipeIngredient.destroy).toHaveBeenCalledWith({
      where: { id_recipe: ID_RECETTE },
      transaction: TRANSACTION,
    });
    expect(modeles.RecipeIngredient.bulkCreate).toHaveBeenCalledWith(
      [
        {
          id_food: AUTRE_ALIMENT,
          quantity: 500,
          unit: 'g',
          size: null,
          note: null,
          id_recipe: ID_RECETTE,
          position: 0,
        },
      ],
      { transaction: TRANSACTION }
    );
    expect(modeles.RecipeStep.destroy).not.toHaveBeenCalled();
  });

  // La trace des lignes compare ce qu'elles étaient et ce qu'elles sont, sous une forme lisible.
  it('trace les lignes d’avant et d’après, l’aliment par son nom', async () => {
    charger(recette(), recette({ steps: [] }));

    await modifier({ steps: [] });

    const ingredients = [
      { food: "Huile d'olive vierge extra", quantity: 2, unit: 'tbsp', size: null, note: null },
    ];
    expect(tracerLignesDeRecette).toHaveBeenCalledWith(
      ID_RECETTE,
      {
        ingredients,
        steps: [{ text: "Faire revenir les légumes dans l'huile.", timer_minutes: 10 }],
      },
      { ingredients, steps: [] }
    );
  });

  it('répond 404 pour une recette inconnue', async () => {
    modeles.Recipe.findByPk.mockResolvedValue(null);

    const reponse = await modifier({ title: 'Ratatouille' });

    expect(reponse.status).toHaveBeenCalledWith(404);
    expect(envoye(reponse)).toEqual({ error: RECETTE_INTROUVABLE });
  });

  it('refuse un corps sans champ modifiable (400)', async () => {
    const fiche = charger();

    const reponse = await modifier({ inconnu: 'x' } as Partial<CorpsRecette>);

    expect(reponse.status).toHaveBeenCalledWith(400);
    expect(envoye(reponse)).toEqual({ error: AUCUN_CHAMP_VALIDE });
    expect(fiche.save).not.toHaveBeenCalled();
  });

  /* Les règles qui croisent plusieurs champs se jugent sur l'état FINAL : ce qui est reçu,
     par-dessus ce que la recette porte déjà. */
  it.each([
    ['un titre fait d’espaces', { title: ' ' }, TITRE_OBLIGATOIRE],
    [
      'une recette rendue non congelable qui garde sa durée au congélateur',
      { freezable: false },
      CONGELATEUR_SANS_CONGELATION,
    ],
    [
      'un temps actif plus long que la préparation et la cuisson déjà saisies',
      { active_minutes: 66 },
      TEMPS_ACTIF_TROP_LONG,
    ],
    ['une étape vide', { steps: [{ text: ' ' }] }, ETAPE_VIDE],
  ] as Array<[string, Partial<CorpsRecette>, string]>)(
    'refuse %s (400)',
    async (_cas, corps, motif) => {
      const fiche = charger();

      const reponse = await modifier(corps);

      expect(reponse.status).toHaveBeenCalledWith(400);
      expect(envoye(reponse)).toEqual({ error: motif });
      expect(fiche.save).not.toHaveBeenCalled();
      expect(transaction).not.toHaveBeenCalled();
    }
  );

  it('accepte une recette rendue non congelable qui perd sa durée au congélateur', async () => {
    const fiche = charger();

    const reponse = await modifier({ freezable: false, freezer_days: null });

    expect(reponse.status).not.toHaveBeenCalled();
    expect(fiche.set).toHaveBeenCalledWith({ freezable: false, freezer_days: null });
  });

  it('répond 500 et journalise quand l’écriture échoue', async () => {
    const fiche = charger();
    fiche.save.mockRejectedValue(new Error('contrainte violée'));

    const reponse = await modifier({ servings: 6 });

    expect(reponse.status).toHaveBeenCalledWith(500);
    expect(envoye(reponse)).toEqual({ error: ERREUR_INTERNE });
    expect(journal.error).toHaveBeenCalledWith('Erreur updateRecipe.', {
      error: expect.any(Error),
    });
    expect(tracerLignesDeRecette).not.toHaveBeenCalled();
  });
});
