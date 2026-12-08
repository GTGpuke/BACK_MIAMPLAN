import { Sequelize } from 'sequelize';
import { env } from '../env.service';
import logger from '../logger.service';

// Connexion à la base PostgreSQL (Sequelize) : l'instance partagée par tous les modèles.
// connectDatabase() est appelée au démarrage du serveur, pour valider la connexion.

const sequelize = new Sequelize({
  host: env.DB_HOST,
  port: env.DB_PORT,
  database: env.DB_NAME,
  username: env.DB_USER,
  password: env.DB_PASSWORD,
  dialect: 'postgres',
  /* Les requêtes SQL ne se journalisent qu'en DÉVELOPPEMENT, au niveau debug : elles portent en
     clair les valeurs de leurs conditions (adresse saisie à la connexion, terme cherché). */
  logging: env.isDev ? (sql) => logger.debug(sql) : false,
  // Identifiants toujours entre guillemets : aucune ambiguïté avec un mot réservé (une colonne
  // « date », par exemple).
  quoteIdentifiers: true,
  pool: {
    max: 25,
    min: 2,
    acquire: 30000,
    idle: 10000,
  },
  define: {
    timestamps: false,
    underscored: false,
  },
  /* SSL si DB_SSL=true, comme sur la plupart des PostgreSQL managés. Le certificat est TOUJOURS
     vérifié : sans quoi une interception de la connexion passerait inaperçue. Un certificat signé
     par une autorité privée se fait reconnaître par NODE_EXTRA_CA_CERTS (README), sans code. */
  ...(env.DB_SSL && {
    dialectOptions: {
      ssl: {
        require: true,
        rejectUnauthorized: true,
      },
    },
  }),
});

/* Vérifie que la base répond. Hors production, les modèles sont synchronisés avec elle
   (alter: true) : une colonne ajoutée à un modèle existe aussitôt en développement.
   ⚠ La PRODUCTION ne lance jamais de synchronisation : son schéma ne change que par un script SQL
   relu et passé à la main (dossier migrations/ du projet). */
export async function connectDatabase(): Promise<void> {
  await sequelize.authenticate();
  logger.info('Connexion à la base de données PostgreSQL établie.');

  if (!env.isProd) {
    await sequelize.sync({ alter: true });
    logger.info('Modèles synchronisés avec la base de données.');
  }
}

export default sequelize;
