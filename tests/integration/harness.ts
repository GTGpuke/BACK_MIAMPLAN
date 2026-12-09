import bcrypt from 'bcrypt';
import type { FastifyInstance } from 'fastify';
import jwt from 'jsonwebtoken';
import { ID_ADMIN } from './doublures';

/* Banc d'intégration HTTP : la VRAIE application Fastify (app.ts) est construite et interrogée
   par injection, sans réseau ni base. Ce que ces tests couvrent et qu'aucun test de contrôleur
   ne peut voir :
     • l'assemblage réel (ordre des greffons, portée du hook de clé applicative, préfixes) ;
     • les middlewares d'authentification traversés avec de VRAIS jetons signés ;
     • la VALIDATION par les schémas d'entrée (corps, paramètres, chaîne de requête) ;
     • la SÉRIALISATION par les schémas de réponse : un champ absent du schéma disparaît de la
       réponse en silence, et un type divergent provoque un 500 à la sérialisation ;
     • la normalisation des erreurs par le gestionnaire global ({ error: string }).

   Seuls la base de données et le journal sont doublés : tout le reste est le code de production,
   bcrypt et jsonwebtoken compris. */

/* ── Doublures des frontières externes ────────────────────────────────────────────────────────
   Sequelize n'ouvre AUCUNE connexion : l'instance partagée est remplacée par un objet minimal
   (authenticate pour /health, transaction pour les écritures en plusieurs tables, qui exécute le
   travail aussitôt avec une transaction factice), et les modèles par des doublures pilotées test
   par test. */
jest.mock('../../src/services/db/database.service', () => ({
  __esModule: true,
  default: {
    authenticate: jest.fn().mockResolvedValue(undefined),
    transaction: jest.fn(async (travail: (transaction: object) => Promise<unknown>) =>
      travail({ factice: true })
    ),
  },
  connectDatabase: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));

jest.mock('../../src/models/index', () => ({
  Admin: {
    findAll: jest.fn(),
    findByPk: jest.fn(),
    findOne: jest.fn(),
    count: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    destroy: jest.fn(),
  },
  // Historique : la route le lit, le service d'écriture y insère, jamais rien d'autre.
  EntityHistory: { create: jest.fn(), findAll: jest.fn(), count: jest.fn() },
  Food: { findAndCountAll: jest.fn(), findByPk: jest.fn(), create: jest.fn(), count: jest.fn() },
  FoodConversion: { count: jest.fn(), create: jest.fn(), findOne: jest.fn() },
  Recipe: {
    // Historique : brancherHistorique() retire puis pose ses hooks sur l'entité suivie, au montage.
    addHook: jest.fn(),
    removeHook: jest.fn(),
    count: jest.fn(),
    findAll: jest.fn(),
    findByPk: jest.fn(),
    create: jest.fn(),
    // Écritures de masse : le contrôleur ne doit jamais les appeler (elles ne laissent aucune
    // trace dans l'historique). Présentes pour que les tests puissent le vérifier.
    update: jest.fn(),
    destroy: jest.fn(),
  },
  // Les lignes d'une recette se remplacent en masse : elles ne sont pas suivies (trace-recette.service).
  RecipeIngredient: { findAll: jest.fn(), destroy: jest.fn(), bulkCreate: jest.fn() },
  RecipeStep: { destroy: jest.fn(), bulkCreate: jest.fn() },
}));

// Chargés APRÈS les doublures : app.ts tire tout le projet.
const { buildApp } = require('../../src/app') as typeof import('../../src/app');
const { env } =
  require('../../src/services/env.service') as typeof import('../../src/services/env.service');
const limites =
  require('../../src/services/auth/limite-essais.store') as typeof import('../../src/services/auth/limite-essais.store');

// La clé applicative et le secret de signature viennent de tests/setup.env.ts : les tests
// signent donc de vrais jetons, acceptés par le vrai middleware.
export const CLE_APPLICATIVE = process.env.APP_KEY as string;
const SECRET_JWT = process.env.JWT_SECRET as string;

// L'administrateur des jetons de test, déclaré avec les autres identifiants (doublures).
export { ID_ADMIN };

// Jeton signé exactement comme en production (HS256, mêmes revendications).
export function signerJeton(revendications: Record<string, unknown> = {}): string {
  return jwt.sign(
    {
      sub: ID_ADMIN,
      email: 'camille.rousseau@exemple.invalid',
      name: 'Camille Rousseau',
      type: 'admin',
      ...revendications,
    },
    SECRET_JWT,
    { algorithm: 'HS256' }
  );
}

// En-têtes d'un appel : la clé applicative, et le jeton d'un administrateur si on le demande.
export function entetes(type?: 'admin', revendications?: Record<string, unknown>) {
  return {
    'x-app-key': CLE_APPLICATIVE,
    ...(type ? { authorization: `Bearer ${signerJeton(revendications)}` } : {}),
  };
}

/* ── Configuration imposée ──────────────────────────────────────────────────────────────────
   Le vrai env.service est chargé : ce qui change le chemin pris par le code est IMPOSÉ ici, sur
   l'objet lui-même, pour que la suite mesure la même chose sur un poste configuré et en CI. */
export const configuration = env as unknown as {
  NODE_ENV: string;
  CORS_ORIGIN: string[];
  FRONT_ADMIN_URL: string;
  ADMIN_MGMT_PASSWORD_HASH: string;
  readonly isProd: boolean;
};

// Le mot de passe de gestion des tests, et son empreinte (coût réduit : seule la suite l'emploie).
const MOT_DE_PASSE_DE_GESTION = 'Secret-De-Gestion-1!';
export const EMPREINTE_DE_GESTION = bcrypt.hashSync(MOT_DE_PASSE_DE_GESTION, 4);
export const ADRESSE_DU_FRONT = 'https://admin.exemple.invalid';

// Ni développement, ni production (documentation absente) : les cas qui en dépendent changent
// cette valeur eux-mêmes, puis la remettent.
configuration.NODE_ENV = 'test';
configuration.FRONT_ADMIN_URL = ADRESSE_DU_FRONT;
configuration.ADMIN_MGMT_PASSWORD_HASH = EMPREINTE_DE_GESTION;

// En-têtes d'une mutation sur les comptes administrateurs : jeton ET mot de passe de gestion.
export function entetesGestion(motDePasse: string = MOT_DE_PASSE_DE_GESTION) {
  return { ...entetes('admin'), 'x-management-password': motDePasse };
}

/* Les limites d'essais vivent en mémoire, pour tout le fichier de test : sans remise à zéro, les
   échecs d'un test bloqueraient le suivant en 429. */
export function reinitialiserLimites(): void {
  limites.essaisConnexion.vider();
  limites.essaisGestion.vider();
  limites.essaisMotDePasseActuel.vider();
}

// Application construite UNE fois par fichier de test (l'assemblage est coûteux : greffons,
// Swagger, schémas). Les doublures de modèles sont, elles, réinitialisées entre les tests.
let application: FastifyInstance | undefined;

export async function obtenirApplication(): Promise<FastifyInstance> {
  if (!application) application = await buildApp();
  await application.ready();
  return application;
}

export async function fermerApplication(): Promise<void> {
  if (application) {
    await application.close();
    application = undefined;
  }
}

// Une application NEUVE, pour les cas qui dépendent de la configuration lue au montage
// (documentation absente en production). À fermer par l'appelant.
export async function construireApplication(): Promise<FastifyInstance> {
  const neuve = await buildApp();
  await neuve.ready();
  return neuve;
}

// Accès typé aux doublures.
export const modeles = jest.requireMock('../../src/models/index') as Record<
  string,
  Record<string, jest.Mock>
>;

export const baseDeDonnees = (
  jest.requireMock('../../src/services/db/database.service') as {
    default: { authenticate: jest.Mock; transaction: jest.Mock };
  }
).default;

export const journal = (
  jest.requireMock('../../src/services/logger.service') as {
    default: Record<'error' | 'info' | 'warn' | 'debug', jest.Mock>;
  }
).default;

/* Les motifs des refus de validation du test en cours, dans l'ordre des requêtes. La réponse ne
   dit que REQUETE_INVALIDE (routes/schemas) : le motif précis, qui nomme le champ, ne se lit que
   dans le journal. */
export function motifsRefuses(): string[] {
  return journal.warn.mock.calls
    .filter(([message]) => message === 'Requête refusée par la validation de schéma.')
    .map(([, contexte]) => (contexte as { motif: string }).motif);
}
