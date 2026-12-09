// Modèle Sequelize de la table `food_conversion` : le poids d'une unité, pour un aliment donné.
import { DataTypes, literal, Model, type Optional } from 'sequelize';
import type { Taille, Unite } from '../services/aliments/listes-aliment.service';
import sequelize from '../services/db/database.service';

/* « 1 c. à s. d'huile = 13 g », « 1 botte de coriandre = 30 g » : une conversion dit combien de
   grammes pèse une unité de CET aliment (cahier des charges, §5.6). Elle se stocke par aliment,
   jamais dans le code. Une seule par aliment, unité et taille : l'index unique du script SQL le
   garantit en base, taille absente comprise, et le contrôleur le vérifie avant d'écrire. */

interface FoodConversionAttributes {
  id: string;
  id_food: string;
  unit: Unite;
  // La taille d'une pièce (petit, moyen, gros) ; null pour toute autre unité, ou une pièce sans taille.
  size: Taille | null;
  grams: number;
  created_at: Date;
  updated_at: Date;
}

type FoodConversionCreationAttributes = Optional<
  FoodConversionAttributes,
  'id' | 'size' | 'created_at' | 'updated_at'
>;

class FoodConversion
  extends Model<FoodConversionAttributes, FoodConversionCreationAttributes>
  implements FoodConversionAttributes
{
  declare id: string;
  declare id_food: string;
  declare unit: Unite;
  declare size: Taille | null;
  declare grams: number;
  declare created_at: Date;
  declare updated_at: Date;
}

FoodConversion.init(
  {
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('gen_random_uuid()') },
    id_food: { type: DataTypes.UUID, allowNull: false },
    unit: { type: DataTypes.STRING(16), allowNull: false },
    size: { type: DataTypes.STRING(8), allowNull: true },
    // DECIMAL : la base le rend en CHAÎNE, le schéma de réponse le rend en nombre.
    grams: { type: DataTypes.DECIMAL(8, 2), allowNull: false },
    // Posées par Sequelize, à la création puis à chaque modification (timestamps, plus bas).
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  },
  {
    sequelize,
    tableName: 'food_conversion',
    // La fiche date chaque conversion : « valeur confirmée le 6 déc. » (cahier des charges, §17.4).
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
  }
);

export default FoodConversion;
