import bcrypt from 'bcrypt';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Op, UniqueConstraintError } from 'sequelize';
import {
  createAdmin,
  deleteAdmin,
  getAllAdmins,
  updateAdmin,
} from '../../src/controllers/admin/admin.controller';
import { memeAdresse } from '../../src/services/auth/identifiant-email.service';

jest.mock('../../src/models/index', () => ({
  Admin: {
    findAll: jest.fn(),
    findByPk: jest.fn(),
    create: jest.fn(),
    destroy: jest.fn(),
    // Contrôle des doublons d'email avant écriture (admin-email.service).
    count: jest.fn(),
  },
}));

jest.mock('bcrypt', () => ({
  hash: jest.fn().mockResolvedValue('$2b$12$empreintealeatoire'),
}));

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

import { Admin } from '../../src/models/index';
import logger from '../../src/services/logger.service';

type RequeteCreation = FastifyRequest<{
  Body: { email: string; name: string; job_title?: string | null };
}>;
type RequeteModification = FastifyRequest<{
  Params: { id: string };
  Body: Record<string, unknown>;
}>;
type RequeteFiche = FastifyRequest<{ Params: { id: string } }>;

function fausseReponse() {
  return {
    send: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
  } as unknown as FastifyReply;
}

// Une requête de l'administrateur connecté « 1 ».
function fausseRequete<T>(contenu: object): T {
  return { user: { id: '1' }, ...contenu } as unknown as T;
}

// Un compte tel que le modèle le rend, avec son empreinte et sa méthode d'écriture.
function compte(surcharges: Record<string, unknown> = {}) {
  const admin: Record<string, unknown> & { update: jest.Mock } = {
    id: '2',
    email: 'camille.rousseau@test.fr',
    name: 'Camille Rousseau',
    job_title: null,
    password_hash: '$2b$12$empreinteenregistree',
    update: jest.fn(),
    ...surcharges,
  };
  // Comme une instance Sequelize : update() applique les champs à l'instance.
  admin.update.mockImplementation(async (champs: Record<string, unknown>) => {
    Object.assign(admin, champs);
    return admin;
  });
  return admin;
}

describe('admin.controller', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (Admin.count as jest.Mock).mockResolvedValue(0);
  });

  describe('getAllAdmins', () => {
    it('rend la liste des administrateurs et leur nombre', async () => {
      const admins = [{ id: '1' }, { id: '2' }];
      (Admin.findAll as jest.Mock).mockResolvedValue(admins);
      const reply = fausseReponse();

      await getAllAdmins(fausseRequete<FastifyRequest>({}), reply);

      expect(reply.send).toHaveBeenCalledWith({ data: admins, total: 2 });
    });

    // L'empreinte du mot de passe n'est même pas lue : elle ne peut donc pas sortir.
    it("ne lit que l'identifiant, l'email, le nom et le poste, triés par nom", async () => {
      (Admin.findAll as jest.Mock).mockResolvedValue([]);

      await getAllAdmins(fausseRequete<FastifyRequest>({}), fausseReponse());

      expect(Admin.findAll).toHaveBeenCalledWith({
        attributes: ['id', 'email', 'name', 'job_title'],
        order: [['name', 'ASC']],
      });
    });

    it("répond 500 en cas d'erreur interne, sans rien dire de sa cause", async () => {
      const panne = new Error('connexion perdue');
      (Admin.findAll as jest.Mock).mockRejectedValue(panne);
      const reply = fausseReponse();

      await getAllAdmins(fausseRequete<FastifyRequest>({}), reply);

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith('Erreur getAllAdmins.', { error: panne });
    });
  });

  describe('createAdmin', () => {
    const corps = { email: 'nouveau@test.fr', name: 'Nouvel Administrateur' };

    function creer(body: object = corps, reply = fausseReponse()) {
      return createAdmin(fausseRequete<RequeteCreation>({ body }), reply).then(() => ({ reply }));
    }

    beforeEach(() => {
      (Admin.create as jest.Mock).mockImplementation(async (valeurs: Record<string, unknown>) => ({
        id: '9',
        ...valeurs,
      }));
    });

    /* Le compte naît SANS mot de passe connu : l'empreinte d'une chaîne aléatoire jetée
       aussitôt. Son titulaire choisit le sien par le lien que crée la commande du serveur
       (commands/lien-mot-de-passe). */
    it('crée le compte sans mot de passe connu', async () => {
      const { reply } = await creer();

      const [jete, cout] = (bcrypt.hash as jest.Mock).mock.calls[0];
      expect(jete).toMatch(/^[0-9a-f]{64}$/);
      expect(cout).toBe(12);
      expect(Admin.create).toHaveBeenCalledWith({
        email: 'nouveau@test.fr',
        password_hash: '$2b$12$empreintealeatoire',
        name: 'Nouvel Administrateur',
        job_title: null,
      });

      expect(reply.status).toHaveBeenCalledWith(201);
      expect(reply.send).toHaveBeenCalledWith({
        id: '9',
        email: 'nouveau@test.fr',
        name: 'Nouvel Administrateur',
        job_title: null,
      });
    });

    // La réponse ne rend jamais l'empreinte, même si le modèle la porte.
    it("ne rend jamais l'empreinte du mot de passe", async () => {
      const { reply } = await creer();

      expect((reply.send as jest.Mock).mock.calls[0][0]).not.toHaveProperty('password_hash');
    });

    it("journalise la création avec l'identifiant du compte et celui de l'auteur", async () => {
      await creer();

      expect(logger.info).toHaveBeenCalledWith('Administrateur créé.', { id: '9', userId: '1' });
    });

    // Le poste est facultatif : il s'enregistre sans espaces de bord, et un poste vide comme absent.
    it.each([
      ['  Comptabilité  ', 'Comptabilité'],
      ['   ', null],
      ['', null],
      [null, null],
      [undefined, null],
    ])('enregistre le poste « %s » comme « %s »', async (saisi, enregistre) => {
      const { reply } = await creer({ ...corps, job_title: saisi });

      expect((Admin.create as jest.Mock).mock.calls[0][0].job_title).toBe(enregistre);
      expect((reply.send as jest.Mock).mock.calls[0][0].job_title).toBe(enregistre);
    });

    it('retire les espaces de bord du nom avant de l’enregistrer', async () => {
      const { reply } = await creer({ ...corps, name: '  Nouvel Administrateur 	' });

      expect((Admin.create as jest.Mock).mock.calls[0][0].name).toBe('Nouvel Administrateur');
      expect((reply.send as jest.Mock).mock.calls[0][0].name).toBe('Nouvel Administrateur');
    });

    // Le schéma refuse un nom vide, pas un nom fait d'espaces : c'est le contrôleur qui l'arrête.
    it.each(['   ', '	', ' '])(
      'refuse en 400 un nom fait d’espaces (« %s »), sans rien chercher ni créer',
      async (name) => {
        const { reply } = await creer({ ...corps, name });

        expect(reply.status).toHaveBeenCalledWith(400);
        expect(reply.send).toHaveBeenCalledWith({
          error: "Le nom de l'administrateur est obligatoire.",
        });
        expect(Admin.count).not.toHaveBeenCalled();
        expect(bcrypt.hash).not.toHaveBeenCalled();
        expect(Admin.create).not.toHaveBeenCalled();
      }
    );

    /* Le doublon est refusé AVANT d'écrire, sans tenir compte des majuscules, comme la connexion
       compare les adresses : ni hachage, ni création. */
    it('refuse un email déjà pris par un autre administrateur, même écrit autrement', async () => {
      (Admin.count as jest.Mock).mockResolvedValueOnce(1);

      const { reply } = await creer({ ...corps, email: 'Doublon@Test.fr' });

      expect(Admin.count).toHaveBeenCalledWith({
        where: { [Op.and]: [memeAdresse('email', 'doublon@test.fr')] },
      });
      expect(reply.status).toHaveBeenCalledWith(409);
      expect(reply.send).toHaveBeenCalledWith({
        error: 'Un administrateur avec cet email existe déjà.',
      });
      expect(bcrypt.hash).not.toHaveBeenCalled();
      expect(Admin.create).not.toHaveBeenCalled();
    });

    // Deux créations simultanées : la contrainte de la base reste le dernier filet.
    it("répond 409 quand la contrainte d'unicité de la base refuse l'écriture", async () => {
      (Admin.create as jest.Mock).mockRejectedValue(new UniqueConstraintError({}));

      const { reply } = await creer();

      expect(reply.status).toHaveBeenCalledWith(409);
      expect(reply.send).toHaveBeenCalledWith({
        error: 'Un administrateur avec cet email existe déjà.',
      });
      expect(logger.warn).toHaveBeenCalledWith(
        'Tentative de création avec un email déjà existant.',
        { userId: '1' }
      );
    });

    it("répond 500 en cas d'erreur interne", async () => {
      const panne = new Error('connexion perdue');
      (Admin.create as jest.Mock).mockRejectedValue(panne);

      const { reply } = await creer();

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith('Erreur createAdmin.', { error: panne });
    });
  });

  describe('updateAdmin', () => {
    function modifier(body: Record<string, unknown>, id = '2') {
      const reply = fausseReponse();
      return updateAdmin(fausseRequete<RequeteModification>({ params: { id }, body }), reply).then(
        () => ({ reply })
      );
    }

    it("met à jour l'email et le nom, et rend le compte sans son empreinte", async () => {
      const admin = compte();
      (Admin.findByPk as jest.Mock).mockResolvedValue(admin);

      const { reply } = await modifier({ email: 'nouvelle@test.fr', name: 'Camille R.' });

      expect(Admin.findByPk).toHaveBeenCalledWith('2');
      expect(admin.update).toHaveBeenCalledWith({ email: 'nouvelle@test.fr', name: 'Camille R.' });
      expect(reply.status).not.toHaveBeenCalled();
      expect(reply.send).toHaveBeenCalledWith({
        id: '2',
        email: 'nouvelle@test.fr',
        name: 'Camille R.',
        job_title: null,
      });
      expect(logger.info).toHaveBeenCalledWith('Administrateur mis à jour.', {
        id: '2',
        userId: '1',
      });
    });

    it.each([
      [' Direction commerciale ', 'Direction commerciale'],
      ['', null],
      ['   ', null],
      [null, null],
    ])('enregistre le poste « %s » comme « %s »', async (saisi, enregistre) => {
      const admin = compte({ job_title: 'Comptabilité' });
      (Admin.findByPk as jest.Mock).mockResolvedValue(admin);

      const { reply } = await modifier({ job_title: saisi });

      expect(admin.update).toHaveBeenCalledWith({ job_title: enregistre });
      expect((reply.send as jest.Mock).mock.calls[0][0].job_title).toBe(enregistre);
    });

    // Un compte dont la colonne poste n'est pas chargée se rend avec un poste nul, pas absent.
    it('rend un poste nul quand le compte n’en porte pas', async () => {
      const admin = compte({ job_title: undefined });
      (Admin.findByPk as jest.Mock).mockResolvedValue(admin);

      const { reply } = await modifier({ name: 'Camille R.' });

      expect((reply.send as jest.Mock).mock.calls[0][0].job_title).toBeNull();
    });

    /* Le mot de passe d'un autre administrateur ne se choisit pas : son titulaire le choisit par un
       lien (commands/lien-mot-de-passe). Tout champ hors liste est ignoré, empreinte comprise. */
    it("ignore tout champ hors liste : un mot de passe ne se choisit pas pour quelqu'un", async () => {
      const admin = compte();
      (Admin.findByPk as jest.Mock).mockResolvedValue(admin);

      const { reply } = await modifier({
        name: 'Camille R.',
        password: 'NouveauMotDePasse1!',
        password_hash: '$2b$12$forgee',
        id: 'autre-identifiant',
      });

      expect(admin.update).toHaveBeenCalledWith({ name: 'Camille R.' });
      expect(bcrypt.hash).not.toHaveBeenCalled();
      expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ id: '2' }));
    });

    it('répond 400 quand aucun champ connu ne reste', async () => {
      const admin = compte();
      (Admin.findByPk as jest.Mock).mockResolvedValue(admin);

      const { reply } = await modifier({ password: 'NouveauMotDePasse1!', champ_inconnu: 'x' });

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Aucun champ valide à mettre à jour.' });
      expect(admin.update).not.toHaveBeenCalled();
    });

    it('retire les espaces de bord du nom', async () => {
      const admin = compte();
      (Admin.findByPk as jest.Mock).mockResolvedValue(admin);

      const { reply } = await modifier({ name: '  Camille R.	' });

      expect(admin.update).toHaveBeenCalledWith({ name: 'Camille R.' });
      expect((reply.send as jest.Mock).mock.calls[0][0].name).toBe('Camille R.');
    });

    // Le schéma refuse un nom vide, pas un nom fait d'espaces : c'est le contrôleur qui l'arrête.
    it.each(['   ', '	', ' '])(
      'refuse en 400 un nom fait d’espaces (« %s »), sans rien contrôler ni écrire',
      async (name) => {
        const admin = compte();
        (Admin.findByPk as jest.Mock).mockResolvedValue(admin);

        const { reply } = await modifier({ name, email: 'nouvelle@test.fr' });

        expect(reply.status).toHaveBeenCalledWith(400);
        expect(reply.send).toHaveBeenCalledWith({
          error: "Le nom de l'administrateur est obligatoire.",
        });
        expect(Admin.count).not.toHaveBeenCalled();
        expect(admin.update).not.toHaveBeenCalled();
      }
    );

    it("répond 404 quand l'administrateur n'existe pas, sans rien contrôler d'autre", async () => {
      (Admin.findByPk as jest.Mock).mockResolvedValue(null);

      const { reply } = await modifier({ name: 'Camille R.' }, '99');

      expect(reply.status).toHaveBeenCalledWith(404);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Administrateur non trouvé.' });
      expect(Admin.count).not.toHaveBeenCalled();
    });

    // Le compte modifié ne se fait pas concurrence à lui-même : il est exclu de la recherche.
    it('refuse un email déjà pris par un AUTRE administrateur, sans rien écrire', async () => {
      const admin = compte();
      (Admin.findByPk as jest.Mock).mockResolvedValue(admin);
      (Admin.count as jest.Mock).mockResolvedValueOnce(1);

      const { reply } = await modifier({ email: 'Doublon@test.fr' });

      expect(Admin.count).toHaveBeenCalledWith({
        where: {
          [Op.and]: [memeAdresse('email', 'doublon@test.fr'), { id: { [Op.ne]: '2' } }],
        },
      });
      expect(reply.status).toHaveBeenCalledWith(409);
      expect(reply.send).toHaveBeenCalledWith({
        error: 'Un administrateur avec cet email existe déjà.',
      });
      expect(admin.update).not.toHaveBeenCalled();
    });

    it("ne contrôle pas l'email quand il n'est pas modifié", async () => {
      (Admin.findByPk as jest.Mock).mockResolvedValue(compte());

      await modifier({ name: 'Camille R.' });

      expect(Admin.count).not.toHaveBeenCalled();
    });

    it("répond 409 quand la contrainte d'unicité de la base refuse l'écriture", async () => {
      const admin = compte();
      admin.update.mockRejectedValue(new UniqueConstraintError({}));
      (Admin.findByPk as jest.Mock).mockResolvedValue(admin);

      const { reply } = await modifier({ email: 'doublon@test.fr' });

      expect(reply.status).toHaveBeenCalledWith(409);
      expect(reply.send).toHaveBeenCalledWith({
        error: 'Un administrateur avec cet email existe déjà.',
      });
    });

    it("répond 500 en cas d'erreur interne", async () => {
      const panne = new Error('connexion perdue');
      (Admin.findByPk as jest.Mock).mockRejectedValue(panne);

      const { reply } = await modifier({ name: 'Camille R.' });

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith('Erreur updateAdmin.', { error: panne });
    });
  });

  describe('deleteAdmin', () => {
    function supprimer(id: string) {
      const reply = fausseReponse();
      return deleteAdmin(fausseRequete<RequeteFiche>({ params: { id } }), reply).then(() => ({
        reply,
      }));
    }

    it('supprime un administrateur et répond 204, sans corps', async () => {
      (Admin.destroy as jest.Mock).mockResolvedValue(1);

      const { reply } = await supprimer('2');

      expect(Admin.destroy).toHaveBeenCalledWith({ where: { id: '2' } });
      expect(reply.status).toHaveBeenCalledWith(204);
      expect(reply.send).toHaveBeenCalledWith();
      expect(logger.info).toHaveBeenCalledWith('Administrateur supprimé.', {
        id: '2',
        userId: '1',
      });
    });

    /* On ne supprime pas son propre compte : le dernier administrateur se verrouillerait dehors,
       et sa session resterait ouverte sur un compte qui n'existe plus. */
    it('refuse en 409 la suppression de son propre compte, sans rien supprimer', async () => {
      const { reply } = await supprimer('1');

      expect(reply.status).toHaveBeenCalledWith(409);
      expect(reply.send).toHaveBeenCalledWith({
        error: 'Impossible de supprimer son propre compte.',
      });
      expect(Admin.destroy).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith('Tentative de suppression de son propre compte.', {
        userId: '1',
      });
    });

    it("répond 404 quand l'administrateur n'existe pas", async () => {
      (Admin.destroy as jest.Mock).mockResolvedValue(0);

      const { reply } = await supprimer('99');

      expect(reply.status).toHaveBeenCalledWith(404);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Administrateur non trouvé.' });
    });

    it("répond 500 en cas d'erreur interne", async () => {
      const panne = new Error('connexion perdue');
      (Admin.destroy as jest.Mock).mockRejectedValue(panne);

      const { reply } = await supprimer('2');

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith('Erreur deleteAdmin.', { error: panne });
    });
  });
});
