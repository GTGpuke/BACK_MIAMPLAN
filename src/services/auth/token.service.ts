// Signature des jetons de session (JWT HS256) et coût du hachage bcrypt, communs à tous les
// types de compte.
import jwt from 'jsonwebtoken';
import { env } from '../env.service';

// Coût bcrypt commun au hachage des mots de passe.
export const BCRYPT_ROUNDS = 12;

// Signe un jeton de session HS256. « remember » étend sa durée de validité (« Se souvenir de moi »).
export function signSessionToken(payload: Record<string, unknown>, remember?: boolean): string {
  const signOptions: jwt.SignOptions = {
    algorithm: 'HS256',
    expiresIn: (remember
      ? env.JWT_REMEMBER_EXPIRES_IN
      : env.JWT_EXPIRES_IN) as jwt.SignOptions['expiresIn'],
  };
  return jwt.sign(payload, env.JWT_SECRET, signOptions);
}
