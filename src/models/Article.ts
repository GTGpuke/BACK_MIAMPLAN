// Modèle Sequelize de la table `article` : la ressource d'EXEMPLE.
import { DataTypes, literal, Model, type Optional } from 'sequelize';
import sequelize from '../services/db/database.service';

/* Cette ressource ne porte aucun métier : elle montre, de bout en bout, comment une ressource
   s'écrit dans ce projet (modèle, routes, contrôleur, historique, tests, écran). À copier pour la
   première vraie ressource d'un projet, puis à supprimer. */

interface ArticleAttributes {
  id: string;
  // Référence métier, unique. C'est elle que les utilisateurs citent, jamais l'identifiant.
  reference: string;
  name: string;
  /* ⚠ Une colonne DECIMAL revient de PostgreSQL sous forme de CHAÎNE (« 12.50 »), pour ne perdre
     aucune décimale. Le schéma de réponse de la route la rend en nombre ; dans le code du
     serveur, la convertir avec Number() avant tout calcul. */
  price: number | null;
  comment: string | null;
  is_active: boolean;
}

type ArticleCreationAttributes = Optional<
  ArticleAttributes,
  'id' | 'price' | 'comment' | 'is_active'
>;

class Article
  extends Model<ArticleAttributes, ArticleCreationAttributes>
  implements ArticleAttributes
{
  declare id: string;
  declare reference: string;
  declare name: string;
  declare price: number | null;
  declare comment: string | null;
  declare is_active: boolean;
}

Article.init(
  {
    // Clé primaire UUID générée par la base, via gen_random_uuid() (PostgreSQL 13 ou plus).
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('gen_random_uuid()') },
    // L'unicité est aussi contrôlée avant d'écrire, sans tenir compte de la casse
    // (article.controller) : la contrainte de la base reste le dernier filet.
    reference: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    name: { type: DataTypes.STRING(255), allowNull: false },
    price: { type: DataTypes.DECIMAL(10, 2), allowNull: true },
    comment: { type: DataTypes.TEXT, allowNull: true },
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  },
  {
    sequelize,
    tableName: 'article',
    timestamps: false,
  }
);

export default Article;
