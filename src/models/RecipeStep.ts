// Modèle Sequelize de la table `recipe_step` : une étape de la préparation d'une recette.
import { DataTypes, literal, Model, type Optional } from 'sequelize';
import sequelize from '../services/db/database.service';

/* Les étapes forment une liste ordonnée (cahier des charges, §4.1). Une étape peut porter une
   minuterie, en minutes (« 15 min »), que le mode cuisine lancera. Les étapes d'une recette se
   remplacent ensemble à chaque enregistrement, comme ses ingrédients. */

interface RecipeStepAttributes {
  id: string;
  id_recipe: string;
  // L'ordre d'affichage, à partir de 0.
  position: number;
  text: string;
  timer_minutes: number | null;
}

type RecipeStepCreationAttributes = Optional<RecipeStepAttributes, 'id' | 'timer_minutes'>;

class RecipeStep
  extends Model<RecipeStepAttributes, RecipeStepCreationAttributes>
  implements RecipeStepAttributes
{
  declare id: string;
  declare id_recipe: string;
  declare position: number;
  declare text: string;
  declare timer_minutes: number | null;
}

RecipeStep.init(
  {
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('gen_random_uuid()') },
    id_recipe: { type: DataTypes.UUID, allowNull: false },
    position: { type: DataTypes.INTEGER, allowNull: false },
    text: { type: DataTypes.TEXT, allowNull: false },
    timer_minutes: { type: DataTypes.INTEGER, allowNull: true },
  },
  { sequelize, tableName: 'recipe_step', timestamps: false }
);

export default RecipeStep;
