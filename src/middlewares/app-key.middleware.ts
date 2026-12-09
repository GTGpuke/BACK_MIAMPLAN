import type { FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../services/env.service';

/* Middleware de vérification de la clé applicative.
   Vérifie la présence et la validité du header X-App-Key sur toutes les routes API.
   Identifie l'application appelante et bloque tout accès non autorisé à l'API. */

/* 403, et non 401 : pour le front, un 401 veut dire « session expirée ». Une clé absente ou fausse
   est une erreur de configuration (clé changée côté serveur, ancien bundle) : répondue en 401, elle
   fermerait la session, puis se dirait « Identifiants invalides » à l'écran de connexion. */
export async function verifyAppKey(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const appKey = request.headers['x-app-key'];

  if (!appKey || appKey !== env.APP_KEY) {
    return reply.status(403).send({ error: 'Clé applicative manquante ou invalide.' });
  }
}
