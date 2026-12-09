import bcrypt from 'bcrypt';

/* Comparaison d'un mot de passe qui prend LE MÊME TEMPS, qu'il existe ou non une empreinte à
   comparer.
   Sans compte, la connexion répondrait après une simple lecture en base (1 ms) ; avec un compte,
   après bcrypt (≈ 290 ms). Le temps de réponse dirait donc si une adresse a un compte, ce que le
   message générique prend soin de taire.
   Faute d'empreinte, le secret est comparé à une empreinte FACTICE du même coût, et le résultat
   est toujours un refus. */

/* Empreinte d'une chaîne aléatoire jetée aussitôt, au coût BCRYPT_ROUNDS (token.service) : un
   test exige que les deux restent égaux, sans quoi les deux refus ne prendraient plus le même
   temps. Écrite ici plutôt que calculée au démarrage, qui coûterait un hachage à chaque
   lancement. */
export const EMPREINTE_FACTICE = '$2b$12$hewLs5eDFOUTOa27Txud6uES0L966WFg5ORoqUrp0PSJVb0fshjFS';

/* Compare le secret à son empreinte, ou à l'empreinte factice quand il n'y en a pas (undefined :
   aucun compte). Dans ce dernier cas, la réponse est toujours false. */
export async function comparerEmpreinte(
  secret: string,
  empreinte: string | undefined
): Promise<boolean> {
  if (empreinte === undefined) {
    await bcrypt.compare(secret, EMPREINTE_FACTICE);
    return false;
  }
  return bcrypt.compare(secret, empreinte);
}
