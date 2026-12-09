/* Tests du point d'entrée du serveur (src/server.ts) : séquence de démarrage, échec de
   démarrage et ARRÊT PROPRE.

   Ce fichier ne porte pas de logique métier, mais il porte ce qui se passe quand tout va mal :
   une base injoignable au lancement, un signal d'arrêt de l'orchestrateur (SIGTERM au
   redéploiement), une exception non capturée. Un `server.close()` oublié laisse les requêtes
   ouvertes se faire trancher net, et un `process.exit` mal câblé fait redémarrer le conteneur
   en boucle.

   Tout est doublé : aucune connexion, aucun port ouvert. Le module s'exécute au `require` (il
   appelle `start()` lui-même) ; les gestionnaires de signaux sont donc relus sur `process` après
   l'import, puis retirés pour ne pas fuir d'un test à l'autre. */

const ecouter = jest.fn().mockResolvedValue(undefined);
const fermer = jest.fn((rappel: () => void) => rappel());
const construireApplication = jest.fn().mockResolvedValue({ listen: ecouter, close: fermer });
const connecterBase = jest.fn().mockResolvedValue(undefined);
const chargerModeles = jest.fn();
const journal = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
const environnement: { PORT: number; HOST: string } = { PORT: 4321, HOST: '127.0.0.1' };

jest.mock('../src/models/index', () => {
  chargerModeles();
  return {};
});
jest.mock('../src/app', () => ({ buildApp: construireApplication }));
jest.mock('../src/services/db/database.service', () => ({
  __esModule: true,
  default: {},
  connectDatabase: connecterBase,
}));
jest.mock('../src/services/logger.service', () => ({ __esModule: true, default: journal }));
jest.mock('../src/services/env.service', () => ({ env: environnement }));

const SIGNAUX = ['uncaughtException', 'unhandledRejection', 'SIGTERM', 'SIGINT'] as const;

let sortie: jest.SpyInstance;
let gestionnairesInitiaux: Map<string, unknown[]>;

// Charge src/server.ts et laisse la séquence de démarrage se dérouler.
async function demarrerServeur(): Promise<void> {
  jest.isolateModules(() => {
    require('../src/server');
  });
  // Quelques tours de boucle : connexion à la base, construction, écoute, message.
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

// Les gestionnaires posés par le module pour un événement donné.
function gestionnaires(evenement: string): Array<(argument?: unknown) => void> {
  const poses = process.listeners(evenement as NodeJS.Signals);
  return poses.filter(
    (pose) => !(gestionnairesInitiaux.get(evenement) ?? []).includes(pose)
  ) as Array<(argument?: unknown) => void>;
}

// Le gestionnaire posé par le module pour un événement donné : il n'y en a qu'un.
function gestionnaire(evenement: string): (argument?: unknown) => void {
  const ajoutes = gestionnaires(evenement);
  expect(ajoutes).toHaveLength(1);
  return ajoutes[0];
}

beforeEach(() => {
  gestionnairesInitiaux = new Map(
    SIGNAUX.map((evenement) => [evenement, [...process.listeners(evenement)]])
  );
  ecouter.mockResolvedValue(undefined);
  connecterBase.mockResolvedValue(undefined);
  construireApplication.mockResolvedValue({ listen: ecouter, close: fermer });
  fermer.mockImplementation((rappel: () => void) => rappel());
  sortie = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
});

afterEach(() => {
  // Les gestionnaires posés par l'import ne doivent pas survivre au test : sans ce nettoyage,
  // un SIGTERM déclencherait tous les gestionnaires accumulés par les tests précédents.
  for (const evenement of SIGNAUX) {
    for (const pose of process.listeners(evenement)) {
      if (!(gestionnairesInitiaux.get(evenement) ?? []).includes(pose)) {
        process.removeListener(evenement, pose as (...args: unknown[]) => void);
      }
    }
  }
  sortie.mockRestore();
});

describe('séquence de démarrage', () => {
  it("connecte la base AVANT de construire l'application, puis écoute sur l'hôte configuré", async () => {
    await demarrerServeur();

    expect(connecterBase).toHaveBeenCalledTimes(1);
    expect(construireApplication).toHaveBeenCalledTimes(1);
    // L'ordre compte : une application qui écouterait avant la base répondrait sur des routes
    // qui n'ont pas de données.
    expect(connecterBase.mock.invocationCallOrder[0]).toBeLessThan(
      construireApplication.mock.invocationCallOrder[0]
    );
    expect(construireApplication.mock.invocationCallOrder[0]).toBeLessThan(
      ecouter.mock.invocationCallOrder[0]
    );
    expect(ecouter).toHaveBeenCalledWith({ port: 4321, host: '127.0.0.1' });
    expect(journal.info).toHaveBeenCalledWith('Serveur démarré.', {
      host: '127.0.0.1',
      port: 4321,
    });
    expect(journal.error).not.toHaveBeenCalled();
    expect(sortie).not.toHaveBeenCalled();
  });

  /* Les modèles sont chargés par le point d'entrée, AVANT la connexion : c'est ce qui les
     enregistre sur l'instance Sequelize, que la synchronisation de développement parcourt. Sans
     cet import, une base neuve démarrerait sans aucune table. */
  it('charge les modèles avant de connecter la base', async () => {
    await demarrerServeur();

    expect(chargerModeles).toHaveBeenCalledTimes(1);
    expect(chargerModeles.mock.invocationCallOrder[0]).toBeLessThan(
      connecterBase.mock.invocationCallOrder[0]
    );
  });

  it('sort en code 1 quand la base est injoignable, sans ouvrir de port', async () => {
    const panne = new Error('base injoignable');
    connecterBase.mockRejectedValueOnce(panne);

    await demarrerServeur();

    expect(construireApplication).not.toHaveBeenCalled();
    expect(ecouter).not.toHaveBeenCalled();
    expect(journal.error).toHaveBeenCalledWith('Échec du démarrage du serveur.', { error: panne });
    expect(sortie).toHaveBeenCalledWith(1);
    // Pas de message de démarrage : le journal ne doit pas annoncer un serveur mort.
    expect(journal.info).not.toHaveBeenCalled();
  });

  it("sort en code 1 quand la construction de l'application échoue", async () => {
    const panne = new Error('greffon refusé');
    construireApplication.mockRejectedValueOnce(panne);

    await demarrerServeur();

    expect(ecouter).not.toHaveBeenCalled();
    expect(journal.error).toHaveBeenCalledWith('Échec du démarrage du serveur.', { error: panne });
    expect(sortie).toHaveBeenCalledWith(1);
  });

  it("sort en code 1 quand l'écoute du port échoue", async () => {
    // Cas réel : port déjà pris par un conteneur précédent mal arrêté.
    const panne = new Error('EADDRINUSE');
    ecouter.mockRejectedValueOnce(panne);

    await demarrerServeur();

    expect(journal.error).toHaveBeenCalledWith('Échec du démarrage du serveur.', { error: panne });
    expect(sortie).toHaveBeenCalledWith(1);
    expect(journal.info).not.toHaveBeenCalled();
  });
});

describe('arrêt propre', () => {
  it('pose un seul gestionnaire par signal et par type d’erreur non gérée', async () => {
    await demarrerServeur();

    for (const evenement of SIGNAUX) expect(gestionnaires(evenement)).toHaveLength(1);
  });

  it.each([
    ['SIGTERM', 0],
    ['SIGINT', 0],
  ])('sur %s, ferme le serveur puis sort en code %i', async (signal, code) => {
    await demarrerServeur();

    gestionnaire(signal)();

    expect(journal.warn).toHaveBeenCalledWith(
      'Arrêt en cours : les requêtes ouvertes se terminent.',
      { motif: signal }
    );
    // Fermeture AVANT la sortie : c'est ce qui laisse les requêtes ouvertes se terminer lors
    // d'un redéploiement.
    expect(fermer).toHaveBeenCalledTimes(1);
    expect(sortie).toHaveBeenCalledTimes(1);
    expect(sortie).toHaveBeenCalledWith(code);
    expect(fermer.mock.invocationCallOrder[0]).toBeLessThan(sortie.mock.invocationCallOrder[0]);
  });

  /* La sortie attend la FIN de la fermeture : tant que des requêtes sont ouvertes, le processus
     ne quitte pas. C'est le rappel de close() qui sort, pas le signal. */
  it('ne sort pas tant que le serveur n’a pas fini de fermer', async () => {
    let finDeFermeture: () => void = () => undefined;
    fermer.mockImplementation((rappel: () => void) => {
      finDeFermeture = rappel;
    });
    await demarrerServeur();

    gestionnaire('SIGTERM')();
    expect(fermer).toHaveBeenCalledTimes(1);
    expect(sortie).not.toHaveBeenCalled();

    finDeFermeture();
    expect(sortie).toHaveBeenCalledWith(0);
  });

  it('sur une exception non capturée, journalise la cause, ferme et sort en code 1', async () => {
    await demarrerServeur();
    const erreur = new Error('boum');

    gestionnaire('uncaughtException')(erreur);

    expect(journal.error).toHaveBeenCalledWith('Exception non capturée.', { error: erreur });
    expect(journal.warn).toHaveBeenCalledWith(
      'Arrêt en cours : les requêtes ouvertes se terminent.',
      { motif: 'uncaughtException' }
    );
    expect(fermer).toHaveBeenCalledTimes(1);
    expect(sortie).toHaveBeenCalledWith(1);
  });

  it('sur une promesse rejetée non gérée, journalise la raison, ferme et sort en code 1', async () => {
    await demarrerServeur();

    gestionnaire('unhandledRejection')('raison brute');

    expect(journal.error).toHaveBeenCalledWith('Promesse rejetée non gérée.', {
      reason: 'raison brute',
    });
    expect(fermer).toHaveBeenCalledTimes(1);
    expect(sortie).toHaveBeenCalledWith(1);
  });

  it('sort directement quand le signal arrive AVANT que le serveur existe', async () => {
    // Fenêtre réelle : un SIGTERM pendant la connexion à la base. Il n'y a rien à fermer, et
    // attendre une fermeture impossible bloquerait l'arrêt du conteneur.
    connecterBase.mockReturnValueOnce(new Promise(() => {}));
    await demarrerServeur();
    expect(construireApplication).not.toHaveBeenCalled();

    gestionnaire('SIGTERM')();

    expect(fermer).not.toHaveBeenCalled();
    expect(sortie).toHaveBeenCalledWith(0);
  });

  it('sort en code 1 sur une erreur non gérée survenue avant que le serveur existe', async () => {
    connecterBase.mockReturnValueOnce(new Promise(() => {}));
    await demarrerServeur();

    gestionnaire('uncaughtException')(new Error('boum au démarrage'));

    expect(fermer).not.toHaveBeenCalled();
    expect(sortie).toHaveBeenCalledWith(1);
  });
});
