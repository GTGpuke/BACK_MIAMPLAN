// Routes d'authentification des administrateurs, exposées sous /api/auth.
import type { FastifyInstance } from 'fastify';
import { changeMyPassword, getMe, login, updateMe } from '../../controllers/auth/auth.controller';
import { adminPasswordReset } from '../../controllers/auth/password-reset.controller';
import { verifyToken } from '../../middlewares/auth.middleware';
import { errorSchema } from '../schemas';
import { EMAIL_MAX, MOT_DE_PASSE_MAX, NOM_MAX } from './bornes';
import { registerPasswordResetRoutes } from './password-reset.routes';

/* Profil renvoyé par GET /me et PATCH /me.
   ⚠ Un champ absent de ce schéma est retiré de la réponse sans un mot, à la sérialisation : tout
   champ ajouté au profil doit l'être ici aussi. */
const adminProfileSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    email: { type: 'string', example: 'admin@example.com' },
    name: { type: 'string', example: 'Camille Rousseau' },
    // Le poste, saisi dans « Gestion Admin » : le profil l'affiche sans pouvoir le modifier.
    job_title: { type: 'string', nullable: true, example: 'Comptabilité' },
  },
};

export async function authRoutes(app: FastifyInstance): Promise<void> {
  // Authentifie un administrateur et retourne un jeton JWT.
  // « remember » étend la durée de validité du jeton (« Se souvenir de moi »).
  app.post(
    '/login',
    {
      schema: {
        tags: ['Auth'],
        summary: 'Connexion administrateur',
        body: {
          type: 'object',
          required: ['email', 'password'],
          properties: {
            /* Pas de « format: email » sur un IDENTIFIANT de connexion : la validation refuserait
               la requête AVANT le contrôleur, sur une simple espace de bord, sans laisser la
               moindre trace. C'est la recherche en base qui tranche, et elle, elle journalise.
               Le format reste sur les routes qui ENREGISTRENT une adresse. */
            email: { type: 'string', maxLength: EMAIL_MAX, example: 'admin@example.com' },
            password: { type: 'string', maxLength: MOT_DE_PASSE_MAX, example: 'motdepasse' },
            remember: { type: 'boolean', example: false },
          },
        },
        response: {
          200: {
            description: 'JWT émis',
            type: 'object',
            properties: {
              token: { type: 'string' },
            },
          },
          401: { description: 'Identifiants invalides', ...errorSchema },
          // 5 échecs en 15 minutes pour cette adresse (limite-essais.store) ; en-tête Retry-After.
          429: { description: 'Trop de tentatives de connexion', ...errorSchema },
        },
      },
    },
    login
  );

  app.get(
    '/me',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Auth'],
        summary: "Profil de l'administrateur connecté",
        security: [{ bearerAuth: [] }],
        response: {
          200: { description: "Profil de l'administrateur", ...adminProfileSchema },
          401: { description: 'Jeton invalide ou manquant', ...errorSchema },
          404: { description: 'Utilisateur non trouvé', ...errorSchema },
        },
      },
    },
    getMe
  );

  app.patch<{ Body: { name?: string; email?: string; current_password?: string } }>(
    '/me',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Auth'],
        summary: "Met à jour le profil de l'administrateur connecté",
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', minLength: 1, maxLength: NOM_MAX },
            email: { type: 'string', format: 'email', maxLength: EMAIL_MAX },
            // Exigé pour changer d'adresse de connexion (changement-adresse.service).
            current_password: { type: 'string', maxLength: MOT_DE_PASSE_MAX },
          },
        },
        response: {
          200: { description: 'Profil mis à jour', ...adminProfileSchema },
          400: { description: 'Aucun champ valide, ou mot de passe actuel refusé', ...errorSchema },
          401: { description: 'Jeton invalide ou manquant', ...errorSchema },
          404: { description: 'Utilisateur non trouvé', ...errorSchema },
          409: { description: 'Un autre administrateur utilise déjà cet email', ...errorSchema },
          429: { description: 'Trop de tentatives sur le mot de passe actuel', ...errorSchema },
        },
      },
    },
    updateMe
  );

  // Change le mot de passe de l'administrateur connecté (mot de passe actuel requis).
  app.patch<{ Body: { old_password: string; new_password: string } }>(
    '/me/password',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Auth'],
        summary: "Change le mot de passe de l'administrateur connecté",
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          required: ['old_password', 'new_password'],
          additionalProperties: false,
          properties: {
            old_password: { type: 'string', minLength: 1, maxLength: MOT_DE_PASSE_MAX },
            new_password: { type: 'string', minLength: 8, maxLength: MOT_DE_PASSE_MAX },
          },
        },
        response: {
          204: { type: 'null' },
          400: {
            description: 'Mot de passe actuel incorrect, ou nouveau trop faible',
            ...errorSchema,
          },
          401: { description: 'Jeton invalide ou manquant', ...errorSchema },
          404: { description: 'Utilisateur non trouvé', ...errorSchema },
          429: { description: 'Trop de tentatives sur le mot de passe actuel', ...errorSchema },
        },
      },
    },
    changeMyPassword
  );

  // Flux « Mot de passe oublié » : résolution dans la table des administrateurs.
  registerPasswordResetRoutes(app, adminPasswordReset, 'Auth');
}
