import fs from 'node:fs';
import path from 'node:path';
import winston from 'winston';
import { env } from './env.service';

/* Journalisation de l'application (Winston).
   En développement : console colorisée, avec l'heure.
   En production : console en JSON, et deux fichiers (error.log, combined.log).
   En test : tout est muet, pour ne pas polluer la sortie de Jest.
   L'environnement se lit dans env.service, comme partout : c'est aussi ce qui garantit que le
   .env est chargé avant que le journal ne le lise. */

const IS_TEST = env.NODE_ENV === 'test';

if (!IS_TEST) {
  fs.mkdirSync(env.LOG_DIR, { recursive: true });
}

/* Une erreur passée en métadonnée ne s'écrit que par son MESSAGE. Écrite telle quelle, elle
   perdrait justement son message et sa pile (non énumérables), et garderait ses champs
   énumérables : une erreur Sequelize y porte la requête SQL et ses paramètres, donc des valeurs
   saisies, parfois une empreinte de mot de passe. Posé ici, le filtre couvre chaque appel. */
const motifDesErreurs = winston.format((info) => {
  for (const [cle, valeur] of Object.entries(info)) {
    if (valeur instanceof Error) info[cle] = valeur.message;
  }
  return info;
});

// Format lisible pour la console, en développement.
const consoleFormat = winston.format.combine(
  motifDesErreurs(),
  winston.format.colorize(),
  winston.format.timestamp({ format: 'HH:mm:ss' }),
  winston.format.printf(({ timestamp, level, message, ...meta }) => {
    const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
    return `[${timestamp}] ${level}: ${message}${metaStr}`;
  })
);

// Format JSON structuré, pour les fichiers et la console de production.
const fileFormat = winston.format.combine(
  motifDesErreurs(),
  winston.format.timestamp(),
  winston.format.errors({ stack: true }),
  winston.format.json()
);

const logger = winston.createLogger({
  level: env.LOG_LEVEL,
  transports: [
    new winston.transports.Console({
      format: env.isDev ? consoleFormat : fileFormat,
      silent: IS_TEST,
    }),
    ...(!IS_TEST
      ? [
          new winston.transports.File({
            filename: path.join(env.LOG_DIR, 'error.log'),
            level: 'error',
            format: fileFormat,
          }),
          new winston.transports.File({
            filename: path.join(env.LOG_DIR, 'combined.log'),
            format: fileFormat,
          }),
        ]
      : []),
  ],
});

export default logger;
