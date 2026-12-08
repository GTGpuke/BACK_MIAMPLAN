import type { FastifyReply, FastifyRequest } from 'fastify';
import jwt from 'jsonwebtoken';
import { env } from '../services/env.service';
import {
  auteurDepuisUtilisateur,
  definirAuteurCourant,
} from '../services/historique/contexte-auteur.service';
import logger from '../services/logger.service';

/* Authentification par jeton JWT.
   Une seule fabrique vérifie le jeton (Bearer, HS256, secret applicatif) et renseigne
   request.user ; chaque middleware exporté n'est qu'une restriction sur les types de compte
   acceptés. Les jetons à usage spécial (type « password_reset ») sont rejetés par construction :
   leur type n'appartient à aucune liste autorisée. */

/* Les types de compte de l'application. Un seul pour l'instant. Pour en ajouter un (un espace
   client, par exemple) : l'ajouter ici, exporter son middleware en bas de ce fichier. Le
   compilateur désigne ensuite l'adaptateur de mot de passe oublié et l'adresse de son espace.
   ⚠ Il ne désigne PAS l'auteur de l'historique : AuteurHistorique (models/EntityHistory),
   TYPES_CONNUS (contexte-auteur.service) et auteurs.service se complètent à la main, sans quoi
   les actions du nouveau type sont rangées sous « systeme », en silence. */
export type TokenType = 'admin';

// Extension du type FastifyRequest : l'utilisateur décodé, commun à toutes les routes protégées.
declare module 'fastify' {
  interface FastifyRequest {
    user: {
      id: string;
      email: string;
      name: string;
      type: TokenType;
    };
  }
}

// Fabrique un middleware qui n'accepte que les types de jeton listés.
function buildAuthMiddleware(allowedTypes: readonly TokenType[]) {
  return async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const header = request.headers.authorization;

    if (!header?.startsWith('Bearer ')) {
      return reply.status(401).send({ error: 'En-tête Authorization manquant ou invalide.' });
    }

    const token = header.split(' ')[1];

    try {
      const payload = jwt.verify(token, env.JWT_SECRET, {
        algorithms: ['HS256'],
      }) as jwt.JwtPayload;

      // Un jeton sans type, ou d'un autre type, n'ouvre rien.
      const type = payload.type as TokenType;
      if (!allowedTypes.includes(type)) {
        return reply.status(403).send({ error: 'Accès refusé.' });
      }

      request.user = {
        id: payload.sub ?? '',
        email: payload.email,
        name: payload.name,
        type,
      };

      /* L'auteur des écritures de cette requête, pour l'historique des fiches. C'est LE seul
         endroit où le faire : il couvre toutes les routes authentifiées d'un coup. Sans lui, une
         modification faite par un administrateur identifié serait rangée sous « systeme ». */
      definirAuteurCourant(auteurDepuisUtilisateur(request.user));
    } catch (err) {
      logger.warn('Échec de la vérification du jeton.', { error: (err as Error).message });
      return reply.status(401).send({ error: 'Jeton invalide ou expiré.' });
    }
  };
}

// Routes d'administration : réservées aux administrateurs.
export const verifyToken = buildAuthMiddleware(['admin']);
