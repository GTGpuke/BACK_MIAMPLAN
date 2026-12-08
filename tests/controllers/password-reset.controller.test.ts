import bcrypt from 'bcrypt';
import type { FastifyReply, FastifyRequest } from 'fastify';
import jwt from 'jsonwebtoken';
import { Op } from 'sequelize';
import { memeAdresse } from '../../src/services/auth/identifiant-email.service';

// Les limites d'essais ne sont volontairement PAS doublées : les tests valident leur vraie logique.

jest.mock('../../src/models/index', () => ({
  Admin: { update: jest.fn(), findOne: jest.fn() },
}));

jest.mock('bcrypt', () => ({
  hash: jest.fn(),
}));

jest.mock('jsonwebtoken', () => ({
  sign: jest.fn(),
  verify: jest.fn(),
}));

jest.mock('../../src/services/env.service', () => ({
  env: {
    JWT_SECRET: 'secret-de-test',
    FRONT_ADMIN_URL: 'https://admin.exemple.invalid',
  },
}));

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

import { adminPasswordReset } from '../../src/controllers/auth/password-reset.controller';
import { Admin } from '../../src/models/index';
import { empreinteMotDePasse } from '../../src/services/auth/jeton-mot-de-passe.service';
import {
  cleCompte,
  essaisConnexion,
  essaisMotDePasseActuel,
  MAX_ECHECS_CONNEXION,
  MAX_ESSAIS_MOT_DE_PASSE_ACTUEL,
} from '../../src/services/auth/limite-essais.store';
import logger from '../../src/services/logger.service';

function fausseReponse() {
  return {
    send: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
  } as unknown as FastifyReply;
}

function fausseRequete<T>(body: T): FastifyRequest<{ Body: T }> {
  return { body } as unknown as FastifyRequest<{ Body: T }>;
}

// L'empreinte du mot de passe enregistré, et celle que porte un jeton émis pour lui.
const EMPREINTE_ENREGISTREE = '$2b$12$enregistree';
const MDP_DU_JETON = empreinteMotDePasse(EMPREINTE_ENREGISTREE);

const JETON_REFUSE = 'Session de réinitialisation invalide ou expirée.';

const CLE = cleCompte('admin', 'admin@test.fr');

describe('password-reset.controller', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    essaisConnexion.vider();
    essaisMotDePasseActuel.vider();
    (jwt.verify as jest.Mock).mockReset();
    (Admin.update as jest.Mock).mockResolvedValue([1]);
    /* Le mot de passe enregistré du compte : le jeton y est attaché (jeton-mot-de-passe), et un
       jeton émis pour un autre mot de passe ne vaut plus rien. */
    (Admin.findOne as jest.Mock).mockResolvedValue({ password_hash: EMPREINTE_ENREGISTREE });
  });

  // ─── Vérification d'un lien à l'ouverture de la page ──────────────────────────

  /* Un lien « choisir mon mot de passe » est-il encore bon ? La page l'interroge à l'ouverture,
     pour dire tout de suite qu'il est expiré ou déjà utilisé, avant la saisie. */
  describe('check', () => {
    const revendications = {
      sub: 'admin@test.fr',
      type: 'password_reset',
      account_type: 'admin',
      mdp: MDP_DU_JETON,
    };

    function interroger() {
      const reply = fausseReponse();
      return adminPasswordReset
        .check(fausseRequete({ reset_token: 'lien' }), reply)
        .then(() => ({ reply }));
    }

    it('confirme un lien encore valable, en rendant l’adresse du compte', async () => {
      (jwt.verify as jest.Mock).mockReturnValue(revendications);

      const { reply } = await interroger();

      expect(jwt.verify).toHaveBeenCalledWith('lien', 'secret-de-test', { algorithms: ['HS256'] });
      expect(reply.status).not.toHaveBeenCalled();
      // L'adresse du compte, que la page montre à qui tient le lien.
      expect(reply.send).toHaveBeenCalledWith({ valid: true, email: 'admin@test.fr' });
    });

    it('refuse un lien déjà utilisé : le mot de passe a changé depuis son émission', async () => {
      (jwt.verify as jest.Mock).mockReturnValue(revendications);
      (Admin.findOne as jest.Mock).mockResolvedValue({ password_hash: '$2b$12$nouvelle' });

      const { reply } = await interroger();

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: JETON_REFUSE });
    });

    it('refuse un lien expiré ou forgé, sans lire le compte', async () => {
      (jwt.verify as jest.Mock).mockImplementation(() => {
        throw new Error('jwt expired');
      });

      const { reply } = await interroger();

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: JETON_REFUSE });
      expect(Admin.findOne).not.toHaveBeenCalled();
    });

    it("refuse le lien d'un compte qui n'existe plus", async () => {
      (jwt.verify as jest.Mock).mockReturnValue(revendications);
      (Admin.findOne as jest.Mock).mockResolvedValue(null);

      const { reply } = await interroger();

      expect(reply.status).toHaveBeenCalledWith(400);
    });

    it('répond 500 quand la base ne répond pas', async () => {
      const panne = new Error('base indisponible');
      (jwt.verify as jest.Mock).mockReturnValue(revendications);
      (Admin.findOne as jest.Mock).mockRejectedValue(panne);

      const { reply } = await interroger();

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith(
        'Erreur lors de la vérification du lien de réinitialisation.',
        { accountType: 'admin', error: panne }
      );
    });
  });

  // ─── Choix du nouveau mot de passe ────────────────────────────────────────────

  describe('reset', () => {
    const revendications = {
      sub: 'admin@test.fr',
      type: 'password_reset',
      account_type: 'admin',
      mdp: MDP_DU_JETON,
    };

    function reinitialiser(nouveau = 'Nouveau1!') {
      const reply = fausseReponse();
      return adminPasswordReset
        .reset(fausseRequete({ reset_token: 'jeton', new_password: nouveau }), reply)
        .then(() => ({ reply }));
    }

    beforeEach(() => {
      (jwt.verify as jest.Mock).mockReturnValue(revendications);
      (bcrypt.hash as jest.Mock).mockResolvedValue('nouvelle-empreinte');
    });

    it('hache et enregistre le nouveau mot de passe quand le jeton est valable', async () => {
      const { reply } = await reinitialiser();

      expect(bcrypt.hash).toHaveBeenCalledWith('Nouveau1!', 12);
      // Écrit seulement sur le mot de passe pour lequel le lien a été émis : usage unique.
      expect(Admin.update).toHaveBeenCalledWith(
        { password_hash: 'nouvelle-empreinte' },
        {
          where: {
            [Op.and]: [
              memeAdresse('email', 'admin@test.fr'),
              { password_hash: EMPREINTE_ENREGISTREE },
            ],
          },
        }
      );
      expect(reply.status).not.toHaveBeenCalled();
      expect(reply.send).toHaveBeenCalledWith({ message: 'Mot de passe modifié.' });
      expect(logger.info).toHaveBeenCalledWith('Mot de passe réinitialisé.', {
        accountType: 'admin',
        email: 'admin@test.fr',
      });
    });

    /* Le compte vient de prouver qu'il tient le lien créé pour lui : ses échecs de connexion
       récents sont effacés, pour qu'il puisse se connecter aussitôt avec son nouveau mot de passe. */
    it('efface les échecs de connexion du compte', async () => {
      for (let i = 0; i < MAX_ECHECS_CONNEXION; i++) essaisConnexion.reserver(CLE);
      expect(essaisConnexion.reserver(CLE).bloque).toBe(true);

      await reinitialiser();

      expect(essaisConnexion.reserver(CLE).bloque).toBe(false);
    });

    // « Mot de passe oublié » est l'issue d'un profil bloqué par trop d'essais du mot de passe actuel.
    it('efface aussi les essais du mot de passe actuel du compte', async () => {
      for (let i = 0; i < MAX_ESSAIS_MOT_DE_PASSE_ACTUEL; i++) essaisMotDePasseActuel.reserver(CLE);
      expect(essaisMotDePasseActuel.reserver(CLE).bloque).toBe(true);

      await reinitialiser();

      expect(essaisMotDePasseActuel.reserver(CLE).bloque).toBe(false);
    });

    it('garde les échecs de connexion quand la réinitialisation échoue', async () => {
      for (let i = 0; i < MAX_ECHECS_CONNEXION; i++) essaisConnexion.reserver(CLE);
      (Admin.update as jest.Mock).mockResolvedValue([0]);

      await reinitialiser();

      expect(essaisConnexion.reserver(CLE).bloque).toBe(true);
    });

    /* 400 et non 401 : un 401 déclencherait la fermeture de session globale du front. */
    it('répond 400 quand le jeton est faux ou expiré', async () => {
      (jwt.verify as jest.Mock).mockImplementation(() => {
        throw new Error('jwt expired');
      });

      const { reply } = await reinitialiser();

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: JETON_REFUSE });
      expect(Admin.update).not.toHaveBeenCalled();
    });

    /* Un jeton de SESSION est signé avec le même secret : s'il passait ici, toute session
       ouverte permettrait de remplacer le mot de passe sans le connaître. */
    it('refuse un jeton de session, dont le type n’est pas « password_reset »', async () => {
      (jwt.verify as jest.Mock).mockReturnValue({
        sub: 'uuid-admin',
        type: 'admin',
        email: 'admin@test.fr',
      });

      const { reply } = await reinitialiser();

      expect(Admin.update).not.toHaveBeenCalled();
      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: JETON_REFUSE });
    });

    it('refuse un jeton de réinitialisation émis pour un autre type de compte', async () => {
      (jwt.verify as jest.Mock).mockReturnValue({ ...revendications, account_type: 'client' });

      const { reply } = await reinitialiser();

      expect(Admin.update).not.toHaveBeenCalled();
      expect(reply.status).toHaveBeenCalledWith(400);
    });

    /* USAGE UNIQUE : après une réinitialisation, le mot de passe enregistré a changé, et le
       jeton qui l'a permise ne correspond plus à rien. */
    it('refuse un jeton déjà utilisé : le mot de passe a changé depuis son émission', async () => {
      (Admin.findOne as jest.Mock).mockResolvedValue({ password_hash: '$2b$12$nouvelle' });

      const { reply } = await reinitialiser();

      expect(Admin.update).not.toHaveBeenCalled();
      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: JETON_REFUSE });
    });

    it("refuse un jeton sans empreinte, ou celui d'un compte disparu", async () => {
      (jwt.verify as jest.Mock).mockReturnValue({ ...revendications, mdp: undefined });
      const sansEmpreinte = await reinitialiser();

      (jwt.verify as jest.Mock).mockReturnValue(revendications);
      (Admin.findOne as jest.Mock).mockResolvedValue(null);
      const sansCompte = await reinitialiser();

      for (const { reply } of [sansEmpreinte, sansCompte]) {
        expect(reply.status).toHaveBeenCalledWith(400);
        expect(reply.send).toHaveBeenCalledWith({ error: JETON_REFUSE });
      }
      expect(Admin.update).not.toHaveBeenCalled();
    });

    it('répond 400 quand le nouveau mot de passe ne respecte pas les critères', async () => {
      const { reply } = await reinitialiser('faible');

      expect(bcrypt.hash).not.toHaveBeenCalled();
      expect(Admin.update).not.toHaveBeenCalled();
      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({
        error: 'Le mot de passe ne respecte pas tous les critères de sécurité.',
      });
    });

    // Le jeton est jugé avant le mot de passe : un jeton refusé ne dit rien du mot de passe proposé.
    it('refuse le jeton avant de juger le mot de passe', async () => {
      (jwt.verify as jest.Mock).mockImplementation(() => {
        throw new Error('jwt malformed');
      });

      const { reply } = await reinitialiser('faible');

      expect(reply.send).toHaveBeenCalledWith({ error: JETON_REFUSE });
    });

    /* Deux envois simultanés du même lien passent tous deux le contrôle du jeton, mais seul le
       premier écrit : le second ne trouve plus le mot de passe pour lequel le lien a été émis. */
    it("répond 400 quand aucune ligne n'a été écrite : second envoi du lien, ou compte disparu", async () => {
      (Admin.update as jest.Mock).mockResolvedValue([0]);

      const { reply } = await reinitialiser();

      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: JETON_REFUSE });
      expect(logger.info).not.toHaveBeenCalledWith('Mot de passe réinitialisé.', expect.anything());
    });

    it("répond 500 quand l'enregistrement du nouveau mot de passe échoue", async () => {
      const panne = new Error('bcrypt indisponible');
      (bcrypt.hash as jest.Mock).mockRejectedValue(panne);

      const { reply } = await reinitialiser();

      expect(reply.status).toHaveBeenCalledWith(500);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Erreur interne du serveur.' });
      expect(logger.error).toHaveBeenCalledWith(
        'Erreur lors de la réinitialisation du mot de passe.',
        { accountType: 'admin', error: panne }
      );
    });
  });
});
