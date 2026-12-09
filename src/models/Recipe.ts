// Modèle Sequelize de la table `recipe` : les recettes du foyer.
import { DataTypes, literal, Model, type Optional } from 'sequelize';
import sequelize from '../services/db/database.service';
import type { TypeDePlat } from '../services/recettes/listes-recette.service';

/* Une recette est commune au foyer (cahier des charges, §17.1) : chacun la lit et la modifie,
   l'historique garde qui a fait quoi. Ses ingrédients et ses étapes vivent dans leurs tables
   (models/RecipeIngredient.ts, models/RecipeStep.ts) ; ses calories et ses macros ne se stockent
   pas : elles se calculent à la lecture, d'après les aliments du jour (services/recettes).
   Les durées sont en minutes, la conservation en jours ; null dit « non renseigné ». */

interface RecipeAttributes {
  id: string;
  title: string;
  description: string | null;
  dish_type: TypeDePlat;
  // Le nombre de portions de base : les quantités se recalculent à partir de lui.
  servings: number;
  prep_minutes: number | null;
  cook_minutes: number | null;
  rest_minutes: number | null;
  // Le temps passé aux fourneaux, compris dans la préparation et la cuisson (utile au batch).
  active_minutes: number | null;
  fridge_days: number | null;
  freezable: boolean;
  // Au congélateur : seulement pour une recette congelable.
  freezer_days: number | null;
  tags: string[];
  created_at: Date;
  updated_at: Date;
}

type RecipeCreationAttributes = Optional<
  RecipeAttributes,
  | 'id'
  | 'description'
  | 'prep_minutes'
  | 'cook_minutes'
  | 'rest_minutes'
  | 'active_minutes'
  | 'fridge_days'
  | 'freezable'
  | 'freezer_days'
  | 'tags'
  | 'created_at'
  | 'updated_at'
>;

class Recipe extends Model<RecipeAttributes, RecipeCreationAttributes> implements RecipeAttributes {
  declare id: string;
  declare title: string;
  declare description: string | null;
  declare dish_type: TypeDePlat;
  declare servings: number;
  declare prep_minutes: number | null;
  declare cook_minutes: number | null;
  declare rest_minutes: number | null;
  declare active_minutes: number | null;
  declare fridge_days: number | null;
  declare freezable: boolean;
  declare freezer_days: number | null;
  declare tags: string[];
  declare created_at: Date;
  declare updated_at: Date;
}

const duree = { type: DataTypes.INTEGER, allowNull: true };

Recipe.init(
  {
    // Clé primaire UUID générée par la base, via gen_random_uuid() (PostgreSQL 13 ou plus).
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('gen_random_uuid()') },
    title: { type: DataTypes.STRING(255), allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    dish_type: { type: DataTypes.STRING(16), allowNull: false },
    servings: { type: DataTypes.INTEGER, allowNull: false },
    prep_minutes: duree,
    cook_minutes: duree,
    rest_minutes: duree,
    active_minutes: duree,
    fridge_days: duree,
    freezable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    freezer_days: duree,
    tags: { type: DataTypes.ARRAY(DataTypes.STRING(32)), allowNull: false, defaultValue: [] },
    // Posées par Sequelize, à la création puis à chaque modification (timestamps, plus bas).
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  },
  {
    sequelize,
    tableName: 'recipe',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
  }
);

export default Recipe;
