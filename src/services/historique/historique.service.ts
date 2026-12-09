import type { Model } from 'sequelize';
import type {
  ActionHistorique,
  ChangementsHistorique,
  EntiteSuivie,
} from '../../models/EntityHistory';
/* Par models/index et non par le fichier du modèle : c'est le point d'entrée unique du projet, et
   le seul que les bancs de test doublent. L'importer directement ferait s'initialiser le vrai
   modèle sur une connexion absente. */
import { EntityHistory } from '../../models/index';
import logger from '../logger.service';
import {
  auteurCourant,
  type ContexteHistorique,
  type GesteEnCours,
  gesteCourant,
  operationCourante,
  type TraceEnAttente,
} from './contexte-auteur.service';

/* ÉCRITURE de l'historique : calcul du diff, filtrage des champs, insertion.
 *
 * ⚠ CE SERVICE NE FAIT JAMAIS ÉCHOUER L'ACTION QU'IL OBSERVE. Il est appelé depuis les hooks
 * `afterCreate` / `afterUpdate` / `afterDestroy`, c'est-à-dire APRÈS que l'écriture métier a eu
 * lieu. Si l'insertion de la trace échouait et qu'on laissait remonter l'erreur, l'utilisateur
 * verrait « échec » sur une modification pourtant enregistrée, et corrigerait un problème qui
 * n'existe pas. La panne est donc journalisée en erreur, bruyamment, et l'action se poursuit.
 * Une trace manquante est un défaut, une donnée métier refusée à tort est une régression.
 */

/* DEUX façons d'écarter une colonne, et la distinction compte.

   SECRETS : le champ est nommé dans la trace, ses valeurs ne le sont pas. On écrit
   { "password_hash": { avant: null, apres: null } }, ce qui se lit « ce champ a changé, son
   contenu est retenu ». C'est ce qui permet de voir « mot de passe réinitialisé le 12 mars » dans
   une fiche, sans jamais faire voyager un hachage.

   MUETS : le champ est écarté complètement, comme s'il n'avait pas bougé. Réservé à ce dont la
   modification n'apprend rien et noierait le reste : un document JSON réécrit à chaque
   traitement, un long texte recopié deux fois par ligne, un identifiant technique illisible six
   mois plus tard. */
const CHAMPS_SECRETS: Record<EntiteSuivie, readonly string[]> = {
  recipe: [],
};

/* Les dates d'une recette : la ligne d'historique a déjà la sienne, les répéter n'apprend rien. */
const CHAMPS_MUETS: Record<EntiteSuivie, readonly string[]> = {
  recipe: ['created_at', 'updated_at'],
};

/* Les listes sont des listes de REFUS explicite plutôt que d'autorisation : une colonne ajoutée
   demain sera suivie par défaut, ce qui est le bon défaut pour un journal. À relire à chaque
   nouvelle colonne sensible. */
function estMuet(entite: EntiteSuivie, champ: string): boolean {
  return CHAMPS_MUETS[entite].includes(champ);
}

function estSecret(entite: EntiteSuivie, champ: string): boolean {
  return CHAMPS_SECRETS[entite].includes(champ);
}

/* Une valeur telle qu'elle sera rangée en JSONB. Les dates deviennent des chaînes ISO : sans
   cela, deux lectures de la même trace ne rendraient pas le même texte selon le fuseau. */
function valeurLisible(valeur: unknown): unknown {
  if (valeur instanceof Date) return valeur.toISOString();
  return valeur === undefined ? null : valeur;
}

/* Une colonne DECIMAL se lit en chaîne (« 12.50 ») et se réécrit en nombre (12.5) : Sequelize y
   voit un changement, alors que la valeur est la même. Un écran qui renvoie toute la fiche à
   chaque enregistrement écrirait donc une fausse ligne « 12.50 → 12.5 » à chaque fois. Seule la
   rencontre d'un nombre et d'une chaîne numérique est rapprochée : deux textes différents
   restent un changement. */
function memeNombre(avant: unknown, apres: unknown): boolean {
  const [nombre, texte] = typeof avant === 'number' ? [avant, apres] : [apres, avant];
  if (typeof nombre !== 'number' || typeof texte !== 'string' || texte.trim() === '') return false;
  return Number(texte) === nombre;
}

/* Le diff d'une modification, tiré de l'instance : Sequelize connaît les champs touchés et leur
   valeur précédente. Rend null quand il ne reste rien après filtrage, auquel cas aucune trace
   n'est écrite : une mise à jour qui ne touche qu'un champ muet n'est pas un événement. */
export function diffDeLInstance(
  entite: EntiteSuivie,
  instance: Model & Record<string, unknown>
): ChangementsHistorique | null {
  const touches = instance.changed();
  if (touches === false || touches.length === 0) return null;

  const changements: ChangementsHistorique = {};
  for (const champ of touches) {
    if (estMuet(entite, champ)) continue;
    if (estSecret(entite, champ)) {
      changements[champ] = { avant: null, apres: null };
      continue;
    }
    const avant = valeurLisible(instance.previous(champ));
    const apres = valeurLisible(instance.get(champ));
    if (memeNombre(avant, apres)) continue;
    changements[champ] = { avant, apres };
  }
  return Object.keys(changements).length > 0 ? changements : null;
}

/* L'instantané d'une création ou d'une suppression : la fiche entière, champs muets retirés.
   Pour une suppression c'est la seule chose qui restera de la ligne, d'où l'instantané complet
   plutôt qu'une trace nue. */
export function instantaneDeLInstance(
  entite: EntiteSuivie,
  instance: Model & Record<string, unknown>
): ChangementsHistorique {
  const valeurs = instance.get({ plain: true }) as Record<string, unknown>;
  const instantane: ChangementsHistorique = {};
  for (const [champ, valeur] of Object.entries(valeurs)) {
    if (estMuet(entite, champ)) continue;
    // Un secret est NOMMÉ dans l'instantané, jamais montré : la fiche dit qu'il existait.
    instantane[champ] = {
      avant: null,
      apres: estSecret(entite, champ) ? null : valeurLisible(valeur),
    };
  }
  return instantane;
}

/* UN GESTE, UNE LIGNE PAR FICHE.
 *
 * Un enregistrement modifie souvent une fiche en plusieurs écritures (une ligne de détail après
 * l'autre). Si chacune écrivait sa ligne d'historique, la table grossirait d'autant et l'écran
 * devrait les recoller. Dans une requête, les MODIFICATIONS d'une même fiche sont donc retenues,
 * puis écrites en une seule ligne à la fin de la requête, tous leurs champs réunis.
 *
 * RIEN NE SE PERD, et c'est la règle qui décide de tout le reste :
 *   • un champ déjà retenu qui bouge une seconde fois ne remplace pas le premier : la ligne
 *     retenue part telle quelle, et une nouvelle commence ;
 *   • deux auteurs (avant et après l'authentification) ou deux opérations ne se mélangent pas ;
 *   • une création ou une suppression s'écrivent à part, APRÈS ce que la fiche avait en attente :
 *     l'ordre des lignes reste celui des actions ;
 *   • ce qui arrive une fois la requête terminée (une transaction validée tard, une écriture
 *     lancée en fond) s'écrit aussitôt.
 * Hors requête (travail de fond, script), chaque écriture part aussitôt. */

// La clé d'une ligne en attente : une fiche, un auteur, une opération.
function cleEnAttente(trace: Omit<TraceEnAttente, 'changes'>): string {
  const { entite, entiteId, auteur, operationId } = trace;
  return [entite, entiteId, auteur.type, auteur.id ?? '', operationId ?? ''].join('|');
}

/* L'insertion. Toute panne est avalée APRÈS avoir été journalisée : elle ne rejette jamais, ce
   qui laisse la file d'un geste continuer après une ligne refusée. */
async function inserer(
  trace: Omit<TraceEnAttente, 'changes'>,
  action: ActionHistorique,
  changements: ChangementsHistorique | null
): Promise<void> {
  try {
    await EntityHistory.create({
      entity_type: trace.entite,
      entity_id: trace.entiteId,
      action,
      changes: changements,
      author_type: trace.auteur.type,
      author_id: trace.auteur.id,
      operation_id: trace.operationId,
    });
  } catch (e) {
    /* Jamais l'objet d'erreur entier : il porterait la requête SQL et ses paramètres, donc les
       valeurs suivies, dont certaines sont personnelles. */
    logger.error("Historique non enregistré : l'action métier, elle, a bien eu lieu.", {
      entite: trace.entite,
      entiteId: trace.entiteId,
      action,
      erreur: e instanceof Error ? e.message : String(e),
    });
  }
}

// Met une écriture dans la file du geste : elle part après toutes celles d'avant.
function enFile(geste: GesteEnCours, ecrire: () => Promise<void>): Promise<void> {
  geste.file = geste.file.then(ecrire);
  return geste.file;
}

// Écrit, dans leur ordre d'arrivée, les lignes en attente que le filtre désigne.
function liberer(geste: GesteEnCours, filtre: (trace: TraceEnAttente) => boolean): void {
  for (const [cle, trace] of geste.enAttente) {
    if (!filtre(trace)) continue;
    geste.enAttente.delete(cle);
    void enFile(geste, () => inserer(trace, 'updated', trace.changes));
  }
}

// Retient une modification dans le geste, ou écrit d'abord ce qu'elle remplacerait.
function retenir(geste: GesteEnCours, trace: TraceEnAttente): void {
  const cle = cleEnAttente(trace);
  const enCours = geste.enAttente.get(cle);
  // Ses propres champs seulement : une clé nommée comme une propriété d'objet reste une clé.
  if (
    enCours &&
    !Object.keys(trace.changes).some((champ) => Object.hasOwn(enCours.changes, champ))
  ) {
    enCours.changes = { ...enCours.changes, ...trace.changes };
    return;
  }
  if (enCours) {
    geste.enAttente.delete(cle);
    void enFile(geste, () => inserer(enCours, 'updated', enCours.changes));
  }
  geste.enAttente.set(cle, trace);
}

/* L'écriture d'une trace. Sans attente côté appelant : les hooks ne doivent pas rallonger la
   requête métier. */
export async function enregistrer(
  entite: EntiteSuivie,
  entiteId: string | number,
  action: ActionHistorique,
  changements: ChangementsHistorique | null
): Promise<void> {
  const trace = {
    entite,
    entiteId: String(entiteId),
    auteur: auteurCourant(),
    operationId: operationCourante(),
  };
  const geste = gesteCourant();
  if (!geste) return inserer(trace, action, changements);
  // Requête terminée : plus rien n'attend, mais l'écriture passe derrière celles du geste.
  if (geste.termine) return enFile(geste, () => inserer(trace, action, changements));

  if (action === 'updated' && changements) {
    // Une copie : l'appelant garde son objet, la ligne retenue garde le sien.
    retenir(geste, { ...trace, changes: { ...changements } });
    return;
  }
  liberer(
    geste,
    (enAttente) => enAttente.entite === entite && enAttente.entiteId === trace.entiteId
  );
  return enFile(geste, () => inserer(trace, action, changements));
}

/* Fin de la requête : tout ce qui attend s'écrit, et ce qui arrivera ensuite partira aussitôt.
   Sans effet la seconde fois, la requête pouvant se terminer par plus d'un chemin. */
export function terminerGeste(contexte: ContexteHistorique): Promise<void> {
  const geste = contexte.geste;
  if (!geste) return Promise.resolve();
  geste.termine = true;
  liberer(geste, () => true);
  return geste.file;
}
