import type { FastifyReply } from 'fastify';
import { Op, Sequelize } from 'sequelize';

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

jest.mock('../../src/models/index', () => ({
  EntityHistory: { findAll: jest.fn(), count: jest.fn() },
  // Les comptes où se lit le nom des auteurs (auteurs.service).
  Admin: { findAll: jest.fn() },
}));

import {
  ACTIONS,
  AUTEURS,
  ENTITES,
  getEntityHistory,
} from '../../src/controllers/historique/historique.controller';

/* Lecture de l'historique d'une fiche : filtres, recherche, tri, pagination.
 *
 * Le point sensible est le FILTRAGE CÔTÉ SERVEUR. Filtrer dans le navigateur ne porterait que
 * sur la page chargée : « aucun résultat » s'afficherait alors que la réponse se trouve dans la
 * suivante. Ces cas verrouillent le contraire, et vérifient au passage que le terme de recherche
 * ne se retrouve jamais dans du SQL construit à la main.
 */

// biome-ignore lint/suspicious/noExplicitAny: accès aux mocks Jest
const { EntityHistory, Admin } = jest.requireMock('../../src/models/index') as any;
// biome-ignore lint/suspicious/noExplicitAny: accès aux mocks Jest
const logger = (jest.requireMock('../../src/services/logger.service') as any).default;

// L'identifiant de l'administratrice des entrées : son nom se lit dans son compte.
const CAMILLE = '11111111-2222-3333-4444-555555555555';
const FICHE = '7f1c1d6e-0b3a-4c2f-9f1e-2a3b4c5d6e7f';

function fausseReponse() {
  return {
    status: jest.fn().mockReturnThis(),
    send: jest.fn().mockReturnThis(),
  } as unknown as FastifyReply;
}

function fausseRequete(entite: string, id: string, query: Record<string, unknown> = {}) {
  return { params: { entity: entite, id }, query } as unknown as Parameters<
    typeof getEntityHistory
  >[0];
}

function corpsEnvoye(reply: FastifyReply) {
  return (reply.send as jest.Mock).mock.calls[0][0];
}

function optionsDuFindAll() {
  return EntityHistory.findAll.mock.calls[0][0];
}

function entree(id: number, surcharges: Record<string, unknown> = {}) {
  return {
    id,
    action: 'updated',
    changes: { comment: { avant: null, apres: 'ok' } },
    author_type: 'admin',
    author_id: CAMILLE,
    operation_id: null,
    occurred_at: new Date('2025-01-15T08:00:00.000Z'),
    ...surcharges,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  EntityHistory.count.mockResolvedValue(0);
  EntityHistory.findAll.mockResolvedValue([]);
  Admin.findAll.mockResolvedValue([]);
});

describe('valeurs admises, partagées avec le schéma de la route', () => {
  it('ne connaît que l’entité suivie, les trois actions et les deux types d’auteur', () => {
    expect(ENTITES).toEqual(['article']);
    expect(ACTIONS).toEqual(['created', 'updated', 'deleted']);
    expect(AUTEURS).toEqual(['admin', 'systeme']);
  });
});

describe('lecture nominale', () => {
  it('rend les entrées de la fiche, la plus récente en tête, avec le total', async () => {
    EntityHistory.count.mockResolvedValue(134);
    EntityHistory.findAll.mockResolvedValue([entree(9), entree(7)]);
    const reply = fausseReponse();

    await getEntityHistory(fausseRequete('article', FICHE), reply);

    expect(optionsDuFindAll().order).toEqual([['id', 'DESC']]);
    expect(optionsDuFindAll().raw).toBe(true);
    expect(optionsDuFindAll().where).toEqual({
      [Op.and]: [{ entity_type: 'article' }, { entity_id: FICHE }],
    });
    const corps = corpsEnvoye(reply);
    expect(corps.entries.map((e: { id: number }) => e.id)).toEqual([9, 7]);
    expect(corps.has_more).toBe(false);
    expect(corps.total).toBe(134);
    expect(reply.status).not.toHaveBeenCalled();
  });

  it('rend chaque entrée telle que l’écran la lit, sans l’identifiant de l’auteur', async () => {
    Admin.findAll.mockResolvedValue([{ id: CAMILLE, name: 'Camille Rousseau' }]);
    EntityHistory.findAll.mockResolvedValue([
      entree(9, { operation_id: '99999999-8888-7777-6666-555555555555' }),
    ]);
    const reply = fausseReponse();

    await getEntityHistory(fausseRequete('article', FICHE), reply);

    expect(corpsEnvoye(reply).entries).toEqual([
      {
        id: 9,
        action: 'updated',
        changes: { comment: { avant: null, apres: 'ok' } },
        author_type: 'admin',
        author_label: 'Camille Rousseau',
        operation_id: '99999999-8888-7777-6666-555555555555',
        occurred_at: '2025-01-15T08:00:00.000Z',
      },
    ]);
  });

  /* BIGINT et DATE : la base rend l'identifiant en chaîne, et la date tantôt en objet, tantôt
     en chaîne selon la lecture. L'écran reçoit toujours un nombre et une date ISO. */
  it('rend l’identifiant en nombre et la date en ISO, quelle que soit leur forme en base', async () => {
    EntityHistory.findAll.mockResolvedValue([
      { ...entree(0), id: '9007', occurred_at: '2025-01-15T10:00:00+02:00' },
    ]);
    const reply = fausseReponse();

    await getEntityHistory(fausseRequete('article', FICHE), reply);

    expect(corpsEnvoye(reply).entries[0].id).toBe(9007);
    expect(corpsEnvoye(reply).entries[0].occurred_at).toBe('2025-01-15T08:00:00.000Z');
  });

  /* Le nom n'est pas recopié dans l'historique : il se lit dans le compte, en une requête pour
     toute la page. Un compte supprimé se dit tel quel, le système n'a pas de nom. */
  it('lit le nom de chaque auteur dans son compte, et dit « Compte supprimé » sinon', async () => {
    Admin.findAll.mockResolvedValue([{ id: CAMILLE, name: 'Camille Rousseau' }]);
    EntityHistory.findAll.mockResolvedValue([
      entree(9),
      entree(8, { author_id: '99999999-9999-9999-9999-999999999999' }),
      entree(7, { author_type: 'systeme', author_id: null }),
    ]);
    const reply = fausseReponse();

    await getEntityHistory(fausseRequete('article', FICHE), reply);

    expect(
      corpsEnvoye(reply).entries.map((e: { author_label: string | null }) => e.author_label)
    ).toEqual(['Camille Rousseau', 'Compte supprimé', null]);
    expect(Admin.findAll).toHaveBeenCalledTimes(1);
  });

  /* Une entité hors liste doit être REFUSÉE et non rendre une liste vide : « aucune entrée »
     se lirait « rien ne s'est jamais passé sur cette fiche », ce qui est un mensonge. */
  it.each(['admin', 'entity_history', 'ARTICLE', ''])(
    'refuse l’entité « %s », qui n’a pas d’historique',
    async (entite) => {
      const reply = fausseReponse();

      await getEntityHistory(fausseRequete(entite, '12'), reply);

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(corpsEnvoye(reply)).toEqual({ error: "Cette entité n'a pas d'historique." });
      expect(EntityHistory.count).not.toHaveBeenCalled();
      expect(EntityHistory.findAll).not.toHaveBeenCalled();
    }
  );
});

describe('pagination', () => {
  it('demande 25 entrées par défaut, plus la sentinelle', async () => {
    await getEntityHistory(fausseRequete('article', FICHE), fausseReponse());

    expect(optionsDuFindAll().limit).toBe(26);
  });

  /* On demande toujours une entrée de plus que la page : sa présence dit qu'il en reste, sans
     second comptage, et elle n'est jamais rendue. */
  it('annonce qu’il reste des entrées sans jamais rendre la sentinelle', async () => {
    EntityHistory.findAll.mockResolvedValue([entree(9), entree(8), entree(7)]);
    const reply = fausseReponse();

    await getEntityHistory(fausseRequete('article', FICHE, { limit: 2 }), reply);

    expect(optionsDuFindAll().limit).toBe(3);
    const corps = corpsEnvoye(reply);
    expect(corps.entries.map((e: { id: number }) => e.id)).toEqual([9, 8]);
    expect(corps.has_more).toBe(true);
  });

  it('n’annonce pas de suite quand la page est exactement pleine', async () => {
    EntityHistory.findAll.mockResolvedValue([entree(9), entree(8)]);
    const reply = fausseReponse();

    await getEntityHistory(fausseRequete('article', FICHE, { limit: 2 }), reply);

    expect(corpsEnvoye(reply).has_more).toBe(false);
  });

  // Le nom des auteurs n'est lu que pour la page rendue, pas pour la sentinelle.
  it('ne lit pas le nom de l’auteur de la sentinelle', async () => {
    const AUTRE = '22222222-2222-2222-2222-222222222222';
    EntityHistory.findAll.mockResolvedValue([entree(9), entree(8, { author_id: AUTRE })]);

    await getEntityHistory(fausseRequete('article', FICHE, { limit: 1 }), fausseReponse());

    expect(Admin.findAll.mock.calls[0][0].where).toEqual({ id: [CAMILLE] });
  });

  it('plafonne la taille de page demandée à 200', async () => {
    await getEntityHistory(fausseRequete('article', FICHE, { limit: 5000 }), fausseReponse());

    expect(optionsDuFindAll().limit).toBe(201);
  });

  /* Par CURSEUR et non par décalage : la table ne fait que grossir par la tête, et un OFFSET
     ferait réapparaître ou sauter des lignes dès qu'une action survient pendant la lecture. */
  it('reprend après le curseur, dans le sens du tri, sans décalage', async () => {
    await getEntityHistory(fausseRequete('article', FICHE, { cursor: 42 }), fausseReponse());

    expect(optionsDuFindAll().where[Op.and][1]).toEqual({ id: { [Op.lt]: 42 } });
    expect(optionsDuFindAll()).not.toHaveProperty('offset');
  });

  // À l'endroit, on remonte le fil : le curseur change de sens avec le tri.
  it('inverse le sens du curseur quand on lit du plus ancien au plus récent', async () => {
    await getEntityHistory(
      fausseRequete('article', FICHE, { cursor: 42, order: 'oldest' }),
      fausseReponse()
    );

    expect(optionsDuFindAll().order).toEqual([['id', 'ASC']]);
    expect(optionsDuFindAll().where[Op.and][1]).toEqual({ id: { [Op.gt]: 42 } });
  });

  it('lit du plus ancien au plus récent sans curseur', async () => {
    await getEntityHistory(fausseRequete('article', FICHE, { order: 'oldest' }), fausseReponse());

    expect(optionsDuFindAll().order).toEqual([['id', 'ASC']]);
    expect(optionsDuFindAll().where[Op.and]).toHaveLength(2);
  });

  // Un curseur à zéro reste un curseur : il n'est pas confondu avec son absence.
  it('applique un curseur qui vaut zéro', async () => {
    await getEntityHistory(
      fausseRequete('article', FICHE, { cursor: 0, order: 'oldest' }),
      fausseReponse()
    );

    expect(optionsDuFindAll().where[Op.and][1]).toEqual({ id: { [Op.gt]: 0 } });
  });
});

describe('filtres et recherche', () => {
  it('ne garde qu’un type d’action', async () => {
    await getEntityHistory(fausseRequete('article', FICHE, { action: 'deleted' }), fausseReponse());

    expect(optionsDuFindAll().where[Op.and]).toContainEqual({ action: 'deleted' });
  });

  it('ne garde qu’un type d’auteur', async () => {
    await getEntityHistory(fausseRequete('article', FICHE, { author: 'systeme' }), fausseReponse());

    expect(optionsDuFindAll().where[Op.and]).toContainEqual({ author_type: 'systeme' });
  });

  /* Une valeur hors liste est ignorée plutôt que de vider la liste en silence : le schéma la
     refuse déjà en amont, et un filtre inconnu ne doit jamais faire croire à un historique vide. */
  it('ignore un filtre dont la valeur n’existe pas', async () => {
    await getEntityHistory(
      fausseRequete('article', FICHE, { action: 'inventee', author: 'martien' }),
      fausseReponse()
    );

    // Deux clauses seulement : l'entité et son identifiant.
    expect(optionsDuFindAll().where[Op.and]).toHaveLength(2);
  });

  /* La recherche porte sur DEUX choses : le nom de l'auteur et le contenu du diff. Le nom n'étant
     pas dans l'historique, les comptes dont le nom correspond sont cherchés d'abord, puis leurs
     lignes par identifiant. */
  it('cherche à la fois dans l’auteur et dans le contenu', async () => {
    Admin.findAll.mockResolvedValue([{ id: CAMILLE }]);

    await getEntityHistory(fausseRequete('article', FICHE, { search: 'Cam' }), fausseReponse());

    expect(Admin.findAll.mock.calls[0][0].where).toEqual({ name: { [Op.iLike]: '%Cam%' } });
    const clause = optionsDuFindAll().where[Op.and][2];
    expect(clause[Op.or]).toEqual([
      { author_type: 'admin', author_id: { [Op.in]: [CAMILLE] } },
      // Le terme passe par Sequelize, jamais par une chaîne SQL construite à la main.
      Sequelize.where(Sequelize.cast(Sequelize.col('changes'), 'text'), { [Op.iLike]: '%Cam%' }),
    ]);
  });

  it('ne cherche que dans le contenu quand aucun compte ne porte ce nom', async () => {
    await getEntityHistory(fausseRequete('article', FICHE, { search: 'AB-12' }), fausseReponse());

    expect(optionsDuFindAll().where[Op.and][2][Op.or]).toEqual([
      Sequelize.where(Sequelize.cast(Sequelize.col('changes'), 'text'), { [Op.iLike]: '%AB-12%' }),
    ]);
  });

  /* Un terme hostile reste une VALEUR : il est passé à Sequelize, qui le lie en paramètre. Rien de
     ce que saisit l'utilisateur ne devient du SQL ; seul son « _ », joker de LIKE, est échappé
     (recherche.service). */
  it('garde un terme hostile comme une valeur, sans littéral SQL', async () => {
    const hostile = "'; DROP TABLE entity_history; --";

    await getEntityHistory(fausseRequete('article', FICHE, { search: hostile }), fausseReponse());

    const [condition] = optionsDuFindAll().where[Op.and][2][Op.or];
    expect(condition.logic).toEqual({ [Op.iLike]: "%'; DROP TABLE entity\\_history; --%" });
    // La colonne, elle, est une référence de colonne convertie en texte, pas une chaîne.
    expect(condition.attribute).toEqual(Sequelize.cast(Sequelize.col('changes'), 'text'));
  });

  it('retire les espaces de bord du terme', async () => {
    await getEntityHistory(fausseRequete('article', FICHE, { search: '  Cam  ' }), fausseReponse());

    expect(Admin.findAll.mock.calls[0][0].where.name[Op.iLike]).toBe('%Cam%');
  });

  it('ignore une recherche vide ou faite d’espaces', async () => {
    for (const recherche of ['', '   ']) {
      EntityHistory.findAll.mockClear();
      await getEntityHistory(
        fausseRequete('article', FICHE, { search: recherche }),
        fausseReponse()
      );

      expect(optionsDuFindAll().where[Op.and]).toHaveLength(2);
    }
    expect(Admin.findAll).not.toHaveBeenCalled();
  });

  // Au-delà, ce n'est plus une recherche : c'est une charge inutile sur un ILIKE non indexé.
  it('tronque un terme démesuré à 120 caractères', async () => {
    await getEntityHistory(
      fausseRequete('article', FICHE, { search: 'a'.repeat(500) }),
      fausseReponse()
    );

    // Le motif cherché dans les comptes : le terme tronqué, entre deux « % ».
    expect(Admin.findAll.mock.calls[0][0].where.name[Op.iLike]).toBe(`%${'a'.repeat(120)}%`);
  });

  it('cumule action, auteur et recherche', async () => {
    await getEntityHistory(
      fausseRequete('article', FICHE, { action: 'updated', author: 'admin', search: 'prix' }),
      fausseReponse()
    );

    const clauses = optionsDuFindAll().where[Op.and];
    expect(clauses).toHaveLength(5);
    expect(clauses.slice(0, 4)).toEqual([
      { entity_type: 'article' },
      { entity_id: FICHE },
      { action: 'updated' },
      { author_type: 'admin' },
    ]);
  });

  /* Le TOTAL est compté avec les filtres mais SANS le curseur : l'écran annonce « 7 sur 134 »,
     ce qui n'aurait aucun sens si le compte ne portait que sur la page affichée. */
  it('compte le total sur les filtres, jamais sur la page', async () => {
    await getEntityHistory(
      fausseRequete('article', FICHE, { action: 'deleted', cursor: 42 }),
      fausseReponse()
    );

    // Aucune clause de curseur dans le comptage : l'entité, l'identifiant, l'action.
    expect(EntityHistory.count.mock.calls[0][0].where).toEqual({
      [Op.and]: [{ entity_type: 'article' }, { entity_id: FICHE }, { action: 'deleted' }],
    });
    // La lecture, elle, porte ces mêmes filtres ET le curseur.
    expect(optionsDuFindAll().where[Op.and]).toEqual([
      EntityHistory.count.mock.calls[0][0].where,
      { id: { [Op.lt]: 42 } },
    ]);
  });
});

describe('panne', () => {
  it('répond 500 et journalise le message de l’erreur, jamais l’erreur entière', async () => {
    EntityHistory.count.mockRejectedValue(new Error('connexion perdue'));
    const reply = fausseReponse();

    await getEntityHistory(fausseRequete('article', FICHE), reply);

    expect(reply.status).toHaveBeenCalledWith(500);
    expect(corpsEnvoye(reply)).toEqual({ error: 'Erreur interne du serveur.' });
    expect(logger.error).toHaveBeenCalledWith("Lecture de l'historique impossible.", {
      entite: 'article',
      erreur: 'connexion perdue',
    });
  });

  it('journalise aussi ce qui n’est pas une Error', async () => {
    EntityHistory.count.mockRejectedValue('panne sans objet');
    const reply = fausseReponse();

    await getEntityHistory(fausseRequete('article', FICHE), reply);

    expect(reply.status).toHaveBeenCalledWith(500);
    expect(logger.error.mock.calls[0][1].erreur).toBe('panne sans objet');
  });

  it('répond 500 quand la lecture des noms des auteurs échoue', async () => {
    EntityHistory.findAll.mockResolvedValue([entree(9)]);
    Admin.findAll.mockRejectedValue(new Error('table des comptes illisible'));
    const reply = fausseReponse();

    await getEntityHistory(fausseRequete('article', FICHE), reply);

    expect(reply.status).toHaveBeenCalledWith(500);
    expect(corpsEnvoye(reply)).toEqual({ error: 'Erreur interne du serveur.' });
  });

  // Une date illisible en base ne doit pas faire tomber le serveur : la lecture répond 500.
  it('répond 500 quand une entrée porte une date illisible', async () => {
    EntityHistory.findAll.mockResolvedValue([entree(9, { occurred_at: 'pas une date' })]);
    const reply = fausseReponse();

    await getEntityHistory(fausseRequete('article', FICHE), reply);

    expect(reply.status).toHaveBeenCalledWith(500);
  });
});
