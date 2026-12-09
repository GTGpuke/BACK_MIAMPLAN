import Admin from './Admin';
/* Historique des fiches. AUCUNE association n'est déclarée avec les tables suivies, et c'est un
   choix : la trace doit SURVIVRE à ce qu'elle décrit (cf. EntityHistory.ts). */
import EntityHistory from './EntityHistory';
import Food from './Food';
import FoodConversion from './FoodConversion';
import Recipe from './Recipe';
import RecipeIngredient from './RecipeIngredient';
import RecipeStep from './RecipeStep';

/* POINT D'ENTRÉE UNIQUE DES MODÈLES. Tout le code importe les modèles d'ici, jamais du fichier
   d'un modèle : c'est ce module que les tests doublent, et c'est ici que les relations sont
   déclarées, une seule fois.

   Une relation se déclare des DEUX côtés, sous un titre, avec la clé étrangère écrite en clair :

   // ─── Commande ↔ LigneDeCommande ───────────────────────────────────────────
   Commande.hasMany(LigneDeCommande, { foreignKey: 'id_commande', as: 'lignes' });
   LigneDeCommande.belongsTo(Commande, { foreignKey: 'id_commande', as: 'commande' });

   Un alias (`as`) dont le code dépend se fige par un test de non-régression : le renommer ne
   casse rien de visible, la relation revient simplement vide.

   Aucune suppression en cascade : « NO ACTION », comme les clés étrangères des scripts SQL. */
const SANS_CASCADE = { onDelete: 'NO ACTION', onUpdate: 'NO ACTION' } as const;

// ─── Food ↔ FoodConversion ──────────────────────────────────────────────────────
Food.hasMany(FoodConversion, { foreignKey: 'id_food', as: 'conversions', ...SANS_CASCADE });
FoodConversion.belongsTo(Food, { foreignKey: 'id_food', as: 'food', ...SANS_CASCADE });

// ─── Recipe ↔ RecipeIngredient ↔ Food ───────────────────────────────────────────
Recipe.hasMany(RecipeIngredient, { foreignKey: 'id_recipe', as: 'ingredients', ...SANS_CASCADE });
RecipeIngredient.belongsTo(Recipe, { foreignKey: 'id_recipe', as: 'recipe', ...SANS_CASCADE });
Food.hasMany(RecipeIngredient, {
  foreignKey: 'id_food',
  as: 'recipe_ingredients',
  ...SANS_CASCADE,
});
RecipeIngredient.belongsTo(Food, { foreignKey: 'id_food', as: 'food', ...SANS_CASCADE });

// ─── Recipe ↔ RecipeStep ────────────────────────────────────────────────────────
Recipe.hasMany(RecipeStep, { foreignKey: 'id_recipe', as: 'steps', ...SANS_CASCADE });
RecipeStep.belongsTo(Recipe, { foreignKey: 'id_recipe', as: 'recipe', ...SANS_CASCADE });

export { Admin, EntityHistory, Food, FoodConversion, Recipe, RecipeIngredient, RecipeStep };
