import { randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import { env } from '../env.service';
import {
  DUREE_LIEN_HEURES,
  type PasswordResetAccountType,
  signerJetonMotDePasse,
} from './jeton-mot-de-passe.service';
import { BCRYPT_ROUNDS } from './token.service';

/* Le lien qui invite à CHOISIR un mot de passe. MiamPlan n'envoie aucun email : la commande du
   serveur l'écrit dans le terminal (commands/lien-mot-de-passe), et qui la lance le transmet au
   titulaire du compte. Aucun mot de passe n'est jamais choisi pour quelqu'un.
   Le lien ouvre une page dédiée du front (« Bienvenue » ou « Nouveau mot de passe ») ; le jeton
   qu'il porte ne sert qu'une fois (jeton-mot-de-passe.service). */

// L'espace de chaque type de compte : c'est là que le lien doit mener.
export function urlEspace(accountType: PasswordResetAccountType): string {
  const adresses: Record<PasswordResetAccountType, string> = {
    admin: env.FRONT_ADMIN_URL,
  };
  return adresses[accountType];
}

/* Le lien « choisir mon mot de passe » de ce compte, valable 72 heures. Il mène à une page DÉDIÉE
   de l'espace du compte : « /welcome » pour un premier mot de passe, « /reset-password » pour un
   mot de passe oublié. */
export function lienMotDePasse(
  accountType: PasswordResetAccountType,
  email: string,
  empreinteBcrypt: string,
  creation = false
): string {
  const jeton = signerJetonMotDePasse(email, accountType, empreinteBcrypt, `${DUREE_LIEN_HEURES}h`);
  const page = creation ? 'welcome' : 'reset-password';
  return `${urlEspace(accountType)}/${page}?token=${encodeURIComponent(jeton)}`;
}

/* L'empreinte d'un compte créé sans mot de passe : celle d'une chaîne aléatoire jetée aussitôt.
   Personne ne connaît le mot de passe correspondant ; le titulaire choisit le sien par le lien. */
export async function empreinteSansMotDePasse(): Promise<string> {
  return bcrypt.hash(randomBytes(32).toString('hex'), BCRYPT_ROUNDS);
}
