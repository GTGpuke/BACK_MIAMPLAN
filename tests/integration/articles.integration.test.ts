import { Op, UniqueConstraintError } from 'sequelize';
import { MOTIF_UUID, REQUETE_INVALIDE } from '../../src/routes/schemas';
import { article, ID_ARTICLE, ID_AUTRE_ARTICLE, reinitialiserModeles } from './doublures';
import {
  entetes,
  fermerApplication,
  ID_ADMIN,
  journal,
  modeles,
  motifsRefuses,
  obtenirApplication,
} from './harness';

/* Tests d'INTÉGRATION HTTP de la ressource d'exemple (/api/articles).
 *
 * Le sujet est ce qu'aucun test de contrôleur ne voit : la VALIDATION de ce qui entre et la
 * SÉRIALISATION de ce qui sort. En particulier :
 *   • le prix est une colonne DECIMAL, que la base rend en CHAÎNE (« 12.50 ») : le schéma de
 *     réponse doit la servir en NOMBRE ;
 *   • chaque champ du modèle doit figurer au schéma, sans quoi il disparaît de la réponse sans
 *     un mot ;
 *   • une suppression répond 204, sans corps ;
 *   • l'identifiant d'adresse est un UUID : toute autre forme est refusée avant le contrôleur.
 */

// L'article de référence, tel que la réponse doit le rendre.
const ARTICLE_SERVI = {
  id: ID_ARTICLE,
  reference: 'AB-12',
  name: 'Stylo bille',
  price: 12.5,
  comment: 'Vendu par lot de dix.',
  is_active: true,
};

beforeEach(() => {
  reinitialiserModeles(modeles);
});

afterAll(async () => {
  await fermerApplication();
});

describe('GET /api/articles', () => {
  function lister(requete = '') {
    return obtenirApplication().then((app) =>
      app.inject({ method: 'GET', url: `/api/articles${requete}`, headers: entetes('admin') })
    );
  }

  beforeEach(() => {
    modeles.Article.findAndCountAll.mockResolvedValue({ count: 0, rows: [] });
  });

  it('sérialise la page : chaque champ du modèle passe, et le prix sort en NOMBRE', async () => {
    modeles.Article.findAndCountAll.mockResolvedValue({
      count: 2,
      rows: [
        article(),
        article({
          id: ID_AUTRE_ARTICLE,
          reference: 'CD-34',
          name: 'Gomme',
          price: null,
          comment: null,
          is_active: false,
        }),
      ],
    });

    const reponse = await lister();

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual({
      data: [
        ARTICLE_SERVI,
        {
          id: ID_AUTRE_ARTICLE,
          reference: 'CD-34',
          name: 'Gomme',
          price: null,
          comment: null,
          is_active: false,
        },
      ],
      total: 2,
      page: 1,
      limit: 25,
    });
    // Un nombre JSON, pas une chaîne : « "price":12.5 » et non « "price":"12.50" ».
    expect(reponse.body).toContain('"price":12.5');
    expect(reponse.body).not.toContain('"price":"');
  });

  it.each([
    ['12.50', 12.5],
    ['0.00', 0],
    ['1234567.89', 1234567.89],
    ['3', 3],
    // Un prix déjà numérique (créé à l'instant, pas encore relu en base) sort tel quel.
    [7.25, 7.25],
    [0, 0],
  ])('sert le prix « %s » rendu par la base comme le nombre %d', async (enBase, servi) => {
    modeles.Article.findAndCountAll.mockResolvedValue({
      count: 1,
      rows: [article({ price: enBase })],
    });

    const reponse = await lister();

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json().data[0].price).toBe(servi);
  });

  // Une colonne que le schéma ne connaît pas ne sort pas : il faut l'y ajouter pour la servir.
  it('retire de la réponse un champ absent du schéma', async () => {
    modeles.Article.findAndCountAll.mockResolvedValue({
      count: 1,
      rows: [article({ colonne_future: 'pas encore au schéma' })],
    });

    const reponse = await lister();

    expect(Object.keys(reponse.json().data[0])).toEqual(Object.keys(ARTICLE_SERVI));
  });

  it('applique la page 1 et la limite 25 par défaut, triées par nom', async () => {
    await lister();

    expect(modeles.Article.findAndCountAll).toHaveBeenCalledWith({
      where: undefined,
      order: [
        ['name', 'ASC'],
        ['id', 'ASC'],
      ],
      limit: 25,
      offset: 0,
    });
  });

  // La chaîne de requête arrive en texte : le schéma la convertit en entiers avant le contrôleur.
  it('convertit la page et la limite en entiers, et rend ceux qu’il a appliqués', async () => {
    const reponse = await lister('?page=3&limit=10');

    const options = modeles.Article.findAndCountAll.mock.calls[0][0];
    expect(options.limit).toBe(10);
    expect(options.offset).toBe(20);
    expect(reponse.json()).toEqual({ data: [], total: 0, page: 3, limit: 10 });
  });

  it('cherche dans le nom et la référence', async () => {
    await lister('?search=%20stylo%20');

    expect(modeles.Article.findAndCountAll.mock.calls[0][0].where).toEqual({
      [Op.or]: [{ name: { [Op.iLike]: '%stylo%' } }, { reference: { [Op.iLike]: '%stylo%' } }],
    });
  });

  it.each([
    ['?limit=101', /limit must be <= 100/],
    ['?limit=0', /limit must be >= 1/],
    ['?page=0', /page must be >= 1/],
    ['?page=deux', /page must be integer/],
    ['?limit=2.5', /limit must be integer/],
    [`?search=${'a'.repeat(121)}`, /search must NOT have more than 120 characters/],
  ])('rend 400 sur « %s », sans lire la base', async (requete, motif) => {
    const reponse = await lister(requete);

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual([expect.stringMatching(motif)]);
    expect(modeles.Article.findAndCountAll).not.toHaveBeenCalled();
  });

  it('accepte la limite de 100 et une recherche de 120 caractères : les bornes sont incluses', async () => {
    const reponse = await lister(`?limit=100&search=${'a'.repeat(120)}`);

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json().limit).toBe(100);
  });

  it('rend 500 au format { error } quand la base ne répond pas', async () => {
    modeles.Article.findAndCountAll.mockRejectedValue(new Error('connexion perdue'));

    const reponse = await lister();

    expect(reponse.statusCode).toBe(500);
    expect(reponse.json()).toEqual({ error: 'Erreur interne du serveur.' });
  });
});

describe('GET /api/articles/:id', () => {
  function lire(id: string = ID_ARTICLE) {
    return obtenirApplication().then((app) =>
      app.inject({ method: 'GET', url: `/api/articles/${id}`, headers: entetes('admin') })
    );
  }

  it('sert la fiche : chaque champ du modèle passe le schéma, le prix en nombre', async () => {
    modeles.Article.findByPk.mockResolvedValue(article());

    const reponse = await lire();

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual(ARTICLE_SERVI);
    expect(modeles.Article.findByPk).toHaveBeenCalledWith(ID_ARTICLE);
  });

  it('sert un prix et un commentaire nuls sans échouer à la sérialisation', async () => {
    modeles.Article.findByPk.mockResolvedValue(article({ price: null, comment: null }));

    const reponse = await lire();

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual({ ...ARTICLE_SERVI, price: null, comment: null });
  });

  it('rend 404 pour une fiche inconnue', async () => {
    modeles.Article.findByPk.mockResolvedValue(null);

    const reponse = await lire();

    expect(reponse.statusCode).toBe(404);
    expect(reponse.json()).toEqual({ error: 'Article non trouvé.' });
  });
});

describe('POST /api/articles', () => {
  function creer(payload: Record<string, unknown>) {
    return obtenirApplication().then((app) =>
      app.inject({ method: 'POST', url: '/api/articles', headers: entetes('admin'), payload })
    );
  }

  beforeEach(() => {
    modeles.Article.count.mockResolvedValue(0);
    modeles.Article.create.mockImplementation(async (valeurs: Record<string, unknown>) =>
      article({ id: ID_ARTICLE, ...valeurs })
    );
  });

  it('crée un article complet et le rend en 201, chaque champ passant le schéma', async () => {
    const reponse = await creer({
      reference: '  AB-12 ',
      name: ' Stylo bille ',
      price: 12.5,
      comment: '  Vendu par lot de dix. ',
      is_active: true,
    });

    expect(reponse.statusCode).toBe(201);
    expect(modeles.Article.create).toHaveBeenCalledWith({
      reference: 'AB-12',
      name: 'Stylo bille',
      price: 12.5,
      comment: 'Vendu par lot de dix.',
      is_active: true,
    });
    expect(reponse.json()).toEqual(ARTICLE_SERVI);
    expect(journal.info).toHaveBeenCalledWith('Article créé.', {
      id: ID_ARTICLE,
      userId: ID_ADMIN,
    });
  });

  it('crée un article actif, sans prix ni commentaire, avec les seuls champs requis', async () => {
    const reponse = await creer({ reference: 'AB-12', name: 'Stylo bille' });

    expect(reponse.statusCode).toBe(201);
    expect(reponse.json()).toEqual({ ...ARTICLE_SERVI, price: null, comment: null });
  });

  it('accepte un prix nul, un prix de zéro et un commentaire nul', async () => {
    const nul = await creer({ reference: 'AB-12', name: 'Stylo', price: null, comment: null });
    const zero = await creer({ reference: 'AB-13', name: 'Stylo', price: 0 });

    expect(nul.statusCode).toBe(201);
    expect(nul.json().price).toBeNull();
    expect(zero.statusCode).toBe(201);
    expect(zero.json().price).toBe(0);
  });

  // Tout champ hors liste est retiré du corps par le schéma : l'identifiant ne se choisit pas.
  it('retire du corps tout champ hors liste, à commencer par l’identifiant', async () => {
    const reponse = await creer({
      reference: 'AB-12',
      name: 'Stylo bille',
      id: ID_AUTRE_ARTICLE,
      champ_inconnu: 'x',
    });

    expect(reponse.statusCode).toBe(201);
    expect(Object.keys(modeles.Article.create.mock.calls[0][0]).sort()).toEqual([
      'comment',
      'is_active',
      'name',
      'price',
      'reference',
    ]);
    expect(reponse.json().id).toBe(ID_ARTICLE);
  });

  it.each([
    ['sans référence', { name: 'Stylo' }, /must have required property 'reference'/],
    ['sans nom', { reference: 'AB-12' }, /must have required property 'name'/],
    [
      'avec une référence vide',
      { reference: '', name: 'Stylo' },
      /reference must NOT have fewer than 1 characters/,
    ],
    [
      'avec une référence de plus de 64 caractères',
      { reference: 'R'.repeat(65), name: 'Stylo' },
      /reference must NOT have more than 64 characters/,
    ],
    [
      'avec un nom de plus de 255 caractères',
      { reference: 'AB-12', name: 'N'.repeat(256) },
      /name must NOT have more than 255 characters/,
    ],
    [
      'avec un prix négatif',
      { reference: 'AB-12', name: 'Stylo', price: -1 },
      /price must be >= 0/,
    ],
    [
      'avec un prix qui n’est pas un nombre',
      { reference: 'AB-12', name: 'Stylo', price: 'douze' },
      /price must be number/,
    ],
    [
      'avec un commentaire de plus de 2000 caractères',
      { reference: 'AB-12', name: 'Stylo', comment: 'c'.repeat(2001) },
      /comment must NOT have more than 2000 characters/,
    ],
    [
      'avec un état qui n’est pas un booléen',
      { reference: 'AB-12', name: 'Stylo', is_active: 'peut-être' },
      /is_active must be boolean/,
    ],
  ])('rend 400 %s, sans rien chercher ni créer', async (_cas, payload, motif) => {
    const reponse = await creer(payload);

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual([expect.stringMatching(motif)]);
    expect(modeles.Article.count).not.toHaveBeenCalled();
    expect(modeles.Article.create).not.toHaveBeenCalled();
  });

  it('accepte une référence de 64 caractères et un commentaire de 2000 : les bornes sont incluses', async () => {
    const reponse = await creer({
      reference: 'R'.repeat(64),
      name: 'N'.repeat(255),
      comment: 'c'.repeat(2000),
    });

    expect(reponse.statusCode).toBe(201);
  });

  // Le schéma laisse passer une chaîne d'espaces : c'est le contrôleur qui la refuse.
  it('rend 400 sur une référence ou un nom faits d’espaces', async () => {
    const reference = await creer({ reference: '   ', name: 'Stylo' });
    const nom = await creer({ reference: 'AB-12', name: '   ' });

    expect(reference.statusCode).toBe(400);
    expect(reference.json()).toEqual({ error: "La référence de l'article est obligatoire." });
    expect(nom.statusCode).toBe(400);
    expect(nom.json()).toEqual({ error: "Le nom de l'article est obligatoire." });
    expect(modeles.Article.create).not.toHaveBeenCalled();
  });

  it('rend 409 quand la référence est déjà prise, sans rien créer', async () => {
    modeles.Article.count.mockResolvedValue(1);

    const reponse = await creer({ reference: 'ab-12', name: 'Stylo bille' });

    expect(reponse.statusCode).toBe(409);
    expect(reponse.json()).toEqual({ error: 'Un article avec cette référence existe déjà.' });
    expect(modeles.Article.create).not.toHaveBeenCalled();
  });

  it('rend 409 quand la contrainte d’unicité de la base refuse l’écriture', async () => {
    modeles.Article.create.mockRejectedValue(new UniqueConstraintError({}));

    const reponse = await creer({ reference: 'AB-12', name: 'Stylo bille' });

    expect(reponse.statusCode).toBe(409);
    expect(reponse.json()).toEqual({ error: 'Un article avec cette référence existe déjà.' });
  });
});

describe('PATCH /api/articles/:id', () => {
  function modifier(payload: Record<string, unknown>, id: string = ID_ARTICLE) {
    return obtenirApplication().then((app) =>
      app.inject({
        method: 'PATCH',
        url: `/api/articles/${id}`,
        headers: entetes('admin'),
        payload,
      })
    );
  }

  beforeEach(() => {
    modeles.Article.count.mockResolvedValue(0);
  });

  it('met à jour la fiche sur son instance, et la rend à jour', async () => {
    const fiche = article();
    modeles.Article.findByPk.mockResolvedValue(fiche);

    const reponse = await modifier({ name: ' Stylo plume ', price: 15, is_active: false });

    expect(reponse.statusCode).toBe(200);
    expect(fiche.update).toHaveBeenCalledWith({ name: 'Stylo plume', price: 15, is_active: false });
    // Jamais par une mise à jour de masse : elle ne laisserait aucune trace dans l'historique.
    expect(modeles.Article.update).not.toHaveBeenCalled();
    expect(reponse.json()).toEqual({
      ...ARTICLE_SERVI,
      name: 'Stylo plume',
      price: 15,
      is_active: false,
    });
  });

  /* Un prix NUL efface le prix : il doit traverser la validation sans devenir zéro, puis la
     sérialisation sans devenir une chaîne. */
  it('efface le prix et le commentaire quand ils sont envoyés nuls', async () => {
    const fiche = article();
    modeles.Article.findByPk.mockResolvedValue(fiche);

    const reponse = await modifier({ price: null, comment: null });

    expect(reponse.statusCode).toBe(200);
    expect(fiche.update).toHaveBeenCalledWith({ price: null, comment: null });
    expect(reponse.json()).toEqual({ ...ARTICLE_SERVI, price: null, comment: null });
  });

  it('enregistre un commentaire vide comme absent', async () => {
    const fiche = article();
    modeles.Article.findByPk.mockResolvedValue(fiche);

    const reponse = await modifier({ comment: '   ' });

    expect(fiche.update).toHaveBeenCalledWith({ comment: null });
    expect(reponse.json().comment).toBeNull();
  });

  // Les champs non envoyés repartent tels qu'ils sont en base, le prix (chaîne) en nombre.
  it('rend en nombre le prix resté tel qu’en base', async () => {
    modeles.Article.findByPk.mockResolvedValue(article());

    const reponse = await modifier({ name: 'Stylo plume' });

    expect(reponse.json().price).toBe(12.5);
  });

  it('rend 400 quand aucun champ connu ne reste après élagage du corps', async () => {
    const fiche = article();
    modeles.Article.findByPk.mockResolvedValue(fiche);

    for (const payload of [{}, { id: ID_AUTRE_ARTICLE }, { champ_inconnu: 'x' }]) {
      const reponse = await modifier(payload);

      expect(reponse.statusCode).toBe(400);
      expect(reponse.json()).toEqual({ error: 'Aucun champ valide à mettre à jour.' });
    }
    expect(fiche.update).not.toHaveBeenCalled();
  });

  it('rend 400 sur un prix négatif, sans lire la fiche', async () => {
    const reponse = await modifier({ price: -0.01 });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual([expect.stringMatching(/price must be >= 0/)]);
    expect(modeles.Article.findByPk).not.toHaveBeenCalled();
  });

  it('rend 404 pour une fiche inconnue', async () => {
    modeles.Article.findByPk.mockResolvedValue(null);

    const reponse = await modifier({ name: 'Stylo plume' });

    expect(reponse.statusCode).toBe(404);
    expect(reponse.json()).toEqual({ error: 'Article non trouvé.' });
  });

  it('rend 409 quand un autre article porte déjà cette référence', async () => {
    const fiche = article();
    modeles.Article.findByPk.mockResolvedValue(fiche);
    modeles.Article.count.mockResolvedValue(1);

    const reponse = await modifier({ reference: 'CD-34' });

    expect(reponse.statusCode).toBe(409);
    expect(reponse.json()).toEqual({ error: 'Un article avec cette référence existe déjà.' });
    expect(fiche.update).not.toHaveBeenCalled();
  });

  it('rend 409 quand la contrainte d’unicité de la base refuse l’écriture', async () => {
    const fiche = article();
    fiche.update = jest.fn(async () => {
      throw new UniqueConstraintError({});
    });
    modeles.Article.findByPk.mockResolvedValue(fiche);

    const reponse = await modifier({ reference: 'CD-34' });

    expect(reponse.statusCode).toBe(409);
  });
});

describe('DELETE /api/articles/:id', () => {
  function supprimer(id: string = ID_ARTICLE) {
    return obtenirApplication().then((app) =>
      app.inject({ method: 'DELETE', url: `/api/articles/${id}`, headers: entetes('admin') })
    );
  }

  it('supprime la fiche par son instance et rend 204 avec un corps vide', async () => {
    const fiche = article();
    modeles.Article.findByPk.mockResolvedValue(fiche);

    const reponse = await supprimer();

    expect(reponse.statusCode).toBe(204);
    expect(reponse.body).toBe('');
    expect(fiche.destroy).toHaveBeenCalledTimes(1);
    // Jamais par une suppression de masse : elle ne laisserait aucune trace dans l'historique.
    expect(modeles.Article.destroy).not.toHaveBeenCalled();
  });

  it('rend 404 pour une fiche inconnue', async () => {
    modeles.Article.findByPk.mockResolvedValue(null);

    const reponse = await supprimer();

    expect(reponse.statusCode).toBe(404);
    expect(reponse.json()).toEqual({ error: 'Article non trouvé.' });
  });

  it('rend 500 au format { error } quand la suppression échoue', async () => {
    const fiche = article();
    fiche.destroy = jest.fn(async () => {
      throw new Error('contrainte de clé étrangère');
    });
    modeles.Article.findByPk.mockResolvedValue(fiche);

    const reponse = await supprimer();

    expect(reponse.statusCode).toBe(500);
    expect(reponse.json()).toEqual({ error: 'Erreur interne du serveur.' });
  });
});

/* COMPORTEMENT CONNU, DÉCRIT TEL QU'IL EST : la coercition des corps JSON.
 *
 * C'est le réglage par défaut de Fastify (Ajv, « coerceTypes ») : avant de valider, une valeur
 * dont le type ne convient pas est CONVERTIE vers le type du schéma quand c'est possible, au
 * lieu d'être refusée. Le même réglage sert les chaînes de requête, où il est voulu
 * (« ?page=2 » arrive en texte et doit devenir un entier) ; il s'applique aussi aux corps JSON,
 * où il surprend.
 *
 * Ces cas ne disent pas que ce comportement est souhaitable : ils le FIXENT pour qu'un
 * changement (de réglage, ou de version de Fastify) se voie ici, au lieu de passer inaperçu
 * jusqu'à un écran qui en dépendait. Qui change le réglage change ces cas avec lui. */
describe('PATCH /api/articles/:id : coercition des corps JSON (réglage par défaut de Fastify)', () => {
  async function ecrit(payload: Record<string, unknown>) {
    const app = await obtenirApplication();
    const fiche = article();
    modeles.Article.findByPk.mockResolvedValue(fiche);
    modeles.Article.count.mockResolvedValue(0);

    const reponse = await app.inject({
      method: 'PATCH',
      url: `/api/articles/${ID_ARTICLE}`,
      headers: entetes('admin'),
      payload,
    });

    return { statut: reponse.statusCode, ecrit: fiche.update.mock.calls[0]?.[0] };
  }

  // Un « null » sur un booléen non nullable devient FAUX : l'article est désactivé.
  it('{"is_active": null} désactive l’article', async () => {
    expect(await ecrit({ is_active: null })).toEqual({ statut: 200, ecrit: { is_active: false } });
  });

  // Une chaîne vide sur un nombre nullable devient NULL : le prix est effacé.
  it('{"price": ""} efface le prix', async () => {
    expect(await ecrit({ price: '' })).toEqual({ statut: 200, ecrit: { price: null } });
  });

  // Un nombre sur un texte devient ce nombre écrit en texte.
  it('{"name": 42} enregistre le nom « 42 »', async () => {
    expect(await ecrit({ name: 42 })).toEqual({ statut: 200, ecrit: { name: '42' } });
  });

  it.each([
    ['{"price": "15.5"}', { price: '15.5' }, { price: 15.5 }],
    ['{"price": false}', { price: false }, { price: 0 }],
    ['{"is_active": "false"}', { is_active: 'false' }, { is_active: false }],
    ['{"is_active": 0}', { is_active: 0 }, { is_active: false }],
    ['{"comment": 123}', { comment: 123 }, { comment: '123' }],
    ['{"reference": true}', { reference: true }, { reference: 'true' }],
  ])('%s est converti, pas refusé', async (_corps, payload, ecritAttendu) => {
    expect(await ecrit(payload)).toEqual({ statut: 200, ecrit: ecritAttendu });
  });

  // La conversion a ses limites : ce qu'elle ne sait pas convertir reste refusé par le schéma.
  it.each([
    ['{"price": "douze"}', { price: 'douze' }],
    ['{"is_active": "peut-être"}', { is_active: 'peut-être' }],
    ['{"name": null}', { name: null }],
    ['{"price": {}}', { price: {} }],
  ])('%s reste refusé en 400, sans rien écrire', async (_corps, payload) => {
    expect(await ecrit(payload)).toEqual({ statut: 400, ecrit: undefined });
  });
});

/* LES IDENTIFIANTS D'ADRESSE SONT DES UUID. Une autre valeur est refusée par le schéma (400),
   avant le contrôleur : sans cela, elle irait jusqu'à la base, qui lèverait une erreur de type,
   et une adresse mal recopiée répondrait 500. */
describe('identifiant mal formé', () => {
  const routes = [
    { methode: 'GET' as const },
    { methode: 'PATCH' as const, corps: { name: 'Stylo plume' } },
    { methode: 'DELETE' as const },
  ];
  const malFormes = [
    '42',
    'AB-12',
    `${ID_ARTICLE}0`,
    ID_ARTICLE.replace(/-/g, ''),
    'undefined',
    // Deux formes qu'un contrôle de « format uuid » laisserait passer, et que la base refuse.
    `urn:uuid:${ID_ARTICLE}`,
    `{${ID_ARTICLE}}`,
  ];

  it.each(routes.flatMap((route) => malFormes.map((id) => ({ ...route, id }))))(
    '$methode /api/articles/$id : 400 au format { error }, modèle jamais interrogé',
    async ({ methode, corps, id }) => {
      const app = await obtenirApplication();

      const reponse = await app.inject({
        method: methode,
        url: `/api/articles/${id}`,
        headers: entetes('admin'),
        payload: corps,
      });

      expect(reponse.statusCode).toBe(400);
      expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
      expect(motifsRefuses()).toEqual([`params/id must match pattern "${MOTIF_UUID}"`]);
      for (const [nom, methodeDuModele] of Object.entries(modeles.Article)) {
        if (nom !== 'addHook' && nom !== 'removeHook')
          expect(methodeDuModele).not.toHaveBeenCalled();
      }
    }
  );

  it('accepte un identifiant écrit en majuscules', async () => {
    const app = await obtenirApplication();
    modeles.Article.findByPk.mockResolvedValue(article());

    const reponse = await app.inject({
      method: 'GET',
      url: `/api/articles/${ID_ARTICLE.toUpperCase()}`,
      headers: entetes('admin'),
    });

    expect(reponse.statusCode).toBe(200);
  });
});
