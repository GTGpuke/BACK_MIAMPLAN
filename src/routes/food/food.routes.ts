// Routes des aliments et de leurs conversions, exposées sous /api/foods.
import type { FastifyInstance } from 'fastify';
import {
  type CorpsCreationAliment,
  createFood,
  getAllFoods,
  getFoodById,
  updateFood,
} from '../../controllers/food/food.controller';
import {
  type CorpsConversion,
  createFoodConversion,
  deleteFoodConversion,
  updateFoodConversion,
} from '../../controllers/food/food-conversion.controller';
import { verifyToken } from '../../middlewares/auth.middleware';
import {
  ALLERGENES,
  MARQUEURS_REGIME,
  TAILLES,
  UNITES,
} from '../../services/aliments/listes-aliment.service';
import { errorSchema, idParamsSchema, MOTIF_UUID } from '../schemas';

/* UN FICHIER DE ROUTES DÉCRIT, IL NE DÉCIDE PAS : les règles vivent dans les contrôleurs.
   Le jeton se vérifie en `onRequest`, AVANT la validation du corps, et le schéma de RÉPONSE écrit
   la réponse : un champ qui n'y figure pas disparaît, un type qui ne correspond pas fait répondre
   500 (voir routes/article/article.routes.ts). Les valeurs nutritionnelles et les grammes sont des
   DECIMAL, que la base rend en chaîne : ces schémas les rendent en nombre. */

// La longueur de la colonne du nom (models/Food.ts).
const NOM_MAX = 255;
const RECHERCHE_MAX = 120;
// Une énergie pour 100 g ne dépasse pas celle d'une matière grasse pure : 9 kcal par gramme.
const KCAL_MAX = 900;
// Le poids d'une unité, au plus : un gros conditionnement, pas davantage (colonne DECIMAL(8,2)).
const GRAMMES_MAX = 100000;

// Une valeur pour 100 g ; null quand elle est inconnue.
const kcalSaisies = { type: 'number', nullable: true, minimum: 0, maximum: KCAL_MAX };
const grammesPour100g = { type: 'number', nullable: true, minimum: 0, maximum: 100 };
const valeurLue = { type: 'number', nullable: true };

const listeDe = (valeurs: readonly string[]) => ({
  type: 'array',
  items: { type: 'string', enum: valeurs },
  uniqueItems: true,
  maxItems: valeurs.length,
});

const conversionSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    unit: { type: 'string' },
    size: { type: 'string', nullable: true },
    // DECIMAL : la base le rend en chaîne, ce schéma le rend en nombre.
    grams: { type: 'number' },
    created_at: { type: 'string' },
    updated_at: { type: 'string' },
  },
};

// Un aliment tel que la liste le rend : sans ses conversions.
const proprietesAliment = {
  id: { type: 'string' },
  name: { type: 'string' },
  source: { type: 'string' },
  source_code: { type: 'string', nullable: true },
  source_version: { type: 'string', nullable: true },
  kcal_100g: valeurLue,
  protein_100g: valeurLue,
  carbs_100g: valeurLue,
  sugars_100g: valeurLue,
  fat_100g: valeurLue,
  saturated_fat_100g: valeurLue,
  fiber_100g: valeurLue,
  salt_100g: valeurLue,
  allergens: { type: 'array', items: { type: 'string' } },
  diet_markers: { type: 'array', items: { type: 'string' } },
  allergens_checked_at: { type: 'string', nullable: true },
  created_at: { type: 'string' },
  updated_at: { type: 'string' },
};

const alimentSchema = { type: 'object', properties: proprietesAliment };

// La fiche : l'aliment et ses conversions.
const ficheSchema = {
  type: 'object',
  properties: { ...proprietesAliment, conversions: { type: 'array', items: conversionSchema } },
};

// Les champs qu'une création ou une modification peut porter.
const champsAliment = {
  name: { type: 'string', minLength: 1, maxLength: NOM_MAX },
  kcal_100g: kcalSaisies,
  protein_100g: grammesPour100g,
  carbs_100g: grammesPour100g,
  sugars_100g: grammesPour100g,
  fat_100g: grammesPour100g,
  saturated_fat_100g: grammesPour100g,
  fiber_100g: grammesPour100g,
  salt_100g: grammesPour100g,
  allergens: listeDe(ALLERGENES),
  diet_markers: listeDe(MARQUEURS_REGIME),
};

const grammes = { type: 'number', exclusiveMinimum: 0, maximum: GRAMMES_MAX };

const conversionParamsSchema = {
  type: 'object',
  required: ['id', 'conversionId'],
  properties: {
    id: { type: 'string', pattern: MOTIF_UUID },
    conversionId: { type: 'string', pattern: MOTIF_UUID },
  },
};

export async function foodRoutes(app: FastifyInstance): Promise<void> {
  // Liste paginée, triée par nom, avec une recherche facultative sur le nom.
  app.get<{ Querystring: { page?: number; limit?: number; search?: string } }>(
    '/',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Aliments'],
        summary: 'Liste paginée des aliments',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: {
            page: { type: 'integer', minimum: 1, default: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
            search: { type: 'string', maxLength: RECHERCHE_MAX },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              data: { type: 'array', items: alimentSchema },
              total: { type: 'integer' },
              page: { type: 'integer' },
              limit: { type: 'integer' },
            },
          },
        },
      },
    },
    getAllFoods
  );

  app.get<{ Params: { id: string } }>(
    '/:id',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Aliments'],
        summary: "Fiche d'un aliment, avec ses conversions",
        security: [{ bearerAuth: [] }],
        params: idParamsSchema,
        response: {
          200: ficheSchema,
          404: { description: 'Aliment non trouvé', ...errorSchema },
        },
      },
    },
    getFoodById
  );

  app.post<{ Body: CorpsCreationAliment }>(
    '/',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Aliments'],
        summary: 'Crée un aliment personnel',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          required: ['name'],
          additionalProperties: false,
          properties: champsAliment,
        },
        response: { 201: ficheSchema, 400: errorSchema },
      },
    },
    createFood
  );

  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>(
    '/:id',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Aliments'],
        summary: 'Met à jour un aliment (un aliment Ciqual : ses allergènes et son régime)',
        security: [{ bearerAuth: [] }],
        params: idParamsSchema,
        body: { type: 'object', additionalProperties: false, properties: champsAliment },
        response: {
          200: ficheSchema,
          400: errorSchema,
          404: { description: 'Aliment non trouvé', ...errorSchema },
        },
      },
    },
    updateFood
  );

  app.post<{ Params: { id: string }; Body: CorpsConversion }>(
    '/:id/conversions',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Aliments'],
        summary: 'Ajoute une conversion à un aliment',
        security: [{ bearerAuth: [] }],
        params: idParamsSchema,
        body: {
          type: 'object',
          required: ['unit', 'grams'],
          additionalProperties: false,
          properties: {
            unit: { type: 'string', enum: UNITES },
            size: { type: 'string', nullable: true, enum: [...TAILLES, null] },
            grams: grammes,
          },
        },
        response: {
          201: conversionSchema,
          400: errorSchema,
          404: { description: 'Aliment non trouvé', ...errorSchema },
          409: { description: 'Conversion déjà présente', ...errorSchema },
        },
      },
    },
    createFoodConversion
  );

  app.patch<{ Params: { id: string; conversionId: string }; Body: { grams: number } }>(
    '/:id/conversions/:conversionId',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Aliments'],
        summary: "Modifie le poids d'une conversion",
        security: [{ bearerAuth: [] }],
        params: conversionParamsSchema,
        body: {
          type: 'object',
          required: ['grams'],
          additionalProperties: false,
          properties: { grams: grammes },
        },
        response: {
          200: conversionSchema,
          404: { description: 'Conversion non trouvée', ...errorSchema },
        },
      },
    },
    updateFoodConversion
  );

  app.delete<{ Params: { id: string; conversionId: string } }>(
    '/:id/conversions/:conversionId',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Aliments'],
        summary: 'Supprime une conversion',
        security: [{ bearerAuth: [] }],
        params: conversionParamsSchema,
        response: {
          204: { type: 'null' },
          404: { description: 'Conversion non trouvée', ...errorSchema },
        },
      },
    },
    deleteFoodConversion
  );
}
