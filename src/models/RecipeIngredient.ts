// Modèle Sequelize de la table `recipe_ingredient` : un aliment dans une recette, avec sa quantité.
import { DataTypes, literal, Model, type Optional } from 'sequelize';
import type { Taille } from '../services/aliments/listes-aliment.service';
import sequelize from '../services/db/database.service';
import type { UniteRecette } from '../services/recettes/listes-recette.service';

/* Un ingrédient est STRUCTURÉ (cahier des charges, §4.1) : un aliment de la base nutritionnelle,
   une quantité, une unité, une note libre (« finement émincé »). C'est la fondation des calories
   et des courses. La quantité est celle de la recette pour ses portions de base, l'aliment pesé
   cru (§5.1). Les lignes d'une recette se remplacent ensemble à chaque enregistrement.
   ⚠ La quantité est un DECIMAL : la base la rend en CHAÎNE, convertie par Number() avant tout
   calcul. */

interface RecipeIngredientAttributes {
  id: string;
  id_recipe: string;
  id_food: string;
  quantity: number;
  unit: UniteRecette;
  // La taille d'une pièce (un petit oignon) ; null pour toute autre unité.
  size: Taille | null;
  note: string | null;
  // L'ordre d'affichage, à partir de 0.
  position: number;
}

type RecipeIngredientCreationAttributes = Optional<
  RecipeIngredientAttributes,
  'id' | 'size' | 'note'
>;

class RecipeIngredient
  extends Model<RecipeIngredientAttributes, RecipeIngredientCreationAttributes>
  implements RecipeIngredientAttributes
{
  declare id: string;
  declare id_recipe: string;
  declare id_food: string;
  declare quantity: number;
  declare unit: UniteRecette;
  declare size: Taille | null;
  declare note: string | null;
  declare position: number;
}

RecipeIngredient.init(
  {
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('gen_random_uuid()') },
    id_recipe: { type: DataTypes.UUID, allowNull: false },
    id_food: { type: DataTypes.UUID, allowNull: false },
    quantity: { type: DataTypes.DECIMAL(10, 3), allowNull: false },
    unit: { type: DataTypes.STRING(16), allowNull: false },
    size: { type: DataTypes.STRING(8), allowNull: true },
    note: { type: DataTypes.STRING(255), allowNull: true },
    position: { type: DataTypes.INTEGER, allowNull: false },
  },
  { sequelize, tableName: 'recipe_ingredient', timestamps: false }
);

export default RecipeIngredient;
