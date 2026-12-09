import type { Model, ModelStatic, Transaction } from 'sequelize';
import type { EntiteSuivie } from '../../models/EntityHistory';
import { Recipe } from '../../models/index';
import { diffDeLInstance, enregistrer, instantaneDeLInstance } from './historique.service';

/* BRANCHEMENT des hooks d'historique sur les entités suivies.
 *
 * Aucun contrôleur n'appelle l'historique : un `.update()` déjà écrit déclenche la trace tout
 * seul. C'est l'intérêt du procédé, et sa limite, qu'il faut connaître.
 *
 * ⚠ LES HOOKS D'INSTANCE NE VOIENT PAS LES ÉCRITURES DE MASSE. `Modele.update(valeurs, { where })`
 * et `Modele.destroy({ where })` émettent une seule requête et ne chargent aucune instance :
 * Sequelize ne déclenche alors que les hooks « bulk », qui ignorent quelles lignes ont bougé et
 * ce qu'elles valaient. Toute écriture de masse sur une table suivie doit donc faire un choix,
 * sciemment : passer `{ individualHooks: true }`, qui charge les lignes et retrouve le
 * comportement normal au prix d'un SELECT, ou charger l'instance et écrire sur elle.
 *
 * ⚠ L'IDENTIFIANT RETENU EST LA CLÉ PRIMAIRE, même quand les écrans parlent d'un autre code
 * (une référence, un numéro de client). La clé primaire ne change jamais, un code métier si :
 * une trace rattachée à un code réattribué changerait de propriétaire. La traduction se fait à
 * la lecture, là où l'on connaît les deux.
 */

// Les entités suivies et leur modèle. Voir EntiteSuivie pour en ajouter une.
/* Les ingrédients et les étapes d'une recette n'y sont pas : ils se remplacent en masse, et leur
   trace s'écrit sur la recette (services/recettes/trace-recette.service.ts). */
const SUIVIS: ReadonlyArray<readonly [EntiteSuivie, ModelStatic<Model>]> = [['recipe', Recipe]];

/* DANS UNE TRANSACTION, LA TRACE ATTEND LA VALIDATION. Une écriture faite dans une transaction
   peut encore être annulée : écrire sa trace aussitôt laisserait dans l'historique un changement
   qui n'a jamais eu lieu. Elle part donc après la validation, et jamais si tout est annulé. Hors
   transaction, la trace part aussitôt. Son contenu, lui, est calculé tout de suite, tant que
   l'instance garde ses valeurs d'avant. */
function apresValidation(
  options: { transaction?: Transaction | null } | undefined,
  tracer: () => void
): void {
  if (options?.transaction) options.transaction.afterCommit(tracer);
  else tracer();
}

function identifiant(instance: Model & Record<string, unknown>): string {
  return String(instance.get('id'));
}

/* Idempotent : chaque hook NOMMÉ remplace celui du même nom. ⚠ Sequelize, lui, empile chaque
   addHook, même sous un nom déjà pris : d'où le retrait préalable. Sans lui, une seconde
   application construite dans le même processus écrirait chaque trace deux fois. */
export function brancherHistorique(): void {
  for (const [entite, modele] of SUIVIS) {
    const creation = `historique:${entite}:creation`;
    const modification = `historique:${entite}:modification`;
    const suppression = `historique:${entite}:suppression`;
    modele.removeHook('afterCreate', creation);
    modele.removeHook('afterUpdate', modification);
    modele.removeHook('afterDestroy', suppression);

    modele.addHook('afterCreate', creation, (instance, options) => {
      const ligne = instance as Model & Record<string, unknown>;
      const instantane = instantaneDeLInstance(entite, ligne);
      apresValidation(options, () => {
        void enregistrer(entite, identifiant(ligne), 'created', instantane);
      });
    });

    modele.addHook('afterUpdate', modification, (instance, options) => {
      const ligne = instance as Model & Record<string, unknown>;
      const changements = diffDeLInstance(entite, ligne);
      // Une modification qui ne touche qu'un champ muet n'est pas un événement.
      if (!changements) return;
      apresValidation(options, () => {
        void enregistrer(entite, identifiant(ligne), 'updated', changements);
      });
    });

    modele.addHook('afterDestroy', suppression, (instance, options) => {
      const ligne = instance as Model & Record<string, unknown>;
      // Instantané COMPLET : la ligne va disparaître, et c'est la seule chose qui en restera.
      const instantane = instantaneDeLInstance(entite, ligne);
      apresValidation(options, () => {
        void enregistrer(entite, identifiant(ligne), 'deleted', instantane);
      });
    });
  }
}
