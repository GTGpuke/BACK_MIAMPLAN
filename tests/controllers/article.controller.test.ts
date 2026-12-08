import type { FastifyReply, FastifyRequest } from 'fastify';
import { Op, Sequelize, UniqueConstraintError } from 'sequelize';
import {
  type CorpsCreationArticle,
  createArticle,
  deleteArticle,
  getAllArticles,
  getArticleById,
  REFERENCE_PRISE,
  updateArticle,
} from '../../src/controllers/article/article.controller';

jest.mock('../../src/models/index', () => ({
  Article: {
    findAndCountAll: jest.fn(),
    findByPk: jest.fn(),
    create: jest.fn(),
    count: jest.fn(),
    // Jamais appelées par le contrôleur : présentes pour le prouver (écritures de masse).
    destroy: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

import { Article } from '../../src/models/index';
import logger from '../../src/services/logger.service';

/* Contrôleur de la ressource d'exemple. Il sert de PATRON aux ressources d'un projet : ces cas
   fixent donc aussi ce que le patron promet (refus attendus au format { error }, pannes en 500
   sans cause, écritures sur l'INSTANCE pour que l'historique les voie, journal sans valeurs
   saisies). */

type RequeteListe = FastifyRequest<{
  Querystring: { page?: number; limit?: number; search?: string };
}>;
type RequeteFiche = FastifyRequest<{ Params: { id: string } }>;
type RequeteCreation = FastifyRequest<{ Body: CorpsCreationArticle }>;
type RequeteModification = FastifyRequest<{
  Params: { id: string };
  Body: Record<string, unknown>;
}>;

const ID = '7f1c1d6e-0b3a-4c2f-9f1e-2a3b4c5d6e7f';

function fausseReponse() {
  return {
    send: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
  } as unknown as FastifyReply;
}

// Une requête de l'administrateur connecté « admin-1 ».
function fausseRequete<T>(contenu: object): T {
  return { user: { id: 'admin-1' }, ...contenu } as unknown as T;
}

// Un article tel que le modèle le rend : update() applique les champs à l'instance.
function article(surcharges: Record<string, unknown> = {}) {
  const instance: Record<string, unknown> & { update: jest.Mock; destroy: jest.Mock } = {
    id: ID,
    reference: 'AB-12',
    name: 'Stylo bille',
    price: '12.50',
    comment: null,
    is_active: true,
    update: jest.fn(),
    destroy: jest.fn().mockResolvedValue(undefined),
    ...surcharges,
  };
  instance.update.mockImplementation(async (champs: Record<string, unknown>) => {
    Object.assign(instance, champs);
    return instance;
  });
  return instance;
}

// La condition « un article porte déjà cette référence », casse ignorée.
function memeReference(reference: string) {
  return Sequelize.where(Sequelize.fn('lower', Sequelize.col('reference')), reference);
}

describe('article.controller', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (Article.count as jest.Mock).mockResolvedValue(0);
  });

  describe('getAllArticles', () => {
    function lister(query: Record<string, unknown> = {}) {
      const reply = fausseReponse();
      return getAllArticles(fausseRequete<RequeteListe>({ query }), reply).then(() => ({ reply }));
    }

    beforeEach(() => {
      (Article.findAndCountAll as jest.Mock).mockResolvedValue({ count: 0, rows: [] });
    });

    it('rend la première page de 25 articles par défaut, sans filtre', async () => {
      const lignes = [article(), article({ id: 'autre' })];
      (Article.findAndCountAll as jest.Mock).mockResolvedValue({ count: 42, rows: lignes });

      const { reply } = await lister();

      expect(Article.findAndCountAll).toHaveBeenCalledWith({
        where: undefined,
        order: [
          ['name', 'ASC'],
          ['id', 'ASC'],
        ],
        limit: 25,
        offset: 0,
      });
      expect(reply.send).toHaveBeenCalledWith({ data: lignes, total: 42, page: 1, limit: 25 });
    });

    /* L'identifiant départage deux noms égaux : sans lui, une ligne pourrait changer de page
       d'un appel à l'autre, et l'écran en montrerait une deux fois et en sauterait une autre. */
    it('trie par nom, puis par identifiant pour départager deux noms égaux', async () => {
      await lister();

      expect((Article.findAndCountAll as jest.Mock).mock.calls[0][0].order).toEqual([
        ['name', 'ASC'],
        ['id', 'ASC'],
      ]);
    });

    it.each([
      [1, 25, 0],
      [2, 25, 25],
      [3, 10, 20],
      [7, 100, 600],
    ])('page %i de %i articles : saute les %i premiers', async (page, limit, offset) => {
      const { reply } = await lister({ page, limit });

      const options = (Article.findAndCountAll as jest.Mock).mock.calls[0][0];
      expect(options.limit).toBe(limit);
      expect(options.offset).toBe(offset);
      expect(reply.send).toHaveBeenCalledWith({ data: [], total: 0, page, limit });
    });

    // iLike : insensible à la casse (LIKE la distingue, en PostgreSQL).
    it('cherche le terme dans le nom OU la référence, sans tenir compte de la casse', async () => {
      await lister({ search: 'stylo' });

      expect((Article.findAndCountAll as jest.Mock).mock.calls[0][0].where).toEqual({
        [Op.or]: [{ name: { [Op.iLike]: '%stylo%' } }, { reference: { [Op.iLike]: '%stylo%' } }],
      });
    });

    it('retire les espaces de bord du terme cherché', async () => {
      await lister({ search: '  AB-12 ' });

      const where = (Article.findAndCountAll as jest.Mock).mock.calls[0][0].where;
      expect(where[Op.or][1]).toEqual({ reference: { [Op.iLike]: '%AB-12%' } });
    });

    // Une recherche vide ne filtre rien : elle ne doit pas chercher « %% ».
    it.each(['', '   '])('ne filtre rien quand la recherche vaut « %s »', async (search) => {
      await lister({ search });

      expect((Article.findAndCountAll as jest.Mock).mock.calls[0][0].where).toBeUndefined();
    });

    it("répond 500 en cas d'erreur interne, sans rien dire de sa cause", async () => {
      const panne = new Error('connexion perdue');
      (Article.findAndCountAll as jest.Mock).mockRejectedValue(panne);

      const { reply } = await lister();

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith('Erreur getAllArticles.', { error: panne });
    });
  });

  describe('getArticleById', () => {
    function lire(id = ID) {
      const reply = fausseReponse();
      return getArticleById(fausseRequete<RequeteFiche>({ params: { id } }), reply).then(() => ({
        reply,
      }));
    }

    it("rend la fiche de l'article", async () => {
      const fiche = article();
      (Article.findByPk as jest.Mock).mockResolvedValue(fiche);

      const { reply } = await lire();

      expect(Article.findByPk).toHaveBeenCalledWith(ID);
      expect(reply.status).not.toHaveBeenCalled();
      expect(reply.send).toHaveBeenCalledWith(fiche);
    });

    it("répond 404 quand l'article n'existe pas", async () => {
      (Article.findByPk as jest.Mock).mockResolvedValue(null);

      const { reply } = await lire();

      expect(reply.status).toHaveBeenCalledWith(404);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Article non trouvé.' });
    });

    it("répond 500 en cas d'erreur interne", async () => {
      const panne = new Error('connexion perdue');
      (Article.findByPk as jest.Mock).mockRejectedValue(panne);

      const { reply } = await lire();

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith('Erreur getArticleById.', { error: panne });
    });
  });

  describe('createArticle', () => {
    const corps = { reference: 'AB-12', name: 'Stylo bille' };

    function creer(body: Record<string, unknown> = corps) {
      const reply = fausseReponse();
      return createArticle(fausseRequete<RequeteCreation>({ body }), reply).then(() => ({ reply }));
    }

    beforeEach(() => {
      (Article.create as jest.Mock).mockImplementation(
        async (valeurs: Record<string, unknown>) => ({
          id: ID,
          ...valeurs,
        })
      );
    });

    it('crée un article actif, sans prix ni commentaire, quand seuls les champs requis sont donnés', async () => {
      const { reply } = await creer();

      expect(Article.create).toHaveBeenCalledWith({
        reference: 'AB-12',
        name: 'Stylo bille',
        price: null,
        comment: null,
        is_active: true,
      });
      expect(reply.status).toHaveBeenCalledWith(201);
      expect(reply.send).toHaveBeenCalledWith({
        id: ID,
        reference: 'AB-12',
        name: 'Stylo bille',
        price: null,
        comment: null,
        is_active: true,
      });
    });

    it('enregistre le prix, le commentaire et l’état fournis', async () => {
      await creer({ ...corps, price: 12.5, comment: 'Par lot de dix.', is_active: false });

      expect(Article.create).toHaveBeenCalledWith({
        reference: 'AB-12',
        name: 'Stylo bille',
        price: 12.5,
        comment: 'Par lot de dix.',
        is_active: false,
      });
    });

    // Un prix de zéro est un prix, pas une absence de prix.
    it('garde un prix de zéro', async () => {
      await creer({ ...corps, price: 0 });

      expect((Article.create as jest.Mock).mock.calls[0][0].price).toBe(0);
    });

    it('retire les espaces de bord de la référence et du nom', async () => {
      await creer({ reference: '  AB-12 ', name: '\tStylo bille  ' });

      expect((Article.create as jest.Mock).mock.calls[0][0]).toMatchObject({
        reference: 'AB-12',
        name: 'Stylo bille',
      });
    });

    it.each([
      ['  Par lot de dix.  ', 'Par lot de dix.'],
      ['', null],
      ['   ', null],
      [null, null],
      [undefined, null],
    ])('enregistre le commentaire « %s » comme « %s »', async (saisi, enregistre) => {
      await creer({ ...corps, comment: saisi });

      expect((Article.create as jest.Mock).mock.calls[0][0].comment).toBe(enregistre);
    });

    // Le schéma refuse une chaîne vide, pas une chaîne d'espaces : c'est ici qu'elle s'arrête.
    it('refuse en 400 une référence faite d’espaces, sans rien chercher ni écrire', async () => {
      const { reply } = await creer({ reference: '   ', name: 'Stylo bille' });

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({
        error: "La référence de l'article est obligatoire.",
      });
      expect(Article.count).not.toHaveBeenCalled();
      expect(Article.create).not.toHaveBeenCalled();
    });

    it('refuse en 400 un nom fait d’espaces', async () => {
      const { reply } = await creer({ reference: 'AB-12', name: '   ' });

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: "Le nom de l'article est obligatoire." });
      expect(Article.create).not.toHaveBeenCalled();
    });

    /* « ab-12 » et « AB-12 » désignent le même article pour qui les lit : la référence est
       comparée sans tenir compte de la casse, AVANT d'écrire. */
    it('refuse en 409 une référence déjà prise, même écrite avec une autre casse', async () => {
      (Article.count as jest.Mock).mockResolvedValueOnce(1);

      const { reply } = await creer({ reference: ' Ab-12 ', name: 'Stylo bille' });

      expect(Article.count).toHaveBeenCalledWith({
        where: { [Op.and]: [memeReference('ab-12')] },
      });
      expect(reply.status).toHaveBeenCalledWith(409);
      expect(reply.send).toHaveBeenCalledWith({ error: REFERENCE_PRISE });
      expect(Article.create).not.toHaveBeenCalled();
    });

    // Deux créations simultanées : la contrainte de la base reste le dernier filet.
    it("répond 409 quand la contrainte d'unicité de la base refuse l'écriture", async () => {
      (Article.create as jest.Mock).mockRejectedValue(new UniqueConstraintError({}));

      const { reply } = await creer();

      expect(reply.status).toHaveBeenCalledWith(409);
      expect(reply.send).toHaveBeenCalledWith({ error: REFERENCE_PRISE });
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("répond 500 en cas d'erreur interne", async () => {
      const panne = new Error('connexion perdue');
      (Article.create as jest.Mock).mockRejectedValue(panne);

      const { reply } = await creer();

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith('Erreur createArticle.', { error: panne });
    });

    // Le journal dit QUI a créé QUOI par leurs identifiants, jamais les valeurs saisies.
    it('journalise la création par identifiants, sans les valeurs saisies', async () => {
      await creer({ ...corps, comment: 'Commentaire confidentiel' });

      expect(logger.info).toHaveBeenCalledWith('Article créé.', { id: ID, userId: 'admin-1' });
      expect(JSON.stringify((logger.info as jest.Mock).mock.calls)).not.toContain('confidentiel');
    });
  });

  describe('updateArticle', () => {
    function modifier(body: Record<string, unknown>, fiche: unknown = article()) {
      (Article.findByPk as jest.Mock).mockResolvedValue(fiche);
      const reply = fausseReponse();
      return updateArticle(
        fausseRequete<RequeteModification>({ params: { id: ID }, body }),
        reply
      ).then(() => ({ reply }));
    }

    /* Écriture sur l'INSTANCE : c'est elle qui déclenche l'historique. Un Article.update de
       masse ne chargerait aucune instance, et la modification ne laisserait aucune trace. */
    it("écrit sur l'instance chargée, jamais par une mise à jour de masse", async () => {
      const fiche = article();

      const { reply } = await modifier({ name: 'Stylo plume', price: 15 }, fiche);

      expect(Article.findByPk).toHaveBeenCalledWith(ID);
      expect(fiche.update).toHaveBeenCalledWith({ name: 'Stylo plume', price: 15 });
      expect(Article.update).not.toHaveBeenCalled();
      expect(reply.status).not.toHaveBeenCalled();
      // La fiche à jour repart : l'écran la remplace par cette réponse.
      expect(reply.send).toHaveBeenCalledWith(fiche);
      expect(fiche.name).toBe('Stylo plume');
      expect(logger.info).toHaveBeenCalledWith('Article mis à jour.', {
        id: ID,
        userId: 'admin-1',
      });
    });

    it('met à jour chacun des cinq champs modifiables', async () => {
      const fiche = article();

      await modifier(
        { reference: 'CD-34', name: 'Gomme', price: null, comment: 'Blanche', is_active: false },
        fiche
      );

      expect(fiche.update).toHaveBeenCalledWith({
        reference: 'CD-34',
        name: 'Gomme',
        price: null,
        comment: 'Blanche',
        is_active: false,
      });
    });

    it("répond 404 quand l'article n'existe pas", async () => {
      const { reply } = await modifier({ name: 'Stylo plume' }, null);

      expect(reply.status).toHaveBeenCalledWith(404);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Article non trouvé.' });
    });

    it("ignore tout champ hors liste, à commencer par l'identifiant", async () => {
      const fiche = article();

      await modifier({ id: 'autre-identifiant', name: 'Stylo plume', champ_inconnu: 'x' }, fiche);

      expect(fiche.update).toHaveBeenCalledWith({ name: 'Stylo plume' });
    });

    it('répond 400 quand aucun champ connu ne reste', async () => {
      const fiche = article();

      const { reply } = await modifier({ id: 'autre-identifiant' }, fiche);

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Aucun champ valide à mettre à jour.' });
      expect(fiche.update).not.toHaveBeenCalled();
    });

    it('retire les espaces de bord de la référence et du nom', async () => {
      const fiche = article();

      await modifier({ reference: '  CD-34 ', name: ' Gomme ' }, fiche);

      expect(fiche.update).toHaveBeenCalledWith({ reference: 'CD-34', name: 'Gomme' });
    });

    it('refuse en 400 une référence faite d’espaces, sans rien écrire', async () => {
      const fiche = article();

      const { reply } = await modifier({ reference: '   ' }, fiche);

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({
        error: "La référence de l'article est obligatoire.",
      });
      expect(Article.count).not.toHaveBeenCalled();
      expect(fiche.update).not.toHaveBeenCalled();
    });

    it('refuse en 400 un nom fait d’espaces, sans rien écrire', async () => {
      const fiche = article();

      const { reply } = await modifier({ name: '   ' }, fiche);

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: "Le nom de l'article est obligatoire." });
      expect(fiche.update).not.toHaveBeenCalled();
    });

    // L'article modifié ne se fait pas concurrence à lui-même : il est exclu de la recherche.
    it('refuse en 409 la référence d’un AUTRE article, casse ignorée, sans rien écrire', async () => {
      (Article.count as jest.Mock).mockResolvedValueOnce(1);
      const fiche = article();

      const { reply } = await modifier({ reference: 'Cd-34' }, fiche);

      expect(Article.count).toHaveBeenCalledWith({
        where: { [Op.and]: [memeReference('cd-34'), { id: { [Op.ne]: ID } }] },
      });
      expect(reply.status).toHaveBeenCalledWith(409);
      expect(reply.send).toHaveBeenCalledWith({ error: REFERENCE_PRISE });
      expect(fiche.update).not.toHaveBeenCalled();
    });

    // Renvoyer sa propre référence, même dans une autre casse, n'est pas un doublon.
    it('accepte que l’article garde sa propre référence', async () => {
      const fiche = article();

      const { reply } = await modifier({ reference: 'ab-12' }, fiche);

      expect(reply.status).not.toHaveBeenCalled();
      expect(fiche.update).toHaveBeenCalledWith({ reference: 'ab-12' });
    });

    it("ne contrôle pas la référence quand elle n'est pas modifiée", async () => {
      await modifier({ name: 'Stylo plume' });

      expect(Article.count).not.toHaveBeenCalled();
    });

    it.each([
      ['  Par lot de dix.  ', 'Par lot de dix.'],
      ['', null],
      ['   ', null],
      [null, null],
    ])('enregistre le commentaire « %s » comme « %s »', async (saisi, enregistre) => {
      const fiche = article({ comment: 'Ancien commentaire' });

      await modifier({ comment: saisi }, fiche);

      expect(fiche.update).toHaveBeenCalledWith({ comment: enregistre });
    });

    it("ne touche pas au commentaire quand il n'est pas dans le corps", async () => {
      const fiche = article({ comment: 'Ancien commentaire' });

      await modifier({ price: 3 }, fiche);

      expect(fiche.update).toHaveBeenCalledWith({ price: 3 });
      expect(fiche.comment).toBe('Ancien commentaire');
    });

    it("répond 409 quand la contrainte d'unicité de la base refuse l'écriture", async () => {
      const fiche = article();
      fiche.update.mockRejectedValue(new UniqueConstraintError({}));

      const { reply } = await modifier({ reference: 'CD-34' }, fiche);

      expect(reply.status).toHaveBeenCalledWith(409);
      expect(reply.send).toHaveBeenCalledWith({ error: REFERENCE_PRISE });
    });

    it("répond 500 en cas d'erreur interne", async () => {
      const panne = new Error('connexion perdue');
      const fiche = article();
      fiche.update.mockRejectedValue(panne);

      const { reply } = await modifier({ name: 'Stylo plume' }, fiche);

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith('Erreur updateArticle.', { error: panne });
    });
  });

  describe('deleteArticle', () => {
    function supprimer(fiche: unknown) {
      (Article.findByPk as jest.Mock).mockResolvedValue(fiche);
      const reply = fausseReponse();
      return deleteArticle(fausseRequete<RequeteFiche>({ params: { id: ID } }), reply).then(() => ({
        reply,
      }));
    }

    /* Suppression de l'INSTANCE, pas un Article.destroy({ where }) : une suppression de masse
       ne déclenche aucun hook, et la fiche disparaîtrait sans que l'historique en garde
       l'instantané. */
    it("supprime l'instance chargée, jamais par une suppression de masse, et répond 204", async () => {
      const fiche = article();

      const { reply } = await supprimer(fiche);

      expect(Article.findByPk).toHaveBeenCalledWith(ID);
      expect(fiche.destroy).toHaveBeenCalledTimes(1);
      expect(Article.destroy).not.toHaveBeenCalled();
      expect(reply.status).toHaveBeenCalledWith(204);
      expect(reply.send).toHaveBeenCalledWith();
      expect(logger.info).toHaveBeenCalledWith('Article supprimé.', {
        id: ID,
        userId: 'admin-1',
      });
    });

    it("répond 404 quand l'article n'existe pas, sans rien supprimer", async () => {
      const { reply } = await supprimer(null);

      expect(reply.status).toHaveBeenCalledWith(404);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Article non trouvé.' });
      expect(Article.destroy).not.toHaveBeenCalled();
    });

    it('répond 500 quand la suppression échoue', async () => {
      const panne = new Error('contrainte de clé étrangère');
      const fiche = article();
      fiche.destroy.mockRejectedValue(panne);

      const { reply } = await supprimer(fiche);

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith('Erreur deleteArticle.', { error: panne });
      expect(logger.info).not.toHaveBeenCalled();
    });
  });
});
