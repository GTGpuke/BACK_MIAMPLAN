/* Le service construit l'instance Sequelize AU CHARGEMENT du module, à partir de env.service :
   chaque cas recharge donc le module avec un environnement contrôlé. Sequelize est entièrement
   doublé : aucune connexion réelle n'est ouverte. */

// Déclarés avec var pour que jest.mock (hissé au sommet) puisse y accéder sans zone morte.
var mockEnv: Record<string, unknown>;
var mockAuthenticate: jest.Mock;
var mockSync: jest.Mock;
var mockSequelize: jest.Mock;

jest.mock('sequelize', () => {
  mockAuthenticate = jest.fn().mockResolvedValue(undefined);
  mockSync = jest.fn().mockResolvedValue(undefined);
  mockSequelize = jest
    .fn()
    .mockImplementation(() => ({ authenticate: mockAuthenticate, sync: mockSync }));
  return { Sequelize: mockSequelize };
});

jest.mock('../../src/services/env.service', () => ({ env: mockEnv }));

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { debug: jest.fn(), info: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));

type ServiceBase = typeof import('../../src/services/db/database.service');
type Journal = { debug: jest.Mock; info: jest.Mock };

const ENV_BASE = {
  DB_HOST: 'localhost',
  DB_PORT: 5432,
  DB_NAME: 'miamplan_test',
  DB_USER: 'utilisateur_test',
  DB_PASSWORD: 'motdepasse_test',
  DB_SSL: false,
  isProd: false,
};

// Recharge le service avec l'environnement demandé, et rend le module, le journal doublé et les
// options passées au constructeur Sequelize.
function charger(surcharges: Record<string, unknown> = {}): {
  service: ServiceBase;
  logger: Journal;
  options: Record<string, unknown>;
} {
  jest.resetModules();
  mockEnv = { ...ENV_BASE, ...surcharges };
  const service = require('../../src/services/db/database.service') as ServiceBase;
  const logger = (require('../../src/services/logger.service') as { default: Journal }).default;
  return { service, logger, options: mockSequelize.mock.calls[0][0] };
}

describe('database.service', () => {
  describe("construction de l'instance", () => {
    it("reprend les paramètres de connexion de l'environnement, toujours en PostgreSQL", () => {
      const { options } = charger();

      expect(options).toMatchObject({
        host: 'localhost',
        port: 5432,
        database: 'miamplan_test',
        username: 'utilisateur_test',
        password: 'motdepasse_test',
        dialect: 'postgres',
        quoteIdentifiers: true,
      });
    });

    it('configure le pool de connexions et désactive les horodatages par défaut', () => {
      const { options } = charger();

      expect(options.pool).toEqual({ max: 25, min: 2, acquire: 30000, idle: 10000 });
      expect(options.define).toEqual({ timestamps: false, underscored: false });
    });

    it('laisse SSL désactivé quand DB_SSL est faux', () => {
      const { options } = charger({ DB_SSL: false });

      expect(options.dialectOptions).toBeUndefined();
    });

    it('active SSL en vérifiant le certificat quand DB_SSL est vrai', () => {
      const { options } = charger({ DB_SSL: true });

      expect(options.dialectOptions).toEqual({
        ssl: { require: true, rejectUnauthorized: true },
      });
    });

    it('journalise les requêtes SQL au niveau debug, en développement', () => {
      const { logger, options } = charger({ isDev: true });

      (options.logging as (sql: string) => void)('SELECT 1');

      expect(logger.debug).toHaveBeenCalledWith('SELECT 1');
    });

    // Une requête porte les valeurs de ses conditions : hors développement, aucune ne s'écrit.
    it('ne journalise aucune requête SQL hors développement', () => {
      const { options } = charger({ isDev: false });

      expect(options.logging).toBe(false);
    });

    it("expose l'instance Sequelize en export par défaut", () => {
      const { service } = charger();

      expect(service.default).toEqual(
        expect.objectContaining({ authenticate: expect.any(Function), sync: expect.any(Function) })
      );
      expect(mockSequelize).toHaveBeenCalledTimes(1);
    });
  });

  describe('connectDatabase', () => {
    it('valide la connexion puis synchronise les modèles hors production', async () => {
      const { service, logger } = charger({ isProd: false });

      await service.connectDatabase();

      expect(mockAuthenticate).toHaveBeenCalledTimes(1);
      expect(mockSync).toHaveBeenCalledWith({ alter: true });
      expect(logger.info).toHaveBeenCalledWith(
        'Connexion à la base de données PostgreSQL établie.'
      );
      expect(logger.info).toHaveBeenCalledWith('Modèles synchronisés avec la base de données.');
    });

    // Le schéma de production ne change que par un script SQL relu et passé à la main.
    it('ne synchronise jamais les modèles en production', async () => {
      const { service, logger } = charger({ isProd: true });

      await service.connectDatabase();

      expect(mockAuthenticate).toHaveBeenCalledTimes(1);
      expect(mockSync).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledTimes(1);
    });

    it("propage l'échec d'authentification sans rien synchroniser", async () => {
      const { service, logger } = charger();
      mockAuthenticate.mockRejectedValueOnce(new Error('connexion refusée'));

      await expect(service.connectDatabase()).rejects.toThrow('connexion refusée');

      expect(mockSync).not.toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalled();
    });

    it("propage l'échec de la synchronisation", async () => {
      const { service } = charger();
      mockSync.mockRejectedValueOnce(new Error('colonne refusée'));

      await expect(service.connectDatabase()).rejects.toThrow('colonne refusée');
    });
  });
});
