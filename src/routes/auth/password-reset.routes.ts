import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { errorSchema } from '../schemas';
import { JETON_MAX, MOT_DE_PASSE_MAX } from './bornes';

/* Routes du lien « choisir mon mot de passe », communes à tous les types de compte. Le lien est
   créé sur le serveur (commands/lien-mot-de-passe) : aucune route n'en délivre.
   Chaque fichier de routes d'authentification les enregistre sous son propre préfixe, avec les
   handlers de son type de compte : la recherche de l'adresse diffère selon sa table. */

interface PasswordResetHandlers {
  reset: (
    request: FastifyRequest<{ Body: { reset_token: string; new_password: string } }>,
    reply: FastifyReply
  ) => Promise<void>;
  check: (
    request: FastifyRequest<{ Body: { reset_token: string } }>,
    reply: FastifyReply
  ) => Promise<void>;
}

export function registerPasswordResetRoutes(
  app: FastifyInstance,
  handlers: PasswordResetHandlers,
  tag: string
): void {
  // Remplace le mot de passe après vérification du jeton du lien.
  app.post(
    '/forgot-password/reset',
    {
      schema: {
        tags: [tag],
        summary: 'Réinitialisation du mot de passe',
        body: {
          type: 'object',
          required: ['reset_token', 'new_password'],
          properties: {
            reset_token: { type: 'string', maxLength: JETON_MAX },
            new_password: {
              type: 'string',
              maxLength: MOT_DE_PASSE_MAX,
              example: 'NouveauMotDePasse1!',
            },
          },
        },
        response: {
          200: {
            description: 'Mot de passe modifié',
            type: 'object',
            properties: { message: { type: 'string' } },
          },
          400: {
            description: 'Jeton invalide, mot de passe trop faible ou compte introuvable',
            ...errorSchema,
          },
        },
      },
    },
    handlers.reset
  );

  /* Dit si un lien « choisir mon mot de passe » est encore bon : la page l'interroge à
     l'ouverture, pour annoncer d'emblée un lien expiré ou déjà utilisé. */
  app.post(
    '/forgot-password/check',
    {
      schema: {
        tags: [tag],
        summary: "Vérifie qu'un lien de réinitialisation est encore valable",
        body: {
          type: 'object',
          required: ['reset_token'],
          properties: {
            reset_token: { type: 'string', maxLength: JETON_MAX },
          },
        },
        response: {
          200: {
            description: 'Lien valable',
            type: 'object',
            properties: { valid: { type: 'boolean' }, email: { type: 'string' } },
          },
          400: { description: 'Lien invalide, expiré ou déjà utilisé', ...errorSchema },
        },
      },
    },
    handlers.check
  );
}
