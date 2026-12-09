import { DataTypes, type Model, type ModelStatic } from 'sequelize';

// La connexion charge le journal : doublé, pour qu'aucun fichier ne soit jamais écrit, quel que
// soit l'environnement du poste.
jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));

import Admin from '../../src/models/Admin';
import EntityHistory from '../../src/models/EntityHistory';
import Food from '../../src/models/Food';
import FoodConversion from '../../src/models/FoodConversion';
import * as registre from '../../src/models/index';
import Recipe from '../../src/models/Recipe';
import RecipeIngredient from '../../src/models/RecipeIngredient';
import RecipeStep from '../../src/models/RecipeStep';
import sequelize from '../../src/services/db/database.service';

/* Non-régression du câblage des modèles Sequelize (src/models/index.ts et les sept modèles).

   Ce fichier fige ce que rien d'autre ne fige : le point d'entrée des modèles, leurs tables,
   leurs colonnes, et leurs relations : aucune sur l'historique, celles d'un aliment avec ses
   conversions, et celles d'une recette avec ses ingrédients (chacun vers son aliment) et ses
   étapes. Renommer une table, retirer une contrainte ou ajouter une relation ne casse RIEN
   à la compilation : la requête part, et le défaut n'apparaît qu'en base. Si l'un de ces tests casse, ce n'est pas le test qu'il faut
   adapter d'abord : c'est soit un changement voulu, à acter ici avec lui, soit une régression.

   Les modèles n'ouvrent aucune connexion à l'import (l'instance Sequelize est paresseuse) : ce
   test tourne sans base de données, et aucune requête n'y est émise. */

// Résumé lisible d'une colonne : son type SQL et ses contraintes.
function colonne(modele: ModelStatic<Model>, nom: string) {
  const attribut = modele.getAttributes()[nom];
  if (!attribut) throw new Error(`Colonne ${nom} absente du modèle ${modele.name}.`);
  return {
    type: String(attribut.type),
    allowNull: attribut.allowNull !== false,
    unique: attribut.unique === true,
    primaryKey: attribut.primaryKey === true,
  };
}

describe('point d’entrée des modèles', () => {
  const MODELES = [
    'Admin',
    'EntityHistory',
    'Food',
    'FoodConversion',
    'Recipe',
    'RecipeIngredient',
    'RecipeStep',
  ];

  it('exporte les sept modèles, et eux seuls', () => {
    expect(Object.keys(registre).sort()).toEqual(MODELES);
  });

  // Tout le code importe les modèles du point d'entrée : ce sont les mêmes classes.
  it('exporte les classes mêmes des fichiers de modèles', () => {
    expect(registre.Admin).toBe(Admin);
    expect(registre.EntityHistory).toBe(EntityHistory);
    expect(registre.Food).toBe(Food);
    expect(registre.FoodConversion).toBe(FoodConversion);
    expect(registre.Recipe).toBe(Recipe);
    expect(registre.RecipeIngredient).toBe(RecipeIngredient);
    expect(registre.RecipeStep).toBe(RecipeStep);
  });

  it('enregistre les sept modèles, et eux seuls, sur l’instance partagée', () => {
    expect(Object.keys(sequelize.models).sort()).toEqual(MODELES);
    expect(sequelize.getDialect()).toBe('postgres');
  });
});

describe('relations', () => {
  /* AUCUNE CLÉ ÉTRANGÈRE SUR L'HISTORIQUE, et c'est un choix : la trace doit SURVIVRE à ce
     qu'elle décrit. Une fiche supprimée est précisément le cas où elle compte le plus ; une
     relation déclarée ici ferait disparaître l'historique avec la fiche, ou interdirait la
     suppression. */
  it('ne déclare aucune association sur EntityHistory', () => {
    expect(Object.keys(EntityHistory.associations)).toEqual([]);
  });

  it('ne pose aucune clé étrangère sur les colonnes de EntityHistory', () => {
    for (const [nom, attribut] of Object.entries(EntityHistory.getAttributes())) {
      expect({ nom, references: attribut.references }).toEqual({ nom, references: undefined });
    }
  });

  // Aucun modèle ne pointe vers l'historique non plus : la relation n'existe dans aucun sens.
  it('ne déclare aucune association sur Admin, ni vers l’historique', () => {
    expect(Object.keys(Admin.associations)).toEqual([]);
    for (const modele of [Food, FoodConversion, Recipe, RecipeIngredient, RecipeStep]) {
      const cibles = Object.values(modele.associations).map((relation) => relation.target);
      expect(cibles).not.toContain(EntityHistory);
    }
  });

  /* La fiche d'un aliment lit ses conversions par l'alias « conversions » (food.controller) :
     renommé, il ne casserait rien de visible, la fiche reviendrait sans conversion. Aucune
     suppression en cascade : « NO ACTION », comme la clé étrangère du script SQL. */
  it('relie un aliment à ses conversions par id_food, sous les alias « conversions » et « food »', () => {
    expect(Object.keys(Food.associations)).toEqual(['conversions', 'recipe_ingredients']);
    expect(Food.associations.conversions.target).toBe(FoodConversion);
    expect(Food.associations.conversions.foreignKey).toBe('id_food');
    expect(Object.keys(FoodConversion.associations)).toEqual(['food']);
    expect(FoodConversion.associations.food.target).toBe(Food);
    expect(FoodConversion.getAttributes().id_food.references).toMatchObject({ model: 'food' });
    expect(FoodConversion.getAttributes().id_food.onDelete).toBe('NO ACTION');
  });

  /* La fiche d'une recette lit ses lignes par les alias « ingredients » et « steps », et l'aliment
     de chaque ingrédient par « food » (recipe.controller) : renommés, ils ne casseraient rien de
     visible, la recette reviendrait vide. Aucune suppression en cascade : un aliment employé par
     une recette ne disparaît pas avec ses lignes. */
  it('relie une recette à ses ingrédients et à ses étapes par id_recipe', () => {
    expect(Object.keys(Recipe.associations)).toEqual(['ingredients', 'steps']);
    expect(Recipe.associations.ingredients.target).toBe(RecipeIngredient);
    expect(Recipe.associations.ingredients.foreignKey).toBe('id_recipe');
    expect(Recipe.associations.steps.target).toBe(RecipeStep);
    expect(Recipe.associations.steps.foreignKey).toBe('id_recipe');
    expect(Object.keys(RecipeStep.associations)).toEqual(['recipe']);
    expect(RecipeStep.getAttributes().id_recipe.references).toMatchObject({ model: 'recipe' });
    expect(RecipeStep.getAttributes().id_recipe.onDelete).toBe('NO ACTION');
  });

  it('relie un ingrédient à sa recette et à son aliment, sous les alias « recipe » et « food »', () => {
    expect(Object.keys(RecipeIngredient.associations)).toEqual(['recipe', 'food']);
    expect(RecipeIngredient.associations.recipe.target).toBe(Recipe);
    expect(RecipeIngredient.associations.food.target).toBe(Food);
    expect(RecipeIngredient.associations.food.foreignKey).toBe('id_food');
    expect(Food.associations.recipe_ingredients.target).toBe(RecipeIngredient);
    for (const [colonneLiee, table] of [
      ['id_recipe', 'recipe'],
      ['id_food', 'food'],
    ] as const) {
      const attribut = RecipeIngredient.getAttributes()[colonneLiee];
      expect(attribut.references).toMatchObject({ model: table });
      expect(attribut.onDelete).toBe('NO ACTION');
    }
  });
});

describe('tables', () => {
  const tables: Array<[string, ModelStatic<Model>, string]> = [
    ['Admin', Admin, 'admin'],
    ['EntityHistory', EntityHistory, 'entity_history'],
    ['RecipeIngredient', RecipeIngredient, 'recipe_ingredient'],
    ['RecipeStep', RecipeStep, 'recipe_step'],
  ];

  it.each(tables)('%s écrit dans sa table, sans colonnes d’horodatage', (_nom, modele, table) => {
    expect(modele.getTableName()).toBe(table);
    // Ni createdAt ni updatedAt : Sequelize ne doit pas les ajouter aux requêtes.
    expect(modele.options.timestamps).toBe(false);
    const colonnes = Object.keys(modele.getAttributes());
    expect(colonnes).not.toContain('createdAt');
    expect(colonnes).not.toContain('updatedAt');
  });
});

describe('colonnes de Admin', () => {
  it('porte exactement ses cinq colonnes', () => {
    expect(Object.keys(Admin.getAttributes())).toEqual([
      'id',
      'email',
      'password_hash',
      'name',
      'job_title',
    ]);
  });

  it('a une clé primaire UUID, générée par la base', () => {
    expect(colonne(Admin, 'id')).toMatchObject({ type: 'UUID', primaryKey: true });
    expect(Admin.getAttributes().id.defaultValue).toEqual(sequelize.literal('gen_random_uuid()'));
  });

  // La contrainte d'unicité de la base est le dernier filet contre deux créations simultanées.
  it('garde l’adresse unique et obligatoire, comme l’empreinte et le nom', () => {
    expect(colonne(Admin, 'email')).toEqual({
      type: 'VARCHAR(255)',
      allowNull: false,
      unique: true,
      primaryKey: false,
    });
    expect(colonne(Admin, 'password_hash')).toMatchObject({
      type: 'VARCHAR(255)',
      allowNull: false,
    });
    expect(colonne(Admin, 'name')).toMatchObject({ type: 'VARCHAR(255)', allowNull: false });
  });

  it('laisse le poste facultatif, sur 100 caractères', () => {
    expect(colonne(Admin, 'job_title')).toMatchObject({ type: 'VARCHAR(100)', allowNull: true });
  });
});

describe('colonnes de EntityHistory', () => {
  it('porte exactement ses neuf colonnes', () => {
    expect(Object.keys(EntityHistory.getAttributes())).toEqual([
      'id',
      'entity_type',
      'entity_id',
      'action',
      'changes',
      'author_type',
      'author_id',
      'operation_id',
      'occurred_at',
    ]);
  });

  it('a une clé primaire BIGINT auto-incrémentée : l’ordre des lignes est celui des actions', () => {
    expect(colonne(EntityHistory, 'id')).toMatchObject({ type: 'BIGINT', primaryKey: true });
    expect(EntityHistory.getAttributes().id.autoIncrement).toBe(true);
  });

  /* L'identifiant de la fiche est TEXTUEL : les clés primaires d'un projet sont rarement toutes
     du même type (UUID, entier). */
  it('désigne la fiche par son type et un identifiant textuel, tous deux obligatoires', () => {
    expect(colonne(EntityHistory, 'entity_type')).toMatchObject({
      type: 'VARCHAR(16)',
      allowNull: false,
    });
    expect(colonne(EntityHistory, 'entity_id')).toMatchObject({
      type: 'VARCHAR(64)',
      allowNull: false,
    });
    expect(colonne(EntityHistory, 'action')).toMatchObject({
      type: 'VARCHAR(16)',
      allowNull: false,
    });
  });

  it('garde le diff en JSONB, facultatif', () => {
    expect(colonne(EntityHistory, 'changes')).toMatchObject({ type: 'JSONB', allowNull: true });
  });

  /* L'auteur : son type et son identifiant, RIEN d'autre. Aucune colonne ne recopie un nom ni
     une adresse : la table ne se modifie jamais, et un nom recopié ne pourrait plus être ni
     rectifié ni effacé. */
  it('ne garde de l’auteur que son type et son identifiant, jamais son nom', () => {
    expect(colonne(EntityHistory, 'author_type')).toMatchObject({
      type: 'VARCHAR(16)',
      allowNull: false,
    });
    expect(colonne(EntityHistory, 'author_id')).toMatchObject({
      type: 'VARCHAR(64)',
      allowNull: true,
    });
    const colonnes = Object.keys(EntityHistory.getAttributes());
    for (const interdite of ['author_label', 'author_name', 'author_email']) {
      expect(colonnes).not.toContain(interdite);
    }
  });

  // La date vient de l'horloge de la BASE (now()), pas de celle du processus Node.
  it('garde l’opération en UUID facultatif, et laisse la base dater la ligne', () => {
    expect(colonne(EntityHistory, 'operation_id')).toMatchObject({ type: 'UUID', allowNull: true });
    expect(colonne(EntityHistory, 'occurred_at')).toMatchObject({
      type: 'TIMESTAMP WITH TIME ZONE',
      allowNull: false,
    });
    expect(EntityHistory.getAttributes().occurred_at.defaultValue).toEqual(
      sequelize.literal('now()')
    );
  });
});

/* Les aliments, leurs conversions et les recettes sont DATÉS par Sequelize (created_at,
   updated_at) : la fiche dit quand une valeur a été saisie ou confirmée (cahier des charges,
   §17.4). Les lignes d'une recette ne le sont pas : elles se remplacent avec elle, qui porte la
   date. */
describe('tables datées', () => {
  it.each([
    ['Food', Food, 'food'],
    ['FoodConversion', FoodConversion, 'food_conversion'],
    ['Recipe', Recipe, 'recipe'],
  ] as Array<[string, ModelStatic<Model>, string]>)(
    '%s écrit dans sa table, datée par Sequelize',
    (_nom, modele, table) => {
      expect(modele.getTableName()).toBe(table);
      expect(modele.options.timestamps).toBe(true);
      expect(colonne(modele, 'created_at')).toMatchObject({
        type: 'TIMESTAMP WITH TIME ZONE',
        allowNull: false,
      });
      expect(colonne(modele, 'updated_at')).toMatchObject({
        type: 'TIMESTAMP WITH TIME ZONE',
        allowNull: false,
      });
    }
  );
});

describe('colonnes de Food', () => {
  it('porte exactement ses dix-huit colonnes', () => {
    expect(Object.keys(Food.getAttributes())).toEqual([
      'id',
      'name',
      'source',
      'source_code',
      'source_version',
      'kcal_100g',
      'protein_100g',
      'carbs_100g',
      'sugars_100g',
      'fat_100g',
      'saturated_fat_100g',
      'fiber_100g',
      'salt_100g',
      'allergens',
      'diet_markers',
      'allergens_checked_at',
      'created_at',
      'updated_at',
    ]);
  });

  it('a une clé primaire UUID, générée par la base', () => {
    expect(colonne(Food, 'id')).toMatchObject({ type: 'UUID', primaryKey: true });
    expect(Food.getAttributes().id.defaultValue).toEqual(sequelize.literal('gen_random_uuid()'));
  });

  // Une valeur inconnue (« - » dans Ciqual) reste NULL, distincte de zéro.
  it('garde chaque valeur pour 100 g en DECIMAL(8,3), facultative', () => {
    for (const nom of ['kcal_100g', 'protein_100g', 'salt_100g']) {
      expect(colonne(Food, nom)).toMatchObject({ type: 'DECIMAL(8,3)', allowNull: true });
    }
  });

  // L'import retrouve un aliment Ciqual par son code : deux lignes pour un même code le dédoubleraient.
  it('rend le code d’une source unique, et garde les listes d’allergènes et de régime non nulles', () => {
    expect(Food.options.indexes).toEqual([
      expect.objectContaining({
        name: 'food_source_code_key',
        unique: true,
        fields: ['source', 'source_code'],
      }),
    ]);
    expect(colonne(Food, 'allergens')).toMatchObject({ type: 'VARCHAR(16)[]', allowNull: false });
    expect(colonne(Food, 'diet_markers')).toMatchObject({
      type: 'VARCHAR(16)[]',
      allowNull: false,
    });
    expect(colonne(Food, 'allergens_checked_at')).toMatchObject({ allowNull: true });
  });
});

describe('colonnes de FoodConversion', () => {
  it('porte exactement ses sept colonnes', () => {
    expect(Object.keys(FoodConversion.getAttributes())).toEqual([
      'id',
      'id_food',
      'unit',
      'size',
      'grams',
      'created_at',
      'updated_at',
    ]);
  });

  it('garde le poids en DECIMAL(8,2) obligatoire, et la taille facultative', () => {
    expect(colonne(FoodConversion, 'grams')).toMatchObject({
      type: 'DECIMAL(8,2)',
      allowNull: false,
    });
    expect(colonne(FoodConversion, 'size')).toMatchObject({ type: 'VARCHAR(8)', allowNull: true });
    expect(colonne(FoodConversion, 'unit')).toMatchObject({
      type: 'VARCHAR(16)',
      allowNull: false,
    });
  });
});

describe('colonnes de Recipe', () => {
  it('porte exactement ses quinze colonnes', () => {
    expect(Object.keys(Recipe.getAttributes())).toEqual([
      'id',
      'title',
      'description',
      'dish_type',
      'servings',
      'prep_minutes',
      'cook_minutes',
      'rest_minutes',
      'active_minutes',
      'fridge_days',
      'freezable',
      'freezer_days',
      'tags',
      'created_at',
      'updated_at',
    ]);
  });

  it('a une clé primaire UUID, générée par la base', () => {
    expect(colonne(Recipe, 'id')).toMatchObject({ type: 'UUID', primaryKey: true });
    expect(Recipe.getAttributes().id.defaultValue).toEqual(sequelize.literal('gen_random_uuid()'));
  });

  it('exige le titre, le type de plat et le nombre de portions', () => {
    expect(colonne(Recipe, 'title')).toMatchObject({ type: 'VARCHAR(255)', allowNull: false });
    expect(colonne(Recipe, 'dish_type')).toMatchObject({ type: 'VARCHAR(16)', allowNull: false });
    expect(colonne(Recipe, 'servings')).toMatchObject({ type: 'INTEGER', allowNull: false });
  });

  // Null dit « non renseigné » : une durée inconnue n'est pas une durée nulle.
  it('laisse les durées et la conservation facultatives, en entiers', () => {
    for (const nom of [
      'prep_minutes',
      'cook_minutes',
      'rest_minutes',
      'active_minutes',
      'fridge_days',
      'freezer_days',
    ]) {
      expect(colonne(Recipe, nom)).toMatchObject({ type: 'INTEGER', allowNull: true });
    }
  });

  it('rend une recette non congelable et sans étiquette par défaut', () => {
    expect(colonne(Recipe, 'freezable')).toMatchObject({ type: 'BOOLEAN', allowNull: false });
    expect(colonne(Recipe, 'tags')).toMatchObject({ type: 'VARCHAR(32)[]', allowNull: false });
    const neuve = Recipe.build({ title: 'Ratatouille', dish_type: 'main', servings: 4 });
    expect(neuve.freezable).toBe(false);
    expect(neuve.tags).toEqual([]);
  });
});

describe('colonnes de RecipeIngredient', () => {
  it('porte exactement ses huit colonnes', () => {
    expect(Object.keys(RecipeIngredient.getAttributes())).toEqual([
      'id',
      'id_recipe',
      'id_food',
      'quantity',
      'unit',
      'size',
      'note',
      'position',
    ]);
  });

  /* DECIMAL et non FLOAT : « 0,5 » reste 0,5. La contrepartie est connue : la base rend la valeur
     en CHAÎNE, et le calcul comme le schéma de réponse la rendent en nombre. */
  it('garde la quantité en DECIMAL(10,3) obligatoire', () => {
    expect(colonne(RecipeIngredient, 'quantity')).toMatchObject({
      type: 'DECIMAL(10,3)',
      allowNull: false,
    });
    expect(RecipeIngredient.getAttributes().quantity.type).toBeInstanceOf(DataTypes.DECIMAL);
  });

  it('exige l’unité et la position, et laisse la taille et la note facultatives', () => {
    expect(colonne(RecipeIngredient, 'unit')).toMatchObject({
      type: 'VARCHAR(16)',
      allowNull: false,
    });
    expect(colonne(RecipeIngredient, 'position')).toMatchObject({
      type: 'INTEGER',
      allowNull: false,
    });
    expect(colonne(RecipeIngredient, 'size')).toMatchObject({
      type: 'VARCHAR(8)',
      allowNull: true,
    });
    expect(colonne(RecipeIngredient, 'note')).toMatchObject({
      type: 'VARCHAR(255)',
      allowNull: true,
    });
  });
});

describe('colonnes de RecipeStep', () => {
  it('porte exactement ses cinq colonnes', () => {
    expect(Object.keys(RecipeStep.getAttributes())).toEqual([
      'id',
      'id_recipe',
      'position',
      'text',
      'timer_minutes',
    ]);
  });

  it('exige le texte et la position, et laisse la minuterie facultative', () => {
    expect(colonne(RecipeStep, 'text')).toMatchObject({ type: 'TEXT', allowNull: false });
    expect(colonne(RecipeStep, 'position')).toMatchObject({ type: 'INTEGER', allowNull: false });
    expect(colonne(RecipeStep, 'timer_minutes')).toMatchObject({
      type: 'INTEGER',
      allowNull: true,
    });
  });
});
