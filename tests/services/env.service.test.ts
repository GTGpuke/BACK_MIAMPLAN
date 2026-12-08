/* Le service lit process.env AU CHARGEMENT du module : chaque cas recharge donc le module
   (jest.resetModules) avec un environnement contrôlé. dotenv est neutralisé pour que le test
   ne dépende jamais d'un fichier .env local. */

jest.mock('dotenv', () => ({ config: jest.fn() }));

type ServiceEnv = typeof import('../../src/services/env.service');

function charger(): ServiceEnv['env'] {
  return (require('../../src/services/env.service') as ServiceEnv).env;
}

describe('env.service', () => {
  const ENV_INITIAL = process.env;

  beforeEach(() => {
    jest.resetModules();
    // Copie de travail : les suppressions et les écritures du test ne touchent pas l'original.
    process.env = { ...ENV_INITIAL };
  });

  afterAll(() => {
    process.env = ENV_INITIAL;
  });

  describe('variables requises', () => {
    it.each(['DB_NAME', 'DB_USER', 'CORS_ORIGIN', 'APP_KEY', 'JWT_SECRET'])(
      'refuse de se charger quand %s est absente',
      (variable) => {
        delete process.env[variable];

        expect(() => charger()).toThrow(`Variable d'environnement requise manquante : ${variable}`);
      }
    );

    it('refuse de se charger quand une variable requise est vide', () => {
      process.env.JWT_SECRET = '';

      expect(() => charger()).toThrow("Variable d'environnement requise manquante : JWT_SECRET");
    });
  });

  it('charge le fichier .env en silence, sans écrire sur la sortie d’erreur au démarrage', () => {
    charger();
    const { config } = require('dotenv') as { config: jest.Mock };

    expect(config).toHaveBeenCalledWith({ quiet: true });
  });

  describe('valeurs par défaut des variables facultatives', () => {
    it('retient le port, l’hôte et la base locale quand rien n’est renseigné', () => {
      for (const variable of ['PORT', 'HOST', 'DB_HOST', 'DB_PORT', 'DB_PASSWORD', 'DB_SSL']) {
        delete process.env[variable];
      }

      const env = charger();

      expect(env.PORT).toBe(3000);
      expect(env.HOST).toBe('0.0.0.0');
      expect(env.DB_HOST).toBe('localhost');
      expect(env.DB_PORT).toBe(5432);
      expect(env.DB_PASSWORD).toBe('');
      expect(env.DB_SSL).toBe(false);
    });

    it('retient le niveau info, le dossier logs et les durées de session par défaut', () => {
      for (const variable of [
        'LOG_LEVEL',
        'LOG_DIR',
        'JWT_EXPIRES_IN',
        'JWT_REMEMBER_EXPIRES_IN',
      ]) {
        delete process.env[variable];
      }

      const env = charger();

      expect(env.LOG_LEVEL).toBe('info');
      expect(env.LOG_DIR).toBe('logs');
      expect(env.JWT_EXPIRES_IN).toBe('8h');
      expect(env.JWT_REMEMBER_EXPIRES_IN).toBe('30d');
    });

    /* Fermé par défaut : sans empreinte, la gestion des administrateurs est verrouillée
       (management-password.middleware), jamais ouverte. */
    it('laisse vide le mot de passe de gestion quand il n’est pas configuré', () => {
      delete process.env.ADMIN_MGMT_PASSWORD_HASH;

      expect(charger().ADMIN_MGMT_PASSWORD_HASH).toBe('');
    });
  });

  describe('valeurs lues dans l’environnement', () => {
    it('convertit les ports en nombres et DB_SSL en booléen', () => {
      process.env.PORT = '8080';
      process.env.DB_PORT = '6543';
      process.env.DB_SSL = 'true';

      const env = charger();

      expect(env.PORT).toBe(8080);
      expect(env.DB_PORT).toBe(6543);
      expect(env.DB_SSL).toBe(true);
    });

    // Seule la valeur exacte « true » active SSL : « 1 » ou « oui » ne l'activent pas.
    it('n’active SSL que sur la valeur exacte « true »', () => {
      process.env.DB_SSL = '1';

      expect(charger().DB_SSL).toBe(false);
    });

    it('découpe CORS_ORIGIN en liste d’origines (virgules, espaces rognés, vides ignorés)', () => {
      process.env.CORS_ORIGIN = 'http://localhost:5173, http://localhost:5174,,';

      expect(charger().CORS_ORIGIN).toEqual(['http://localhost:5173', 'http://localhost:5174']);
    });

    it('reprend telles quelles les valeurs fournies', () => {
      process.env.HOST = '127.0.0.1';
      process.env.LOG_LEVEL = 'debug';
      process.env.JWT_EXPIRES_IN = '1h';
      process.env.ADMIN_MGMT_PASSWORD_HASH = '$2b$12$empreinte';

      const env = charger();

      expect(env.HOST).toBe('127.0.0.1');
      expect(env.LOG_LEVEL).toBe('debug');
      expect(env.JWT_EXPIRES_IN).toBe('1h');
      expect(env.ADMIN_MGMT_PASSWORD_HASH).toBe('$2b$12$empreinte');
    });
  });

  describe('adresse du front admin', () => {
    /* En production, pas d'adresse locale par défaut : une variable absente ferait créer des
       liens vers localhost sans un mot. Elle reste vide, et la commande qui en a besoin refuse
       de créer un lien (commands/lien-mot-de-passe). */
    it('reste vide en production quand elle n’est pas renseignée', () => {
      process.env.NODE_ENV = 'production';
      delete process.env.FRONT_ADMIN_URL;

      expect(charger().FRONT_ADMIN_URL).toBe('');
    });

    it('retombe sur l’adresse locale hors production', () => {
      process.env.NODE_ENV = 'development';
      delete process.env.FRONT_ADMIN_URL;

      expect(charger().FRONT_ADMIN_URL).toBe('http://localhost:5173');
    });

    // Sans NODE_ENV, le serveur se comporte comme en développement : l'adresse locale reste.
    it('retombe sur l’adresse locale quand NODE_ENV n’est pas renseigné', () => {
      delete process.env.NODE_ENV;
      delete process.env.FRONT_ADMIN_URL;

      const env = charger();

      expect(env.NODE_ENV).toBe('development');
      expect(env.FRONT_ADMIN_URL).toBe('http://localhost:5173');
    });

    it('perd son slash final : un « // » casserait le routage du front', () => {
      process.env.FRONT_ADMIN_URL = 'https://admin.exemple.invalid///';

      expect(charger().FRONT_ADMIN_URL).toBe('https://admin.exemple.invalid');
    });

    it('garde en production l’adresse renseignée', () => {
      process.env.NODE_ENV = 'production';
      process.env.FRONT_ADMIN_URL = 'https://admin.exemple.invalid';

      expect(charger().FRONT_ADMIN_URL).toBe('https://admin.exemple.invalid');
    });
  });

  describe('isDev et isProd', () => {
    it.each([
      ['development', true, false],
      ['production', false, true],
      // L'environnement de test n'est ni l'un ni l'autre : ni journaux bavards, ni règles de prod.
      ['test', false, false],
    ])('en « %s » : isDev %s, isProd %s', (nodeEnv, isDev, isProd) => {
      process.env.NODE_ENV = nodeEnv;

      const env = charger();

      expect(env.isDev).toBe(isDev);
      expect(env.isProd).toBe(isProd);
    });
  });
});
