// Modèle Sequelize de la table `food` : les aliments de la base nutritionnelle.
import { DataTypes, literal, Model, type Optional } from 'sequelize';
import type {
  Allergene,
  MarqueurRegime,
  Source,
} from '../services/aliments/listes-aliment.service';
import sequelize from '../services/db/database.service';

/* Un aliment vient de la table Ciqual de l'ANSES (commande import-ciqual) ou d'une saisie de la
   personne (source « personal »). Ses valeurs nutritionnelles sont pour 100 g ; null dit qu'une
   valeur est INCONNUE (« - » dans Ciqual), ce qui n'est pas zéro.
   ⚠ Ces colonnes DECIMAL reviennent de PostgreSQL en CHAÎNE (« 12.500 ») : les schémas de réponse
   les rendent en nombre, et le code du serveur les convertit par Number() avant tout calcul.
   Les listes de valeurs permises vivent dans services/aliments/listes-aliment.service.ts, et leurs
   contraintes CHECK dans le script SQL des aliments. */

interface FoodAttributes {
  id: string;
  name: string;
  source: Source;
  // Le code de l'aliment dans sa source (alim_code de Ciqual) ; null pour une saisie personnelle.
  source_code: string | null;
  // La version de la table d'où viennent les valeurs (« 2025-11-03 ») ; null pour une saisie.
  source_version: string | null;
  kcal_100g: number | null;
  protein_100g: number | null;
  carbs_100g: number | null;
  sugars_100g: number | null;
  fat_100g: number | null;
  saturated_fat_100g: number | null;
  fiber_100g: number | null;
  salt_100g: number | null;
  allergens: Allergene[];
  diet_markers: MarqueurRegime[];
  /* Quand la personne a vérifié les allergènes et le régime. Null : ce sont ceux que l'import a
     proposés d'après le groupe Ciqual, encore à vérifier. */
  allergens_checked_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

type FoodCreationAttributes = Optional<
  FoodAttributes,
  | 'id'
  | 'source_code'
  | 'source_version'
  | 'kcal_100g'
  | 'protein_100g'
  | 'carbs_100g'
  | 'sugars_100g'
  | 'fat_100g'
  | 'saturated_fat_100g'
  | 'fiber_100g'
  | 'salt_100g'
  | 'allergens'
  | 'diet_markers'
  | 'allergens_checked_at'
  | 'created_at'
  | 'updated_at'
>;

class Food extends Model<FoodAttributes, FoodCreationAttributes> implements FoodAttributes {
  declare id: string;
  declare name: string;
  declare source: Source;
  declare source_code: string | null;
  declare source_version: string | null;
  declare kcal_100g: number | null;
  declare protein_100g: number | null;
  declare carbs_100g: number | null;
  declare sugars_100g: number | null;
  declare fat_100g: number | null;
  declare saturated_fat_100g: number | null;
  declare fiber_100g: number | null;
  declare salt_100g: number | null;
  declare allergens: Allergene[];
  declare diet_markers: MarqueurRegime[];
  declare allergens_checked_at: Date | null;
  declare created_at: Date;
  declare updated_at: Date;
}

// Une valeur pour 100 g : trois décimales suffisent, Ciqual en donne parfois six.
const valeurPour100g = { type: DataTypes.DECIMAL(8, 3), allowNull: true };

Food.init(
  {
    // Clé primaire UUID générée par la base, via gen_random_uuid() (PostgreSQL 13 ou plus).
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('gen_random_uuid()') },
    name: { type: DataTypes.STRING(255), allowNull: false },
    source: { type: DataTypes.STRING(16), allowNull: false },
    source_code: { type: DataTypes.STRING(16), allowNull: true },
    source_version: { type: DataTypes.STRING(32), allowNull: true },
    kcal_100g: valeurPour100g,
    protein_100g: valeurPour100g,
    carbs_100g: valeurPour100g,
    sugars_100g: valeurPour100g,
    fat_100g: valeurPour100g,
    saturated_fat_100g: valeurPour100g,
    fiber_100g: valeurPour100g,
    salt_100g: valeurPour100g,
    allergens: { type: DataTypes.ARRAY(DataTypes.STRING(16)), allowNull: false, defaultValue: [] },
    diet_markers: {
      type: DataTypes.ARRAY(DataTypes.STRING(16)),
      allowNull: false,
      defaultValue: [],
    },
    allergens_checked_at: { type: DataTypes.DATE, allowNull: true },
    // Posées par Sequelize, à la création puis à chaque modification (timestamps, plus bas).
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  },
  {
    sequelize,
    tableName: 'food',
    // Sequelize date la création et chaque modification : la fiche dit d'où vient une saisie, et quand.
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    /* Un aliment Ciqual n'existe qu'une fois : c'est sur son code que l'import retrouve celui
       qu'il a déjà versé. Les saisies personnelles, sans code, n'y sont pas soumises. */
    indexes: [{ name: 'food_source_code_key', unique: true, fields: ['source', 'source_code'] }],
  }
);

export default Food;
