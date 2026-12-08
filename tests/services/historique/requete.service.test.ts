import Fastify, { type FastifyInstance } from 'fastify';

jest.mock('../../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

jest.mock('../../../src/models/index', () => ({
  EntityHistory: { create: jest.fn() },
}));

import {
  auteurCourant,
  definirAuteurCourant,
  gesteCourant,
} from '../../../src/services/historique/contexte-auteur.service';
import { enregistrer } from '../../../src/services/historique/historique.service';
import { brancherHistoriqueDesRequetes } from '../../../src/services/historique/requete.service';

/* Le contexte d'historique d'une requête, sur une vraie application Fastify : ouvert à l'entrée,
   terminé à la fin, où les modifications d'une même fiche s'écrivent en UNE ligne. Les routes de
   test font ce que font les hooks Sequelize pendant un enregistrement : une trace par écriture. */

// biome-ignore lint/suspicious/noExplicitAny: accès aux mocks Jest
const { EntityHistory } = jest.requireMock('../../../src/models/index') as any;

const OPERATION = '11111111-2222-3333-4444-555555555555';
const ADMIN = { type: 'admin' as const, id: 'a1' };

// L'écriture part après la réponse : on attend qu'elle ait eu lieu, sans délai fixe.
async function ecritures(nombre: number): Promise<void> {
  for (let i = 0; i < 200 && EntityHistory.create.mock.calls.length < nombre; i++) {
    await new Promise((fin) => setImmediate(fin));
  }
}

// Laisse passer quelques tours de boucle : ce qui devait s'écrire après la réponse l'a été.
async function laisserFinir(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((fin) => setImmediate(fin));
}

let app: FastifyInstance;
// Le nombre de lignes d'historique déjà écrites au moment où chaque réponse part.
let ecrituresALEnvoi: number[];

beforeEach(async () => {
  jest.clearAllMocks();
  EntityHistory.create.mockResolvedValue({});
  ecrituresALEnvoi = [];
  app = Fastify();
  app.addHook('onSend', async () => {
    ecrituresALEnvoi.push(EntityHistory.create.mock.calls.length);
  });
  // Une porte posée AVANT le contexte, comme la clé applicative de l'application réelle : une
  // requête qu'elle refuse n'atteint jamais l'ouverture du contexte.
  app.addHook('onRequest', async (request, reply) => {
    if (request.headers['x-refuse']) return reply.status(401).send({ error: 'Refusée.' });
  });
  brancherHistoriqueDesRequetes(app);
  app.post('/enregistrer', async () => {
    definirAuteurCourant(ADMIN);
    for (const champ of ['name', 'price', 'comment']) {
      void enregistrer('article', 42, 'updated', { [champ]: { avant: 1, apres: 2 } });
    }
    return { ok: true };
  });
  app.post('/panne', async () => {
    definirAuteurCourant(ADMIN);
    void enregistrer('article', 42, 'updated', { name: { avant: 1, apres: 2 } });
    void enregistrer('article', 42, 'updated', { price: { avant: 1, apres: 2 } });
    throw new Error('Panne après écriture.');
  });
  app.get('/contexte', async () => ({
    auteur: auteurCourant(),
    geste: gesteCourant() !== null,
  }));
  await app.ready();
});

afterEach(() => app.close());

describe('requete.service', () => {
  it('écrit les modifications d’une même fiche en une seule ligne, avec son geste', async () => {
    const reponse = await app.inject({
      method: 'POST',
      url: '/enregistrer',
      headers: { 'x-operation-id': OPERATION },
    });
    await ecritures(1);

    expect(reponse.statusCode).toBe(200);
    expect(EntityHistory.create).toHaveBeenCalledTimes(1);
    expect(EntityHistory.create).toHaveBeenCalledWith({
      entity_type: 'article',
      entity_id: '42',
      action: 'updated',
      changes: {
        name: { avant: 1, apres: 2 },
        price: { avant: 1, apres: 2 },
        comment: { avant: 1, apres: 2 },
      },
      author_type: 'admin',
      author_id: 'a1',
      operation_id: OPERATION,
    });
  });

  // La réponse est déjà partie quand l'écriture a lieu : elle ne la retarde pas.
  it('n’écrit qu’après la réponse, jamais pendant le traitement', async () => {
    await app.inject({ method: 'POST', url: '/enregistrer' });
    await ecritures(1);

    expect(ecrituresALEnvoi).toEqual([0]);
    expect(EntityHistory.create).toHaveBeenCalledTimes(1);
  });

  // Ce qui a été écrit en base avant la panne s'est réellement produit : sa trace doit rester.
  it('écrit aussi ce qu’une requête en échec avait modifié avant sa panne', async () => {
    const reponse = await app.inject({ method: 'POST', url: '/panne' });
    await ecritures(1);

    expect(reponse.statusCode).toBe(500);
    expect(EntityHistory.create).toHaveBeenCalledTimes(1);
    expect(EntityHistory.create.mock.calls[0][0].changes).toEqual({
      name: { avant: 1, apres: 2 },
      price: { avant: 1, apres: 2 },
    });
    expect(EntityHistory.create.mock.calls[0][0].operation_id).toBeNull();
  });

  it('ne mélange jamais deux requêtes, même simultanées', async () => {
    await Promise.all([
      app.inject({ method: 'POST', url: '/enregistrer', headers: { 'x-operation-id': OPERATION } }),
      app.inject({ method: 'POST', url: '/enregistrer' }),
    ]);
    await ecritures(2);

    expect(EntityHistory.create).toHaveBeenCalledTimes(2);
    expect(
      EntityHistory.create.mock.calls
        .map((appel: unknown[]) => (appel[0] as { operation_id: string | null }).operation_id)
        .sort()
    ).toEqual([OPERATION, null].sort());
  });

  /* Le contexte s'ouvre à l'entrée, AVANT toute authentification : l'auteur y est le système
     tant que personne ne l'a renseigné, et la requête a son geste. */
  it('ouvre pour chaque requête un contexte attribué au système, avec son geste', async () => {
    const reponse = await app.inject({ method: 'GET', url: '/contexte' });

    expect(reponse.json()).toEqual({ auteur: { type: 'systeme', id: null }, geste: true });
  });

  it('ne laisse pas l’auteur d’une requête déborder sur la suivante', async () => {
    await app.inject({ method: 'POST', url: '/enregistrer' });

    const suivante = await app.inject({ method: 'GET', url: '/contexte' });

    expect(suivante.json().auteur).toEqual({ type: 'systeme', id: null });
  });

  /* Une requête refusée par une porte posée avant le contexte (la clé applicative) se termine
     sans jamais l'avoir ouvert : sa fin ne doit ni lever, ni rien écrire. */
  it('termine sans rien faire une requête refusée avant l’ouverture du contexte', async () => {
    const reponse = await app.inject({
      method: 'POST',
      url: '/enregistrer',
      headers: { 'x-refuse': '1' },
    });
    await laisserFinir();

    expect(reponse.statusCode).toBe(401);
    expect(reponse.json()).toEqual({ error: 'Refusée.' });
    expect(EntityHistory.create).not.toHaveBeenCalled();
  });

  it('ne retient rien d’une requête qui n’a rien modifié', async () => {
    await app.inject({ method: 'GET', url: '/contexte' });
    await laisserFinir();

    expect(EntityHistory.create).not.toHaveBeenCalled();
  });
});

/* Une requête se termine par une réponse, par un abandon du client ou par un dépassement de
   délai : les trois doivent écrire ce qu'elle avait retenu, pour que rien ne reste en attente. */
describe('requete.service : les trois fins d’une requête', () => {
  it('branche la fin du geste sur la réponse, l’abandon et le dépassement de délai', () => {
    const poses: Array<[string, unknown]> = [];
    const faux = {
      addHook: (moment: string, rappel: unknown) => {
        poses.push([moment, rappel]);
      },
    } as unknown as FastifyInstance;

    brancherHistoriqueDesRequetes(faux);

    expect(poses.map(([moment]) => moment)).toEqual([
      'onRequest',
      'onResponse',
      'onRequestAbort',
      'onTimeout',
    ]);
    // Le MÊME rappel pour les trois fins : aucune ne peut oublier d'écrire.
    const [, reponse, abandon, delai] = poses.map(([, rappel]) => rappel);
    expect(abandon).toBe(reponse);
    expect(delai).toBe(reponse);
  });
});
