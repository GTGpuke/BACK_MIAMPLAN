import { Op } from 'sequelize';
import { AUCUN_CHAMP_VALIDE, REQUETE_INVALIDE } from '../../src/routes/schemas';
import {
  CREE_LE,
  ID_ALIMENT,
  ID_ETAPE,
  ID_INGREDIENT,
  ID_RECETTE,
  instance,
  MODIFIE_LE,
  recette,
  reinitialiserModeles,
} from './doublures';
import {
  baseDeDonnees,
  entetes,
  fermerApplication,
  modeles,
  motifsRefuses,
  obtenirApplication,
} from './harness';

/* Tests d'INTÉGRATION HTTP des recettes (/api/recipes).
 *
 * Le sujet est ce qu'aucun test de contrôleur ne voit : la VALIDATION de ce qui entre (bornes,
 * listes fermées, champs inconnus) et la SÉRIALISATION de ce qui sort. La quantité d'un
 * ingrédient est un DECIMAL, que la base rend en CHAÎNE : le schéma doit la servir en NOMBRE.
 * Les refus d'accès (clé applicative, jeton) sont dans app.integration.test.ts.
 *
 * Les messages des contrôleurs sont écrits en clair : importer un contrôleur ici le chargerait
 * avant que le banc ne double les modèles.
 */

const RECETTE_INTROUVABLE = 'Recette non trouvée.';
const TAILLE_HORS_PIECE = 'Seule une pièce a une taille.';

const RECETTE_SERVIE = {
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
  created_at: CREE_LE.toISOString(),
  updated_at: MODIFIE_LE.toISOString(),
};

// Deux cuillères d'huile d'olive (13 g l'une, 899 kcal les 100 g), pour quatre portions.
const FICHE_SERVIE = {
  ...RECETTE_SERVIE,
  ingredients: [
    {
      id: ID_INGREDIENT,
      id_food: ID_ALIMENT,
      food: { id: ID_ALIMENT, name: "Huile d'olive vierge extra", source: 'ciqual' },
      quantity: 2,
      unit: 'tbsp',
      size: null,
      note: null,
      grams: 26,
    },
  ],
  steps: [{ id: ID_ETAPE, text: "Faire revenir les légumes dans l'huile.", timer_minutes: 10 }],
  nutrition: {
    total: {
      kcal_100g: expect.closeTo(233.74),
      protein_100g: expect.closeTo(0.065),
      carbs_100g: 0,
      sugars_100g: 0,
      fat_100g: expect.closeTo(25.974),
      saturated_fat_100g: expect.closeTo(3.952),
      fiber_100g: 0,
      salt_100g: 0,
    },
    per_serving: {
      kcal_100g: expect.closeTo(58.435),
      protein_100g: expect.closeTo(0.01625),
      carbs_100g: 0,
      sugars_100g: 0,
      fat_100g: expect.closeTo(6.4935),
      saturated_fat_100g: expect.closeTo(0.988),
      fiber_100g: 0,
      salt_100g: 0,
    },
    missing_grams: 0,
    // Les fibres de l'huile sont inconnues dans Ciqual : le total est un minimum.
    unknown: ['fiber_100g'],
  },
  allergens: [],
  diet: { vegetarian: true, vegan: true, pork_free: true },
  allergens_to_check: ["Huile d'olive vierge extra"],
};

const MINIMALE = { title: 'Ratatouille', dish_type: 'main', servings: 4 };

function appeler(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  return obtenirApplication().then((app) =>
    app.inject({ method, url, headers: entetes('admin'), payload })
  );
}

// Aucun modèle n'a été interrogé : le refus a précédé le contrôleur.
function aucunModeleInterroge(): void {
  for (const modele of ['Recipe', 'RecipeIngredient', 'RecipeStep', 'Food']) {
    for (const [nom, methode] of Object.entries(modeles[modele])) {
      if (nom !== 'addHook' && nom !== 'removeHook') expect(methode).not.toHaveBeenCalled();
    }
  }
}

beforeEach(() => {
  reinitialiserModeles(modeles);
});

afterAll(async () => {
  await fermerApplication();
});

describe('GET /api/recipes', () => {
  it('sert la page, chaque recette avec l’énergie d’une portion, filtres lus dans l’adresse', async () => {
    modeles.Recipe.count.mockResolvedValue(11);
    modeles.Recipe.findAll.mockResolvedValue([recette()]);

    const reponse = await appeler(
      'GET',
      `/api/recipes?page=2&limit=10&dish_type=main&freezable=true&max_minutes=90&tag=${encodeURIComponent('été')}`
    );

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual({
      data: [{ ...RECETTE_SERVIE, kcal_per_serving: expect.closeTo(58.435), kcal_complete: true }],
      total: 11,
      page: 2,
      limit: 10,
    });
    expect(modeles.Recipe.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 10, offset: 10 })
    );
  });

  it('lit un type de plat seul comme une liste, et plusieurs types répétés', async () => {
    modeles.Recipe.count.mockResolvedValue(0);
    modeles.Recipe.findAll.mockResolvedValue([]);

    await appeler('GET', '/api/recipes?dish_type=main');
    await appeler('GET', '/api/recipes?dish_type=starter&dish_type=salad');

    const types = modeles.Recipe.count.mock.calls.map(
      ([options]) => (options as { where: { [Op.and]: unknown[] } }).where[Op.and][0]
    );
    expect(types).toEqual([{ dish_type: ['main'] }, { dish_type: ['starter', 'salad'] }]);
  });

  // Une recette sans poids connu : null, et non 0, que l'écran lirait comme « 0 kcal ».
  it('sert une énergie inconnue à null', async () => {
    modeles.Recipe.count.mockResolvedValue(1);
    modeles.Recipe.findAll.mockResolvedValue([recette({ ingredients: [] })]);

    const reponse = await appeler('GET', '/api/recipes');

    expect(reponse.json().data[0]).toMatchObject({ kcal_per_serving: null, kcal_complete: false });
  });

  it.each([
    [
      'un type de plat inconnu',
      'dish_type=plat',
      'querystring/dish_type/0 must be equal to one of the allowed values',
    ],
    ['un temps nul', 'max_minutes=0', 'querystring/max_minutes must be >= 1'],
    ['une page de plus de 100 recettes', 'limit=101', 'querystring/limit must be <= 100'],
    [
      'une recherche trop longue',
      `search=${'a'.repeat(121)}`,
      'querystring/search must NOT have more than 120 characters',
    ],
  ])('refuse %s, sans interroger la base', async (_cas, requete, motif) => {
    const reponse = await appeler('GET', `/api/recipes?${requete}`);

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual([motif]);
    aucunModeleInterroge();
  });
});

describe('GET /api/recipes/:id', () => {
  it('sert la fiche entière, la quantité en NOMBRE, ce que la recette contient compris', async () => {
    modeles.Recipe.findByPk.mockResolvedValue(recette());

    const reponse = await appeler('GET', `/api/recipes/${ID_RECETTE}`);

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual(FICHE_SERVIE);
    expect(reponse.body).toContain('"quantity":2,');
  });

  it('répond 404 au format { error } pour une recette absente', async () => {
    modeles.Recipe.findByPk.mockResolvedValue(null);

    const reponse = await appeler('GET', `/api/recipes/${ID_RECETTE}`);

    expect(reponse.statusCode).toBe(404);
    expect(reponse.json()).toEqual({ error: RECETTE_INTROUVABLE });
  });
});

describe('POST /api/recipes', () => {
  it('crée la recette et ses lignes dans une transaction, et sert sa fiche (201)', async () => {
    modeles.Food.count.mockResolvedValue(1);
    modeles.Recipe.create.mockResolvedValue(instance({ id: ID_RECETTE }));
    modeles.Recipe.findByPk.mockResolvedValue(recette());

    const reponse = await appeler('POST', '/api/recipes', {
      ...MINIMALE,
      ingredients: [{ id_food: ID_ALIMENT, quantity: 2, unit: 'tbsp' }],
      steps: [{ text: "Faire revenir les légumes dans l'huile.", timer_minutes: 10 }],
    });

    expect(reponse.statusCode).toBe(201);
    expect(reponse.json()).toEqual(FICHE_SERVIE);
    expect(baseDeDonnees.transaction).toHaveBeenCalledTimes(1);
    expect(modeles.RecipeIngredient.bulkCreate).toHaveBeenCalledWith(
      [expect.objectContaining({ id_food: ID_ALIMENT, quantity: 2, position: 0 })],
      { transaction: { factice: true } }
    );
  });

  it.each([
    [
      'un corps sans portions',
      { title: 'Ratatouille', dish_type: 'main' },
      "body must have required property 'servings'",
    ],
    [
      'un type de plat inconnu',
      { ...MINIMALE, dish_type: 'plat' },
      'body/dish_type must be equal to one of the allowed values',
    ],
    ['zéro portion', { ...MINIMALE, servings: 0 }, 'body/servings must be >= 1'],
    [
      'un titre vide',
      { ...MINIMALE, title: '' },
      'body/title must NOT have fewer than 1 characters',
    ],
    [
      'une quantité nulle',
      { ...MINIMALE, ingredients: [{ id_food: ID_ALIMENT, quantity: 0, unit: 'g' }] },
      'body/ingredients/0/quantity must be > 0',
    ],
    [
      'une unité inconnue',
      { ...MINIMALE, ingredients: [{ id_food: ID_ALIMENT, quantity: 1, unit: 'tasse' }] },
      'body/ingredients/0/unit must be equal to one of the allowed values',
    ],
    [
      'un aliment désigné autrement que par son identifiant',
      { ...MINIMALE, ingredients: [{ id_food: 'huile', quantity: 1, unit: 'g' }] },
      expect.stringMatching(/^body\/ingredients\/0\/id_food must match pattern/),
    ],
    [
      'une étape vide',
      { ...MINIMALE, steps: [{ text: '' }] },
      'body/steps/0/text must NOT have fewer than 1 characters',
    ],
    [
      'une minuterie nulle',
      { ...MINIMALE, steps: [{ text: 'Cuire.', timer_minutes: 0 }] },
      'body/steps/0/timer_minutes must be >= 1',
    ],
    [
      'treize étiquettes',
      { ...MINIMALE, tags: Array.from({ length: 13 }, (_v, i) => `étiquette ${i}`) },
      'body/tags must NOT have more than 12 items',
    ],
  ] as Array<[string, object, unknown]>)(
    'refuse %s, sans rien écrire',
    async (_cas, corps, motif) => {
      const reponse = await appeler('POST', '/api/recipes', corps);

      expect(reponse.statusCode).toBe(400);
      expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
      expect(motifsRefuses()).toEqual([motif]);
      aucunModeleInterroge();
    }
  );

  // Fastify retire un champ inconnu (removeAdditional, son réglage par défaut) : il n'arrive nulle part.
  it('retire un champ inconnu avant le contrôleur', async () => {
    modeles.Recipe.create.mockResolvedValue(instance({ id: ID_RECETTE }));
    modeles.Recipe.findByPk.mockResolvedValue(recette());

    const reponse = await appeler('POST', '/api/recipes', { ...MINIMALE, calories: 300 });

    expect(reponse.statusCode).toBe(201);
    expect(modeles.Recipe.create.mock.calls[0][0]).not.toHaveProperty('calories');
  });

  // Un refus du contrôleur sort au même format, avec son motif.
  it('refuse une taille pour une unité qui n’est pas une pièce, avec le motif', async () => {
    const reponse = await appeler('POST', '/api/recipes', {
      ...MINIMALE,
      ingredients: [{ id_food: ID_ALIMENT, quantity: 1, unit: 'tbsp', size: 'large' }],
    });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: TAILLE_HORS_PIECE });
    expect(baseDeDonnees.transaction).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/recipes/:id', () => {
  it('écrit les champs reçus et sert la fiche relue', async () => {
    const fiche = recette();
    modeles.Recipe.findByPk
      .mockResolvedValueOnce(fiche)
      .mockResolvedValueOnce(recette({ servings: 6 }));

    const reponse = await appeler('PATCH', `/api/recipes/${ID_RECETTE}`, { servings: 6 });

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toMatchObject({ id: ID_RECETTE, servings: 6 });
    expect(fiche.set).toHaveBeenCalledWith({ servings: 6 });
    expect(fiche.save).toHaveBeenCalledWith({ transaction: { factice: true } });
    // La recette s'écrit par son instance, jamais en masse : sinon, aucune trace.
    expect(modeles.Recipe.update).not.toHaveBeenCalled();
  });

  it('refuse un corps vide, avec le motif (400)', async () => {
    modeles.Recipe.findByPk.mockResolvedValue(recette());

    const reponse = await appeler('PATCH', `/api/recipes/${ID_RECETTE}`, {});

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: AUCUN_CHAMP_VALIDE });
  });

  it('répond 404 au format { error } pour une recette absente', async () => {
    modeles.Recipe.findByPk.mockResolvedValue(null);

    const reponse = await appeler('PATCH', `/api/recipes/${ID_RECETTE}`, { servings: 6 });

    expect(reponse.statusCode).toBe(404);
    expect(reponse.json()).toEqual({ error: RECETTE_INTROUVABLE });
  });

  // Aucune suppression ici : elle passera par la corbeille (cahier des charges, §17.2).
  it('n’offre aucune suppression', async () => {
    const reponse = await appeler('DELETE', `/api/recipes/${ID_RECETTE}`);

    expect(reponse.statusCode).toBe(404);
    expect(reponse.json()).toEqual({ error: 'Route introuvable.' });
    aucunModeleInterroge();
  });
});
