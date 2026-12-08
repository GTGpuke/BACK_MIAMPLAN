import { DataTypes, type Model, type ModelStatic } from 'sequelize';

// La connexion charge le journal : doublé, pour qu'aucun fichier ne soit jamais écrit, quel que
// soit l'environnement du poste.
jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));

import Admin from '../../src/models/Admin';
import Article from '../../src/models/Article';
import EntityHistory from '../../src/models/EntityHistory';
import Food from '../../src/models/Food';
import FoodConversion from '../../src/models/FoodConversion';
import * as registre from '../../src/models/index';
import sequelize from '../../src/services/db/database.service';

/* Non-régression du câblage des modèles Sequelize (src/models/index.ts et les cinq modèles).

   Ce fichier fige ce que rien d'autre ne fige : le point d'entrée des modèles, leurs tables,
   leurs colonnes, et leurs relations : aucune sur l'historique, une seule entre un aliment et ses
   conversions. Renommer une table, retirer une contrainte ou ajouter une relation ne casse RIEN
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
  it('exporte Admin, Article, EntityHistory, Food et FoodConversion, et eux seuls', () => {
    expect(Object.keys(registre).sort()).toEqual([
      'Admin',
      'Article',
      'EntityHistory',
      'Food',
      'FoodConversion',
    ]);
  });

  // Tout le code importe les modèles du point d'entrée : ce sont les mêmes classes.
  it('exporte les classes mêmes des fichiers de modèles', () => {
    expect(registre.Admin).toBe(Admin);
    expect(registre.Article).toBe(Article);
    expect(registre.EntityHistory).toBe(EntityHistory);
    expect(registre.Food).toBe(Food);
    expect(registre.FoodConversion).toBe(FoodConversion);
  });

  it('enregistre les cinq modèles, et eux seuls, sur l’instance partagée', () => {
    expect(Object.keys(sequelize.models).sort()).toEqual([
      'Admin',
      'Article',
      'EntityHistory',
      'Food',
      'FoodConversion',
    ]);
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
  it('ne déclare aucune association sur Admin ni sur Article', () => {
    expect(Object.keys(Admin.associations)).toEqual([]);
    expect(Object.keys(Article.associations)).toEqual([]);
  });

  /* La fiche d'un aliment lit ses conversions par l'alias « conversions » (food.controller) :
     renommé, il ne casserait rien de visible, la fiche reviendrait sans conversion. Aucune
     suppression en cascade : « NO ACTION », comme la clé étrangère du script SQL. */
  it('relie un aliment à ses conversions par id_food, sous les alias « conversions » et « food »', () => {
    expect(Object.keys(Food.associations)).toEqual(['conversions']);
    expect(Food.associations.conversions.target).toBe(FoodConversion);
    expect(Food.associations.conversions.foreignKey).toBe('id_food');
    expect(Object.keys(FoodConversion.associations)).toEqual(['food']);
    expect(FoodConversion.associations.food.target).toBe(Food);
    expect(FoodConversion.getAttributes().id_food.references).toMatchObject({ model: 'food' });
    expect(FoodConversion.getAttributes().id_food.onDelete).toBe('NO ACTION');
  });
});

describe('tables', () => {
  const tables: Array<[string, ModelStatic<Model>, string]> = [
    ['Admin', Admin, 'admin'],
    ['Article', Article, 'article'],
    ['EntityHistory', EntityHistory, 'entity_history'],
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

describe('colonnes de Article', () => {
  it('porte exactement ses six colonnes', () => {
    expect(Object.keys(Article.getAttributes())).toEqual([
      'id',
      'reference',
      'name',
      'price',
      'comment',
      'is_active',
    ]);
  });

  it('a une clé primaire UUID, générée par la base', () => {
    expect(colonne(Article, 'id')).toMatchObject({ type: 'UUID', primaryKey: true });
    expect(Article.getAttributes().id.defaultValue).toEqual(sequelize.literal('gen_random_uuid()'));
  });

  it('garde la référence unique et obligatoire, sur 64 caractères', () => {
    expect(colonne(Article, 'reference')).toEqual({
      type: 'VARCHAR(64)',
      allowNull: false,
      unique: true,
      primaryKey: false,
    });
    expect(colonne(Article, 'name')).toMatchObject({ type: 'VARCHAR(255)', allowNull: false });
  });

  /* DECIMAL et non FLOAT : aucun arrondi binaire sur un prix. La contrepartie est connue : la
     base rend la valeur en CHAÎNE, et le schéma de réponse de la route la rend en nombre. */
  it('garde le prix en DECIMAL(10,2), facultatif', () => {
    expect(colonne(Article, 'price')).toMatchObject({ type: 'DECIMAL(10,2)', allowNull: true });
    expect(Article.getAttributes().price.type).toBeInstanceOf(DataTypes.DECIMAL);
  });

  it('laisse le commentaire facultatif, et rend un article actif par défaut', () => {
    expect(colonne(Article, 'comment')).toMatchObject({ type: 'TEXT', allowNull: true });
    expect(colonne(Article, 'is_active')).toMatchObject({ type: 'BOOLEAN', allowNull: false });
    expect(Article.getAttributes().is_active.defaultValue).toBe(true);
    expect(Article.build({ reference: 'AB-12', name: 'Stylo bille' }).is_active).toBe(true);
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

/* Les aliments et leurs conversions sont DATÉS par Sequelize (created_at, updated_at) : la fiche
   dit quand une valeur a été saisie ou confirmée (cahier des charges, §17.4). */
describe('tables datées', () => {
  it.each([
    ['Food', Food, 'food'],
    ['FoodConversion', FoodConversion, 'food_conversion'],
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
