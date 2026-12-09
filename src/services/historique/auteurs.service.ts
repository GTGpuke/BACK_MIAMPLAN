import { Op } from 'sequelize';
import type { AuteurHistorique } from '../../models/EntityHistory';
/* Par models/index, comme le service d'écriture : c'est le point d'entrée que les bancs de test
   doublent. */
import { Admin } from '../../models/index';
import { motifContenant } from '../db/recherche.service';
import { UUID } from './contexte-auteur.service';

/* LE NOM D'UN AUTEUR, LU AU MOMENT DE LA LECTURE.
 *
 * L'historique ne recopie pas le nom de l'auteur : il ne garde que son type et son identifiant.
 * La table ne se modifie jamais, et un nom recopié dedans ne pourrait plus être ni rectifié ni
 * effacé (RGPD). Le nom vient donc du compte, à chaque lecture : renommer un compte renomme
 * l'auteur partout, et un compte supprimé s'affiche « Compte supprimé ».
 */

export const COMPTE_SUPPRIME = 'Compte supprimé';

// L'auteur d'une ligne d'historique, tel que la table le garde.
export interface AuteurEnregistre {
  author_type: AuteurHistorique;
  author_id: string | null;
}

const cle = (type: AuteurHistorique, id: string): string => `${type}:${id}`;

// Les noms des auteurs d'un lot de lignes, en une requête au plus par type de compte.
export async function nomsDesAuteurs(auteurs: AuteurEnregistre[]): Promise<Map<string, string>> {
  const noms = new Map<string, string>();
  const admins = new Set<string>();
  /* Les identifiants des administrateurs sont des UUID : une autre valeur (trace d'un ancien
     outil, essai) ferait échouer toute la requête en base au lieu d'afficher « Compte supprimé ». */
  for (const auteur of auteurs) {
    if (auteur.author_type === 'admin' && auteur.author_id && UUID.test(auteur.author_id)) {
      admins.add(auteur.author_id);
    }
  }
  if (admins.size === 0) return noms;

  const comptes = (await Admin.findAll({
    where: { id: [...admins] },
    attributes: ['id', 'name'],
    raw: true,
  })) as unknown as Array<{ id: string; name: string }>;
  for (const compte of comptes) noms.set(cle('admin', compte.id), compte.name);
  return noms;
}

/* Le nom d'un auteur, une fois les noms lus : aucun pour le système (l'écran dit
   « Automatique »), « Compte supprimé » pour un compte qui n'existe plus. */
export function nomDeLAuteur(noms: Map<string, string>, auteur: AuteurEnregistre): string | null {
  if (auteur.author_type === 'systeme' || !auteur.author_id) return null;
  return noms.get(cle(auteur.author_type, auteur.author_id)) ?? COMPTE_SUPPRIME;
}

/* Les auteurs dont le nom contient un terme : la recherche de l'historique trouve ainsi ce
   qu'une personne a fait, sans que son nom soit recopié sur chaque ligne. Le terme passe par
   Sequelize, jamais par une chaîne SQL construite à la main. */
export async function auteursCorrespondants(
  terme: string
): Promise<Array<{ author_type: AuteurHistorique; ids: string[] }>> {
  const admins = (await Admin.findAll({
    where: { name: { [Op.iLike]: motifContenant(terme) } },
    attributes: ['id'],
    raw: true,
  })) as unknown as Array<{ id: string }>;
  if (admins.length === 0) return [];
  return [{ author_type: 'admin', ids: admins.map((compte) => String(compte.id)) }];
}
