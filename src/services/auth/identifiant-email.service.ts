import { Sequelize, type WhereOptions } from 'sequelize';

/* Comparaison d'un IDENTIFIANT DE CONNEXION avec l'adresse enregistrée.
 *
 * Une adresse comparée TELLE QUELLE laisse des comptes dehors sans rien expliquer : une espace
 * avant ou après, invisible dans un champ de saisie et posée par un clavier mobile, un
 * gestionnaire de mots de passe ou un copier-coller, et la recherche ne trouve rien.
 *
 * Deux règles, donc, et elles valent pour LES DEUX CÔTÉS de la comparaison :
 *
 *   • les espaces de bord sont retirées. Aucune adresse n'en porte légitimement. Les espaces
 *     INTÉRIEURES, elles, sont conservées : « jean dupont@exemple.fr » est une vraie faute de
 *     frappe, elle doit échouer, et elle échoue en laissant une trace ;
 *   • la casse est ignorée. Une majuscule en tête, posée par un téléphone, désignerait un compte
 *     introuvable. Le côté BASE est mis en minuscules aussi, et pas seulement la saisie : un
 *     compte enregistré avec une majuscule reste joignable.
 *
 * ⚠ Ce module ne sert QU'À RETROUVER un compte. Il ne réécrit jamais l'adresse enregistrée, et
 * les schémas des routes qui ENREGISTRENT une adresse gardent leur « format: email » : c'est là
 * que valider protège la donnée, alors qu'à la connexion cela ne produit que des refus muets.
 */

// La saisie, ramenée à ce qui sert à la comparaison.
export function normaliserIdentifiant(email: string): string {
  return email.trim().toLowerCase();
}

/* Condition « cette colonne désigne cette adresse », insensible à la casse des DEUX côtés.
   À combiner avec le reste des conditions par Op.and : une condition Sequelize brute ne se
   mélange pas aux clés d'un objet where ordinaire. */
export function memeAdresse(colonne: string, email: string): WhereOptions {
  return Sequelize.where(
    Sequelize.fn('lower', Sequelize.col(colonne)),
    normaliserIdentifiant(email)
  );
}
