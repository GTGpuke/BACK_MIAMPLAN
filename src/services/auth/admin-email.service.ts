import { Op, type WhereOptions } from 'sequelize';
import { Admin } from '../../models/index';
import { memeAdresse } from './identifiant-email.service';

/* Unicité de l'email d'un administrateur, comparée COMME À LA CONNEXION (identifiant-email) :
 * casse et espaces de bord ignorées.
 *
 * La base porte une contrainte d'unicité sur `admin.email`, mais elle distingue les majuscules :
 * « Jean@x.fr » passerait à côté de « jean@x.fr ». La connexion, elle, ne les distingue pas :
 * deux comptes ainsi créés ne sauraient plus lequel ouvrir. Le doublon est donc refusé AVANT
 * d'écrire. La contrainte de la base reste le dernier filet, pour deux écritures simultanées.
 * L'adresse enregistrée n'est pas réécrite.
 */

export const ADMIN_EMAIL_PRIS = 'Un administrateur avec cet email existe déjà.';

// Vrai si un AUTRE administrateur (hors `excludeId`) utilise déjà cette adresse.
export async function adminEmailTaken(email: string, excludeId?: string): Promise<boolean> {
  const conditions: WhereOptions[] = [memeAdresse('email', email)];
  if (excludeId) conditions.push({ id: { [Op.ne]: excludeId } });
  return (await Admin.count({ where: { [Op.and]: conditions } })) > 0;
}
