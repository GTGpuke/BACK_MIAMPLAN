import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { TokenType } from '../../middlewares/auth.middleware';
import { env } from '../env.service';

/* Le jeton qui autorise à CHOISIR un mot de passe : il voyage dans le lien que la commande du
   serveur écrit (commands/lien-mot-de-passe), pour le premier mot de passe d'un compte comme pour
   un mot de passe oublié.

   USAGE UNIQUE, SANS STOCKAGE : le jeton porte une empreinte courte du mot de passe enregistré au
   moment où il est émis. Dès que le mot de passe change, l'empreinte ne correspond plus et le
   jeton ne vaut plus rien. Il survit ainsi aux redémarrages du serveur (un lien créé la veille
   d'un déploiement reste bon), et un jeton déjà utilisé, ou devenu inutile parce que le mot de
   passe a changé autrement, est refusé.
   L'empreinte est un SHA-256 de l'empreinte bcrypt : elle ne dit rien du mot de passe. */

// Le type de compte d'un jeton de mot de passe : celui des jetons de session.
export type PasswordResetAccountType = TokenType;

// Durée de vie d'un lien : le temps de le transmettre à son titulaire.
export const DUREE_LIEN_HEURES = 72;

// Empreinte courte du mot de passe enregistré.
export function empreinteMotDePasse(empreinteBcrypt: string): string {
  return createHash('sha256').update(empreinteBcrypt).digest('hex').slice(0, 32);
}

// Signe un jeton pour ce compte, attaché à son mot de passe actuel.
export function signerJetonMotDePasse(
  email: string,
  accountType: PasswordResetAccountType,
  empreinteBcrypt: string,
  expiresIn: jwt.SignOptions['expiresIn']
): string {
  return jwt.sign(
    {
      sub: email,
      type: 'password_reset',
      account_type: accountType,
      mdp: empreinteMotDePasse(empreinteBcrypt),
    },
    env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn }
  );
}

/* Lit un jeton émis pour ce type de compte : son adresse et l'empreinte qu'il porte, ou null s'il
   est faux, expiré ou d'un autre type de compte. */
export function lireJetonMotDePasse(
  jeton: string,
  accountType: PasswordResetAccountType
): { email: string; mdp: string } | null {
  let payload: jwt.JwtPayload;
  try {
    payload = jwt.verify(jeton, env.JWT_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
  } catch {
    return null;
  }
  if (
    payload.type !== 'password_reset' ||
    payload.account_type !== accountType ||
    typeof payload.sub !== 'string' ||
    !payload.sub ||
    typeof payload.mdp !== 'string'
  ) {
    return null;
  }
  return { email: payload.sub, mdp: payload.mdp };
}
