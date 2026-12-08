import bcrypt from 'bcrypt';
import type { FastifyInstance } from 'fastify';
import jwt from 'jsonwebtoken';
import type { Model } from 'sequelize';

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));

import { buildApp } from '../../src/app';
import { Admin, Article, EntityHistory, Food, FoodConversion } from '../../src/models/index';
import { REQUETE_INVALIDE } from '../../src/routes/schemas';
import { EMPREINTE_FACTICE } from '../../src/services/auth/comparaison-empreinte.service';
import {
  essaisConnexion,
  essaisGestion,
  essaisMotDePasseActuel,
} from '../../src/services/auth/limite-essais.store';
import { BCRYPT_ROUNDS } from '../../src/services/auth/token.service';
import sequelize from '../../src/services/db/database.service';
import { env } from '../../src/services/env.service';
import { brancherHistorique } from '../../src/services/historique/hooks.service';
import logger from '../../src/services/logger.service';
import { ID_ADMIN, ID_ARTICLE } from '../integration/doublures';

/* Tests de NON-RÉGRESSION : chaque cas ci-dessous fige une DÉCISION du projet, dont la perte
   silencieuse ouvrirait une faille ou ferait mentir l'application. Ils ne mesurent pas de la
   couverture, ils empêchent un retour en arrière.

   Règle de lecture : si l'un de ces tests casse, ce n'est PAS le test qu'il faut adapter. C'est
   soit un changement volontaire à acter (et alors le test change AVEC la décision), soit une
   régression.

   Contrairement au banc d'intégration, les modèles sont ici les VRAIS (Sequelize compris) :
   c'est ce qui permet de vérifier que les hooks d'historique se déclenchent pour de bon. Aucune
   base n'est jointe pour autant : la couche qui émet le SQL est doublée, et toute requête qui
   lui échapperait est refusée avant de partir. */

const CLE_APPLICATIVE = process.env.APP_KEY as string;
const SECRET_JWT = process.env.JWT_SECRET as string;
const OPERATION = '11111111-2222-4333-8444-555555555555';
const MOT_DE_PASSE_DE_GESTION = 'Secret-De-Gestion-1!';

const configuration = env as unknown as { ADMIN_MGMT_PASSWORD_HASH: string };
const journal = logger as unknown as Record<'error' | 'info' | 'warn', jest.Mock>;
const interfaceDeRequete = sequelize.getQueryInterface();

function jeton(revendications: Record<string, unknown> = {}): string {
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

// Un jeton sans la revendication « type ».
function jetonSansType(): string {
  return jwt.sign({ sub: ID_ADMIN, email: 'camille.rousseau@exemple.invalid' }, SECRET_JWT, {
    algorithm: 'HS256',
  });
}

function entetes(porteur?: string): Record<string, string> {
  return {
    'x-app-key': CLE_APPLICATIVE,
    ...(porteur ? { authorization: `Bearer ${porteur}` } : {}),
  };
}

// Attend qu'une condition devienne vraie : certaines suites partent APRÈS la réponse.
async function attendre(condition: () => boolean, libelle: string): Promise<void> {
  for (let i = 0; i < 1000 && !condition(); i++) {
    await new Promise((suite) => setTimeout(suite, 5));
  }
  if (!condition()) throw new Error(`Attente dépassée : ${libelle}`);
}

/* La description OpenAPI de l'application : la liste de TOUTES ses routes, telle que Fastify les
   a enregistrées. Les invariants qui portent sur « toutes les routes » la parcourent, pour
   qu'une route ajoutée demain y soit soumise sans que personne n'ait à y penser. */
interface Operation {
  security?: unknown[];
  responses?: Record<string, { content?: Record<string, { schema?: { properties?: object } }> }>;
}
interface RouteDecrite {
  methode: string;
  chemin: string;
  operation: Operation;
}

function routesDecrites(app: FastifyInstance): RouteDecrite[] {
  const { paths } = app.swagger() as unknown as {
    paths: Record<string, Record<string, Operation>>;
  };
  return Object.entries(paths).flatMap(([chemin, methodes]) =>
    Object.entries(methodes).map(([methode, operation]) => ({
      methode: methode.toUpperCase(),
      chemin,
      operation,
    }))
  );
}

// L'adresse réelle d'une route décrite, ses paramètres remplacés par des valeurs valables.
function adresse(chemin: string, id: string = ID_ARTICLE): string {
  return chemin.replace('{entity}', 'article').replace('{id}', id).replace('{conversionId}', id);
}

const cle = (route: { methode: string; chemin: string }) => `${route.methode} ${route.chemin}`;

/* Les seules routes de l'API ouvertes sans jeton : la connexion et la page du lien « choisir mon
   mot de passe ». MiamPlan n'envoie aucun email : aucune route ne délivre de code ni de lien
   (commands/lien-mot-de-passe). */
const ROUTES_PUBLIQUES = [
  'POST /api/auth/login',
  'POST /api/auth/forgot-password/reset',
  'POST /api/auth/forgot-password/check',
];

/* Un corps VALABLE pour chaque route protégée qui en attend un : une fois le jeton accepté, le
   schéma est contrôlé avant le mot de passe de gestion (preHandler) et avant le contrôleur, et
   un corps refusé (400) masquerait la réponse attendue. Une route protégée ajoutée sans son
   corps ici fait échouer « chaque route protégée a un corps d'essai ». */
const CORPS_VALABLES: Record<string, Record<string, unknown>> = {
  'PATCH /api/auth/me': { name: 'Camille R.' },
  'PATCH /api/auth/me/password': { old_password: 'Ancien1!', new_password: 'NouveauMotDePasse1!' },
  'POST /api/admins/': { email: 'nouveau@exemple.invalid', name: 'Nouveau' },
  'PATCH /api/admins/{id}': { name: 'Nouveau' },
  'POST /api/articles/': { reference: 'AB-12', name: 'Stylo bille' },
  'PATCH /api/articles/{id}': { name: 'Stylo plume' },
  'POST /api/foods/': { name: 'Pâte à tartiner maison' },
  'PATCH /api/foods/{id}': { allergens: ['milk', 'nuts'] },
  'POST /api/foods/{id}/conversions': { unit: 'tbsp', grams: 15 },
  'PATCH /api/foods/{id}/conversions/{conversionId}': { grams: 13 },
};

let app: FastifyInstance;
let protegees: RouteDecrite[];

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  protegees = routesDecrites(app).filter(
    (route) => route.chemin.startsWith('/api/') && !ROUTES_PUBLIQUES.includes(cle(route))
  );
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  /* FILET : aucune requête SQL ne part de cette suite. Les tests doublent ce qu'ils attendent ;
     tout le reste est refusé ici, avant d'ouvrir la moindre connexion. */
  jest.spyOn(sequelize, 'query').mockRejectedValue(new Error('Aucune requête SQL dans la suite.'));
  essaisConnexion.vider();
  essaisGestion.vider();
  essaisMotDePasseActuel.vider();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('empreintes des mots de passe', () => {
  // Baisser le coût affaiblirait toutes les empreintes à venir sans que rien ne le montre.
  it('hache au coût bcrypt 12', () => {
    expect(BCRYPT_ROUNDS).toBe(12);
  });

  /* L'empreinte factice sert à comparer un mot de passe quand AUCUN compte ne porte l'adresse.
     Moins coûteuse que les vraies, elle répondrait plus vite, et le temps de réponse dirait
     quelles adresses ont un compte. Les deux coûts changent ensemble, ou pas du tout. */
  it('garde l’empreinte factice au même coût que les vraies', () => {
    expect(bcrypt.getRounds(EMPREINTE_FACTICE)).toBe(BCRYPT_ROUNDS);
  });

  // Une empreinte factice qui accepterait un mot de passe ouvrirait une session sans compte.
  it('n’accepte aucun mot de passe devant l’empreinte factice', async () => {
    for (const secret of ['', 'motdepasse', 'MotDePasse1!']) {
      await expect(bcrypt.compare(secret, EMPREINTE_FACTICE)).resolves.toBe(false);
    }
  });
});

describe('aucune énumération des comptes', () => {
  /* La réponse ne dit JAMAIS si une adresse a un compte : même statut, même corps, au caractère
     près, pour une adresse inconnue et pour un mot de passe faux. */
  it('refuse de la même façon une adresse inconnue et un mot de passe faux', async () => {
    const empreinte = await bcrypt.hash('MotDePasse1!', 4);
    const connecter = (email: string) =>
      app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: entetes(),
        payload: { email, password: 'PasLeBon1!' },
      });

    const chercher = jest.spyOn(Admin, 'findOne').mockResolvedValue(null);
    const inconnue = await connecter('inconnue@exemple.invalid');
    chercher.mockResolvedValue(
      Admin.build({
        id: ID_ADMIN,
        email: 'camille.rousseau@exemple.invalid',
        name: 'Camille Rousseau',
        password_hash: empreinte,
      })
    );
    const mauvais = await connecter('camille.rousseau@exemple.invalid');

    expect(inconnue.statusCode).toBe(401);
    expect(mauvais.statusCode).toBe(inconnue.statusCode);
    expect(mauvais.body).toBe(inconnue.body);
    expect(mauvais.headers['content-type']).toBe(inconnue.headers['content-type']);
    expect(inconnue.json()).toEqual({ error: 'Identifiants invalides.' });
  });
});

describe('jetons : ce qui n’ouvre aucune route protégée', () => {
  it('ne laisse sans jeton que la connexion et le lien « choisir mon mot de passe »', () => {
    const publiques = routesDecrites(app)
      .filter((route) => route.chemin.startsWith('/api/') && !route.operation.security)
      .map(cle);

    // La documentation dit vrai : ce qu'elle annonce public est exactement la liste voulue.
    expect(publiques.sort()).toEqual([...ROUTES_PUBLIQUES].sort());
    expect(protegees.length).toBeGreaterThan(0);
  });

  it('chaque route protégée a un corps d’essai quand elle en attend un', () => {
    const attendues = protegees
      .filter((route) => ['POST', 'PUT', 'PATCH'].includes(route.methode))
      .map(cle);

    expect(Object.keys(CORPS_VALABLES).sort()).toEqual(attendues.sort());
  });

  async function essayer(porteur: string | undefined) {
    const reponses = [];
    for (const route of protegees) {
      const reponse = await app.inject({
        method: route.methode as 'GET',
        url: adresse(route.chemin),
        headers: entetes(porteur),
        payload: CORPS_VALABLES[cle(route)],
      });
      reponses.push({ route: cle(route), statut: reponse.statusCode, corps: reponse.json() });
    }
    return reponses;
  }

  /* LA CLÉ APPLICATIVE COUVRE TOUTE L'API, routes publiques comprises : une route enregistrée
     hors de sa portée (app.ts) serait ouverte à n'importe quel programme, sans que rien ne le
     signale. 403, et non 401, que le front lirait comme une session expirée. */
  it('toute route de l’API exige la clé applicative, publiques comprises', async () => {
    const routes = routesDecrites(app).filter((route) => route.chemin.startsWith('/api/'));
    expect(routes.length).toBeGreaterThan(0);

    for (const route of routes) {
      const reponse = await app.inject({
        method: route.methode as 'GET',
        url: adresse(route.chemin),
      });

      expect({ route: cle(route), statut: reponse.statusCode, corps: reponse.json() }).toEqual({
        route: cle(route),
        statut: 403,
        corps: { error: 'Clé applicative manquante ou invalide.' },
      });
    }
  });

  // Une route ajoutée sans « onRequest: verifyToken » serait ouverte à qui tient la clé.
  it('toute route protégée répond 401 sans jeton', async () => {
    expect(await essayer(undefined)).toEqual(
      protegees.map((route) => ({
        route: cle(route),
        statut: 401,
        corps: { error: 'En-tête Authorization manquant ou invalide.' },
      }))
    );
  });

  /* LE JETON SE VÉRIFIE AVANT LE CORPS (onRequest, jamais preHandler). Posé après la validation,
     il laisserait un appel sans jeton lire le détail des refus du schéma : qui tient la clé
     applicative connaîtrait les champs attendus de chaque route sans être connecté. */
  it('sans jeton, un corps invalide ou un identifiant mal formé répond 401, jamais le détail du schéma', async () => {
    for (const route of protegees) {
      const reponse = await app.inject({
        method: route.methode as 'GET',
        url: adresse(route.chemin, 'pas-un-identifiant'),
        headers: entetes(undefined),
        payload: ['POST', 'PUT', 'PATCH'].includes(route.methode)
          ? { champ_inconnu: 1 }
          : undefined,
      });

      expect({ route: cle(route), statut: reponse.statusCode, corps: reponse.json() }).toEqual({
        route: cle(route),
        statut: 401,
        corps: { error: 'En-tête Authorization manquant ou invalide.' },
      });
    }
  });

  /* Un jeton de réinitialisation de mot de passe est signé avec le MÊME secret qu'un jeton de
     session. S'il ouvrait une route, quiconque intercepte un lien « choisir mon mot de passe »
     tiendrait une session d'administrateur. Il est rejeté par construction : son type
     n'appartient à aucune liste autorisée. */
  it('un jeton de réinitialisation de mot de passe n’ouvre aucune route protégée', async () => {
    const special = jeton({ type: 'password_reset', account_type: 'admin', mdp: 'abc' });

    expect(await essayer(special)).toEqual(
      protegees.map((route) => ({
        route: cle(route),
        statut: 403,
        corps: { error: 'Accès refusé.' },
      }))
    );
  });

  /* Aucun repli : un jeton SANS type n'est pas un jeton d'administrateur. Un repli ferait de
     tout jeton signé avec le secret, quel que soit son usage, une session d'administrateur. */
  it('un jeton sans type n’ouvre aucune route protégée', async () => {
    expect(await essayer(jetonSansType())).toEqual(
      protegees.map((route) => ({
        route: cle(route),
        statut: 403,
        corps: { error: 'Accès refusé.' },
      }))
    );
  });

  // Le contrôle, positif : le même parcours avec un vrai jeton d'administrateur passe la porte.
  it('un jeton d’administrateur, lui, passe la porte de chaque route protégée', async () => {
    const reponses = await essayer(jeton());

    // Derrière la porte, les modèles ne répondent pas (aucune base) : peu importe le statut,
    // pourvu que ce ne soit plus un refus d'authentification.
    for (const reponse of reponses) {
      expect({ route: reponse.route, refuse: [401].includes(reponse.statut) }).toEqual({
        route: reponse.route,
        refuse: false,
      });
      expect(reponse.corps).not.toEqual({ error: 'Accès refusé.' });
    }
  });
});

describe('mot de passe de gestion : fermé par défaut', () => {
  let avant: string;

  beforeEach(() => {
    avant = configuration.ADMIN_MGMT_PASSWORD_HASH;
  });

  afterEach(() => {
    configuration.ADMIN_MGMT_PASSWORD_HASH = avant;
  });

  const mutations = () =>
    protegees.filter((route) => route.chemin.startsWith('/api/admins') && route.methode !== 'GET');

  async function essayer(motDePasse?: string) {
    const reponses = [];
    for (const route of mutations()) {
      const reponse = await app.inject({
        method: route.methode as 'POST',
        url: adresse(route.chemin),
        headers: {
          ...entetes(jeton()),
          ...(motDePasse ? { 'x-management-password': motDePasse } : {}),
        },
        payload: CORPS_VALABLES[cle(route)],
      });
      reponses.push({ route: cle(route), statut: reponse.statusCode, corps: reponse.json() });
    }
    return reponses;
  }

  it('couvre les trois mutations des comptes administrateurs', () => {
    expect(mutations().map(cle).sort()).toEqual([
      'DELETE /api/admins/{id}',
      'PATCH /api/admins/{id}',
      'POST /api/admins/',
    ]);
  });

  /* Sans secret configuré, toute mutation des comptes administrateurs est REFUSÉE. Un secret
     absent ne vaut jamais « pas de contrôle » : un déploiement qui oublierait la variable
     laisserait sinon n'importe quel administrateur créer et supprimer des comptes. */
  it('refuse en 503 toute mutation des comptes administrateurs sans secret configuré', async () => {
    configuration.ADMIN_MGMT_PASSWORD_HASH = '';

    expect(await essayer(MOT_DE_PASSE_DE_GESTION)).toEqual(
      mutations().map((route) => ({
        route: cle(route),
        statut: 503,
        corps: { error: "La gestion des administrateurs n'est pas configurée." },
      }))
    );
  });

  // Un jeton d'administrateur ne suffit pas : il faut en plus détenir le secret.
  it('refuse en 403 toute mutation des comptes administrateurs sans le secret, ou avec un faux', async () => {
    configuration.ADMIN_MGMT_PASSWORD_HASH = bcrypt.hashSync(MOT_DE_PASSE_DE_GESTION, 4);

    expect((await essayer()).map((reponse) => [reponse.statut, reponse.corps])).toEqual(
      mutations().map(() => [403, { error: 'Mot de passe de gestion requis.' }])
    );
    essaisGestion.vider();
    expect(
      (await essayer('Pas-Le-Bon-1!')).map((reponse) => [reponse.statut, reponse.corps])
    ).toEqual(mutations().map(() => [403, { error: 'Mot de passe de gestion invalide.' }]));
  });
});

/* LES IDENTIFIANTS D'ADRESSE DES FICHES SONT DES UUID. Une autre valeur est refusée par le
   schéma, avant le contrôleur : sans cela, elle irait jusqu'à la base, qui lèverait une erreur
   de type, et une adresse mal recopiée répondrait 500 au lieu de 400. */
describe('identifiant de fiche mal formé', () => {
  const routesAIdentifiant = () =>
    protegees.filter(
      (route) => route.chemin.includes('{id}') && !route.chemin.startsWith('/api/history')
    );

  it('porte sur toutes les routes /:id des articles, des aliments et des administrateurs', () => {
    expect(routesAIdentifiant().map(cle).sort()).toEqual([
      'DELETE /api/admins/{id}',
      'DELETE /api/articles/{id}',
      'DELETE /api/foods/{id}/conversions/{conversionId}',
      'GET /api/articles/{id}',
      'GET /api/foods/{id}',
      'PATCH /api/admins/{id}',
      'PATCH /api/articles/{id}',
      'PATCH /api/foods/{id}',
      'PATCH /api/foods/{id}/conversions/{conversionId}',
      'POST /api/foods/{id}/conversions',
    ]);
  });

  // « urn:uuid:… » est une écriture valide d'un UUID pour le format « uuid » d'Ajv, pas pour la base.
  it.each(['42', 'pas-un-identifiant', `${ID_ARTICLE}0`, `urn:uuid:${ID_ARTICLE}`])(
    'répond 400 au format { error } pour « %s », sans jamais interroger un modèle',
    async (identifiant) => {
      const espions = [
        jest.spyOn(Article, 'findByPk'),
        jest.spyOn(Admin, 'findByPk'),
        jest.spyOn(Admin, 'destroy'),
        jest.spyOn(Food, 'findByPk'),
        jest.spyOn(FoodConversion, 'findOne'),
      ];
      configuration.ADMIN_MGMT_PASSWORD_HASH = bcrypt.hashSync(MOT_DE_PASSE_DE_GESTION, 4);

      for (const route of routesAIdentifiant()) {
        const reponse = await app.inject({
          method: route.methode as 'GET',
          url: adresse(route.chemin, identifiant),
          headers: { ...entetes(jeton()), 'x-management-password': MOT_DE_PASSE_DE_GESTION },
          payload: CORPS_VALABLES[cle(route)],
        });

        expect({ route: cle(route), statut: reponse.statusCode, corps: reponse.json() }).toEqual({
          route: cle(route),
          statut: 400,
          corps: { error: REQUETE_INVALIDE },
        });
      }
      for (const espion of espions) expect(espion).not.toHaveBeenCalled();
      // Rien n'est parti vers la base non plus.
      expect(sequelize.query).not.toHaveBeenCalled();
    }
  );
});

describe('historique des fiches', () => {
  // La fiche telle que la base la rend : chargée, et non neuve ; le prix en chaîne.
  function ficheChargee() {
    return Article.build(
      {
        id: ID_ARTICLE,
        reference: 'AB-12',
        name: 'Stylo bille',
        price: '12.50' as unknown as number,
        comment: null,
        is_active: true,
      },
      { isNewRecord: false, raw: true }
    );
  }

  // Les lignes d'historique écrites, dans l'ordre.
  function ecrites(espion: jest.SpyInstance): Array<Record<string, unknown>> {
    return espion.mock.calls.map(([ligne]) => ligne as Record<string, unknown>);
  }

  function espionnerHistorique(): jest.SpyInstance {
    return jest.spyOn(EntityHistory, 'create').mockResolvedValue({} as never);
  }

  const entetesDuGeste = () => ({ ...entetes(jeton()), 'x-operation-id': OPERATION });

  /* LA SUPPRESSION PASSE PAR L'INSTANCE. C'est ce qui déclenche le hook, et donc l'instantané
     qui est tout ce qu'il restera de la fiche. Le contrôleur, les hooks, le contexte de la
     requête et le service d'écriture sont ici les vrais, sur le vrai modèle. */
  it('la suppression d’un article passe par l’instance et écrit l’historique', async () => {
    const historique = espionnerHistorique();
    jest.spyOn(Article, 'findByPk').mockResolvedValue(ficheChargee());
    const enMasse = jest.spyOn(interfaceDeRequete, 'bulkDelete');
    const supprimer = jest.spyOn(interfaceDeRequete, 'delete').mockResolvedValue({});

    const reponse = await app.inject({
      method: 'DELETE',
      url: `/api/articles/${ID_ARTICLE}`,
      headers: entetesDuGeste(),
    });
    await attendre(() => historique.mock.calls.length >= 1, 'écriture de la suppression');

    expect(reponse.statusCode).toBe(204);
    expect(reponse.body).toBe('');
    // Une suppression d'INSTANCE, visant la clé primaire de la fiche, et aucune de masse.
    expect(supprimer).toHaveBeenCalledTimes(1);
    expect((supprimer.mock.calls[0][0] as Model).get('id')).toBe(ID_ARTICLE);
    expect(supprimer.mock.calls[0][1]).toBe('article');
    expect(supprimer.mock.calls[0][2]).toEqual({ id: ID_ARTICLE });
    expect(enMasse).not.toHaveBeenCalled();
    // L'instantané complet de la fiche disparue, au nom de l'administrateur du jeton.
    expect(ecrites(historique)).toEqual([
      {
        entity_type: 'article',
        entity_id: ID_ARTICLE,
        action: 'deleted',
        changes: {
          id: { avant: null, apres: ID_ARTICLE },
          reference: { avant: null, apres: 'AB-12' },
          name: { avant: null, apres: 'Stylo bille' },
          price: { avant: null, apres: '12.50' },
          comment: { avant: null, apres: null },
          is_active: { avant: null, apres: true },
        },
        author_type: 'admin',
        author_id: ID_ADMIN,
        operation_id: OPERATION,
      },
    ]);
  });

  /* BRANCHER DEUX FOIS NE DOUBLE AUCUNE TRACE. Sequelize empile chaque addHook, même sous un nom
     déjà pris : sans le retrait préalable (hooks.service), une seconde application construite
     dans le même processus écrirait chaque trace deux fois. Hors requête, chaque écriture part
     aussitôt : aucune fusion de fin de geste ne masquerait le doublon. */
  it('un second branchement des hooks n’écrit toujours qu’une trace', async () => {
    brancherHistorique();
    const historique = espionnerHistorique();
    jest.spyOn(interfaceDeRequete, 'delete').mockResolvedValue({});

    await ficheChargee().destroy();
    await attendre(() => historique.mock.calls.length >= 1, 'écriture de la suppression');
    for (let i = 0; i < 10; i++) await new Promise((suite) => setImmediate(suite));

    expect(historique).toHaveBeenCalledTimes(1);
  });

  /* La raison de la règle, montrée sur le vrai modèle : une suppression de MASSE n'appelle aucun
     hook d'instance. La fiche disparaîtrait sans que l'historique en garde rien. */
  it('une suppression de masse, elle, ne laisserait aucune trace', async () => {
    const historique = espionnerHistorique();
    jest.spyOn(interfaceDeRequete, 'bulkDelete').mockResolvedValue({});

    await Article.destroy({ where: { id: ID_ARTICLE } });
    for (let i = 0; i < 10; i++) await new Promise((suite) => setImmediate(suite));

    expect(historique).not.toHaveBeenCalled();
  });

  // Sans l'avant et l'après, l'historique dirait qu'une fiche a changé sans dire quoi.
  it('la modification d’un article écrit son diff, valeurs d’avant et d’après', async () => {
    const historique = espionnerHistorique();
    jest.spyOn(Article, 'findByPk').mockResolvedValue(ficheChargee());
    jest.spyOn(Article, 'count').mockResolvedValue(0);
    const enMasse = jest.spyOn(interfaceDeRequete, 'bulkUpdate');
    jest
      .spyOn(interfaceDeRequete, 'update')
      .mockImplementation(async (instance: Model) => [instance, 1]);

    const reponse = await app.inject({
      method: 'PATCH',
      url: `/api/articles/${ID_ARTICLE}`,
      headers: entetesDuGeste(),
      payload: { name: 'Stylo plume', price: 15 },
    });
    await attendre(() => historique.mock.calls.length >= 1, 'écriture de la modification');

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toMatchObject({ id: ID_ARTICLE, name: 'Stylo plume', price: 15 });
    expect(enMasse).not.toHaveBeenCalled();
    // Seuls les champs touchés, avec la valeur que la base portait avant.
    expect(ecrites(historique)).toEqual([
      {
        entity_type: 'article',
        entity_id: ID_ARTICLE,
        action: 'updated',
        changes: {
          name: { avant: 'Stylo bille', apres: 'Stylo plume' },
          price: { avant: '12.50', apres: 15 },
        },
        author_type: 'admin',
        author_id: ID_ADMIN,
        operation_id: OPERATION,
      },
    ]);
  });

  // Une écriture qui ne change rien n'est pas un événement : aucune ligne.
  it('une modification qui ne change aucune valeur n’écrit rien', async () => {
    const historique = espionnerHistorique();
    jest.spyOn(Article, 'findByPk').mockResolvedValue(ficheChargee());
    const ecrire = jest
      .spyOn(interfaceDeRequete, 'update')
      .mockImplementation(async (instance: Model) => [instance, 1]);

    const reponse = await app.inject({
      method: 'PATCH',
      url: `/api/articles/${ID_ARTICLE}`,
      headers: entetesDuGeste(),
      payload: { name: 'Stylo bille', is_active: true },
    });
    for (let i = 0; i < 10; i++) await new Promise((suite) => setImmediate(suite));

    expect(reponse.statusCode).toBe(200);
    expect(ecrire).not.toHaveBeenCalled();
    expect(historique).not.toHaveBeenCalled();
  });

  /* Une colonne DECIMAL se lit en chaîne (« 12.50 ») et se réécrit en nombre (12.5). Un écran qui
     renvoie toute la fiche à chaque enregistrement écrirait sinon une fausse ligne
     « 12.50 → 12.5 » à chaque fois. */
  it('un prix renvoyé à l’identique n’écrit aucune ligne, même s’il change de forme', async () => {
    const historique = espionnerHistorique();
    const fiche = ficheChargee();
    jest.spyOn(Article, 'findByPk').mockResolvedValue(fiche);
    jest
      .spyOn(interfaceDeRequete, 'update')
      .mockImplementation(async (instance: Model) => [instance, 1]);

    const reponse = await app.inject({
      method: 'PATCH',
      url: `/api/articles/${ID_ARTICLE}`,
      headers: entetesDuGeste(),
      payload: { price: Number(fiche.price) },
    });
    for (let i = 0; i < 10; i++) await new Promise((suite) => setImmediate(suite));

    expect(reponse.statusCode).toBe(200);
    expect(historique).not.toHaveBeenCalled();
  });

  // L'instantané de création est le point de départ de toute la frise d'une fiche.
  it('la création d’un article écrit son instantané', async () => {
    const historique = espionnerHistorique();
    jest.spyOn(Article, 'count').mockResolvedValue(0);
    jest.spyOn(interfaceDeRequete, 'insert').mockImplementation(async (instance) => {
      // Comme la base : elle génère la clé primaire et la rend avec la ligne.
      instance?.set('id', ID_ARTICLE, { raw: true });
      return [instance, 1];
    });

    const reponse = await app.inject({
      method: 'POST',
      url: '/api/articles',
      headers: entetes(jeton()),
      payload: { reference: 'AB-12', name: 'Stylo bille', price: 12.5 },
    });
    await attendre(() => historique.mock.calls.length >= 1, 'écriture de la création');

    expect(reponse.statusCode).toBe(201);
    expect(reponse.json()).toEqual({
      id: ID_ARTICLE,
      reference: 'AB-12',
      name: 'Stylo bille',
      price: 12.5,
      comment: null,
      is_active: true,
    });
    expect(ecrites(historique)).toEqual([
      {
        entity_type: 'article',
        entity_id: ID_ARTICLE,
        action: 'created',
        changes: {
          id: { avant: null, apres: ID_ARTICLE },
          reference: { avant: null, apres: 'AB-12' },
          name: { avant: null, apres: 'Stylo bille' },
          price: { avant: null, apres: 12.5 },
          comment: { avant: null, apres: null },
          is_active: { avant: null, apres: true },
        },
        author_type: 'admin',
        author_id: ID_ADMIN,
        // Sans en-tête x-operation-id, la ligne n'appartient à aucune opération.
        operation_id: null,
      },
    ]);
  });

  /* Une panne d'historique ne fait JAMAIS échouer l'action qu'elle observe : la trace est écrite
     après l'action, et un échec remonté ferait croire à l'utilisateur que sa modification n'a
     pas eu lieu. */
  it('une panne de l’historique ne fait pas échouer la suppression', async () => {
    const historique = jest
      .spyOn(EntityHistory, 'create')
      .mockRejectedValue(new Error('table entity_history absente'));
    jest.spyOn(Article, 'findByPk').mockResolvedValue(ficheChargee());
    jest.spyOn(interfaceDeRequete, 'delete').mockResolvedValue({});

    const reponse = await app.inject({
      method: 'DELETE',
      url: `/api/articles/${ID_ARTICLE}`,
      headers: entetes(jeton()),
    });
    await attendre(() => historique.mock.calls.length >= 1, 'tentative d’écriture');
    await attendre(() => journal.error.mock.calls.length >= 1, 'journalisation de la panne');

    expect(reponse.statusCode).toBe(204);
    expect(journal.error.mock.calls[0][0]).toContain("l'action métier, elle, a bien eu lieu");
  });

  /* LA TABLE EST EN AJOUT SEUL : une trace qu'on peut retoucher ne prouve rien. L'API n'offre
     donc que la lecture. */
  it('n’expose aucune route d’écriture sur l’historique', () => {
    const routes = routesDecrites(app)
      .filter((route) => route.chemin.startsWith('/api/history'))
      .map(cle);

    expect(routes).toEqual(['GET /api/history/{entity}/{id}']);
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)(
    '%s sur l’historique d’une fiche ne mène nulle part',
    async (methode) => {
      const historique = espionnerHistorique();

      const reponse = await app.inject({
        method: methode,
        url: `/api/history/article/${ID_ARTICLE}`,
        headers: entetes(jeton()),
        payload: {},
      });

      expect(reponse.statusCode).toBe(404);
      expect(historique).not.toHaveBeenCalled();
    }
  );
});

/* Le schéma de RÉPONSE sert à écrire la réponse : un champ qui n'y figure pas est retiré sans un
   mot. Une colonne ajoutée au modèle et oubliée au schéma disparaîtrait donc de l'API en silence.
   Ces cas confrontent les vrais modèles aux schémas réellement enregistrés. */
describe('colonnes des modèles et schémas de réponse', () => {
  function champsServis(methode: string, chemin: string, statut: string): string[] {
    const route = routesDecrites(app).find((r) => r.methode === methode && r.chemin === chemin);
    const schema = route?.operation.responses?.[statut]?.content?.['application/json']?.schema;
    return Object.keys(schema?.properties ?? {});
  }

  it('sert chaque colonne du modèle Article, sur la fiche, la création et la modification', () => {
    const colonnes = Object.keys(Article.getAttributes()).sort();

    expect(champsServis('GET', '/api/articles/{id}', '200').sort()).toEqual(colonnes);
    expect(champsServis('POST', '/api/articles/', '201').sort()).toEqual(colonnes);
    expect(champsServis('PATCH', '/api/articles/{id}', '200').sort()).toEqual(colonnes);
  });

  // La fiche d'un aliment porte en plus ses conversions, que la liste ne charge pas.
  it('sert chaque colonne du modèle Food, sur la fiche, la création et la modification', () => {
    const colonnes = Object.keys(Food.getAttributes());
    const fiche = [...colonnes, 'conversions'].sort();

    expect(champsServis('GET', '/api/foods/{id}', '200').sort()).toEqual(fiche);
    expect(champsServis('POST', '/api/foods/', '201').sort()).toEqual(fiche);
    expect(champsServis('PATCH', '/api/foods/{id}', '200').sort()).toEqual(fiche);
  });

  // Une conversion se lit toujours depuis son aliment : sa clé étrangère ne sort pas.
  it('sert chaque colonne du modèle FoodConversion, sauf la clé de son aliment', () => {
    const colonnes = Object.keys(FoodConversion.getAttributes())
      .filter((nom) => nom !== 'id_food')
      .sort();
    const chemin = '/api/foods/{id}/conversions';

    expect(champsServis('POST', chemin, '201').sort()).toEqual(colonnes);
    expect(champsServis('PATCH', `${chemin}/{conversionId}`, '200').sort()).toEqual(colonnes);
  });

  // Le profil : toutes les colonnes du compte, SAUF l'empreinte du mot de passe.
  it('sert chaque colonne du modèle Admin dans le profil, sauf l’empreinte du mot de passe', () => {
    const colonnes = Object.keys(Admin.getAttributes())
      .filter((nom) => nom !== 'password_hash')
      .sort();

    expect(champsServis('GET', '/api/auth/me', '200').sort()).toEqual(colonnes);
    expect(champsServis('PATCH', '/api/auth/me', '200').sort()).toEqual(colonnes);
    expect(champsServis('PATCH', '/api/admins/{id}', '200').sort()).toEqual(colonnes);
  });

  // Un champ décrit dans un schéma sort de l'API : l'empreinte ne doit y figurer nulle part.
  it('ne décrit l’empreinte du mot de passe dans aucune réponse ni aucun corps de requête', () => {
    expect(JSON.stringify(app.swagger())).not.toContain('password_hash');
  });
});
