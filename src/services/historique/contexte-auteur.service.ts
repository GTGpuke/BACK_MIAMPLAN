import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  AuteurHistorique,
  ChangementsHistorique,
  EntiteSuivie,
} from '../../models/EntityHistory';

/* QUI a fait l'action, porté jusqu'aux hooks Sequelize.
 *
 * ⚠ SEUL MÉCANISME IMPLICITE DU PROJET, et il est assumé. Les hooks d'un modèle ne voient que la
 * ligne : ils ignorent tout de la requête HTTP qui a provoqué l'écriture. Sans ce contexte, il
 * faudrait passer l'auteur en option de CHAQUE `.update()`, `.create()` et `.destroy()` du
 * projet, dont un seul oublié attribuerait l'action à personne sans que rien ne le signale.
 * `AsyncLocalStorage` est du cœur de Node : il attache une valeur à la chaîne d'exécution
 * asynchrone, et la restitue aussi loin qu'elle descende.
 *
 * DÉFAUT VOLONTAIRE : hors requête authentifiée (import, script d'outillage, tâche périodique),
 * il n'y a pas de contexte, et l'action est attribuée au système. C'est la vérité, pas un repli :
 * personne n'a cliqué.
 */

/* Le type et l'identifiant du compte, rien d'autre : le nom n'est pas recopié dans l'historique,
   il est lu dans le compte au moment de la lecture (auteurs.service). */
export interface AuteurAction {
  type: AuteurHistorique;
  id: string | null;
}

// Une modification retenue jusqu'à la fin du geste, avec son auteur et son opération.
export interface TraceEnAttente {
  entite: EntiteSuivie;
  entiteId: string;
  auteur: AuteurAction;
  operationId: string | null;
  changes: ChangementsHistorique;
}

/* LE GESTE D'UNE REQUÊTE : ses modifications attendent la fin de la requête pour s'écrire en UNE
   ligne par fiche (historique.service). `termine` passe à vrai à la fin : ce qui arrive après
   s'écrit aussitôt. `file` enchaîne les écritures du geste, pour que l'ordre des lignes reste
   celui des actions. */
export interface GesteEnCours {
  enAttente: Map<string, TraceEnAttente>;
  termine: boolean;
  file: Promise<void>;
}

export interface ContexteHistorique {
  auteur: AuteurAction;
  /* Regroupe les écritures d'un même GESTE quand il tient en plusieurs requêtes. Posé par le
     front, seul à savoir ce qui fait un geste. */
  operationId: string | null;
  // Présent pour une requête HTTP seulement : hors requête, chaque écriture part aussitôt.
  geste: GesteEnCours | null;
}

export const AUTEUR_SYSTEME: AuteurAction = { type: 'systeme', id: null };

const stockage = new AsyncLocalStorage<ContexteHistorique>();

/* L'utilisateur tel que l'authentification le pose sur la requête. Volontairement redéclaré ici
   en forme minimale : le contexte n'a besoin que de deux champs, et dépendre du type Fastify
   ferait remonter tout le serveur dans un service qui doit rester appelable depuis un script. */
export interface UtilisateurConnecte {
  id?: string;
  type?: string;
}

// Les types de compte qui peuvent être l'auteur d'une action.
const TYPES_CONNUS: AuteurHistorique[] = ['admin'];

/* Traduit l'utilisateur de la requête en auteur d'action : son type et l'identifiant de son
   compte. Ni nom, ni adresse e-mail : l'historique est conservé des années, et le nom se lit dans
   le compte au moment de la lecture (auteurs.service). */
export function auteurDepuisUtilisateur(
  utilisateur: UtilisateurConnecte | undefined
): AuteurAction {
  if (!utilisateur) return AUTEUR_SYSTEME;
  const type = TYPES_CONNUS.find((connu) => connu === utilisateur.type);
  if (!type) return AUTEUR_SYSTEME;
  return { type, id: utilisateur.id ?? null };
}

/* Exécute `action` en attribuant tout ce qu'elle écrit à cet auteur. Sans geste : un traitement
   lancé ainsi (travail de fond) n'a pas de fin de requête où écrire, chaque trace part donc
   aussitôt. */
export function executerAvecAuteur<T>(auteur: AuteurAction, action: () => T): T {
  return stockage.run({ auteur, operationId: null, geste: null }, action);
}

/* Un identifiant d'opération valable : un UUID, et rien d'autre. La colonne est de ce type, une
   valeur fantaisiste ferait échouer l'insertion et PERDRE la trace, silencieusement. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* Le contexte VIDE d'une requête HTTP, avec son geste. Il est créé avant d'être ouvert
 * (`poursuivreDansContexte`) pour que la requête le retienne avant que quoi que ce soit ne s'y
 * écrive : c'est par elle qu'il est terminé (requete.service).
 *
 * POURQUOI EN DEUX TEMPS. À l'entrée de la requête, personne n'est encore authentifié : le
 * middleware d'authentification ne pose `request.user` que plus tard. On ouvre donc le contexte
 * tout de suite, avec l'auteur « systeme », et l'authentification le renseigne ensuite par
 * `definirAuteurCourant`. Le magasin étant un objet, la mise à jour est vue par tout ce qui
 * s'exécute après, jusqu'à la fin de la requête.
 *
 * L'OPÉRATION VIENT DU CLIENT, et c'est voulu : lui seul sait ce qui fait un geste. Une valeur
 * qui n'est pas un UUID est ignorée plutôt que refusée : un en-tête mal formé ne doit pas faire
 * échouer une écriture métier. */
export function nouveauContexteRequete(operationRecue: unknown): ContexteHistorique {
  const operationId =
    typeof operationRecue === 'string' && UUID.test(operationRecue) ? operationRecue : null;
  return {
    auteur: AUTEUR_SYSTEME,
    operationId,
    geste: { enAttente: new Map(), termine: false, file: Promise.resolve() },
  };
}

// Poursuit la chaîne de la requête DANS son contexte, d'où l'appel de `poursuivre` à l'intérieur.
export function poursuivreDansContexte(contexte: ContexteHistorique, poursuivre: () => void): void {
  stockage.run(contexte, poursuivre);
}

/* Renseigne l'auteur du contexte en cours. Sans contexte ouvert, ne fait rien : c'est le cas des
   appels hors requête, qui restent attribués au système. */
export function definirAuteurCourant(auteur: AuteurAction): void {
  const courant = stockage.getStore();
  if (courant) courant.auteur = auteur;
}

export function auteurCourant(): AuteurAction {
  return stockage.getStore()?.auteur ?? AUTEUR_SYSTEME;
}

export function operationCourante(): string | null {
  return stockage.getStore()?.operationId ?? null;
}

export function gesteCourant(): GesteEnCours | null {
  return stockage.getStore()?.geste ?? null;
}
