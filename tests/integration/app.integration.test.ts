import jwt from 'jsonwebtoken';
import { MOTIF_UUID, REQUETE_INVALIDE } from '../../src/routes/schemas';
import { NOM_APPLICATION } from '../../src/services/identite.service';
import { article, ID_ARTICLE, reinitialiserModeles } from './doublures';
import {
  baseDeDonnees,
  CLE_APPLICATIVE,
  configuration,
  construireApplication,
  entetes,
  fermerApplication,
  journal,
  modeles,
  motifsRefuses,
  obtenirApplication,
  signerJeton,
} from './harness';

/* Tests d'INTÉGRATION de l'assemblage HTTP : santé, clé applicative, documentation,
   authentification et normalisation des erreurs, sur la vraie application Fastify. */

beforeEach(() => {
  reinitialiserModeles(modeles);
});

afterAll(async () => {
  await fermerApplication();
});

describe('santé du service (hors périmètre de la clé applicative)', () => {
  it("répond ok SANS clé applicative : les sondes d'infrastructure n'en portent pas", async () => {
    const app = await obtenirApplication();
    baseDeDonnees.authenticate.mockResolvedValueOnce(undefined);

    const reponse = await app.inject({ method: 'GET', url: '/health' });

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual({ status: 'ok' });
    // Il interroge vraiment la base avant de dire ok.
    expect(baseDeDonnees.authenticate).toHaveBeenCalledTimes(1);
  });

  it('répond 503 quand la base est inaccessible, sans rien dire de la panne', async () => {
    const app = await obtenirApplication();
    baseDeDonnees.authenticate.mockRejectedValueOnce(
      new Error('mot de passe refusé pour miamplan')
    );

    const reponse = await app.inject({ method: 'GET', url: '/health' });

    expect(reponse.statusCode).toBe(503);
    expect(reponse.json()).toEqual({ status: 'error', error: 'Base de données inaccessible.' });
    expect(reponse.body).not.toContain('mot de passe refusé');
  });
});

describe('clé applicative : portée réelle du hook', () => {
  // Une route de chaque famille de l'API, publique ou protégée.
  const routes = [
    { methode: 'POST' as const, url: '/api/auth/login' },
    { methode: 'POST' as const, url: '/api/auth/forgot-password/check' },
    { methode: 'GET' as const, url: '/api/auth/me' },
    { methode: 'GET' as const, url: '/api/admins' },
    { methode: 'GET' as const, url: '/api/articles' },
    { methode: 'DELETE' as const, url: `/api/articles/${ID_ARTICLE}` },
    { methode: 'GET' as const, url: `/api/history/article/${ID_ARTICLE}` },
  ];

  it.each(routes)('refuse $methode $url sans clé applicative', async ({ methode, url }) => {
    const app = await obtenirApplication();

    const reponse = await app.inject({ method: methode, url });

    expect(reponse.statusCode).toBe(403);
    expect(reponse.json()).toEqual({ error: 'Clé applicative manquante ou invalide.' });
  });

  it('refuse une clé applicative erronée', async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/articles',
      headers: { 'x-app-key': 'cle-de-quelqu-un-d-autre' },
    });

    expect(reponse.statusCode).toBe(403);
    expect(reponse.json()).toEqual({ error: 'Clé applicative manquante ou invalide.' });
  });

  // La clé est contrôlée AVANT le jeton : un jeton valable ne dispense pas de la clé.
  it('refuse un jeton valable présenté sans la clé applicative', async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/articles',
      headers: { authorization: `Bearer ${signerJeton()}` },
    });

    expect(reponse.statusCode).toBe(403);
    expect(reponse.json()).toEqual({ error: 'Clé applicative manquante ou invalide.' });
    expect(modeles.Article.findAndCountAll).not.toHaveBeenCalled();
  });

  it("la clé seule ne suffit pas : l'authentification reste exigée derrière", async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/articles',
      headers: { 'x-app-key': CLE_APPLICATIVE },
    });

    expect(reponse.statusCode).toBe(401);
    expect(reponse.json()).toEqual({ error: 'En-tête Authorization manquant ou invalide.' });
  });
});

describe('authentification', () => {
  interface RouteProtegee {
    methode: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    url: string;
    corps?: Record<string, unknown>;
    // La même requête, MAL FORMÉE : une adresse, un corps ou une chaîne de requête que le
    // schéma refuse. Absente quand la route n'a rien que le schéma puisse refuser.
    malFormee?: { url?: string; corps?: Record<string, unknown> };
  }

  const protegees: RouteProtegee[] = [
    { methode: 'GET', url: '/api/auth/me' },
    {
      methode: 'PATCH',
      url: '/api/auth/me',
      corps: { name: 'Camille R.' },
      malFormee: { corps: { email: 'pas-une-adresse' } },
    },
    {
      methode: 'PATCH',
      url: '/api/auth/me/password',
      corps: { old_password: 'Ancien1!', new_password: 'NouveauMotDePasse1!' },
      malFormee: { corps: { old_password: 'Ancien1!' } },
    },
    { methode: 'GET', url: '/api/admins' },
    {
      methode: 'POST',
      url: '/api/admins',
      corps: { email: 'nouveau@exemple.invalid', name: 'Nouveau' },
      malFormee: { corps: { name: 'Nouveau' } },
    },
    {
      methode: 'PATCH',
      url: `/api/admins/${ID_ARTICLE}`,
      corps: { name: 'Nouveau' },
      malFormee: { url: '/api/admins/42', corps: { email: 'pas-une-adresse' } },
    },
    {
      methode: 'DELETE',
      url: `/api/admins/${ID_ARTICLE}`,
      malFormee: { url: '/api/admins/42' },
    },
    { methode: 'GET', url: '/api/articles', malFormee: { url: '/api/articles?limit=abc' } },
    {
      methode: 'GET',
      url: `/api/articles/${ID_ARTICLE}`,
      malFormee: { url: '/api/articles/42' },
    },
    {
      methode: 'POST',
      url: '/api/articles',
      corps: { reference: 'AB-12', name: 'Stylo' },
      malFormee: { corps: { name: 'Stylo' } },
    },
    {
      methode: 'PATCH',
      url: `/api/articles/${ID_ARTICLE}`,
      corps: { name: 'Stylo' },
      malFormee: { url: '/api/articles/42', corps: { price: -1 } },
    },
    {
      methode: 'DELETE',
      url: `/api/articles/${ID_ARTICLE}`,
      malFormee: { url: '/api/articles/42' },
    },
    {
      methode: 'GET',
      url: `/api/history/article/${ID_ARTICLE}`,
      malFormee: { url: `/api/history/inconnue/${ID_ARTICLE}?limit=abc` },
    },
  ];

  // Les requêtes mal formées seules, puis toutes les requêtes à essayer : bien et mal formées.
  const malFormees = protegees.flatMap(({ methode, url, corps, malFormee }) =>
    malFormee
      ? [
          {
            methode,
            url: malFormee.url ?? url,
            corps: malFormee.corps ?? corps,
            forme: 'mal formée',
          },
        ]
      : []
  );
  const requetes = [
    ...protegees.map(({ methode, url, corps }) => ({ methode, url, corps, forme: 'bien formée' })),
    ...malFormees,
  ];

  function aucunModeleInterroge(): void {
    for (const modele of Object.values(modeles)) {
      for (const [nom, methode] of Object.entries(modele)) {
        // addHook et removeHook ne sont appelés qu'au montage de l'application, jamais par une requête.
        if (nom !== 'addHook' && nom !== 'removeHook') expect(methode).not.toHaveBeenCalled();
      }
    }
  }

  /* LE JETON EST VÉRIFIÉ AVANT LA VALIDATION (onRequest). Sans jeton, une requête mal formée
     répond donc 401 comme une bien formée, et non 400 : un appel sans jeton ne doit pas pouvoir
     lire les schémas dans les refus de validation. */
  it.each(requetes)('$methode $url ($forme) exige un jeton', async ({ methode, url, corps }) => {
    const app = await obtenirApplication();

    const reponse = await app.inject({ method: methode, url, headers: entetes(), payload: corps });

    expect(reponse.statusCode).toBe(401);
    expect(reponse.json()).toEqual({ error: 'En-tête Authorization manquant ou invalide.' });
    aucunModeleInterroge();
    // Aucun refus de validation n'a été prononcé, ni journalisé.
    expect(journal.warn).not.toHaveBeenCalledWith(
      'Requête refusée par la validation de schéma.',
      expect.anything()
    );
  });

  /* Un jeton SANS type n'ouvre rien : aucun repli sur « admin ». */
  it.each(requetes)(
    '$methode $url ($forme) refuse un jeton sans type',
    async ({ methode, url, corps }) => {
      const app = await obtenirApplication();
      const sansType = jwt.sign(
        { sub: 'uuid', email: 'camille.rousseau@exemple.invalid', name: 'Camille Rousseau' },
        process.env.JWT_SECRET as string,
        { algorithm: 'HS256' }
      );

      const reponse = await app.inject({
        method: methode,
        url,
        headers: { 'x-app-key': CLE_APPLICATIVE, authorization: `Bearer ${sansType}` },
        payload: corps,
      });

      expect(reponse.statusCode).toBe(403);
      expect(reponse.json()).toEqual({ error: 'Accès refusé.' });
      aucunModeleInterroge();
    }
  );

  /* Un type de jeton hors des listes autorisées est rejeté par construction : c'est ce qui
     empêche un jeton de réinitialisation de mot de passe de servir de jeton de session. */
  it.each(requetes)(
    '$methode $url ($forme) refuse un jeton de réinitialisation de mot de passe',
    async ({ methode, url, corps }) => {
      const app = await obtenirApplication();

      const reponse = await app.inject({
        method: methode,
        url,
        headers: entetes('admin', { type: 'password_reset', account_type: 'admin' }),
        payload: corps,
      });

      expect(reponse.statusCode).toBe(403);
      expect(reponse.json()).toEqual({ error: 'Accès refusé.' });
      aucunModeleInterroge();
    }
  );

  /* Le contrôle des cas ci-dessus : ces mêmes requêtes mal formées, présentées AVEC un jeton
     d'administrateur, sont bien refusées par le schéma. Sans lui, « mal formée » ne prouverait
     rien. Le refus précède aussi le mot de passe de gestion et tout accès à la base. */
  it.each(malFormees)(
    '$methode $url ($forme) répond 400 une fois le jeton présenté',
    async ({ methode, url, corps }) => {
      const app = await obtenirApplication();

      const reponse = await app.inject({
        method: methode,
        url,
        headers: entetes('admin'),
        payload: corps,
      });

      expect(reponse.statusCode).toBe(400);
      expect(Object.keys(reponse.json())).toEqual(['error']);
      aucunModeleInterroge();
    }
  );

  it('refuse un jeton signé avec un AUTRE secret', async () => {
    const app = await obtenirApplication();
    const forge = jwt.sign({ sub: 'uuid', type: 'admin' }, 'secret-de-quelqu-un-d-autre', {
      algorithm: 'HS256',
    });

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/articles',
      headers: { 'x-app-key': CLE_APPLICATIVE, authorization: `Bearer ${forge}` },
    });

    expect(reponse.statusCode).toBe(401);
    expect(reponse.json()).toEqual({ error: 'Jeton invalide ou expiré.' });
  });

  // Seul HS256 est accepté : un jeton « sans signature » (alg none) ne vaut rien.
  it('refuse un jeton non signé (algorithme « none »)', async () => {
    const app = await obtenirApplication();
    const encoder = (objet: object) => Buffer.from(JSON.stringify(objet)).toString('base64url');
    const nonSigne = `${encoder({ alg: 'none', typ: 'JWT' })}.${encoder({ sub: 'uuid', type: 'admin' })}.`;

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/articles',
      headers: { 'x-app-key': CLE_APPLICATIVE, authorization: `Bearer ${nonSigne}` },
    });

    expect(reponse.statusCode).toBe(401);
    expect(reponse.json()).toEqual({ error: 'Jeton invalide ou expiré.' });
  });

  it("refuse un en-tête Authorization qui n'est pas de type Bearer", async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/articles',
      headers: { 'x-app-key': CLE_APPLICATIVE, authorization: 'Basic dXNlcjpwYXNz' },
    });

    expect(reponse.statusCode).toBe(401);
    expect(reponse.json()).toEqual({ error: 'En-tête Authorization manquant ou invalide.' });
  });

  it('refuse un jeton EXPIRÉ', async () => {
    const app = await obtenirApplication();
    const expire = signerJeton({
      // Émis et expiré dans le passé.
      iat: Math.floor(Date.now() / 1000) - 7200,
      exp: Math.floor(Date.now() / 1000) - 3600,
    });

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/articles',
      headers: { 'x-app-key': CLE_APPLICATIVE, authorization: `Bearer ${expire}` },
    });

    expect(reponse.statusCode).toBe(401);
    expect(reponse.json()).toEqual({ error: 'Jeton invalide ou expiré.' });
  });
});

describe('documentation de l’API', () => {
  it('sert la description OpenAPI hors production, au nom de l’application', async () => {
    const app = await obtenirApplication();

    // Hors périmètre de la clé applicative : la documentation se consulte dans un navigateur.
    const reponse = await app.inject({ method: 'GET', url: '/docs/json' });

    expect(reponse.statusCode).toBe(200);
    const description = reponse.json();
    expect(description.info.title).toBe(`${NOM_APPLICATION} : API`);
    expect(description.components.securitySchemes.bearerAuth).toEqual({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    });
  });

  it('décrit toutes les routes de l’API, sous leur préfixe', async () => {
    const app = await obtenirApplication();

    const { paths } = (await app.inject({ method: 'GET', url: '/docs/json' })).json();

    const routes = Object.entries(paths as Record<string, Record<string, unknown>>)
      .flatMap(([chemin, methodes]) =>
        Object.keys(methodes).map((methode) => `${methode.toUpperCase()} ${chemin}`)
      )
      .sort();
    expect(routes).toEqual(
      [
        'GET /health',
        'POST /api/auth/login',
        'GET /api/auth/me',
        'PATCH /api/auth/me',
        'PATCH /api/auth/me/password',
        'POST /api/auth/forgot-password/reset',
        'POST /api/auth/forgot-password/check',
        'GET /api/admins/',
        'POST /api/admins/',
        'PATCH /api/admins/{id}',
        'DELETE /api/admins/{id}',
        'GET /api/articles/',
        'POST /api/articles/',
        'GET /api/articles/{id}',
        'PATCH /api/articles/{id}',
        'DELETE /api/articles/{id}',
        'GET /api/foods/',
        'POST /api/foods/',
        'GET /api/foods/{id}',
        'PATCH /api/foods/{id}',
        'POST /api/foods/{id}/conversions',
        'PATCH /api/foods/{id}/conversions/{conversionId}',
        'DELETE /api/foods/{id}/conversions/{conversionId}',
        'GET /api/history/{entity}/{id}',
      ].sort()
    );
  });

  it('sert la page de documentation hors production', async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({ method: 'GET', url: '/docs/' });

    expect(reponse.statusCode).toBe(200);
    expect(reponse.headers['content-type']).toContain('text/html');
  });

  // La documentation exposerait l'architecture de l'API : elle n'est pas servie en production.
  it('ne sert aucune documentation en production, sans rien changer au reste', async () => {
    const avant = configuration.NODE_ENV;
    configuration.NODE_ENV = 'production';
    let production: Awaited<ReturnType<typeof construireApplication>> | undefined;
    try {
      production = await construireApplication();

      for (const url of ['/docs', '/docs/', '/docs/json']) {
        expect((await production.inject({ method: 'GET', url })).statusCode).toBe(404);
      }
      // La santé et l'API répondent comme ailleurs.
      expect((await production.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
      const api = await production.inject({ method: 'GET', url: '/api/articles' });
      expect(api.statusCode).toBe(403);
      expect(api.json()).toEqual({ error: 'Clé applicative manquante ou invalide.' });
    } finally {
      configuration.NODE_ENV = avant;
      await production?.close();
    }
  });
});

describe('origines autorisées (CORS)', () => {
  it("autorise l'origine configurée, avec les identifiants et les méthodes de l'API", async () => {
    const app = await obtenirApplication();
    const origine = configuration.CORS_ORIGIN[0];

    const reponse = await app.inject({
      method: 'OPTIONS',
      url: '/api/articles',
      headers: { origin: origine, 'access-control-request-method': 'PATCH' },
    });

    // La pré-requête du navigateur ne porte ni clé ni jeton : elle ne doit pas en exiger.
    expect(reponse.statusCode).toBe(204);
    expect(reponse.headers['access-control-allow-origin']).toBe(origine);
    expect(reponse.headers['access-control-allow-credentials']).toBe('true');
    expect(reponse.headers['access-control-allow-methods']).toBe(
      'GET, POST, PUT, PATCH, DELETE, OPTIONS'
    );
  });

  it("n'autorise pas une origine inconnue", async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({
      method: 'OPTIONS',
      url: '/api/articles',
      headers: {
        origin: 'https://site-inconnu.exemple.invalid',
        'access-control-request-method': 'GET',
      },
    });

    // Absent, et non « * » : une configuration ouverte à tous renverrait l'étoile.
    expect(reponse.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('normalisation des erreurs par le gestionnaire global', () => {
  /* Une adresse inconnue répond au même format que le reste de l'API, et non par la page
     d'erreur de Fastify (trois champs, en anglais). */
  it.each([
    ['dans /api, avec la clé applicative et un jeton', 'GET', '/api/route-qui-n-existe-pas'],
    ['hors de /api', 'GET', '/nulle-part'],
    ['à la racine', 'GET', '/'],
    // Une route qui existe, appelée par une méthode qu'elle ne connaît pas.
    ['pour une méthode inconnue sur une route connue', 'PUT', '/api/articles'],
  ] as const)('une route inconnue %s rend 404 { error }', async (_cas, methode, url) => {
    const app = await obtenirApplication();

    const reponse = await app.inject({ method: methode, url, headers: entetes('admin') });

    expect(reponse.statusCode).toBe(404);
    expect(reponse.json()).toEqual({ error: 'Route introuvable.' });
  });

  /* Une requête SANS route peut échouer avant le 404 : son corps JSON est lu, et refusé, avant
     même la recherche de la route. Elle passe alors par le gestionnaire global, sans gabarit. */
  it('un corps JSON illisible envoyé à une adresse inconnue rend 400 { error }', async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({
      method: 'POST',
      url: '/nulle-part',
      headers: { ...entetes(), 'content-type': 'application/json' },
      payload: '{"email": "camille',
    });

    expect(reponse.statusCode).toBe(400);
    expect(Object.keys(reponse.json())).toEqual(['error']);
    expect(journal.error).not.toHaveBeenCalled();
  });

  /* UN REFUS DE VALIDATION LAISSE UNE TRACE. Sans elle, un utilisateur bloqué par un champ mal
     formé resterait inexplicable. On écrit le motif, qui nomme le champ fautif, et le GABARIT de
     route ; jamais l'adresse réelle ni le corps, où se trouveraient l'adresse saisie et le mot
     de passe. */
  it('un corps invalide au regard du schéma rend 400 en français, et journalise le motif sans le corps', async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: entetes(),
      payload: { email: 'adresse-saisie@exemple.invalid' },
    });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(journal.warn).toHaveBeenCalledWith('Requête refusée par la validation de schéma.', {
      method: 'POST',
      route: '/api/auth/login',
      motif: "body must have required property 'password'",
    });
    // Le corps de la requête ne doit se retrouver dans AUCUN champ du journal.
    expect(JSON.stringify(journal.warn.mock.calls)).not.toContain('adresse-saisie');
    expect(modeles.Admin.findOne).not.toHaveBeenCalled();
  });

  it('un paramètre d’adresse invalide est journalisé sous le GABARIT de la route', async () => {
    const app = await obtenirApplication();
    const motif = `params/id must match pattern "${MOTIF_UUID}"`;

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/articles/identifiant-mal-forme',
      headers: entetes('admin'),
    });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(journal.warn).toHaveBeenCalledWith('Requête refusée par la validation de schéma.', {
      method: 'GET',
      route: '/api/articles/:id',
      motif,
    });
    // Ni l'adresse réelle, ni l'identifiant saisi.
    expect(JSON.stringify(journal.warn.mock.calls)).not.toContain('identifiant-mal-forme');
  });

  it('une chaîne de requête invalide rend 400 au format { error }', async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/articles?limit=500',
      headers: entetes('admin'),
    });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual(['querystring/limit must be <= 100']);
  });

  /* UN REFUS (4xx) GARDE SON MESSAGE, même quand il ne vient pas de la validation : il dit à
     l'appelant quoi corriger, et ne porte rien du serveur. Ces messages sont ceux de Fastify. */
  it('un corps JSON illisible rend 400 en gardant son motif', async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { ...entetes(), 'content-type': 'application/json' },
      payload: '{"email": "camille',
    });

    expect(reponse.statusCode).toBe(400);
    expect(Object.keys(reponse.json())).toEqual(['error']);
    expect(reponse.json().error).toMatch(/not valid JSON/);
    // Un refus n'est pas une panne : il n'est pas journalisé comme une erreur du serveur.
    expect(journal.error).not.toHaveBeenCalled();
  });

  it('un corps JSON vide rend 400 en gardant son motif', async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { ...entetes(), 'content-type': 'application/json' },
      payload: '',
    });

    expect(reponse.statusCode).toBe(400);
    expect(Object.keys(reponse.json())).toEqual(['error']);
    expect(reponse.json().error).toMatch(/cannot be empty/);
  });

  it('un type de contenu non pris en charge rend 415 en gardant son motif', async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { ...entetes(), 'content-type': 'application/xml' },
      payload: '<connexion />',
    });

    expect(reponse.statusCode).toBe(415);
    expect(reponse.json()).toEqual({ error: 'Unsupported Media Type' });
    expect(journal.error).not.toHaveBeenCalled();
  });

  it('un corps trop volumineux rend 413 en gardant son motif', async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: entetes(),
      // Deux mégaoctets : au-delà de la limite de Fastify (un mégaoctet par défaut).
      payload: {
        email: 'camille.rousseau@exemple.invalid',
        password: 'x'.repeat(2 * 1024 * 1024),
      },
    });

    expect(reponse.statusCode).toBe(413);
    expect(Object.keys(reponse.json())).toEqual(['error']);
    expect(modeles.Admin.findOne).not.toHaveBeenCalled();
  });

  /* UNE ERREUR DU SERVEUR NE DIT JAMAIS SA CAUSE AU CLIENT. Une valeur que le schéma de RÉPONSE
     ne sait pas écrire fait échouer la sérialisation, HORS du try/catch du contrôleur ; le
     message de cette erreur porte la valeur lue en base. Le gestionnaire global la journalise,
     et répond la même phrase que les contrôleurs. */
  it('une réponse que le schéma ne sait pas écrire rend 500 sans rien dire de sa cause', async () => {
    const app = await obtenirApplication();
    modeles.Article.findByPk.mockResolvedValue(article({ price: 'valeur secrète de la base' }));

    const reponse = await app.inject({
      method: 'GET',
      url: `/api/articles/${ID_ARTICLE}`,
      headers: entetes('admin'),
    });

    expect(reponse.statusCode).toBe(500);
    expect(reponse.json()).toEqual({ error: 'Erreur interne du serveur.' });
    // Ni la valeur, ni le texte de l'erreur ne sortent.
    expect(reponse.body).not.toContain('valeur secrète');
    expect(reponse.body).not.toContain('cannot be converted');
  });

  it('journalise l’erreur non prévue, avec le gabarit de la route et sa cause', async () => {
    const app = await obtenirApplication();
    modeles.Article.findByPk.mockResolvedValue(article({ price: 'valeur secrète de la base' }));

    await app.inject({
      method: 'GET',
      url: `/api/articles/${ID_ARTICLE}`,
      headers: entetes('admin'),
    });

    expect(journal.error).toHaveBeenCalledTimes(1);
    expect(journal.error).toHaveBeenCalledWith('Erreur non prévue.', {
      method: 'GET',
      route: '/api/articles/:id',
      error: expect.any(Error),
    });
    // La cause est dans le journal, là où elle sert, et nulle part ailleurs.
    const [, contexte] = journal.error.mock.calls[0];
    expect((contexte.error as Error).message).toContain('valeur secrète de la base');
    // Le gabarit, jamais l'adresse réelle.
    expect(contexte.route).not.toContain(ID_ARTICLE);
  });

  // La même réponse, qu'une panne soit rattrapée par un contrôleur ou par le gestionnaire global.
  it('répond la même chose qu’une panne rattrapée par un contrôleur', async () => {
    const app = await obtenirApplication();
    const lire = () =>
      app.inject({ method: 'GET', url: `/api/articles/${ID_ARTICLE}`, headers: entetes('admin') });

    modeles.Article.findByPk.mockRejectedValue(new Error('connexion perdue'));
    const parLeControleur = await lire();
    modeles.Article.findByPk.mockResolvedValue(article({ price: 'illisible' }));
    const parLeGestionnaire = await lire();

    expect(parLeGestionnaire.statusCode).toBe(parLeControleur.statusCode);
    expect(parLeGestionnaire.body).toBe(parLeControleur.body);
  });
});
