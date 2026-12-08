import bcrypt from 'bcrypt';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { essaisGestion, TROP_D_ESSAIS_GESTION } from '../services/auth/limite-essais.store';
import { env } from '../services/env.service';
import logger from '../services/logger.service';

/* Exige le « mot de passe de gestion » (secret maître) pour toute mutation sur les comptes
   administrateurs. Posé en preHandler, APRÈS verifyToken (onRequest) et la validation du corps :
   l'appelant est déjà un administrateur authentifié, mais doit en plus prouver qu'il détient le
   secret.

   Le secret est stocké HACHÉ (bcrypt) hors base, dans ADMIN_MGMT_PASSWORD_HASH : aucun
   administrateur ne peut le lire. Il est transmis par l'en-tête HTTP x-management-password.

   Fermé par défaut : si le secret n'est pas configuré, toute mutation est refusée (503). */

const MANAGEMENT_PASSWORD_HEADER = 'x-management-password';

export async function verifyManagementPassword(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  if (!env.ADMIN_MGMT_PASSWORD_HASH) {
    logger.error(
      'ADMIN_MGMT_PASSWORD_HASH non configuré : gestion des administrateurs verrouillée.'
    );
    return reply
      .status(503)
      .send({ error: "La gestion des administrateurs n'est pas configurée." });
  }

  const provided = request.headers[MANAGEMENT_PASSWORD_HEADER];
  if (typeof provided !== 'string' || provided.length === 0) {
    return reply.status(403).send({ error: 'Mot de passe de gestion requis.' });
  }

  /* 5 essais en 15 minutes par administrateur, réservés avant bcrypt (limite-essais.store).
     L'appelant est toujours authentifié ici (verifyToken le précède) : son identifiant sert de clé. */
  const adminId = request.user.id;
  const blocage = essaisGestion.reserver(adminId);
  if (blocage.bloque) {
    logger.warn('Mot de passe de gestion refusé : trop de tentatives.', { userId: adminId });
    return reply
      .status(429)
      .header('Retry-After', String(blocage.retryAfterSeconds))
      .send({ error: TROP_D_ESSAIS_GESTION });
  }

  const valid = await bcrypt.compare(provided, env.ADMIN_MGMT_PASSWORD_HASH);
  if (!valid) {
    logger.warn('Mot de passe de gestion invalide.', { userId: adminId });
    return reply.status(403).send({ error: 'Mot de passe de gestion invalide.' });
  }
  essaisGestion.effacer(adminId);
}
