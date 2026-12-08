import fs from 'node:fs';
import path from 'node:path';
import type * as winstonTypes from 'winston';

/* Le service de journalisation est doublé dans tout le reste de la suite : ce fichier l'importe
   pour de vrai, afin de vérifier la composition des transports Winston selon l'environnement.
   Trois précautions :
   • le service lit l'environnement AU CHARGEMENT, par env.service : chaque cas recharge donc les
     deux modules ;
   • dotenv est doublé : rechargé, env.service relirait sinon le .env du poste, et une variable
     que le cas retire (LOG_LEVEL, LOG_DIR) y reprendrait la valeur du poste ;
   • le vrai transport Fichier de Winston ouvre son flux dès sa construction (il créerait
     logs/error.log sur le disque) : il est remplacé par un transport Console silencieux qui
     mémorise les options reçues, et fs.mkdirSync est espionné pour qu'aucun dossier ne soit
     créé. */
jest.mock('dotenv', () => ({ config: jest.fn() }));

type ServiceLogger = typeof import('../../src/services/logger.service');
type OptionsFichier = winstonTypes.transports.FileTransportOptions;

// Options reçues par chaque transport « Fichier » factice, dans l'ordre de construction.
let optionsFichiers: OptionsFichier[] = [];

// Recharge le service avec l'environnement demandé (undefined : variable supprimée).
function chargerService(variables: Record<string, string | undefined>): ServiceLogger {
  for (const [cle, valeur] of Object.entries(variables)) {
    if (valeur === undefined) delete process.env[cle];
    else process.env[cle] = valeur;
  }

  jest.resetModules();
  optionsFichiers = [];

  const winston = require('winston') as typeof winstonTypes;
  const ConsoleReel = winston.transports.Console;
  class FichierFactice extends ConsoleReel {
    constructor(options: OptionsFichier) {
      super({ format: options.format, level: options.level, silent: true });
      optionsFichiers.push(options);
    }
  }
  Object.defineProperty(winston.transports, 'File', {
    configurable: true,
    enumerable: true,
    value: FichierFactice,
  });

  return require('../../src/services/logger.service');
}

// Applique le format d'un transport à une entrée de journal et rend la ligne produite.
function formater(
  transport: winstonTypes.transport,
  info: { level: string; message: string } & Record<string, unknown>
): string {
  const format = transport.format;
  if (!format) throw new Error('Transport sans format');
  // Winston pose Symbol.for('level') au moment de l'écriture : le format colorize s'en sert
  // pour retrouver la couleur du niveau, il faut donc le reproduire ici.
  const entree = { ...info, [Symbol.for('level')]: info.level };
  const resultat = format.transform(entree as Parameters<typeof format.transform>[0]);
  return String((resultat as Record<symbol, unknown>)[Symbol.for('message')]);
}

describe('logger.service', () => {
  const ENV_INITIAL = process.env;
  let mkdirSync: jest.SpyInstance;

  beforeEach(() => {
    // Copie de travail : les écritures du test ne touchent pas l'original.
    process.env = { ...ENV_INITIAL };
    mkdirSync = jest.spyOn(fs, 'mkdirSync').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = ENV_INITIAL;
  });

  describe('en environnement de test', () => {
    it('reste totalement silencieux : une seule console muette, aucun fichier', () => {
      const service = chargerService({ NODE_ENV: 'test' });

      expect(service.default.transports).toHaveLength(1);
      expect(service.default.transports[0].silent).toBe(true);
      expect(optionsFichiers).toEqual([]);
    });

    /* Le contrôle POSITIF de cet espion est plus bas : hors environnement de test, le dossier
       EST créé. Le couple des deux prouve que l'espion fonctionne, donc que cette absence
       d'appel a un sens. */
    it('ne crée jamais le dossier des journaux', () => {
      chargerService({ NODE_ENV: 'test' });

      expect(mkdirSync).not.toHaveBeenCalled();
    });
  });

  describe('en développement', () => {
    it('crée le dossier des journaux et branche la console plus les deux fichiers', () => {
      const service = chargerService({ NODE_ENV: 'development', LOG_DIR: 'journaux' });

      expect(mkdirSync).toHaveBeenCalledWith('journaux', { recursive: true });
      expect(service.default.transports).toHaveLength(3);
      expect(service.default.transports[0].silent).toBe(false);
      expect(optionsFichiers.map((options) => options.filename)).toEqual([
        path.join('journaux', 'error.log'),
        path.join('journaux', 'combined.log'),
      ]);
    });

    it('réserve le premier fichier aux erreurs et laisse le second à tous les niveaux', () => {
      chargerService({ NODE_ENV: 'development' });

      expect(optionsFichiers[0].level).toBe('error');
      expect(optionsFichiers[1].level).toBeUndefined();
    });

    it('utilise le dossier logs par défaut quand LOG_DIR est absent', () => {
      chargerService({ NODE_ENV: 'development', LOG_DIR: undefined });

      expect(mkdirSync).toHaveBeenCalledWith('logs', { recursive: true });
      expect(optionsFichiers[0].filename).toBe(path.join('logs', 'error.log'));
    });

    it('formate la console en texte court, avec l’heure et les métadonnées', () => {
      const service = chargerService({ NODE_ENV: 'development' });

      const ligne = formater(service.default.transports[0], {
        level: 'info',
        message: 'Article créé.',
        id: 12,
      });

      expect(ligne).toMatch(/^\[\d{2}:\d{2}:\d{2}\] /);
      expect(ligne).toContain(': Article créé. {"id":12}');
    });

    it('écrit une erreur en console par son seul message', () => {
      const service = chargerService({ NODE_ENV: 'development' });

      const ligne = formater(service.default.transports[0], {
        level: 'error',
        message: 'Erreur login.',
        error: new Error('connexion perdue'),
      });

      expect(ligne).toContain(': Erreur login. {"error":"connexion perdue"}');
    });

    it('omet le bloc de métadonnées quand il n’y en a aucune', () => {
      const service = chargerService({ NODE_ENV: 'development' });

      const ligne = formater(service.default.transports[0], {
        level: 'info',
        message: 'démarrage',
      });

      expect(ligne).toMatch(/^\[\d{2}:\d{2}:\d{2}\] /);
      expect(ligne).toContain(': démarrage');
      expect(ligne).not.toContain('{');
    });

    it('traite un NODE_ENV absent comme du développement', () => {
      const service = chargerService({ NODE_ENV: undefined });

      expect(mkdirSync).toHaveBeenCalled();
      expect(service.default.transports).toHaveLength(3);
      expect(
        formater(service.default.transports[0], { level: 'info', message: 'sans NODE_ENV' })
      ).toMatch(/^\[\d{2}:\d{2}:\d{2}\] /);
    });
  });

  describe('en production', () => {
    it('formate la console en JSON structuré, comme les fichiers', () => {
      const service = chargerService({ NODE_ENV: 'production' });

      const ligne = formater(service.default.transports[0], {
        level: 'error',
        message: 'Erreur createArticle.',
        id: 7,
      });

      expect(JSON.parse(ligne)).toMatchObject({
        level: 'error',
        message: 'Erreur createArticle.',
        id: 7,
        timestamp: expect.any(String),
      });
    });

    it("n'écrit une erreur que par son message, sans la requête SQL ni ses paramètres", () => {
      const service = chargerService({ NODE_ENV: 'production' });
      // Une erreur de base porte ces deux champs énumérables, comme celles de Sequelize.
      const panne = Object.assign(new Error('connexion perdue'), {
        sql: 'UPDATE "admin" SET "password_hash"=$1',
        parameters: ['$2b$12$empreinte'],
      });

      const ligne = formater(service.default.transports[0], {
        level: 'error',
        message: 'Erreur updateAdmin.',
        error: panne,
      });

      expect(JSON.parse(ligne)).toMatchObject({ error: 'connexion perdue' });
      expect(ligne).not.toContain('password_hash');
      expect(ligne).not.toContain('$2b$12$');
    });

    it('écrit aussi les deux fichiers, au même format que la console', () => {
      const service = chargerService({ NODE_ENV: 'production' });

      expect(mkdirSync).toHaveBeenCalledWith('logs', { recursive: true });
      expect(optionsFichiers).toHaveLength(2);
      for (const options of optionsFichiers) {
        expect(options.format).toBe(service.default.transports[0].format);
      }
    });
  });

  describe('niveau de journalisation', () => {
    it('retient le niveau info par défaut', () => {
      const service = chargerService({ NODE_ENV: 'test', LOG_LEVEL: undefined });

      expect(service.default.level).toBe('info');
    });

    it('respecte le niveau imposé par LOG_LEVEL', () => {
      const service = chargerService({ NODE_ENV: 'test', LOG_LEVEL: 'debug' });

      expect(service.default.level).toBe('debug');
    });
  });
});
