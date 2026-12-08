import bcrypt from 'bcrypt';
import type { FastifyReply, FastifyRequest } from 'fastify';
import jwt from 'jsonwebtoken';
import { Op, UniqueConstraintError } from 'sequelize';
import {
  changeMyPassword,
  getMe,
  login,
  updateMe,
} from '../../src/controllers/auth/auth.controller';
import { EMPREINTE_FACTICE } from '../../src/services/auth/comparaison-empreinte.service';
import { memeAdresse } from '../../src/services/auth/identifiant-email.service';
import {
  cleCompte,
  essaisConnexion,
  essaisMotDePasseActuel,
  MAX_ECHECS_CONNEXION,
  MAX_ESSAIS_MOT_DE_PASSE_ACTUEL,
  TROP_D_ESSAIS_MOT_DE_PASSE_ACTUEL,
  TROP_DE_TENTATIVES,
} from '../../src/services/auth/limite-essais.store';

jest.mock('../../src/models/index', () => ({
  Admin: {
    findOne: jest.fn(),
    findByPk: jest.fn(),
    // Contrôle des doublons d'email avant écriture (admin-email.service).
    count: jest.fn(),
  },
}));

jest.mock('bcrypt', () => ({
  compare: jest.fn(),
  hash: jest.fn(),
}));

jest.mock('jsonwebtoken', () => ({
  sign: jest.fn().mockReturnValue('jeton-signe'),
}));

jest.mock('../../src/services/env.service', () => ({
  env: {
    JWT_SECRET: 'secret-de-test',
    JWT_EXPIRES_IN: '8h',
    JWT_REMEMBER_EXPIRES_IN: '30d',
  },
}));

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

import { Admin } from '../../src/models/index';
import logger from '../../src/services/logger.service';

const EMPREINTE = '$2b$12$empreinteenregistree';

type RequeteConnexion = FastifyRequest<{
  Body: { email: string; password: string; remember?: boolean };
}>;
type RequeteProfil = FastifyRequest<{
  Body: { name?: string; email?: string; current_password?: string };
}>;
type RequeteMotDePasse = FastifyRequest<{ Body: { old_password: string; new_password: string } }>;

function fausseReponse() {
  return {
    send: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
    header: jest.fn().mockReturnThis(),
  } as unknown as FastifyReply;
}

// Un compte tel que le modèle le rend : update() applique les champs à l'instance.
function compte(surcharges: Record<string, unknown> = {}) {
  const admin: Record<string, unknown> & { update: jest.Mock } = {
    id: 1,
    email: 'admin@test.fr',
    name: 'Camille Rousseau',
    job_title: null,
    password_hash: EMPREINTE,
    update: jest.fn(),
    ...surcharges,
  };
  admin.update.mockImplementation(async (champs: Record<string, unknown>) => {
    Object.assign(admin, champs);
    return admin;
  });
  return admin;
}

describe('auth.controller', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (Admin.count as jest.Mock).mockResolvedValue(0);
    // Les limites gardent leurs compteurs en mémoire : chaque test repart de zéro.
    essaisConnexion.vider();
    essaisMotDePasseActuel.vider();
  });

  describe('login', () => {
    // Une tentative avec ce mot de passe, sur ce compte ou sur aucun.
    async function tenter(
      email: string,
      admin: unknown,
      motDePasseValide: boolean,
      remember?: boolean
    ) {
      (Admin.findOne as jest.Mock).mockResolvedValue(admin);
      (bcrypt.compare as jest.Mock).mockResolvedValue(motDePasseValide);
      const reply = fausseReponse();
      await login(
        { body: { email, password: 'secret', remember } } as unknown as RequeteConnexion,
        reply
      );
      return { reply };
    }

    it('rend un jeton de session quand les identifiants sont valides', async () => {
      const { reply } = await tenter('admin@test.fr', compte(), true);

      expect(bcrypt.compare).toHaveBeenCalledWith('secret', EMPREINTE);
      // Le jeton porte son TYPE : sans lui, il n'ouvrirait aucune route.
      expect(jwt.sign).toHaveBeenCalledWith(
        { sub: '1', type: 'admin', email: 'admin@test.fr', name: 'Camille Rousseau' },
        'secret-de-test',
        { algorithm: 'HS256', expiresIn: '8h' }
      );
      expect(reply.status).not.toHaveBeenCalled();
      expect(reply.send).toHaveBeenCalledWith({ token: 'jeton-signe' });
      expect(logger.info).toHaveBeenCalledWith('Connexion administrateur.', { id: 1 });
    });

    it('signe un jeton de longue durée quand « Se souvenir de moi » est coché', async () => {
      await tenter('admin@test.fr', compte(), true, true);

      expect(jwt.sign).toHaveBeenCalledWith(expect.anything(), 'secret-de-test', {
        algorithm: 'HS256',
        expiresIn: '30d',
      });
    });

    // Ni espaces de bord, ni casse : le compte est cherché sur l'adresse normalisée.
    it("cherche le compte sur l'adresse normalisée, pas sur la frappe brute", async () => {
      await tenter('  Admin@Test.FR ', compte(), true);

      expect(Admin.findOne).toHaveBeenCalledWith({
        where: { [Op.and]: [memeAdresse('email', 'admin@test.fr')] },
      });
    });

    it('répond 401 quand aucun compte ne porte cette adresse, après la même comparaison', async () => {
      // Même une comparaison qui réussirait ne connecte personne : sans compte, c'est un refus.
      const { reply } = await tenter('inconnue@test.fr', null, true);

      expect(reply.status).toHaveBeenCalledWith(401);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Identifiants invalides.' });
      /* Le mot de passe est quand même comparé, à l'empreinte factice : la réponse prend le temps
         d'un compte existant, et ce temps ne trahit plus l'adresse. */
      expect(bcrypt.compare).toHaveBeenCalledWith('secret', EMPREINTE_FACTICE);
      expect(jwt.sign).not.toHaveBeenCalled();
    });

    it('répond 401 quand le mot de passe est faux', async () => {
      const { reply } = await tenter('admin@test.fr', compte(), false);

      expect(reply.status).toHaveBeenCalledWith(401);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Identifiants invalides.' });
      expect(jwt.sign).not.toHaveBeenCalled();
    });

    // Le même refus, au caractère près : la réponse ne dit jamais si le compte existe.
    it('refuse exactement de la même façon une adresse inconnue et un mot de passe faux', async () => {
      const inconnue = await tenter('inconnue@test.fr', null, false);
      const mauvais = await tenter('admin@test.fr', compte(), false);

      expect((inconnue.reply.status as jest.Mock).mock.calls).toEqual(
        (mauvais.reply.status as jest.Mock).mock.calls
      );
      expect((inconnue.reply.send as jest.Mock).mock.calls).toEqual(
        (mauvais.reply.send as jest.Mock).mock.calls
      );
      // Les deux refus se distinguent dans les journaux, jamais dans la réponse.
      expect(logger.warn).toHaveBeenCalledWith('Tentative de connexion sur une adresse inconnue.', {
        email: 'inconnue@test.fr',
      });
      expect(logger.warn).toHaveBeenCalledWith(
        'Tentative de connexion avec un mot de passe incorrect.',
        { email: 'admin@test.fr' }
      );
    });

    it("répond 500 en cas d'erreur interne", async () => {
      const panne = new Error('connexion perdue');
      (Admin.findOne as jest.Mock).mockRejectedValue(panne);
      const reply = fausseReponse();

      await login(
        { body: { email: 'admin@test.fr', password: 'secret' } } as unknown as RequeteConnexion,
        reply
      );

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith('Erreur login.', { error: panne });
    });

    describe('limite des tentatives (5 échecs en 15 minutes par adresse)', () => {
      it('refuse la 6e tentative en 429, avec Retry-After, sans lire la base', async () => {
        for (let i = 0; i < MAX_ECHECS_CONNEXION; i++) {
          const { reply } = await tenter('admin@test.fr', compte(), false);
          expect(reply.status).toHaveBeenCalledWith(401);
        }
        (Admin.findOne as jest.Mock).mockClear();
        (bcrypt.compare as jest.Mock).mockClear();

        const { reply } = await tenter('admin@test.fr', compte(), true);

        expect(reply.status).toHaveBeenCalledWith(429);
        expect(reply.header).toHaveBeenCalledWith('Retry-After', expect.stringMatching(/^\d+$/));
        expect(reply.send).toHaveBeenCalledWith({ error: TROP_DE_TENTATIVES });
        // Même le bon mot de passe ne passe pas : le refus précède toute lecture.
        expect(Admin.findOne).not.toHaveBeenCalled();
        expect(bcrypt.compare).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(
          'Connexion administrateur refusée : trop de tentatives.',
          { email: 'admin@test.fr' }
        );
      });

      it('compte une adresse inconnue comme une connue : la réponse ne dit pas si le compte existe', async () => {
        for (let i = 0; i < MAX_ECHECS_CONNEXION; i++) {
          expect((await tenter('inconnue@test.fr', null, false)).reply.status).toHaveBeenCalledWith(
            401
          );
        }
        expect((await tenter('inconnue@test.fr', null, false)).reply.status).toHaveBeenCalledWith(
          429
        );
      });

      it('compte la même adresse quelle que soit sa casse ou ses espaces de bord', async () => {
        for (let i = 0; i < MAX_ECHECS_CONNEXION; i++) {
          await tenter(i % 2 ? ' ADMIN@TEST.FR ' : 'admin@test.fr', compte(), false);
        }

        expect((await tenter('admin@test.fr', compte(), true)).reply.status).toHaveBeenCalledWith(
          429
        );
      });

      it('efface les échecs à la connexion réussie', async () => {
        for (let i = 0; i < MAX_ECHECS_CONNEXION - 1; i++) {
          await tenter('admin@test.fr', compte(), false);
        }
        expect((await tenter('admin@test.fr', compte(), true)).reply.send).toHaveBeenCalledWith({
          token: 'jeton-signe',
        });

        // Quatre nouveaux échecs ne bloquent pas : le compte est reparti de zéro.
        for (let i = 0; i < MAX_ECHECS_CONNEXION - 1; i++) {
          expect(
            (await tenter('admin@test.fr', compte(), false)).reply.status
          ).toHaveBeenCalledWith(401);
        }
      });

      it("n'est pas touchée par les échecs d'une autre adresse", async () => {
        for (let i = 0; i < MAX_ECHECS_CONNEXION; i++) await tenter('autre@test.fr', null, false);

        expect((await tenter('admin@test.fr', compte(), true)).reply.send).toHaveBeenCalledWith({
          token: 'jeton-signe',
        });
      });

      /* La limite tient sous une rafale SIMULTANÉE : l'essai est réservé avant toute attente.
         Compté après la lecture en base et bcrypt, 10 requêtes parties ensemble liraient toutes
         un compteur à zéro, soit 10 mots de passe essayés au lieu de 5. */
      it('ne laisse passer que 5 essais quand 10 arrivent en même temps', async () => {
        const essais = await Promise.all(
          Array.from({ length: 2 * MAX_ECHECS_CONNEXION }, () =>
            tenter('admin@test.fr', compte(), false)
          )
        );

        const statuts = essais.map(({ reply }) => (reply.status as jest.Mock).mock.calls[0][0]);
        expect(statuts.filter((statut) => statut === 401)).toHaveLength(MAX_ECHECS_CONNEXION);
        expect(statuts.filter((statut) => statut === 429)).toHaveLength(MAX_ECHECS_CONNEXION);
        expect(bcrypt.compare).toHaveBeenCalledTimes(MAX_ECHECS_CONNEXION);
      });

      // Effet assumé de la réservation : une panne après elle compte aussi comme un essai.
      it('compte aussi comme un essai une tentative qui finit en panne', async () => {
        (Admin.findOne as jest.Mock).mockRejectedValue(new Error('connexion perdue'));
        for (let i = 0; i < MAX_ECHECS_CONNEXION; i++) {
          const reply = fausseReponse();
          await login(
            { body: { email: 'admin@test.fr', password: 'secret' } } as unknown as RequeteConnexion,
            reply
          );
          expect(reply.status).toHaveBeenCalledWith(500);
        }

        expect((await tenter('admin@test.fr', compte(), true)).reply.status).toHaveBeenCalledWith(
          429
        );
      });
    });
  });

  describe('getMe', () => {
    const requete = { user: { id: '1' } } as unknown as FastifyRequest;

    it("rend le profil de l'administrateur connecté, construit champ par champ", async () => {
      (Admin.findByPk as jest.Mock).mockResolvedValue(compte({ job_title: 'Comptabilité' }));
      const reply = fausseReponse();

      await getMe(requete, reply);

      // L'empreinte du mot de passe n'est pas lue.
      expect(Admin.findByPk).toHaveBeenCalledWith('1', {
        attributes: ['id', 'email', 'name', 'job_title'],
      });
      expect(reply.send).toHaveBeenCalledWith({
        id: 1,
        email: 'admin@test.fr',
        name: 'Camille Rousseau',
        job_title: 'Comptabilité',
      });
    });

    /* Le profil est construit à la main, pas recopié du modèle : même si l'instance porte
       l'empreinte ou une colonne ajoutée demain, elles ne sortent pas. */
    it("ne rend jamais l'empreinte, même si l'instance la porte", async () => {
      (Admin.findByPk as jest.Mock).mockResolvedValue(compte({ colonne_future: 'secrète' }));
      const reply = fausseReponse();

      await getMe(requete, reply);

      const profil = (reply.send as jest.Mock).mock.calls[0][0];
      expect(Object.keys(profil)).toEqual(['id', 'email', 'name', 'job_title']);
    });

    it('rend un poste nul quand le compte n’en a pas', async () => {
      (Admin.findByPk as jest.Mock).mockResolvedValue(compte({ job_title: undefined }));
      const reply = fausseReponse();

      await getMe(requete, reply);

      expect((reply.send as jest.Mock).mock.calls[0][0].job_title).toBeNull();
    });

    it("répond 404 quand le compte du jeton n'existe plus", async () => {
      (Admin.findByPk as jest.Mock).mockResolvedValue(null);
      const reply = fausseReponse();

      await getMe(requete, reply);

      expect(reply.status).toHaveBeenCalledWith(404);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Administrateur non trouvé.' });
    });

    it("répond 500 en cas d'erreur interne", async () => {
      const panne = new Error('connexion perdue');
      (Admin.findByPk as jest.Mock).mockRejectedValue(panne);
      const reply = fausseReponse();

      await getMe(requete, reply);

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith('Erreur getMe.', { error: panne });
    });
  });

  describe('updateMe', () => {
    async function modifier(body: Record<string, unknown>, admin: unknown = compte()) {
      (Admin.findByPk as jest.Mock).mockResolvedValue(admin);
      const reply = fausseReponse();
      await updateMe({ user: { id: '1' }, body } as unknown as RequeteProfil, reply);
      return { reply };
    }

    it('met à jour le nom, sans contrôle', async () => {
      const admin = compte({ job_title: 'Comptabilité' });

      const { reply } = await modifier({ name: 'Camille R.' }, admin);

      expect(admin.update).toHaveBeenCalledWith({ name: 'Camille R.' });
      expect(Admin.count).not.toHaveBeenCalled();
      expect(bcrypt.compare).not.toHaveBeenCalled();
      // Le profil complet repart, poste compris : l'écran remplace le compte par cette réponse.
      expect(reply.send).toHaveBeenCalledWith({
        id: 1,
        email: 'admin@test.fr',
        name: 'Camille R.',
        job_title: 'Comptabilité',
      });
      expect(logger.info).toHaveBeenCalledWith('Profil administrateur mis à jour.', { id: 1 });
    });

    /* Changer l'adresse de CONNEXION exige le mot de passe actuel : une session restée ouverte ne
       suffit pas pour s'approprier le compte. */
    it("change l'adresse de connexion avec le mot de passe actuel", async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      const admin = compte();

      const { reply } = await modifier(
        { name: 'Camille R.', email: 'nouvelle@test.fr', current_password: 'secret' },
        admin
      );

      expect(bcrypt.compare).toHaveBeenCalledWith('secret', EMPREINTE);
      expect(admin.update).toHaveBeenCalledWith({ name: 'Camille R.', email: 'nouvelle@test.fr' });
      expect(reply.send).toHaveBeenCalledWith({
        id: 1,
        email: 'nouvelle@test.fr',
        name: 'Camille R.',
        job_title: null,
      });
    });

    it('ignore le mot de passe actuel dans ce qui est écrit', async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      const admin = compte();

      await modifier({ email: 'nouvelle@test.fr', current_password: 'secret' }, admin);

      expect(admin.update).toHaveBeenCalledWith({ email: 'nouvelle@test.fr' });
    });

    it('retire les espaces de bord du nom avant de l’enregistrer', async () => {
      const admin = compte();

      const { reply } = await modifier({ name: '  Camille R.	' }, admin);

      expect(admin.update).toHaveBeenCalledWith({ name: 'Camille R.' });
      expect((reply.send as jest.Mock).mock.calls[0][0].name).toBe('Camille R.');
    });

    // Le schéma refuse un nom vide, pas un nom fait d'espaces : c'est le contrôleur qui l'arrête.
    it.each(['   ', '	', ' '])(
      'refuse en 400 un nom fait d’espaces (« %s »), sans lire le compte',
      async (name) => {
        const { reply } = await modifier({ name });

        expect(reply.status).toHaveBeenCalledWith(400);
        expect(reply.send).toHaveBeenCalledWith({ error: 'Le nom est obligatoire.' });
        expect(Admin.findByPk).not.toHaveBeenCalled();
      }
    );

    // Le nom refusé arrête toute la demande : l'adresse qui l'accompagne n'est pas écrite seule.
    it('refuse le nom fait d’espaces même accompagné d’une nouvelle adresse valable', async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      const admin = compte();

      const { reply } = await modifier(
        { name: '   ', email: 'nouvelle@test.fr', current_password: 'secret' },
        admin
      );

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Le nom est obligatoire.' });
      expect(admin.update).not.toHaveBeenCalled();
    });

    it('répond 400 quand aucun champ valide ne reste, sans lire le compte', async () => {
      const { reply } = await modifier({ current_password: 'secret', name: 42 });

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Aucun champ valide à mettre à jour.' });
      expect(Admin.findByPk).not.toHaveBeenCalled();
    });

    it("répond 404 quand le compte du jeton n'existe plus", async () => {
      const { reply } = await modifier({ name: 'Camille R.' }, null);

      expect(reply.status).toHaveBeenCalledWith(404);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Administrateur non trouvé.' });
    });

    /* Doublon refusé avant d'écrire, sans tenir compte des majuscules : « Camille@test.fr » et
       « camille@test.fr » désigneraient le même compte à la connexion. */
    it("refuse l'email d'un autre administrateur, même écrit autrement, sans rien écrire", async () => {
      (Admin.count as jest.Mock).mockResolvedValueOnce(1);
      const admin = compte();

      const { reply } = await modifier({ email: 'Doublon@Test.fr' }, admin);

      expect(Admin.count).toHaveBeenCalledWith({
        where: {
          [Op.and]: [memeAdresse('email', 'doublon@test.fr'), { id: { [Op.ne]: 1 } }],
        },
      });
      expect(reply.status).toHaveBeenCalledWith(409);
      expect(reply.send).toHaveBeenCalledWith({
        error: 'Un administrateur avec cet email existe déjà.',
      });
      expect(admin.update).not.toHaveBeenCalled();
      // Le doublon est refusé avant même de demander le mot de passe actuel.
      expect(bcrypt.compare).not.toHaveBeenCalled();
    });

    it("répond 409 quand la contrainte d'unicité de la base refuse l'écriture", async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      const admin = compte();
      admin.update.mockRejectedValue(new UniqueConstraintError({}));

      const { reply } = await modifier(
        { email: 'doublon@test.fr', current_password: 'secret' },
        admin
      );

      expect(reply.status).toHaveBeenCalledWith(409);
      expect(reply.send).toHaveBeenCalledWith({
        error: 'Un administrateur avec cet email existe déjà.',
      });
    });

    it("répond 500 en cas d'erreur interne", async () => {
      const panne = new Error('connexion perdue');
      (Admin.findByPk as jest.Mock).mockRejectedValue(panne);
      const reply = fausseReponse();

      await updateMe(
        { user: { id: '1' }, body: { name: 'Camille R.' } } as unknown as RequeteProfil,
        reply
      );

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith('Erreur updateMe.', { error: panne });
    });

    describe("changement d'adresse : mot de passe actuel exigé", () => {
      it('refuse sans le mot de passe actuel, sans rien écrire', async () => {
        const admin = compte();

        const { reply } = await modifier({ email: 'nouvelle@test.fr' }, admin);

        expect(reply.status).toHaveBeenCalledWith(400);
        expect(reply.send).toHaveBeenCalledWith({
          error: "Saisis ton mot de passe actuel pour changer d'adresse de connexion.",
        });
        expect(admin.update).not.toHaveBeenCalled();
      });

      it('refuse un mot de passe actuel incorrect', async () => {
        (bcrypt.compare as jest.Mock).mockResolvedValue(false);
        const admin = compte();

        const { reply } = await modifier(
          { email: 'nouvelle@test.fr', current_password: 'mauvais' },
          admin
        );

        expect(reply.status).toHaveBeenCalledWith(400);
        expect(reply.send).toHaveBeenCalledWith({ error: 'Le mot de passe actuel est incorrect.' });
        expect(admin.update).not.toHaveBeenCalled();
      });

      // Une simple différence de casse n'est pas un changement d'adresse de connexion.
      it("ne demande rien quand seule la casse de l'adresse change", async () => {
        const admin = compte();

        const { reply } = await modifier({ email: 'ADMIN@test.fr' }, admin);

        expect(bcrypt.compare).not.toHaveBeenCalled();
        expect(admin.update).toHaveBeenCalledWith({ email: 'ADMIN@test.fr' });
        expect(reply.status).not.toHaveBeenCalled();
      });

      it('refuse en 429, avec Retry-After, après 5 mots de passe actuels faux', async () => {
        (bcrypt.compare as jest.Mock).mockResolvedValue(false);
        for (let i = 0; i < MAX_ESSAIS_MOT_DE_PASSE_ACTUEL; i++) {
          await modifier({ email: 'nouvelle@test.fr', current_password: 'mauvais' });
        }
        (bcrypt.compare as jest.Mock).mockResolvedValue(true);
        const admin = compte();

        const { reply } = await modifier(
          { email: 'nouvelle@test.fr', current_password: 'secret' },
          admin
        );

        expect(reply.status).toHaveBeenCalledWith(429);
        expect(reply.header).toHaveBeenCalledWith('Retry-After', expect.stringMatching(/^\d+$/));
        expect(reply.send).toHaveBeenCalledWith({ error: TROP_D_ESSAIS_MOT_DE_PASSE_ACTUEL });
        expect(admin.update).not.toHaveBeenCalled();
      });

      // Les essais se comptent sur l'adresse ENREGISTRÉE du compte, pas sur celle demandée.
      it("compte les essais sur l'adresse actuelle du compte", async () => {
        (bcrypt.compare as jest.Mock).mockResolvedValue(false);

        await modifier({ email: 'nouvelle@test.fr', current_password: 'mauvais' });

        const cle = cleCompte('admin', 'admin@test.fr');
        for (let i = 0; i < MAX_ESSAIS_MOT_DE_PASSE_ACTUEL - 1; i++) {
          expect(essaisMotDePasseActuel.reserver(cle).bloque).toBe(false);
        }
        expect(essaisMotDePasseActuel.reserver(cle).bloque).toBe(true);
      });
    });
  });

  describe('changeMyPassword', () => {
    async function changer(body: Record<string, unknown>, admin: unknown = compte()) {
      (Admin.findByPk as jest.Mock).mockResolvedValue(admin);
      const reply = fausseReponse();
      await changeMyPassword({ user: { id: '1' }, body } as unknown as RequeteMotDePasse, reply);
      return { reply };
    }

    // La règle commune de robustesse : huit caractères ne suffisent pas.
    it('refuse un nouveau mot de passe faible avant toute lecture', async () => {
      const { reply } = await changer({ old_password: 'ancien', new_password: 'aaaaaaaa' });

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({
        error: 'Le mot de passe ne respecte pas tous les critères de sécurité.',
      });
      expect(Admin.findByPk).not.toHaveBeenCalled();
      expect(bcrypt.compare).not.toHaveBeenCalled();
    });

    it('enregistre l’empreinte du nouveau mot de passe quand l’ancien est le bon', async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      (bcrypt.hash as jest.Mock).mockResolvedValue('$2b$12$nouvelleempreinte');
      const admin = compte();

      const { reply } = await changer(
        { old_password: 'ancien', new_password: 'NouveauMdp1!' },
        admin
      );

      expect(bcrypt.compare).toHaveBeenCalledWith('ancien', EMPREINTE);
      // Haché au coût commun ; seule l'empreinte est écrite, jamais le mot de passe.
      expect(bcrypt.hash).toHaveBeenCalledWith('NouveauMdp1!', 12);
      expect(admin.update).toHaveBeenCalledWith({ password_hash: '$2b$12$nouvelleempreinte' });
      expect(reply.status).toHaveBeenCalledWith(204);
      expect(reply.send).toHaveBeenCalledWith();
      expect(logger.info).toHaveBeenCalledWith('Mot de passe administrateur modifié.', { id: 1 });
    });

    it('répond 400 quand le mot de passe actuel est faux, sans rien écrire', async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);
      const admin = compte();

      const { reply } = await changer(
        { old_password: 'mauvais', new_password: 'NouveauMdp1!' },
        admin
      );

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Le mot de passe actuel est incorrect.' });
      expect(bcrypt.hash).not.toHaveBeenCalled();
      expect(admin.update).not.toHaveBeenCalled();
    });

    it('refuse en 429, avec Retry-After, après 5 mots de passe actuels faux', async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);
      for (let i = 0; i < MAX_ESSAIS_MOT_DE_PASSE_ACTUEL; i++) {
        await changer({ old_password: 'mauvais', new_password: 'NouveauMdp1!' });
      }
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      const admin = compte();

      const { reply } = await changer(
        { old_password: 'ancien', new_password: 'NouveauMdp1!' },
        admin
      );

      expect(reply.status).toHaveBeenCalledWith(429);
      expect(reply.header).toHaveBeenCalledWith('Retry-After', expect.stringMatching(/^\d+$/));
      expect(reply.send).toHaveBeenCalledWith({ error: TROP_D_ESSAIS_MOT_DE_PASSE_ACTUEL });
      expect(admin.update).not.toHaveBeenCalled();
    });

    // Une seule limite pour les deux écrans du profil : adresse et mot de passe se cumulent.
    it("partage ses essais avec le changement d'adresse de connexion", async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);
      for (let i = 0; i < MAX_ESSAIS_MOT_DE_PASSE_ACTUEL; i++) {
        (Admin.findByPk as jest.Mock).mockResolvedValue(compte());
        await updateMe(
          {
            user: { id: '1' },
            body: { email: 'nouvelle@test.fr', current_password: 'mauvais' },
          } as unknown as RequeteProfil,
          fausseReponse()
        );
      }

      const { reply } = await changer({ old_password: 'ancien', new_password: 'NouveauMdp1!' });

      expect(reply.status).toHaveBeenCalledWith(429);
    });

    it("répond 404 quand le compte du jeton n'existe plus", async () => {
      const { reply } = await changer(
        { old_password: 'ancien', new_password: 'NouveauMdp1!' },
        null
      );

      expect(reply.status).toHaveBeenCalledWith(404);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Administrateur non trouvé.' });
    });

    it("répond 500 en cas d'erreur interne", async () => {
      const panne = new Error('connexion perdue');
      (Admin.findByPk as jest.Mock).mockRejectedValue(panne);
      const reply = fausseReponse();

      await changeMyPassword(
        {
          user: { id: '1' },
          body: { old_password: 'ancien', new_password: 'NouveauMdp1!' },
        } as unknown as RequeteMotDePasse,
        reply
      );

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith('Erreur changeMyPassword.', { error: panne });
    });
  });
});
