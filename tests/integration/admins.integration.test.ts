import bcrypt from 'bcrypt';
import { UniqueConstraintError } from 'sequelize';
import { NOM_MAX } from '../../src/routes/auth/bornes';
import { MOTIF_UUID, REQUETE_INVALIDE } from '../../src/routes/schemas';
import { administrateur, ID_AUTRE_ADMIN, reinitialiserModeles } from './doublures';
import {
  configuration,
  EMPREINTE_DE_GESTION,
  entetes,
  entetesGestion,
  fermerApplication,
  ID_ADMIN,
  modeles,
  motifsRefuses,
  obtenirApplication,
  reinitialiserLimites,
} from './harness';

/* Tests d'INTÉGRATION HTTP de la gestion des administrateurs (/api/admins).
 *
 * Trois points de fond :
 *   • la SÉRIALISATION : chaque champ du compte passe le schéma, poste compris, et l'empreinte du
 *     mot de passe ne sort d'aucune route, même quand le modèle la porte ;
 *   • la DOUBLE PORTE des mutations : un jeton d'administrateur ne suffit pas, il faut en plus le
 *     mot de passe de gestion (en-tête x-management-password), fermé par défaut ;
 *   • les identifiants d'adresse sont des UUID : toute autre forme est refusée par le schéma,
 *     avant le contrôleur et avant la base.
 */

const COMPTE_COMPLET = {
  id: ID_AUTRE_ADMIN,
  email: 'lea.roux@exemple.invalid',
  name: 'Léa Roux',
  job_title: 'Direction',
};

beforeEach(() => {
  reinitialiserModeles(modeles);
  reinitialiserLimites();
  configuration.ADMIN_MGMT_PASSWORD_HASH = EMPREINTE_DE_GESTION;
});

afterAll(async () => {
  await fermerApplication();
});

describe('GET /api/admins', () => {
  it('rend chaque administrateur avec son poste, ou null quand il n’en a pas', async () => {
    const app = await obtenirApplication();
    modeles.Admin.findAll.mockResolvedValue([
      administrateur(COMPTE_COMPLET),
      administrateur({ id: ID_ADMIN, job_title: null }),
    ]);

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/admins',
      headers: entetes('admin'),
    });

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual({
      data: [
        COMPTE_COMPLET,
        {
          id: ID_ADMIN,
          email: 'camille.rousseau@exemple.invalid',
          name: 'Camille Rousseau',
          job_title: null,
        },
      ],
      total: 2,
    });
  });

  /* Le schéma de réponse est le dernier rempart : même si une lecture rendait un jour la ligne
     entière, l'empreinte du mot de passe ne sortirait pas. */
  it('ne laisse jamais sortir l’empreinte du mot de passe, même si le modèle la rend', async () => {
    const app = await obtenirApplication();
    modeles.Admin.findAll.mockResolvedValue([
      administrateur({ password_hash: '$2b$12$empreintequinedoitpassortir' }),
    ]);

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/admins',
      headers: entetes('admin'),
    });

    expect(reponse.statusCode).toBe(200);
    expect(Object.keys(reponse.json().data[0])).toEqual(['id', 'email', 'name', 'job_title']);
    expect(reponse.body).not.toContain('$2b$');
  });

  // La lecture ne demande pas le mot de passe de gestion, même quand il n'est pas configuré.
  it('reste lisible sans mot de passe de gestion', async () => {
    const app = await obtenirApplication();
    configuration.ADMIN_MGMT_PASSWORD_HASH = '';
    modeles.Admin.findAll.mockResolvedValue([]);

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/admins',
      headers: entetes('admin'),
    });

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual({ data: [], total: 0 });
  });

  it('rend 500 au format { error } quand la base ne répond pas', async () => {
    const app = await obtenirApplication();
    modeles.Admin.findAll.mockRejectedValue(new Error('connexion perdue'));

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/admins',
      headers: entetes('admin'),
    });

    expect(reponse.statusCode).toBe(500);
    expect(reponse.json()).toEqual({ error: 'Erreur interne du serveur.' });
  });
});

/* Les quatre mutations : la même double porte devant chacune. */
describe('mot de passe de gestion, devant chaque mutation', () => {
  const mutations = [
    {
      methode: 'POST' as const,
      url: '/api/admins',
      corps: { email: 'nouveau@exemple.invalid', name: 'Nouveau' },
    },
    { methode: 'PATCH' as const, url: `/api/admins/${ID_AUTRE_ADMIN}`, corps: { name: 'Léa R.' } },
    { methode: 'DELETE' as const, url: `/api/admins/${ID_AUTRE_ADMIN}` },
  ];

  function aucuneEcriture(): void {
    for (const methode of Object.values(modeles.Admin)) expect(methode).not.toHaveBeenCalled();
  }

  /* FERMÉ PAR DÉFAUT : sans secret configuré, la gestion est verrouillée. Un secret absent ne
     vaut jamais « pas de contrôle ». */
  it.each(mutations)(
    '$methode $url : 503 quand le secret n’est pas configuré',
    async ({ methode, url, corps }) => {
      const app = await obtenirApplication();
      configuration.ADMIN_MGMT_PASSWORD_HASH = '';

      const reponse = await app.inject({
        method: methode,
        url,
        headers: entetesGestion(),
        payload: corps,
      });

      expect(reponse.statusCode).toBe(503);
      expect(reponse.json()).toEqual({
        error: "La gestion des administrateurs n'est pas configurée.",
      });
      aucuneEcriture();
    }
  );

  it.each(mutations)(
    '$methode $url : 403 sans l’en-tête x-management-password',
    async ({ methode, url, corps }) => {
      const app = await obtenirApplication();

      const reponse = await app.inject({
        method: methode,
        url,
        headers: entetes('admin'),
        payload: corps,
      });

      expect(reponse.statusCode).toBe(403);
      expect(reponse.json()).toEqual({ error: 'Mot de passe de gestion requis.' });
      aucuneEcriture();
    }
  );

  it.each(mutations)(
    '$methode $url : 403 avec un mot de passe de gestion faux',
    async ({ methode, url, corps }) => {
      const app = await obtenirApplication();

      const reponse = await app.inject({
        method: methode,
        url,
        headers: entetesGestion('Pas-Le-Bon-Secret-1!'),
        payload: corps,
      });

      expect(reponse.statusCode).toBe(403);
      expect(reponse.json()).toEqual({ error: 'Mot de passe de gestion invalide.' });
      aucuneEcriture();
    }
  );

  // Le jeton est contrôlé AVANT le secret : sans jeton, le secret n'est même pas regardé.
  it.each(mutations)(
    '$methode $url : 401 avec le bon secret mais sans jeton',
    async ({ methode, url, corps }) => {
      const app = await obtenirApplication();
      const { authorization: _jeton, ...sansJeton } = entetesGestion();

      const reponse = await app.inject({
        method: methode,
        url,
        headers: sansJeton,
        payload: corps,
      });

      expect(reponse.statusCode).toBe(401);
      aucuneEcriture();
    }
  );

  it('refuse le 6e essai en 429, avec Retry-After, même avec le bon secret', async () => {
    const app = await obtenirApplication();
    const supprimer = (motDePasse?: string) =>
      app.inject({
        method: 'DELETE',
        url: `/api/admins/${ID_AUTRE_ADMIN}`,
        headers: entetesGestion(motDePasse),
      });
    for (let i = 0; i < 5; i++) {
      expect((await supprimer('Pas-Le-Bon-Secret-1!')).statusCode).toBe(403);
    }

    const reponse = await supprimer();

    expect(reponse.statusCode).toBe(429);
    expect(reponse.json()).toEqual({
      error: 'Trop de tentatives sur le mot de passe de gestion. Réessaie dans quelques minutes.',
    });
    expect(Number(reponse.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(reponse.headers['retry-after'])).toBeLessThanOrEqual(900);
    aucuneEcriture();
  });

  // Les essais se comptent par administrateur connecté : un autre n'est pas bloqué.
  it('ne bloque pas un autre administrateur', async () => {
    const app = await obtenirApplication();
    for (let i = 0; i < 5; i++) {
      await app.inject({
        method: 'DELETE',
        url: `/api/admins/${ID_AUTRE_ADMIN}`,
        headers: entetesGestion('Pas-Le-Bon-Secret-1!'),
      });
    }
    modeles.Admin.destroy.mockResolvedValue(1);

    const reponse = await app.inject({
      method: 'DELETE',
      url: `/api/admins/${ID_ADMIN}`,
      headers: { ...entetesGestion(), ...entetes('admin', { sub: ID_AUTRE_ADMIN }) },
    });

    expect(reponse.statusCode).toBe(204);
  });

  /* LE CORPS EST VALIDÉ AVANT LE MOT DE PASSE DE GESTION (qui reste en preHandler, quand le jeton
     est vérifié en onRequest). Une demande mal formée est donc refusée par le schéma sans
     consommer d'essai : un écran qui envoie dix fois un formulaire incomplet ne verrouille pas
     son administrateur. */
  it('ne consomme aucun essai du secret pour une demande mal formée, même avec un secret faux', async () => {
    const app = await obtenirApplication();
    const malFormees = [
      { method: 'POST' as const, url: '/api/admins', payload: { name: 'Sans adresse' } },
      {
        method: 'PATCH' as const,
        url: `/api/admins/${ID_AUTRE_ADMIN}`,
        payload: { email: 'pas-une-adresse' },
      },
      { method: 'DELETE' as const, url: '/api/admins/identifiant-mal-forme' },
    ];
    // Dix demandes mal formées, soit le double de la limite, toutes avec un secret FAUX.
    for (let i = 0; i < 10; i++) {
      const reponse = await app.inject({
        ...malFormees[i % malFormees.length],
        headers: entetesGestion('Pas-Le-Bon-Secret-1!'),
      });
      expect(reponse.statusCode).toBe(400);
    }
    modeles.Admin.destroy.mockResolvedValue(1);

    // Aucun essai n'a été compté : le bon secret passe encore, sans 429.
    const reponse = await app.inject({
      method: 'DELETE',
      url: `/api/admins/${ID_AUTRE_ADMIN}`,
      headers: entetesGestion(),
    });

    expect(reponse.statusCode).toBe(204);
  });

  // À l'inverse, une demande BIEN formée avec un secret faux compte, elle, pour un essai.
  it('compte un essai pour une demande bien formée présentée avec un secret faux', async () => {
    const app = await obtenirApplication();
    for (let i = 0; i < 5; i++) {
      const reponse = await app.inject({
        method: 'POST',
        url: '/api/admins',
        headers: entetesGestion('Pas-Le-Bon-Secret-1!'),
        payload: { email: 'nouveau@exemple.invalid', name: 'Nouveau' },
      });
      expect(reponse.statusCode).toBe(403);
    }

    const reponse = await app.inject({
      method: 'POST',
      url: '/api/admins',
      headers: entetesGestion(),
      payload: { email: 'nouveau@exemple.invalid', name: 'Nouveau' },
    });

    expect(reponse.statusCode).toBe(429);
    aucuneEcriture();
  });
});

describe('POST /api/admins', () => {
  function creer(payload: Record<string, unknown>) {
    return obtenirApplication().then((app) =>
      app.inject({ method: 'POST', url: '/api/admins', headers: entetesGestion(), payload })
    );
  }

  beforeEach(() => {
    modeles.Admin.count.mockResolvedValue(0);
    modeles.Admin.create.mockImplementation(async (valeurs: Record<string, unknown>) =>
      administrateur({ id: ID_AUTRE_ADMIN, ...valeurs })
    );
  });

  /* Le compte naît SANS mot de passe connu : le nouvel administrateur choisit le sien par le
     lien que crée la commande du serveur (commands/lien-mot-de-passe). */
  it('crée le compte sans mot de passe connu, et le rend sans empreinte', async () => {
    const reponse = await creer({
      email: 'lea.roux@exemple.invalid',
      name: 'Léa Roux',
      job_title: '  Direction ',
    });

    expect(reponse.statusCode).toBe(201);
    expect(reponse.json()).toEqual(COMPTE_COMPLET);
    expect(reponse.body).not.toContain('$2b$');

    // Une vraie empreinte bcrypt, au coût commun, d'un secret que personne ne connaît.
    const valeurs = modeles.Admin.create.mock.calls[0][0];
    expect(bcrypt.getRounds(valeurs.password_hash)).toBe(12);
    expect(valeurs).toMatchObject({
      email: 'lea.roux@exemple.invalid',
      name: 'Léa Roux',
      job_title: 'Direction',
    });
  });

  // Un poste nul passe le schéma d'entrée comme celui de sortie.
  it('accepte un poste nul', async () => {
    const reponse = await creer({
      email: 'lea.roux@exemple.invalid',
      name: 'Léa Roux',
      job_title: null,
    });

    expect(reponse.statusCode).toBe(201);
    expect(reponse.json().job_title).toBeNull();
  });

  it('rend 409 quand un administrateur porte déjà cette adresse, sans rien créer', async () => {
    modeles.Admin.count.mockResolvedValue(1);

    const reponse = await creer({ email: 'Lea.Roux@exemple.invalid', name: 'Léa Roux' });

    expect(reponse.statusCode).toBe(409);
    expect(reponse.json()).toEqual({ error: 'Un administrateur avec cet email existe déjà.' });
    expect(modeles.Admin.create).not.toHaveBeenCalled();
  });

  it('rend 409 quand la contrainte d’unicité de la base refuse l’écriture', async () => {
    modeles.Admin.create.mockRejectedValue(new UniqueConstraintError({}));

    const reponse = await creer({ email: 'lea.roux@exemple.invalid', name: 'Léa Roux' });

    expect(reponse.statusCode).toBe(409);
    expect(reponse.json()).toEqual({ error: 'Un administrateur avec cet email existe déjà.' });
  });

  it.each([
    ['sans adresse', { name: 'Léa Roux' }, /must have required property 'email'/],
    ['sans nom', { email: 'lea.roux@exemple.invalid' }, /must have required property 'name'/],
    [
      'avec une adresse mal formée',
      { email: 'pas-une-adresse', name: 'Léa Roux' },
      /email must match format "email"/,
    ],
    [
      'avec un nom vide',
      { email: 'lea.roux@exemple.invalid', name: '' },
      /name must NOT have fewer than 1 characters/,
    ],
    [
      // La colonne garde 255 caractères : au-delà, la base lèverait, et la réponse serait un 500.
      'avec un nom de 256 caractères',
      { email: 'lea.roux@exemple.invalid', name: 'N'.repeat(NOM_MAX + 1) },
      /name must NOT have more than 255 characters/,
    ],
    [
      'avec un poste de plus de 100 caractères',
      { email: 'lea.roux@exemple.invalid', name: 'Léa Roux', job_title: 'x'.repeat(101) },
      /job_title must NOT have more than 100 characters/,
    ],
  ])('rend 400 %s, sans rien chercher ni créer', async (_cas, payload, motif) => {
    const reponse = await creer(payload);

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual([expect.stringMatching(motif)]);
    expect(modeles.Admin.count).not.toHaveBeenCalled();
    expect(modeles.Admin.create).not.toHaveBeenCalled();
  });

  // La colonne garde 100 caractères : la borne est incluse.
  it('accepte un poste de 100 caractères exactement', async () => {
    const reponse = await creer({
      email: 'lea.roux@exemple.invalid',
      name: 'Léa Roux',
      job_title: 'x'.repeat(100),
    });

    expect(reponse.statusCode).toBe(201);
  });

  it('accepte un nom de 255 caractères exactement : la borne est incluse', async () => {
    expect(NOM_MAX).toBe(255);

    const reponse = await creer({
      email: 'lea.roux@exemple.invalid',
      name: 'N'.repeat(NOM_MAX),
    });

    expect(reponse.statusCode).toBe(201);
    expect(reponse.json().name).toHaveLength(255);
  });

  it('enregistre et rend le nom sans ses espaces de bord', async () => {
    const reponse = await creer({ email: 'lea.roux@exemple.invalid', name: '  Léa Roux \t' });

    expect(reponse.statusCode).toBe(201);
    expect(modeles.Admin.create.mock.calls[0][0].name).toBe('Léa Roux');
    expect(reponse.json().name).toBe('Léa Roux');
  });

  // Le schéma laisse passer un nom fait d'espaces (il n'est pas vide) : le contrôleur le refuse.
  it('rend 400 sur un nom fait d’espaces, sans rien chercher ni créer', async () => {
    const reponse = await creer({ email: 'lea.roux@exemple.invalid', name: '   ' });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: "Le nom de l'administrateur est obligatoire." });
    expect(modeles.Admin.count).not.toHaveBeenCalled();
    expect(modeles.Admin.create).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/admins/:id', () => {
  function modifier(payload: Record<string, unknown>, id: string = ID_AUTRE_ADMIN) {
    return obtenirApplication().then((app) =>
      app.inject({
        method: 'PATCH',
        url: `/api/admins/${id}`,
        headers: entetesGestion(),
        payload,
      })
    );
  }

  it('met à jour l’adresse, le nom et le poste, et rend le compte sans son empreinte', async () => {
    const admin = administrateur(COMPTE_COMPLET);
    modeles.Admin.findByPk.mockResolvedValue(admin);
    modeles.Admin.count.mockResolvedValue(0);

    const reponse = await modifier({
      email: 'lea.r@exemple.invalid',
      name: 'Léa R.',
      job_title: ' Direction générale ',
    });

    expect(reponse.statusCode).toBe(200);
    expect(modeles.Admin.findByPk).toHaveBeenCalledWith(ID_AUTRE_ADMIN);
    expect(admin.update).toHaveBeenCalledWith({
      email: 'lea.r@exemple.invalid',
      name: 'Léa R.',
      job_title: 'Direction générale',
    });
    expect(reponse.json()).toEqual({
      id: ID_AUTRE_ADMIN,
      email: 'lea.r@exemple.invalid',
      name: 'Léa R.',
      job_title: 'Direction générale',
    });
  });

  it('efface le poste quand il est envoyé vide ou nul', async () => {
    for (const job_title of ['', null]) {
      const admin = administrateur(COMPTE_COMPLET);
      modeles.Admin.findByPk.mockResolvedValue(admin);

      const reponse = await modifier({ job_title });

      expect(reponse.statusCode).toBe(200);
      expect(admin.update).toHaveBeenCalledWith({ job_title: null });
      expect(reponse.json().job_title).toBeNull();
    }
  });

  /* Le mot de passe d'un autre administrateur ne se choisit pas : son titulaire le choisit par un
     lien. Un mot de passe dans le corps n'est rien, et seul il ne laisse aucun champ à écrire. */
  it('ignore un mot de passe dans le corps, et rend 400 quand il était seul', async () => {
    const admin = administrateur(COMPTE_COMPLET);
    modeles.Admin.findByPk.mockResolvedValue(admin);

    const reponse = await modifier({ password: 'NouveauMotDePasse1!', password_hash: 'forgee' });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: 'Aucun champ valide à mettre à jour.' });
    expect(admin.update).not.toHaveBeenCalled();
  });

  it('rend 404 quand l’administrateur n’existe pas', async () => {
    modeles.Admin.findByPk.mockResolvedValue(null);

    const reponse = await modifier({ name: 'Léa R.' });

    expect(reponse.statusCode).toBe(404);
    expect(reponse.json()).toEqual({ error: 'Administrateur non trouvé.' });
  });

  it('rend 409 quand un autre administrateur porte déjà cette adresse', async () => {
    const admin = administrateur(COMPTE_COMPLET);
    modeles.Admin.findByPk.mockResolvedValue(admin);
    modeles.Admin.count.mockResolvedValue(1);

    const reponse = await modifier({ email: 'camille.rousseau@exemple.invalid' });

    expect(reponse.statusCode).toBe(409);
    expect(reponse.json()).toEqual({ error: 'Un administrateur avec cet email existe déjà.' });
    expect(admin.update).not.toHaveBeenCalled();
  });

  it('rend 400 sur une adresse mal formée, sans lire le compte', async () => {
    const reponse = await modifier({ email: 'pas-une-adresse' });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual([expect.stringMatching(/email must match format "email"/)]);
    expect(modeles.Admin.findByPk).not.toHaveBeenCalled();
  });

  it('rend 400 sur un nom de 256 caractères, sans lire le compte, et accepte 255', async () => {
    const admin = administrateur(COMPTE_COMPLET);
    modeles.Admin.findByPk.mockResolvedValue(admin);

    const tropLong = await modifier({ name: 'N'.repeat(NOM_MAX + 1) });
    expect(tropLong.statusCode).toBe(400);
    expect(tropLong.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual([
      expect.stringMatching(/name must NOT have more than 255 characters/),
    ]);
    expect(modeles.Admin.findByPk).not.toHaveBeenCalled();

    const aLaBorne = await modifier({ name: 'N'.repeat(NOM_MAX) });
    expect(aLaBorne.statusCode).toBe(200);
  });

  it('enregistre et rend le nom sans ses espaces de bord', async () => {
    const admin = administrateur(COMPTE_COMPLET);
    modeles.Admin.findByPk.mockResolvedValue(admin);

    const reponse = await modifier({ name: '  Léa R. ' });

    expect(reponse.statusCode).toBe(200);
    expect(admin.update).toHaveBeenCalledWith({ name: 'Léa R.' });
    expect(reponse.json().name).toBe('Léa R.');
  });

  it('rend 400 sur un nom fait d’espaces, sans rien écrire', async () => {
    const admin = administrateur(COMPTE_COMPLET);
    modeles.Admin.findByPk.mockResolvedValue(admin);

    const reponse = await modifier({ name: '   ', job_title: 'Direction' });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: "Le nom de l'administrateur est obligatoire." });
    expect(admin.update).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/admins/:id', () => {
  function supprimer(id: string) {
    return obtenirApplication().then((app) =>
      app.inject({ method: 'DELETE', url: `/api/admins/${id}`, headers: entetesGestion() })
    );
  }

  it('supprime un administrateur et rend 204 avec un corps vide', async () => {
    modeles.Admin.destroy.mockResolvedValue(1);

    const reponse = await supprimer(ID_AUTRE_ADMIN);

    expect(reponse.statusCode).toBe(204);
    expect(reponse.body).toBe('');
    expect(modeles.Admin.destroy).toHaveBeenCalledWith({ where: { id: ID_AUTRE_ADMIN } });
  });

  /* L'identifiant de l'adresse est comparé à celui du JETON : on ne supprime pas son propre
     compte, même avec le mot de passe de gestion. */
  it('refuse en 409 la suppression de son propre compte, sans rien supprimer', async () => {
    const reponse = await supprimer(ID_ADMIN);

    expect(reponse.statusCode).toBe(409);
    expect(reponse.json()).toEqual({ error: 'Impossible de supprimer son propre compte.' });
    expect(modeles.Admin.destroy).not.toHaveBeenCalled();
  });

  it('rend 404 quand l’administrateur n’existe pas', async () => {
    modeles.Admin.destroy.mockResolvedValue(0);

    const reponse = await supprimer(ID_AUTRE_ADMIN);

    expect(reponse.statusCode).toBe(404);
    expect(reponse.json()).toEqual({ error: 'Administrateur non trouvé.' });
  });
});

/* LES IDENTIFIANTS D'ADRESSE SONT DES UUID. Une autre valeur est refusée par le schéma (400),
   avant le contrôleur : sans cela, elle irait jusqu'à la base, qui lèverait une erreur de type,
   et une adresse mal recopiée répondrait 500. Le motif est écrit en clair dans la source : le
   format « uuid » d'Ajv accepterait aussi la forme « urn:uuid:… », que la base refuse. */
describe('identifiant mal formé', () => {
  const routes = [
    { methode: 'PATCH' as const, suffixe: '', corps: { name: 'Léa R.' } },
    { methode: 'DELETE' as const, suffixe: '' },
  ];
  const malFormes = [
    '42',
    'identifiant',
    `${ID_AUTRE_ADMIN}0`,
    ID_AUTRE_ADMIN.replace(/-/g, ''),
    `urn:uuid:${ID_AUTRE_ADMIN}`,
    `{${ID_AUTRE_ADMIN}}`,
  ];

  it.each(routes.flatMap((route) => malFormes.map((id) => ({ ...route, id }))))(
    '$methode /api/admins/$id$suffixe : 400 au format { error }, modèle jamais interrogé',
    async ({ methode, suffixe, corps, id }) => {
      const app = await obtenirApplication();

      const reponse = await app.inject({
        method: methode,
        url: `/api/admins/${id}${suffixe}`,
        headers: entetesGestion(),
        payload: corps,
      });

      expect(reponse.statusCode).toBe(400);
      expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
      expect(motifsRefuses()).toEqual([`params/id must match pattern "${MOTIF_UUID}"`]);
      for (const methodeDuModele of Object.values(modeles.Admin)) {
        expect(methodeDuModele).not.toHaveBeenCalled();
      }
    }
  );

  // La casse d'un UUID n'est pas une faute : il est accepté en majuscules.
  it('accepte un identifiant écrit en majuscules', async () => {
    const app = await obtenirApplication();
    modeles.Admin.destroy.mockResolvedValue(1);

    const reponse = await app.inject({
      method: 'DELETE',
      url: `/api/admins/${ID_AUTRE_ADMIN.toUpperCase()}`,
      headers: entetesGestion(),
    });

    expect(reponse.statusCode).toBe(204);
  });
});
