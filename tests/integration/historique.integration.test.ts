import { Op } from 'sequelize';
import { REQUETE_INVALIDE } from '../../src/routes/schemas';
import { entreeHistorique, ID_ARTICLE, ID_AUTRE_ADMIN, reinitialiserModeles } from './doublures';
import {
  entetes,
  fermerApplication,
  ID_ADMIN,
  modeles,
  motifsRefuses,
  obtenirApplication,
} from './harness';

/* Tests d'INTÉGRATION HTTP de la lecture de l'historique d'une fiche (/api/history).
 *
 * Ce que seule l'application assemblée montre :
 *   • la SÉRIALISATION d'une entrée : identifiant BIGINT (chaîne en base) servi en entier, diff
 *     JSONB servi tel quel quelle que soit la forme de ses valeurs, nom de l'auteur lu dans son
 *     compte, et jamais l'identifiant de ce compte ;
 *   • la VALIDATION des filtres par le schéma : une valeur hors liste est refusée (400) au lieu
 *     de vider la liste en silence ;
 *   • l'absence de toute route d'écriture : la table est en ajout seul.
 */

beforeEach(() => {
  reinitialiserModeles(modeles);
  modeles.EntityHistory.count.mockResolvedValue(0);
  modeles.EntityHistory.findAll.mockResolvedValue([]);
  modeles.Admin.findAll.mockResolvedValue([]);
});

afterAll(async () => {
  await fermerApplication();
});

function lire(requete = '', fiche: string = ID_ARTICLE, entite = 'article') {
  return obtenirApplication().then((app) =>
    app.inject({
      method: 'GET',
      url: `/api/history/${entite}/${fiche}${requete}`,
      headers: entetes('admin'),
    })
  );
}

function optionsDeLecture() {
  return modeles.EntityHistory.findAll.mock.calls[0][0];
}

describe('GET /api/history/:entity/:id : sérialisation', () => {
  it('sert chaque entrée telle que l’écran la lit, sans l’identifiant de l’auteur', async () => {
    modeles.EntityHistory.count.mockResolvedValue(134);
    modeles.EntityHistory.findAll.mockResolvedValue([
      entreeHistorique({ operation_id: '99999999-8888-4777-8666-555555555555' }),
    ]);
    modeles.Admin.findAll.mockResolvedValue([{ id: ID_ADMIN, name: 'Camille Rousseau' }]);

    const reponse = await lire();

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual({
      entries: [
        {
          // BIGINT rendu en chaîne par la base, servi en entier.
          id: 9007,
          action: 'updated',
          changes: { price: { avant: '12.50', apres: '13.00' } },
          author_type: 'admin',
          author_label: 'Camille Rousseau',
          operation_id: '99999999-8888-4777-8666-555555555555',
          occurred_at: '2025-01-15T08:00:00.000Z',
        },
      ],
      has_more: false,
      total: 134,
    });
    // Ni l'identifiant du compte, ni les colonnes internes de la table ne sortent.
    expect(reponse.body).not.toContain(ID_ADMIN);
    expect(reponse.body).not.toContain('entity_id');
  });

  /* `changes` est laissé LIBRE au schéma : sa forme dépend des colonnes de l'entité. Chaque
     valeur doit ressortir telle qu'elle a été écrite, quel que soit son type. */
  it('sert le diff tel quel, quelle que soit la forme des valeurs', async () => {
    const changes = {
      name: { avant: 'Stylo bille', apres: 'Stylo plume' },
      price: { avant: '12.50', apres: 13 },
      is_active: { avant: true, apres: false },
      comment: { avant: null, apres: '' },
      zero: { avant: 0, apres: null },
      liste: { avant: [1, 'deux'], apres: { imbrique: { profond: true } } },
    };
    modeles.EntityHistory.findAll.mockResolvedValue([entreeHistorique({ changes })]);

    const reponse = await lire();

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json().entries[0].changes).toEqual(changes);
  });

  // L'instantané d'une création ou d'une suppression : la fiche entière, champ par champ.
  it('sert l’instantané complet d’une création et d’une suppression', async () => {
    const instantane = {
      id: { avant: null, apres: ID_ARTICLE },
      reference: { avant: null, apres: 'AB-12' },
      name: { avant: null, apres: 'Stylo bille' },
      price: { avant: null, apres: '12.50' },
      comment: { avant: null, apres: null },
      is_active: { avant: null, apres: true },
    };
    modeles.EntityHistory.findAll.mockResolvedValue([
      entreeHistorique({ id: '12', action: 'deleted', changes: instantane }),
      entreeHistorique({ id: '11', action: 'created', changes: instantane }),
    ]);

    const reponse = await lire();

    expect(reponse.json().entries.map((e: { action: string }) => e.action)).toEqual([
      'deleted',
      'created',
    ]);
    for (const entree of reponse.json().entries) expect(entree.changes).toEqual(instantane);
  });

  it('sert un diff nul, une opération nulle et un auteur « système » sans nom', async () => {
    modeles.EntityHistory.findAll.mockResolvedValue([
      entreeHistorique({
        changes: null,
        operation_id: null,
        author_type: 'systeme',
        author_id: null,
      }),
    ]);

    const reponse = await lire();

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json().entries[0]).toMatchObject({
      changes: null,
      operation_id: null,
      author_type: 'systeme',
      author_label: null,
    });
    // Aucun compte n'est lu pour une page sans auteur identifié.
    expect(modeles.Admin.findAll).not.toHaveBeenCalled();
  });

  it('dit « Compte supprimé » pour un auteur dont le compte n’existe plus', async () => {
    modeles.EntityHistory.findAll.mockResolvedValue([
      entreeHistorique({ author_id: ID_AUTRE_ADMIN }),
    ]);

    const reponse = await lire();

    expect(reponse.json().entries[0].author_label).toBe('Compte supprimé');
  });

  it('sert la date en ISO, qu’elle revienne de la base en objet ou en chaîne', async () => {
    modeles.EntityHistory.findAll.mockResolvedValue([
      entreeHistorique({ id: '2', occurred_at: '2025-01-15T10:00:00+02:00' }),
      entreeHistorique({ id: '1', occurred_at: new Date('2025-01-14T08:00:00.000Z') }),
    ]);

    const reponse = await lire();

    expect(reponse.json().entries.map((e: { occurred_at: string }) => e.occurred_at)).toEqual([
      '2025-01-15T08:00:00.000Z',
      '2025-01-14T08:00:00.000Z',
    ]);
  });

  it('annonce qu’il reste des entrées, sans jamais servir la sentinelle', async () => {
    modeles.EntityHistory.count.mockResolvedValue(3);
    modeles.EntityHistory.findAll.mockResolvedValue([
      entreeHistorique({ id: '3' }),
      entreeHistorique({ id: '2' }),
      entreeHistorique({ id: '1' }),
    ]);

    const reponse = await lire('?limit=2');

    expect(optionsDeLecture().limit).toBe(3);
    expect(reponse.json().entries.map((e: { id: number }) => e.id)).toEqual([3, 2]);
    expect(reponse.json().has_more).toBe(true);
    expect(reponse.json().total).toBe(3);
  });

  // Une fiche sans histoire répond une liste vide, pas une erreur.
  it('sert une liste vide pour une fiche sans historique', async () => {
    const reponse = await lire();

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual({ entries: [], has_more: false, total: 0 });
  });

  it('rend 500 au format { error } quand la base ne répond pas', async () => {
    modeles.EntityHistory.count.mockRejectedValue(new Error('connexion perdue'));

    const reponse = await lire();

    expect(reponse.statusCode).toBe(500);
    expect(reponse.json()).toEqual({ error: 'Erreur interne du serveur.' });
  });
});

describe('GET /api/history/:entity/:id : filtres et pagination', () => {
  it('lit les 25 entrées les plus récentes de la fiche par défaut', async () => {
    await lire();

    expect(optionsDeLecture()).toEqual({
      where: { [Op.and]: [{ entity_type: 'article' }, { entity_id: ID_ARTICLE }] },
      order: [['id', 'DESC']],
      limit: 26,
      raw: true,
    });
  });

  // La chaîne de requête arrive en texte : le schéma convertit la limite et le curseur en entiers.
  it('convertit la limite et le curseur en entiers', async () => {
    await lire('?limit=10&cursor=9007');

    expect(optionsDeLecture().limit).toBe(11);
    expect(optionsDeLecture().where[Op.and][1]).toEqual({ id: { [Op.lt]: 9007 } });
  });

  it('applique l’action, le type d’auteur, la recherche et le sens de lecture', async () => {
    modeles.Admin.findAll.mockResolvedValue([{ id: ID_ADMIN }]);

    await lire('?action=updated&author=admin&search=Cam&order=oldest&cursor=5');

    const options = optionsDeLecture();
    expect(options.order).toEqual([['id', 'ASC']]);
    const [commun, curseur] = options.where[Op.and];
    expect(curseur).toEqual({ id: { [Op.gt]: 5 } });
    expect(commun[Op.and].slice(0, 4)).toEqual([
      { entity_type: 'article' },
      { entity_id: ID_ARTICLE },
      { action: 'updated' },
      { author_type: 'admin' },
    ]);
    expect(commun[Op.and][4][Op.or][0]).toEqual({
      author_type: 'admin',
      author_id: { [Op.in]: [ID_ADMIN] },
    });
    // Le total porte sur les filtres, jamais sur le curseur.
    expect(modeles.EntityHistory.count).toHaveBeenCalledWith({ where: commun });
  });

  /* L'identifiant de la fiche est TEXTUEL ici : les clés primaires d'un projet sont rarement
     toutes du même type. Contrairement aux routes /:id des fiches, il n'a pas à être un UUID. */
  it('accepte l’identifiant d’une fiche qui n’est pas un UUID', async () => {
    const reponse = await lire('', '4871');

    expect(reponse.statusCode).toBe(200);
    expect(optionsDeLecture().where[Op.and][1]).toEqual({ entity_id: '4871' });
  });

  /* Une valeur hors liste est REFUSÉE par le schéma : rendre une liste vide se lirait « rien ne
     s'est jamais passé sur cette fiche », ce qui est un mensonge. */
  it.each([
    ['?action=inventee', /action must be equal to one of the allowed values/],
    ['?author=martien', /author must be equal to one of the allowed values/],
    ['?order=hasard', /order must be equal to one of the allowed values/],
    ['?limit=201', /limit must be <= 200/],
    ['?limit=0', /limit must be >= 1/],
    ['?cursor=abc', /cursor must be integer/],
    [`?search=${'a'.repeat(121)}`, /search must NOT have more than 120 characters/],
  ])('rend 400 sur « %s », sans lire la base', async (requete, motif) => {
    const reponse = await lire(requete);

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual([expect.stringMatching(motif)]);
    expect(modeles.EntityHistory.count).not.toHaveBeenCalled();
    expect(modeles.EntityHistory.findAll).not.toHaveBeenCalled();
  });

  it.each(['admin', 'entity_history', 'articles', 'ARTICLE'])(
    'rend 400 pour l’entité « %s », qui n’a pas d’historique',
    async (entite) => {
      const reponse = await lire('', ID_ARTICLE, entite);

      expect(reponse.statusCode).toBe(400);
      expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
      expect(motifsRefuses()).toEqual(['params/entity must be equal to one of the allowed values']);
      expect(modeles.EntityHistory.findAll).not.toHaveBeenCalled();
    }
  );

  it('accepte la limite de 200 : la borne est incluse', async () => {
    const reponse = await lire('?limit=200');

    expect(reponse.statusCode).toBe(200);
    expect(optionsDeLecture().limit).toBe(201);
  });
});

/* LA TABLE EST EN AJOUT SEUL : une trace qu'on peut retoucher ne prouve rien. Il n'existe donc
   aucune route d'écriture, de modification ni de suppression. */
describe('aucune écriture par l’API', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)(
    '%s /api/history/article/:id n’existe pas',
    async (methode) => {
      const app = await obtenirApplication();

      const reponse = await app.inject({
        method: methode,
        url: `/api/history/article/${ID_ARTICLE}`,
        headers: entetes('admin'),
        payload: { action: 'deleted' },
      });

      expect(reponse.statusCode).toBe(404);
      expect(reponse.json()).toEqual({ error: 'Route introuvable.' });
      expect(modeles.EntityHistory.create).not.toHaveBeenCalled();
    }
  );

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)(
    '%s /api/history n’existe pas',
    async (methode) => {
      const app = await obtenirApplication();

      const reponse = await app.inject({
        method: methode,
        url: '/api/history',
        headers: entetes('admin'),
        payload: {},
      });

      expect(reponse.statusCode).toBe(404);
    }
  );

  it('ne lit que la table : une lecture n’y écrit jamais rien', async () => {
    modeles.EntityHistory.findAll.mockResolvedValue([entreeHistorique()]);

    await lire();
    // L'historique s'écrit après la réponse : on laisse passer quelques tours de boucle.
    for (let i = 0; i < 10; i++) await new Promise((suite) => setImmediate(suite));

    expect(modeles.EntityHistory.create).not.toHaveBeenCalled();
  });
});
