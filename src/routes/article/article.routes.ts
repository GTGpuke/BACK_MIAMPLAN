// Routes des articles (la ressource d'exemple), exposées sous /api/articles.
import type { FastifyInstance } from 'fastify';
import {
  type CorpsCreationArticle,
  createArticle,
  deleteArticle,
  getAllArticles,
  getArticleById,
  updateArticle,
} from '../../controllers/article/article.controller';
import { verifyToken } from '../../middlewares/auth.middleware';
import { errorSchema, idParamsSchema } from '../schemas';

/* UN FICHIER DE ROUTES DÉCRIT, IL NE DÉCIDE PAS : l'adresse, qui y a droit (onRequest), ce qui
   entre (body, params, querystring) et ce qui sort (response). Les règles vivent dans le
   contrôleur.

   ⚠ Le jeton se vérifie en `onRequest`, AVANT la validation du corps. Posé en `preHandler`, il
   passerait après elle : un appel sans jeton recevrait le détail des refus de validation, et
   lirait ainsi les schémas sans être connecté.

   ⚠ Le schéma de RÉPONSE sert à écrire la réponse : un champ qui n'y figure pas est retiré sans
   un mot, et un type qui ne correspond pas à la valeur fait répondre 500, hors du try/catch du
   contrôleur. Tout champ ajouté au modèle s'ajoute donc ici, dans le même geste. */

// Les longueurs des colonnes (models/Article.ts), sauf le commentaire : un TEXT, borné ici par choix.
const REFERENCE_MAX = 64;
const NOM_MAX = 255;
const COMMENTAIRE_MAX = 2000;

const articleSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    reference: { type: 'string' },
    name: { type: 'string' },
    // DECIMAL : la base le rend en chaîne, ce schéma le rend en nombre.
    price: { type: 'number', nullable: true },
    comment: { type: 'string', nullable: true },
    is_active: { type: 'boolean' },
  },
};

// Les champs qu'une création ou une modification peut porter.
const champsArticle = {
  reference: { type: 'string', minLength: 1, maxLength: REFERENCE_MAX },
  name: { type: 'string', minLength: 1, maxLength: NOM_MAX },
  price: { type: 'number', nullable: true, minimum: 0 },
  comment: { type: 'string', nullable: true, maxLength: COMMENTAIRE_MAX },
  is_active: { type: 'boolean' },
};

export async function articleRoutes(app: FastifyInstance): Promise<void> {
  // Liste paginée, triée par nom, avec une recherche facultative sur le nom et la référence.
  app.get<{ Querystring: { page?: number; limit?: number; search?: string } }>(
    '/',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Articles'],
        summary: 'Liste paginée des articles',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: {
            page: { type: 'integer', minimum: 1, default: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
            search: { type: 'string', maxLength: 120 },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              data: { type: 'array', items: articleSchema },
              total: { type: 'integer' },
              page: { type: 'integer' },
              limit: { type: 'integer' },
            },
          },
        },
      },
    },
    getAllArticles
  );

  app.get<{ Params: { id: string } }>(
    '/:id',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Articles'],
        summary: "Fiche d'un article",
        security: [{ bearerAuth: [] }],
        params: idParamsSchema,
        response: {
          200: articleSchema,
          404: { description: 'Article non trouvé', ...errorSchema },
        },
      },
    },
    getArticleById
  );

  app.post<{ Body: CorpsCreationArticle }>(
    '/',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Articles'],
        summary: 'Crée un article',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          required: ['reference', 'name'],
          additionalProperties: false,
          properties: champsArticle,
        },
        response: {
          201: articleSchema,
          400: errorSchema,
          409: { description: 'Référence déjà utilisée', ...errorSchema },
        },
      },
    },
    createArticle
  );

  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>(
    '/:id',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Articles'],
        summary: 'Met à jour un article',
        security: [{ bearerAuth: [] }],
        params: idParamsSchema,
        body: {
          type: 'object',
          additionalProperties: false,
          properties: champsArticle,
        },
        response: {
          200: articleSchema,
          400: errorSchema,
          404: { description: 'Article non trouvé', ...errorSchema },
          409: { description: 'Référence déjà utilisée', ...errorSchema },
        },
      },
    },
    updateArticle
  );

  app.delete<{ Params: { id: string } }>(
    '/:id',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Articles'],
        summary: 'Supprime un article',
        security: [{ bearerAuth: [] }],
        params: idParamsSchema,
        response: {
          204: { type: 'null' },
          404: { description: 'Article non trouvé', ...errorSchema },
        },
      },
    },
    deleteArticle
  );
}
