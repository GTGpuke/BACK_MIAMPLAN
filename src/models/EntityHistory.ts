import { DataTypes, literal, Model, type Optional } from 'sequelize';
import sequelize from '../services/db/database.service';

/* HISTORIQUE DES FICHES : une ligne par action subie par une fiche suivie.

   ⚠ TABLE EN AJOUT SEUL. Rien, nulle part, ne doit émettre d'UPDATE ni de DELETE dessus, hormis
   une purge de rétention assumée : une trace modifiable ne vaut rien. Le service d'écriture
   n'expose d'ailleurs aucun moyen de le faire.

   ⚠ AUCUNE CLÉ ÉTRANGÈRE, volontairement : l'historique doit SURVIVRE à ce qu'il décrit. Une
   fiche supprimée est précisément le cas où la trace compte le plus. Aucune association n'est
   donc déclarée dans models/index.ts, et c'est un choix, pas un oubli. */

/* Les entités suivies. Pour en suivre une nouvelle : l'ajouter ici, dans la liste SUIVIS de
   hooks.service, dans les listes de champs de historique.service, dans ENTITES
   (historique.controller) et dans la contrainte CHECK de la table (script SQL). Une valeur hors
   liste rendrait la ligne introuvable depuis la fiche, en silence. */
export type EntiteSuivie = 'article';

// Les trois actions décrivent une ÉCRITURE sur la fiche.
export type ActionHistorique = 'created' | 'updated' | 'deleted';

/* QUI a agi. « systeme » couvre tout ce qui n'est rattaché à aucune requête authentifiée : import,
   script d'outillage, tâche périodique. */
export type AuteurHistorique = 'admin' | 'systeme';

// Un champ qui a bougé. Les valeurs sont celles du modèle, telles quelles ; le service se charge
// d'écarter les colonnes secrètes ou volumineuses avant d'en arriver ici.
export interface ChangementChamp {
  avant: unknown;
  apres: unknown;
}

// Le diff d'une action : { "price": { avant: 12.4, apres: 13 } }.
export type ChangementsHistorique = Record<string, ChangementChamp>;

interface EntityHistoryAttributes {
  id: number;
  entity_type: EntiteSuivie;
  // Textuel : les clés primaires d'un projet sont rarement toutes du même type (UUID, entier).
  entity_id: string;
  action: ActionHistorique;
  /* Les champs modifiés pour 'updated' ; l'instantané complet pour 'created' et 'deleted', où
     c'est la ligne entière qui est l'événement. */
  changes: ChangementsHistorique | null;
  author_type: AuteurHistorique;
  /* L'identifiant du compte, et RIEN d'autre : le nom n'est pas recopié. La table ne se modifie
     jamais, et un nom recopié ne pourrait plus être ni rectifié ni effacé (RGPD). Il est lu dans
     le compte au moment de la lecture (auteurs.service) ; un compte supprimé s'affiche
     « Compte supprimé ». */
  author_id: string | null;
  /* Le GESTE dont la ligne fait partie, posé par le front (en-tête x-operation-id), seul à savoir
     ce qui fait un geste quand il tient en plusieurs requêtes. */
  operation_id: string | null;
  occurred_at: Date;
}

type EntityHistoryCreationAttributes = Optional<
  EntityHistoryAttributes,
  'id' | 'changes' | 'author_id' | 'operation_id' | 'occurred_at'
>;

class EntityHistory
  extends Model<EntityHistoryAttributes, EntityHistoryCreationAttributes>
  implements EntityHistoryAttributes
{
  declare id: number;
  declare entity_type: EntiteSuivie;
  declare entity_id: string;
  declare action: ActionHistorique;
  declare changes: ChangementsHistorique | null;
  declare author_type: AuteurHistorique;
  declare author_id: string | null;
  declare operation_id: string | null;
  declare occurred_at: Date;
}

EntityHistory.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    entity_type: { type: DataTypes.STRING(16), allowNull: false },
    entity_id: { type: DataTypes.STRING(64), allowNull: false },
    action: { type: DataTypes.STRING(16), allowNull: false },
    changes: { type: DataTypes.JSONB, allowNull: true },
    author_type: { type: DataTypes.STRING(16), allowNull: false },
    author_id: { type: DataTypes.STRING(64), allowNull: true },
    operation_id: { type: DataTypes.UUID, allowNull: true },
    /* La base pose elle-même la date (DEFAULT now()) : l'horloge du serveur de base fait foi, et
       non celle du processus, qui peut dériver. ⚠ Un literal, et non DataTypes.NOW : celui-ci est
       rempli par Sequelize avec l'heure de Node, et l'INSERT la transporte. */
    occurred_at: { type: DataTypes.DATE, allowNull: false, defaultValue: literal('now()') },
  },
  {
    sequelize,
    tableName: 'entity_history',
    timestamps: false,
  }
);

export default EntityHistory;
