import bcrypt from 'bcrypt';
import type { FastifyReply } from 'fastify';
import type { TokenType } from '../../middlewares/auth.middleware';
import logger from '../logger.service';
import { normaliserIdentifiant } from './identifiant-email.service';
import {
  cleCompte,
  essaisMotDePasseActuel,
  TROP_D_ESSAIS_MOT_DE_PASSE_ACTUEL,
} from './limite-essais.store';

/* Changer l'adresse de CONNEXION depuis son profil exige le mot de passe actuel.
   Sans cela, une session laissée ouverte (poste partagé, « Se souvenir de moi » de 30 jours)
   suffirait pour remplacer l'adresse, et le titulaire ne l'apprendrait qu'en ne pouvant plus se
   connecter. MiamPlan n'envoie aucun email : l'ancienne adresse n'est pas prévenue. */

const MOT_DE_PASSE_ACTUEL_REQUIS =
  "Saisis ton mot de passe actuel pour changer d'adresse de connexion.";
const MOT_DE_PASSE_ACTUEL_INCORRECT = 'Le mot de passe actuel est incorrect.';

// Le refus d'un mot de passe actuel : 400 (absent ou faux) ou 429 (trop d'essais, avec Retry-After).
export interface RefusMotDePasseActuel {
  statut: 400 | 429;
  error: string;
  retryAfterSeconds?: number;
}

// Vrai si `nouvelle` change vraiment l'adresse : casse et espaces de bord n'en sont pas un changement.
export function changeAdresse(nouvelle: string | undefined, actuelle: string): boolean {
  return (
    nouvelle !== undefined && normaliserIdentifiant(nouvelle) !== normaliserIdentifiant(actuelle)
  );
}

/* Le refus à renvoyer, ou null quand le mot de passe actuel est le bon : pour changer d'adresse
   de connexion comme de mot de passe. Les essais sont limités par compte (limite-essais.store) :
   l'essai est compté avant la comparaison, effacé si elle réussit ; un champ vide n'est pas un
   essai. */
export async function refusMotDePasseActuel(
  typeDeCompte: TokenType,
  adresse: string,
  saisi: string | undefined,
  empreinte: string
): Promise<RefusMotDePasseActuel | null> {
  if (!saisi) return { statut: 400, error: MOT_DE_PASSE_ACTUEL_REQUIS };
  const cle = cleCompte(typeDeCompte, adresse);
  const essai = essaisMotDePasseActuel.reserver(cle);
  /* Un refus se journalise, comme à la connexion et pour le mot de passe de gestion : des essais
     répétés depuis une session ouverte doivent se voir. Jamais la valeur saisie. */
  if (essai.bloque) {
    logger.warn('Mot de passe actuel refusé : trop de tentatives.', {
      typeDeCompte,
      email: adresse,
    });
    return {
      statut: 429,
      error: TROP_D_ESSAIS_MOT_DE_PASSE_ACTUEL,
      retryAfterSeconds: essai.retryAfterSeconds,
    };
  }
  if (await bcrypt.compare(saisi, empreinte)) {
    essaisMotDePasseActuel.effacer(cle);
    return null;
  }
  logger.warn('Mot de passe actuel incorrect.', { typeDeCompte, email: adresse });
  return { statut: 400, error: MOT_DE_PASSE_ACTUEL_INCORRECT };
}

// Envoie le refus, avec l'en-tête Retry-After pour un 429, comme les autres limites.
export function envoyerRefusMotDePasseActuel(reply: FastifyReply, refus: RefusMotDePasseActuel) {
  if (refus.retryAfterSeconds) reply.header('Retry-After', String(refus.retryAfterSeconds));
  return reply.status(refus.statut).send({ error: refus.error });
}
