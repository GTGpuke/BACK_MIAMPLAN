import type { FastifyReply, FastifyRequest } from 'fastify';
import jwt from 'jsonwebtoken';

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
}));

jest.mock('../../src/services/env.service', () => ({
  env: {
    JWT_SECRET: 'secret-de-test',
  },
}));

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

import { verifyToken } from '../../src/middlewares/auth.middleware';
import {
  auteurCourant,
  nouveauContexteRequete,
  poursuivreDansContexte,
} from '../../src/services/historique/contexte-auteur.service';
import logger from '../../src/services/logger.service';

function fausseReponse() {
  return {
    send: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
  } as unknown as FastifyReply;
}

function fausseRequete(autorisation: string | undefined): FastifyRequest {
  return {
    headers: { authorization: autorisation },
    user: undefined,
  } as unknown as FastifyRequest;
}

const REVENDICATIONS = {
  sub: 'uuid-1234',
  email: 'camille.rousseau@test.fr',
  name: 'Camille Rousseau',
  type: 'admin',
};

describe('auth.middleware : verifyToken', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('en-tête Authorization', () => {
    it("répond 401 quand l'en-tête est absent, sans rien vérifier", async () => {
      const request = fausseRequete(undefined);
      const reply = fausseReponse();

      await verifyToken(request, reply);

      expect(jwt.verify).not.toHaveBeenCalled();
      expect(reply.status).toHaveBeenCalledWith(401);
      expect(reply.send).toHaveBeenCalledWith({
        error: 'En-tête Authorization manquant ou invalide.',
      });
      expect(request.user).toBeUndefined();
    });

    it.each(['Basic dXNlcjpwYXNz', 'bearer jeton', 'Bearer', 'jeton-nu', ''])(
      "répond 401 quand l'en-tête vaut « %s », qui n'est pas de la forme « Bearer jeton »",
      async (entete) => {
        const reply = fausseReponse();

        await verifyToken(fausseRequete(entete), reply);

        expect(jwt.verify).not.toHaveBeenCalled();
        expect(reply.status).toHaveBeenCalledWith(401);
        expect(reply.send).toHaveBeenCalledWith({
          error: 'En-tête Authorization manquant ou invalide.',
        });
      }
    );
  });

  describe('vérification du jeton', () => {
    /* HS256 et rien d'autre : sans cette liste, un jeton signé « none », ou signé en clé
       publique avec le secret pour clé, serait accepté. */
    it('vérifie le jeton avec le secret applicatif, en HS256 seulement', async () => {
      (jwt.verify as jest.Mock).mockReturnValue(REVENDICATIONS);

      await verifyToken(fausseRequete('Bearer le-jeton'), fausseReponse());

      expect(jwt.verify).toHaveBeenCalledWith('le-jeton', 'secret-de-test', {
        algorithms: ['HS256'],
      });
    });

    it('répond 401 quand le jeton est faux ou expiré, et le journalise sans le jeton', async () => {
      (jwt.verify as jest.Mock).mockImplementation(() => {
        throw new Error('jwt expired');
      });
      const request = fausseRequete('Bearer jeton-expire');
      const reply = fausseReponse();

      await verifyToken(request, reply);

      expect(reply.status).toHaveBeenCalledWith(401);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Jeton invalide ou expiré.' });
      expect(request.user).toBeUndefined();
      // Le motif est écrit, jamais le jeton lui-même.
      expect(logger.warn).toHaveBeenCalledWith('Échec de la vérification du jeton.', {
        error: 'jwt expired',
      });
      expect(JSON.stringify((logger.warn as jest.Mock).mock.calls)).not.toContain('jeton-expire');
    });
  });

  describe('type de compte', () => {
    it("accepte un jeton d'administrateur et renseigne request.user", async () => {
      (jwt.verify as jest.Mock).mockReturnValue(REVENDICATIONS);
      const request = fausseRequete('Bearer jeton-admin');
      const reply = fausseReponse();

      await verifyToken(request, reply);

      expect(request.user).toEqual({
        id: 'uuid-1234',
        email: 'camille.rousseau@test.fr',
        name: 'Camille Rousseau',
        type: 'admin',
      });
      expect(reply.status).not.toHaveBeenCalled();
      expect(reply.send).not.toHaveBeenCalled();
    });

    /* Un jeton SANS type n'ouvre rien : aucun repli sur « admin ». Un repli ferait d'un jeton
       forgé sans cette revendication, ou d'un jeton d'un autre usage, un jeton d'administrateur. */
    it('refuse en 403 un jeton sans type : aucun repli sur « admin »', async () => {
      const { type: _type, ...sansType } = REVENDICATIONS;
      (jwt.verify as jest.Mock).mockReturnValue(sansType);
      const request = fausseRequete('Bearer jeton-sans-type');
      const reply = fausseReponse();

      await verifyToken(request, reply);

      expect(reply.status).toHaveBeenCalledWith(403);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Accès refusé.' });
      expect(request.user).toBeUndefined();
    });

    /* Les jetons à usage spécial sont rejetés par construction : leur type n'appartient à
       aucune liste autorisée. C'est ce qui empêche un jeton de réinitialisation de mot de passe
       de servir de jeton de session. */
    it.each(['password_reset', 'client', 'ADMIN', '', null, 42])(
      'refuse en 403 un jeton de type « %s »',
      async (type) => {
        (jwt.verify as jest.Mock).mockReturnValue({ ...REVENDICATIONS, type });
        const request = fausseRequete('Bearer jeton-d-un-autre-type');
        const reply = fausseReponse();

        await verifyToken(request, reply);

        expect(reply.status).toHaveBeenCalledWith(403);
        expect(reply.send).toHaveBeenCalledWith({ error: 'Accès refusé.' });
        expect(request.user).toBeUndefined();
      }
    );

    /* La branche « payload.sub ?? '' » du middleware reste sans test : seule la connexion émet
       un jeton d'administrateur, et toujours avec « sub ». Un jeton fabriqué sans elle ne
       décrirait aucune situation réelle. */
  });

  /* L'auteur des écritures de la requête, pour l'historique : c'est ICI qu'il est renseigné, et
     nulle part ailleurs. Sans cela, une modification faite par un administrateur identifié serait
     rangée sous « systeme ». */
  describe('auteur de l’historique', () => {
    it('attribue la requête à l’administrateur du jeton', async () => {
      (jwt.verify as jest.Mock).mockReturnValue(REVENDICATIONS);
      let auteur: unknown;

      await new Promise<void>((fin) => {
        poursuivreDansContexte(nouveauContexteRequete(undefined), () => {
          void verifyToken(fausseRequete('Bearer jeton-admin'), fausseReponse()).then(() => {
            auteur = auteurCourant();
            fin();
          });
        });
      });

      // Le type et l'identifiant, rien d'autre : ni nom, ni adresse.
      expect(auteur).toEqual({ type: 'admin', id: 'uuid-1234' });
    });

    it('laisse la requête au système quand le jeton est refusé', async () => {
      (jwt.verify as jest.Mock).mockReturnValue({ ...REVENDICATIONS, type: 'password_reset' });
      let auteur: unknown;

      await new Promise<void>((fin) => {
        poursuivreDansContexte(nouveauContexteRequete(undefined), () => {
          void verifyToken(fausseRequete('Bearer jeton-special'), fausseReponse()).then(() => {
            auteur = auteurCourant();
            fin();
          });
        });
      });

      expect(auteur).toEqual({ type: 'systeme', id: null });
    });

    // Hors requête (aucun contexte ouvert), le middleware ne lève pas : il n'a rien à renseigner.
    it('ne lève pas quand aucun contexte n’est ouvert', async () => {
      (jwt.verify as jest.Mock).mockReturnValue(REVENDICATIONS);
      const reply = fausseReponse();

      await expect(
        verifyToken(fausseRequete('Bearer jeton-admin'), reply)
      ).resolves.toBeUndefined();

      expect(reply.status).not.toHaveBeenCalled();
    });
  });
});
