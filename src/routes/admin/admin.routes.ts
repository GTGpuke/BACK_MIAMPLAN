// Routes de gestion des administrateurs, exposées sous /api/admins.
import type { FastifyInstance } from 'fastify';
import {
  createAdmin,
  deleteAdmin,
  getAllAdmins,
  updateAdmin,
} from '../../controllers/admin/admin.controller';
import { verifyToken } from '../../middlewares/auth.middleware';
import { verifyManagementPassword } from '../../middlewares/management-password.middleware';
import { EMAIL_MAX, NOM_MAX } from '../auth/bornes';
import { errorSchema, idParamsSchema } from '../schemas';

// Le poste d'un administrateur : la colonne en garde 100 caractères.
const POSTE_MAX = 100;

// Un administrateur tel que les réponses le rendent : jamais l'empreinte de son mot de passe.
const adminSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    email: { type: 'string' },
    name: { type: 'string' },
    job_title: { type: 'string', nullable: true },
  },
};

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  /* Toutes les routes exigent un jeton d'administrateur, vérifié avant la validation du corps
     (onRequest). Les mutations (création, modification, suppression) exigent en plus le mot de
     passe de gestion (en-tête x-management-password), vérifié une fois le corps validé : une
     demande mal formée ne consomme pas un essai du mot de passe de gestion. */

  app.get(
    '/',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Admins'],
        summary: 'Liste tous les administrateurs',
        security: [{ bearerAuth: [] }],
        response: {
          200: {
            type: 'object',
            properties: {
              data: { type: 'array', items: adminSchema },
              total: { type: 'number' },
            },
          },
        },
      },
    },
    getAllAdmins
  );

  app.post<{ Body: { email: string; name: string; job_title?: string | null } }>(
    '/',
    {
      onRequest: verifyToken,
      preHandler: verifyManagementPassword,
      schema: {
        tags: ['Admins'],
        summary: 'Crée un nouvel administrateur',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          // Pas de mot de passe : le nouvel administrateur choisit le sien par un lien
          // (commands/lien-mot-de-passe).
          required: ['email', 'name'],
          additionalProperties: false,
          properties: {
            email: { type: 'string', format: 'email', maxLength: EMAIL_MAX },
            name: { type: 'string', minLength: 1, maxLength: NOM_MAX },
            // Le poste, facultatif ; vide, il s'enregistre comme absent.
            job_title: { type: 'string', nullable: true, maxLength: POSTE_MAX },
          },
        },
        response: {
          201: adminSchema,
          400: errorSchema,
          403: errorSchema,
          409: { description: 'Email déjà utilisé', ...errorSchema },
          429: errorSchema,
          503: errorSchema,
        },
      },
    },
    createAdmin
  );

  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>(
    '/:id',
    {
      onRequest: verifyToken,
      preHandler: verifyManagementPassword,
      schema: {
        tags: ['Admins'],
        summary: 'Met à jour un administrateur (email, nom, poste)',
        security: [{ bearerAuth: [] }],
        params: idParamsSchema,
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            email: { type: 'string', format: 'email', maxLength: EMAIL_MAX },
            name: { type: 'string', minLength: 1, maxLength: NOM_MAX },
            job_title: { type: 'string', nullable: true, maxLength: POSTE_MAX },
          },
        },
        response: {
          200: adminSchema,
          400: errorSchema,
          403: errorSchema,
          404: { description: 'Administrateur non trouvé', ...errorSchema },
          // Un autre administrateur a déjà cet email, casse ignorée (admin-email.service).
          409: errorSchema,
          429: errorSchema,
          503: errorSchema,
        },
      },
    },
    updateAdmin
  );

  app.delete<{ Params: { id: string } }>(
    '/:id',
    {
      onRequest: verifyToken,
      preHandler: verifyManagementPassword,
      schema: {
        tags: ['Admins'],
        summary: 'Supprime un administrateur',
        security: [{ bearerAuth: [] }],
        params: idParamsSchema,
        response: {
          204: { type: 'null' },
          403: errorSchema,
          404: { description: 'Administrateur non trouvé', ...errorSchema },
          409: { description: 'Impossible de supprimer son propre compte', ...errorSchema },
          429: errorSchema,
          503: errorSchema,
        },
      },
    },
    deleteAdmin
  );
}
