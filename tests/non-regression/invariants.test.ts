import bcrypt from 'bcrypt';
import type { FastifyInstance } from 'fastify';
import jwt from 'jsonwebtoken';
import type { Model, Transaction } from 'sequelize';

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));

import { buildApp } from '../../src/app';
import {
  Admin,
  EntityHistory,
  Food,
  FoodConversion,
  Recipe,
  RecipeIngredient,
  RecipeStep,
} from '../../src/models/index';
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
import {
  CREE_LE,
  etape,
  ID_ADMIN,
  ID_ALIMENT,
  ID_RECETTE,
  ligneDIngredient,
} from '../integration/doublures';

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
function adresse(chemin: string, id: string = ID_RECETTE): string {
  return chemin.replace('{entity}', 'recipe').replace('{id}', id).replace('{conversionId}', id);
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
  'POST /api/foods/': { name: 'Pâte à tartiner maison' },
  'PATCH /api/foods/{id}': { allergens: ['milk', 'nuts'] },
  'POST /api/foods/{id}/conversions': { unit: 'tbsp', grams: 15 },
  'PATCH /api/foods/{id}/conversions/{conversionId}': { grams: 13 },
  'POST /api/recipes/': { title: 'Ratatouille', dish_type: 'main', servings: 4 },
  'PATCH /api/recipes/{id}': { title: 'Ratatouille niçoise' },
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

  it('porte sur toutes les routes /:id des recettes, des aliments et des administrateurs', () => {
    expect(routesAIdentifiant().map(cle).sort()).toEqual([
      'DELETE /api/admins/{id}',
      'DELETE /api/foods/{id}/conversions/{conversionId}',
      'GET /api/foods/{id}',
      'GET /api/recipes/{id}',
      'PATCH /api/admins/{id}',
      'PATCH /api/foods/{id}',
      'PATCH /api/foods/{id}/conversions/{conversionId}',
      'PATCH /api/recipes/{id}',
      'POST /api/foods/{id}/conversions',
    ]);
  });

  // « urn:uuid:… » est une écriture valide d'un UUID pour le format « uuid » d'Ajv, pas pour la base.
  it.each(['42', 'pas-un-identifiant', `${ID_RECETTE}0`, `urn:uuid:${ID_RECETTE}`])(
    'répond 400 au format { error } pour « %s », sans jamais interroger un modèle',
    async (identifiant) => {
      const espions = [
        jest.spyOn(Recipe, 'findByPk'),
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
  // La recette telle que la base la rend : chargée, et non neuve, avec ses lignes comme les rend
  // un chargement avec include.
  function ficheChargee(
    colonnes: Record<string, unknown> = {},
    lignes: { ingredients?: unknown[]; steps?: unknown[] } = {}
  ) {
    const fiche = Recipe.build(
      {
        id: ID_RECETTE,
        title: 'Ratatouille',
        description: null,
        dish_type: 'main',
        servings: 4,
        prep_minutes: 20,
        cook_minutes: 45,
        rest_minutes: null,
        active_minutes: null,
        fridge_days: 4,
        freezable: false,
        freezer_days: null,
        tags: [],
        created_at: CREE_LE,
        updated_at: CREE_LE,
        ...colonnes,
      },
      { isNewRecord: false, raw: true }
    );
    return Object.assign(fiche, { ingredients: [], steps: [], ...lignes });
  }

  // Les lignes d'historique écrites, dans l'ordre.
  function ecrites(espion: jest.SpyInstance): Array<Record<string, unknown>> {
    return espion.mock.calls.map(([ligne]) => ligne as Record<string, unknown>);
  }

  function espionnerHistorique(): jest.SpyInstance {
    return jest.spyOn(EntityHistory, 'create').mockResolvedValue({} as never);
  }

  /* Une transaction sans base : le travail s'exécute, puis ce qui attend la validation part,
     comme après un COMMIT. C'est ce qui permet de suivre les traces écrites dans une transaction. */
  function transactionSansBase(): void {
    jest.spyOn(sequelize, 'transaction').mockImplementation((async (
      travail: (transaction: Transaction) => Promise<unknown>
    ) => {
      const apresValidation: Array<() => void> = [];
      const transaction = {
        afterCommit: (suite: () => void) => apresValidation.push(suite),
      } as unknown as Transaction;
      const resultat = await travail(transaction);
      for (const suite of apresValidation) suite();
      return resultat;
    }) as never);
  }

  // Les écritures d'une modification : l'instance de la recette, et ses lignes en masse.
  function espionnerEcritures() {
    return {
      recette: jest
        .spyOn(interfaceDeRequete, 'update')
        .mockImplementation(async (instance: Model) => [instance, 1]),
      recetteEnMasse: jest.spyOn(interfaceDeRequete, 'bulkUpdate'),
      lignesRetirees: jest.spyOn(interfaceDeRequete, 'bulkDelete').mockResolvedValue(0 as never),
      lignesEcrites: jest.spyOn(interfaceDeRequete, 'bulkInsert').mockResolvedValue([] as never),
    };
  }

  const entetesDuGeste = () => ({ ...entetes(jeton()), 'x-operation-id': OPERATION });

  /* UN ENREGISTREMENT, UNE LIGNE. Les champs de la recette passent par son instance (le hook écrit
     leur diff, après la validation) ; ses étapes et ses ingrédients se remplacent en masse, et
     leur trace s'écrit à part (trace-recette.service). Les deux se rejoignent en une seule ligne
     d'historique, valeurs d'avant et d'après, au nom de l'administrateur du jeton. La recette
     elle-même ne s'écrit jamais en masse : aucun hook ne le verrait. */
  it('la modification d’une recette écrit ses champs et ses étapes en une seule ligne', async () => {
    const historique = espionnerHistorique();
    const etapeModifiee = etape({ text: 'Laisser mijoter à couvert.' });
    jest
      .spyOn(Recipe, 'findByPk')
      .mockResolvedValueOnce(ficheChargee({}, { steps: [etape()] }))
      .mockResolvedValueOnce(
        ficheChargee({ title: 'Ratatouille niçoise' }, { steps: [etapeModifiee] })
      );
    transactionSansBase();
    const ecritures = espionnerEcritures();

    const reponse = await app.inject({
      method: 'PATCH',
      url: `/api/recipes/${ID_RECETTE}`,
      headers: entetesDuGeste(),
      payload: {
        title: 'Ratatouille niçoise',
        steps: [{ text: 'Laisser mijoter à couvert.', timer_minutes: 10 }],
      },
    });
    await attendre(() => historique.mock.calls.length >= 1, 'écriture de la modification');
    for (let i = 0; i < 10; i++) await new Promise((suite) => setImmediate(suite));

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toMatchObject({ id: ID_RECETTE, title: 'Ratatouille niçoise' });
    expect(ecritures.recette).toHaveBeenCalledTimes(1);
    expect(ecritures.recetteEnMasse).not.toHaveBeenCalled();
    expect(ecrites(historique)).toEqual([
      {
        entity_type: 'recipe',
        entity_id: ID_RECETTE,
        action: 'updated',
        changes: {
          title: { avant: 'Ratatouille', apres: 'Ratatouille niçoise' },
          steps: {
            avant: [{ text: "Faire revenir les légumes dans l'huile.", timer_minutes: 10 }],
            apres: [{ text: 'Laisser mijoter à couvert.', timer_minutes: 10 }],
          },
        },
        author_type: 'admin',
        author_id: ID_ADMIN,
        operation_id: OPERATION,
      },
    ]);
  });

  /* Des lignes changées SEULES modifient aussi la recette : sa date de modification suit, et la
     trace des lignes s'écrit. La date, elle, est muette : la ligne d'historique a déjà la sienne. */
  it('des étapes changées seules datent la recette, et n’écrivent que leur trace', async () => {
    const historique = espionnerHistorique();
    jest
      .spyOn(Recipe, 'findByPk')
      .mockResolvedValueOnce(ficheChargee({}, { steps: [etape()] }))
      .mockResolvedValueOnce(ficheChargee({}, { steps: [] }));
    transactionSansBase();
    const ecritures = espionnerEcritures();

    const reponse = await app.inject({
      method: 'PATCH',
      url: `/api/recipes/${ID_RECETTE}`,
      headers: entetesDuGeste(),
      payload: { steps: [] },
    });
    await attendre(() => historique.mock.calls.length >= 1, 'écriture de la modification');
    for (let i = 0; i < 10; i++) await new Promise((suite) => setImmediate(suite));

    expect(reponse.statusCode).toBe(200);
    /* Une seule écriture de la recette, qui ne porte que sa date de modification. Ce sont les
       champs des options qui le disent : Sequelize complète l'objet des valeurs après l'appel. */
    expect(ecritures.recette).toHaveBeenCalledTimes(1);
    expect(ecritures.recette.mock.calls[0][4]).toMatchObject({ fields: ['updated_at'] });
    expect(ecritures.lignesRetirees).toHaveBeenCalledTimes(1);
    expect(ecrites(historique)).toEqual([
      expect.objectContaining({
        action: 'updated',
        changes: {
          steps: {
            avant: [{ text: "Faire revenir les légumes dans l'huile.", timer_minutes: 10 }],
            apres: [],
          },
        },
      }),
    ]);
  });

  /* L'écran renvoie toute la recette à chaque enregistrement. Ce qui n'a pas changé ne s'écrit
     pas, et n'écrit aucune ligne d'historique : ni un champ renvoyé tel quel, ni une quantité
     DECIMAL lue en chaîne (« 2.000 ») et renvoyée en nombre (2). */
  it('une recette renvoyée telle quelle n’écrit rien, même si ses quantités changent de forme', async () => {
    const historique = espionnerHistorique();
    jest
      .spyOn(Recipe, 'findByPk')
      .mockResolvedValue(ficheChargee({}, { ingredients: [ligneDIngredient()], steps: [etape()] }));
    jest.spyOn(Food, 'count').mockResolvedValue(1);
    transactionSansBase();
    const ecritures = espionnerEcritures();

    const reponse = await app.inject({
      method: 'PATCH',
      url: `/api/recipes/${ID_RECETTE}`,
      headers: entetesDuGeste(),
      payload: {
        title: 'Ratatouille',
        servings: 4,
        ingredients: [{ id_food: ID_ALIMENT, quantity: 2, unit: 'tbsp', size: null, note: null }],
        steps: [{ text: "Faire revenir les légumes dans l'huile.", timer_minutes: 10 }],
      },
    });
    for (let i = 0; i < 10; i++) await new Promise((suite) => setImmediate(suite));

    expect(reponse.statusCode).toBe(200);
    expect(ecritures.recette).not.toHaveBeenCalled();
    expect(ecritures.lignesRetirees).not.toHaveBeenCalled();
    expect(ecritures.lignesEcrites).not.toHaveBeenCalled();
    expect(historique).not.toHaveBeenCalled();
  });

  // L'instantané de création est le point de départ de toute la frise d'une fiche.
  it('la création d’une recette écrit son instantané, sans ses dates', async () => {
    const historique = espionnerHistorique();
    transactionSansBase();
    jest.spyOn(interfaceDeRequete, 'bulkDelete').mockResolvedValue(0 as never);
    jest.spyOn(interfaceDeRequete, 'insert').mockImplementation(async (instance) => {
      // Comme la base : elle génère la clé primaire et la rend avec la ligne.
      instance?.set('id', ID_RECETTE, { raw: true });
      return [instance, 1];
    });
    jest.spyOn(Recipe, 'findByPk').mockResolvedValue(ficheChargee());

    const reponse = await app.inject({
      method: 'POST',
      url: '/api/recipes',
      headers: entetes(jeton()),
      payload: { title: 'Ratatouille', dish_type: 'main', servings: 4 },
    });
    await attendre(() => historique.mock.calls.length >= 1, 'écriture de la création');

    expect(reponse.statusCode).toBe(201);
    expect(ecrites(historique)).toEqual([
      {
        entity_type: 'recipe',
        entity_id: ID_RECETTE,
        action: 'created',
        changes: {
          id: { avant: null, apres: ID_RECETTE },
          title: { avant: null, apres: 'Ratatouille' },
          description: { avant: null, apres: null },
          dish_type: { avant: null, apres: 'main' },
          servings: { avant: null, apres: 4 },
          prep_minutes: { avant: null, apres: null },
          cook_minutes: { avant: null, apres: null },
          rest_minutes: { avant: null, apres: null },
          active_minutes: { avant: null, apres: null },
          fridge_days: { avant: null, apres: null },
          freezable: { avant: null, apres: false },
          freezer_days: { avant: null, apres: null },
          tags: { avant: null, apres: [] },
        },
        author_type: 'admin',
        author_id: ID_ADMIN,
        // Sans en-tête x-operation-id, la ligne n'appartient à aucune opération.
        operation_id: null,
      },
    ]);
  });

  /* LA SUPPRESSION PASSERA PAR L'INSTANCE. Aucune route ne supprime encore une recette (la
     corbeille viendra, cahier des charges §17.2) ; quand elle viendra, elle chargera l'instance :
     c'est ce qui déclenche le hook, et donc l'instantané qui est tout ce qu'il restera de la
     fiche. Hors requête, l'auteur est le système. */
  it('la suppression d’une recette par son instance écrit son instantané complet', async () => {
    const historique = espionnerHistorique();
    jest.spyOn(interfaceDeRequete, 'delete').mockResolvedValue({});

    await ficheChargee({ tags: ['été'] }).destroy();
    await attendre(() => historique.mock.calls.length >= 1, 'écriture de la suppression');

    expect(ecrites(historique)).toEqual([
      expect.objectContaining({
        entity_type: 'recipe',
        entity_id: ID_RECETTE,
        action: 'deleted',
        changes: expect.objectContaining({
          title: { avant: null, apres: 'Ratatouille' },
          tags: { avant: null, apres: ['été'] },
        }),
        author_type: 'systeme',
      }),
    ]);
    // Les dates sont muettes : la ligne d'historique porte déjà la sienne.
    expect(Object.keys(ecrites(historique)[0].changes as object)).not.toContain('created_at');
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

    await Recipe.destroy({ where: { id: ID_RECETTE } });
    for (let i = 0; i < 10; i++) await new Promise((suite) => setImmediate(suite));

    expect(historique).not.toHaveBeenCalled();
  });

  /* Une panne d'historique ne fait JAMAIS échouer l'action qu'elle observe : la trace est écrite
     après l'action, et un échec remonté ferait croire à l'utilisateur que sa modification n'a
     pas eu lieu. */
  it('une panne de l’historique ne fait pas échouer la modification', async () => {
    const historique = jest
      .spyOn(EntityHistory, 'create')
      .mockRejectedValue(new Error('table entity_history absente'));
    jest
      .spyOn(Recipe, 'findByPk')
      .mockResolvedValueOnce(ficheChargee())
      .mockResolvedValueOnce(ficheChargee({ servings: 6 }));
    transactionSansBase();
    espionnerEcritures();

    const reponse = await app.inject({
      method: 'PATCH',
      url: `/api/recipes/${ID_RECETTE}`,
      headers: entetes(jeton()),
      payload: { servings: 6 },
    });
    await attendre(() => historique.mock.calls.length >= 1, 'tentative d’écriture');
    await attendre(() => journal.error.mock.calls.length >= 1, 'journalisation de la panne');

    expect(reponse.statusCode).toBe(200);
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
        url: `/api/history/recipe/${ID_RECETTE}`,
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

  // La fiche d'une recette porte en plus ses lignes et ce qu'elle contient, calculé à la lecture.
  it('sert chaque colonne du modèle Recipe, sur la fiche, la création et la modification', () => {
    const colonnes = Object.keys(Recipe.getAttributes());
    const calcules = ['nutrition', 'allergens', 'diet', 'allergens_to_check'];
    const fiche = [...colonnes, 'ingredients', 'steps', ...calcules].sort();

    expect(champsServis('GET', '/api/recipes/{id}', '200').sort()).toEqual(fiche);
    expect(champsServis('POST', '/api/recipes/', '201').sort()).toEqual(fiche);
    expect(champsServis('PATCH', '/api/recipes/{id}', '200').sort()).toEqual(fiche);
  });

  // Dans la liste, une recette porte ses colonnes et l'énergie d'une portion.
  it('sert chaque colonne du modèle Recipe dans la liste', () => {
    const liste = routesDecrites(app).find((r) => cle(r) === 'GET /api/recipes/');
    const schema = liste?.operation.responses?.['200']?.content?.['application/json']?.schema as {
      properties: { data: { items: { properties: object } } };
    };
    const colonnes = Object.keys(Recipe.getAttributes());

    expect(Object.keys(schema.properties.data.items.properties).sort()).toEqual(
      [...colonnes, 'kcal_per_serving', 'kcal_complete'].sort()
    );
  });

  /* Une ligne se lit toujours depuis sa recette, dans l'ordre : ni la clé de sa recette ni sa
     position ne sortent. Un ingrédient porte en plus son aliment et son poids calculé. */
  it('sert chaque colonne des ingrédients et des étapes, sauf leur recette et leur position', () => {
    const fiche = routesDecrites(app).find((r) => cle(r) === 'GET /api/recipes/{id}');
    const schema = fiche?.operation.responses?.['200']?.content?.['application/json']?.schema as {
      properties: Record<'ingredients' | 'steps', { items: { properties: object } }>;
    };
    const servies = (attributs: object) =>
      Object.keys(attributs).filter((nom) => !['id_recipe', 'position'].includes(nom));

    expect(Object.keys(schema.properties.ingredients.items.properties).sort()).toEqual(
      [...servies(RecipeIngredient.getAttributes()), 'food', 'grams'].sort()
    );
    expect(Object.keys(schema.properties.steps.items.properties).sort()).toEqual(
      servies(RecipeStep.getAttributes()).sort()
    );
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
