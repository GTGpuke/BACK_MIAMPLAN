import bcrypt from 'bcrypt';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Op } from 'sequelize';
import { Admin } from '../../models/index';
import { ERREUR_INTERNE } from '../../routes/schemas';
import { memeAdresse } from '../../services/auth/identifiant-email.service';
import {
  empreinteMotDePasse,
  lireJetonMotDePasse,
  type PasswordResetAccountType,
} from '../../services/auth/jeton-mot-de-passe.service';
import {
  cleCompte,
  essaisConnexion,
  essaisMotDePasseActuel,
} from '../../services/auth/limite-essais.store';
import {
  MOT_DE_PASSE_FAIBLE,
  motDePasseRobuste,
} from '../../services/auth/politique-mot-de-passe.service';
import { BCRYPT_ROUNDS } from '../../services/auth/token.service';
import logger from '../../services/logger.service';

/* Choisir son mot de passe par un lien, commun à tous les types de compte. MiamPlan n'envoie
   aucun email : le lien est écrit par la commande du serveur (commands/lien-mot-de-passe), pour
   un premier mot de passe comme pour un mot de passe oublié.
   1. Vérification : la page ouverte par le lien demande s'il est encore bon.
   2. Réinitialisation : le nouveau mot de passe est validé puis haché.
   Le jeton du lien (type « password_reset ») est rejeté par tous les middlewares de session.
   Chaque type de compte a sa table et ses colonnes : la recherche est déléguée à un adaptateur
   par type. */

const INVALID_TOKEN_MESSAGE = 'Session de réinitialisation invalide ou expirée.';

// Adaptateur d'un type de compte : où lire le mot de passe et comment l'écrire.
interface AccountAdapter {
  /* Retourne le nombre de comptes mis à jour : 0 si le compte a disparu, ou si son mot de passe
     n'est plus `empreinteActuelle` (le lien a déjà servi, par un envoi simultané). */
  updatePassword(email: string, passwordHash: string, empreinteActuelle: string): Promise<number>;
  // Empreinte bcrypt du mot de passe enregistré, à laquelle le jeton est attaché (undefined : aucun compte).
  getPasswordHash(email: string): Promise<string | undefined>;
}

/* La recherche d'un compte par son adresse, insensible à la casse et aux espaces de bord, ici
   comme à la connexion : les deux portes doivent reconnaître exactement les mêmes saisies. Sans
   quoi un lien peut être créé pour une adresse avec laquelle on ne peut pas se connecter. */
const ouCompte = (email: string) => ({ [Op.and]: [memeAdresse('email', email)] });

/* ⚠ Un type de compte dont la table est SUIVIE par l'historique doit passer
   `individualHooks: true` à son `update` : sans lui, cet UPDATE de masse ne déclenche aucun hook
   d'instance, et la réinitialisation ne laisse aucune trace dans la fiche. */
const adapters: Record<PasswordResetAccountType, AccountAdapter> = {
  admin: {
    updatePassword: async (email, hash, empreinteActuelle) => {
      const [count] = await Admin.update(
        { password_hash: hash },
        { where: { [Op.and]: [memeAdresse('email', email), { password_hash: empreinteActuelle }] } }
      );
      return count;
    },
    getPasswordHash: async (email) =>
      (
        (await Admin.findOne({
          where: ouCompte(email),
          attributes: ['password_hash'],
          raw: true,
        })) as { password_hash: string } | null
      )?.password_hash,
  },
};

/* Le compte d'un jeton encore valable : bien signé, pour ce type de compte, et émis pour le mot de
   passe ENREGISTRÉ (jeton-mot-de-passe.service). Son adresse, et l'empreinte de ce mot de passe,
   qui conditionne l'écriture du nouveau. null sinon, y compris pour un jeton déjà utilisé. */
async function compteDuJeton(
  accountType: PasswordResetAccountType,
  jeton: string
): Promise<{ email: string; empreinte: string } | null> {
  const lu = lireJetonMotDePasse(jeton, accountType);
  if (!lu) return null;
  const empreinte = await adapters[accountType].getPasswordHash(lu.email);
  if (!empreinte || empreinteMotDePasse(empreinte) !== lu.mdp) return null;
  return { email: lu.email, empreinte };
}

// Réinitialisation : valide le jeton du lien et la robustesse du nouveau mot de passe.
async function resetPassword(
  accountType: PasswordResetAccountType,
  request: FastifyRequest<{ Body: { reset_token: string; new_password: string } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const { reset_token, new_password } = request.body;

    /* Un jeton déjà utilisé est refusé : le mot de passe a changé depuis son émission.
       400 (et non 401) : un 401 déclencherait la fermeture de session globale du front. */
    const compte = await compteDuJeton(accountType, reset_token);
    if (!compte) return reply.status(400).send({ error: INVALID_TOKEN_MESSAGE });
    const { email } = compte;

    if (!motDePasseRobuste(new_password)) {
      return reply.status(400).send({ error: MOT_DE_PASSE_FAIBLE });
    }

    const hash = await bcrypt.hash(new_password, BCRYPT_ROUNDS);
    /* Écrit SEULEMENT sur le mot de passe pour lequel le jeton a été émis : deux envois simultanés
       du même lien passent tous deux le contrôle ci-dessus, mais seul le premier écrit ; le second
       ne trouve plus ce mot de passe, et le lien ne vaut plus pour lui. 0 aussi si le compte a
       disparu entre-temps. */
    const updated = await adapters[accountType].updatePassword(email, hash, compte.empreinte);
    if (updated === 0) {
      return reply.status(400).send({ error: INVALID_TOKEN_MESSAGE });
    }

    /* Le compte vient de prouver qu'il tient le lien créé pour lui : ses échecs de connexion
       récents sont effacés, pour qu'il puisse se connecter aussitôt avec son nouveau mot de
       passe. Et ceux du mot de passe actuel : « Mot de passe oublié » est l'issue d'un profil
       bloqué. */
    const cle = cleCompte(accountType, email);
    essaisConnexion.effacer(cle);
    essaisMotDePasseActuel.effacer(cle);
    logger.info('Mot de passe réinitialisé.', { accountType, email });
    reply.send({ message: 'Mot de passe modifié.' });
  } catch (e) {
    logger.error('Erreur lors de la réinitialisation du mot de passe.', {
      accountType,
      error: e,
    });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

/* Un lien « choisir mon mot de passe » est-il encore bon ? La page l'interroge à l'ouverture, pour
   dire tout de suite qu'un lien est expiré ou déjà utilisé, au lieu de le découvrir après la
   saisie du nouveau mot de passe. */
async function checkResetToken(
  accountType: PasswordResetAccountType,
  request: FastifyRequest<{ Body: { reset_token: string } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const compte = await compteDuJeton(accountType, request.body.reset_token);
    if (!compte) return reply.status(400).send({ error: INVALID_TOKEN_MESSAGE });
    // L'adresse du compte, que seul le détenteur du lien voit : la page la montre.
    reply.send({ valid: true, email: compte.email });
  } catch (e) {
    logger.error('Erreur lors de la vérification du lien de réinitialisation.', {
      accountType,
      error: e,
    });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

function buildHandlers(accountType: PasswordResetAccountType) {
  return {
    reset: (
      request: FastifyRequest<{ Body: { reset_token: string; new_password: string } }>,
      reply: FastifyReply
    ): Promise<void> => resetPassword(accountType, request, reply),
    check: (
      request: FastifyRequest<{ Body: { reset_token: string } }>,
      reply: FastifyReply
    ): Promise<void> => checkResetToken(accountType, request, reply),
  };
}

export const adminPasswordReset = buildHandlers('admin');
