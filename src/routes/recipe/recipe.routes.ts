// Routes des recettes, exposées sous /api/recipes.
import type { FastifyInstance } from 'fastify';
import {
  type CorpsRecette,
  createRecipe,
  type FiltresRecettes,
  getAllRecipes,
  getRecipeById,
  updateRecipe,
} from '../../controllers/recipe/recipe.controller';
import { verifyToken } from '../../middlewares/auth.middleware';
import {
  ALLERGENES,
  COLONNES_NUTRITION,
  TAILLES,
} from '../../services/aliments/listes-aliment.service';
import {
  DESCRIPTION_MAX,
  ETAPE_MAX,
  ETAPES_MAX,
  ETIQUETTE_MAX,
  ETIQUETTES_MAX,
  INGREDIENTS_MAX,
  JOURS_CONGELATEUR_MAX,
  JOURS_FRIGO_MAX,
  MINUTES_MAX,
  NOTE_MAX,
  PORTIONS_MAX,
  QUANTITE_MAX,
  TITRE_MAX,
  TYPES_DE_PLAT,
  UNITES_RECETTE,
} from '../../services/recettes/listes-recette.service';
import { errorSchema, idParamsSchema, MOTIF_UUID } from '../schemas';

/* UN FICHIER DE ROUTES DÉCRIT, IL NE DÉCIDE PAS : les règles vivent dans le contrôleur.
   Le jeton se vérifie en `onRequest`, AVANT la validation du corps, et le schéma de RÉPONSE écrit
   la réponse : un champ qui n'y figure pas disparaît, un type qui ne correspond pas fait répondre
   500. La quantité d'un ingrédient est un DECIMAL, que la base rend en chaîne : ce schéma la rend
   en nombre. */

const RECHERCHE_MAX = 120;

const duree = (maximum: number) => ({ type: 'integer', nullable: true, minimum: 0, maximum });

// ─── Les réponses ───────────────────────────────────────────────────────────────

const proprietesRecette = {
  id: { type: 'string' },
  title: { type: 'string' },
  description: { type: 'string', nullable: true },
  dish_type: { type: 'string' },
  servings: { type: 'integer' },
  prep_minutes: { type: 'integer', nullable: true },
  cook_minutes: { type: 'integer', nullable: true },
  rest_minutes: { type: 'integer', nullable: true },
  active_minutes: { type: 'integer', nullable: true },
  fridge_days: { type: 'integer', nullable: true },
  freezable: { type: 'boolean' },
  freezer_days: { type: 'integer', nullable: true },
  tags: { type: 'array', items: { type: 'string' } },
  created_at: { type: 'string' },
  updated_at: { type: 'string' },
};

// Une recette dans la liste : l'énergie d'une portion, et si elle est complète.
const resumeSchema = {
  type: 'object',
  properties: {
    ...proprietesRecette,
    kcal_per_serving: { type: 'number', nullable: true },
    kcal_complete: { type: 'boolean' },
  },
};

const valeursSchema = {
  type: 'object',
  properties: Object.fromEntries(
    COLONNES_NUTRITION.map((colonne) => [colonne, { type: 'number' }])
  ),
};

const ficheSchema = {
  type: 'object',
  properties: {
    ...proprietesRecette,
    ingredients: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          id_food: { type: 'string' },
          food: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              source: { type: 'string' },
            },
          },
          quantity: { type: 'number' },
          unit: { type: 'string' },
          size: { type: 'string', nullable: true },
          note: { type: 'string', nullable: true },
          // Null : l'aliment n'a pas la conversion de cette unité.
          grams: { type: 'number', nullable: true },
        },
      },
    },
    steps: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          text: { type: 'string' },
          timer_minutes: { type: 'integer', nullable: true },
        },
      },
    },
    nutrition: {
      type: 'object',
      properties: {
        total: valeursSchema,
        per_serving: valeursSchema,
        missing_grams: { type: 'integer' },
        unknown: { type: 'array', items: { type: 'string' } },
      },
    },
    allergens: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          allergen: { type: 'string', enum: ALLERGENES },
          via: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    diet: {
      type: 'object',
      properties: {
        vegetarian: { type: 'boolean' },
        vegan: { type: 'boolean' },
        pork_free: { type: 'boolean' },
      },
    },
    allergens_to_check: { type: 'array', items: { type: 'string' } },
  },
};

// ─── Ce qui entre ───────────────────────────────────────────────────────────────

const ingredientSchema = {
  type: 'object',
  required: ['id_food', 'quantity', 'unit'],
  additionalProperties: false,
  properties: {
    id_food: { type: 'string', pattern: MOTIF_UUID },
    quantity: { type: 'number', exclusiveMinimum: 0, maximum: QUANTITE_MAX },
    unit: { type: 'string', enum: UNITES_RECETTE },
    size: { type: 'string', nullable: true, enum: [...TAILLES, null] },
    note: { type: 'string', nullable: true, maxLength: NOTE_MAX },
  },
};

const etapeSchema = {
  type: 'object',
  required: ['text'],
  additionalProperties: false,
  properties: {
    text: { type: 'string', minLength: 1, maxLength: ETAPE_MAX },
    timer_minutes: { type: 'integer', nullable: true, minimum: 1, maximum: MINUTES_MAX },
  },
};

// Les champs qu'une création ou une modification peut porter.
const champsRecette = {
  title: { type: 'string', minLength: 1, maxLength: TITRE_MAX },
  description: { type: 'string', nullable: true, maxLength: DESCRIPTION_MAX },
  dish_type: { type: 'string', enum: TYPES_DE_PLAT },
  servings: { type: 'integer', minimum: 1, maximum: PORTIONS_MAX },
  prep_minutes: duree(MINUTES_MAX),
  cook_minutes: duree(MINUTES_MAX),
  rest_minutes: duree(MINUTES_MAX),
  active_minutes: duree(MINUTES_MAX),
  fridge_days: duree(JOURS_FRIGO_MAX),
  freezable: { type: 'boolean' },
  freezer_days: duree(JOURS_CONGELATEUR_MAX),
  tags: {
    type: 'array',
    items: { type: 'string', maxLength: ETIQUETTE_MAX },
    maxItems: ETIQUETTES_MAX,
  },
  ingredients: { type: 'array', items: ingredientSchema, maxItems: INGREDIENTS_MAX },
  steps: { type: 'array', items: etapeSchema, maxItems: ETAPES_MAX },
};

export async function recipeRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: FiltresRecettes }>(
    '/',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Recettes'],
        summary: 'Liste paginée des recettes, avec recherche et filtres',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: {
            page: { type: 'integer', minimum: 1, default: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 24 },
            search: { type: 'string', maxLength: RECHERCHE_MAX },
            /* Un ou plusieurs types (« ?dish_type=starter&dish_type=salad ») : l'écran réunit les
               entrées et les salades sous une même puce. Un type seul devient une liste de un. */
            dish_type: {
              type: 'array',
              items: { type: 'string', enum: TYPES_DE_PLAT },
              maxItems: TYPES_DE_PLAT.length,
            },
            freezable: { type: 'boolean' },
            max_minutes: { type: 'integer', minimum: 1, maximum: MINUTES_MAX },
            tag: { type: 'string', maxLength: ETIQUETTE_MAX },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              data: { type: 'array', items: resumeSchema },
              total: { type: 'integer' },
              page: { type: 'integer' },
              limit: { type: 'integer' },
            },
          },
        },
      },
    },
    getAllRecipes
  );

  app.get<{ Params: { id: string } }>(
    '/:id',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Recettes'],
        summary: "Fiche d'une recette, avec ses calories, ses macros et ses allergènes",
        security: [{ bearerAuth: [] }],
        params: idParamsSchema,
        response: {
          200: ficheSchema,
          404: { description: 'Recette non trouvée', ...errorSchema },
        },
      },
    },
    getRecipeById
  );

  app.post<{ Body: CorpsRecette }>(
    '/',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Recettes'],
        summary: 'Crée une recette, avec ses ingrédients et ses étapes',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          required: ['title', 'dish_type', 'servings'],
          additionalProperties: false,
          properties: champsRecette,
        },
        response: { 201: ficheSchema, 400: errorSchema },
      },
    },
    createRecipe
  );

  app.patch<{ Params: { id: string }; Body: Partial<CorpsRecette> }>(
    '/:id',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Recettes'],
        summary: 'Met à jour une recette ; une liste reçue remplace la précédente',
        security: [{ bearerAuth: [] }],
        params: idParamsSchema,
        body: { type: 'object', additionalProperties: false, properties: champsRecette },
        response: {
          200: ficheSchema,
          400: errorSchema,
          404: { description: 'Recette non trouvée', ...errorSchema },
        },
      },
    },
    updateRecipe
  );
}
