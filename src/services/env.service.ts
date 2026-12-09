import { config } from 'dotenv';

/* Configuration de l'application, lue dans les variables d'environnement (fichier .env via dotenv).
   Le serveur refuse de démarrer si une variable requise manque : une erreur au lancement vaut
   mieux qu'une erreur silencieuse en cours d'exécution. */

// Silencieux : dotenv écrit sinon « injected env » sur la sortie d'erreur à chaque chargement, ce
// qui ajouterait une fausse erreur aux journaux à chaque démarrage.
config({ quiet: true });

// Lève une erreur bloquante si la variable est absente ou vide.
function required(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`Variable d'environnement requise manquante : ${key}.`);
  return value;
}

// Retourne la variable d'environnement, ou la valeur par défaut si elle est absente.
function optional(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

/* L'adresse locale d'un front, par défaut HORS production seulement. En production, une variable
   absente ferait créer des liens vers localhost sans un mot : elle reste vide, et la commande qui
   en a besoin refuse de créer un lien (commands/lien-mot-de-passe). */
const enProduction = (process.env.NODE_ENV ?? 'development') === 'production';
const adresseLocale = (url: string): string => (enProduction ? '' : url);

export const env = {
  NODE_ENV: optional('NODE_ENV', 'development'),
  PORT: parseInt(optional('PORT', '3000'), 10),
  HOST: optional('HOST', '0.0.0.0'),

  DB_HOST: optional('DB_HOST', 'localhost'),
  DB_PORT: parseInt(optional('DB_PORT', '5432'), 10),
  DB_NAME: required('DB_NAME'),
  DB_USER: required('DB_USER'),
  DB_PASSWORD: optional('DB_PASSWORD', ''),
  // Active SSL pour la connexion PostgreSQL (obligatoire sur AWS RDS en production).
  DB_SSL: optional('DB_SSL', 'false') === 'true',

  LOG_LEVEL: optional('LOG_LEVEL', 'info'),
  LOG_DIR: optional('LOG_DIR', 'logs'),

  // Origines autorisées pour CORS. Plusieurs origines possibles, séparées par des virgules.
  CORS_ORIGIN: required('CORS_ORIGIN')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  APP_KEY: required('APP_KEY'),

  // Adresse du front : le lien « choisir mon mot de passe » y mène. Le slash final est retiré :
  // on concatène ensuite un chemin, et « // » casserait le routage du front.
  FRONT_ADMIN_URL: optional('FRONT_ADMIN_URL', adresseLocale('http://localhost:5173')).replace(
    /\/+$/,
    ''
  ),

  JWT_SECRET: required('JWT_SECRET'),
  JWT_EXPIRES_IN: optional('JWT_EXPIRES_IN', '8h'),
  // Durée étendue appliquée quand « Se souvenir de moi » est coché à la connexion.
  JWT_REMEMBER_EXPIRES_IN: optional('JWT_REMEMBER_EXPIRES_IN', '30d'),

  /* Mot de passe de gestion (secret maître) exigé pour créer, modifier ou supprimer un
     administrateur, en plus du jeton. Stocké HACHÉ (bcrypt) et hors base : aucun administrateur
     ne peut le lire. Vide, la gestion des administrateurs est verrouillée
     (management-password.middleware). */
  ADMIN_MGMT_PASSWORD_HASH: optional('ADMIN_MGMT_PASSWORD_HASH', ''),

  get isDev() {
    return this.NODE_ENV === 'development';
  },
  get isProd() {
    return this.NODE_ENV === 'production';
  },
} as const;
