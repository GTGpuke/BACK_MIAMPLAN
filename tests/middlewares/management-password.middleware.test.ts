import bcrypt from 'bcrypt';
import type { FastifyReply, FastifyRequest } from 'fastify';

jest.mock('bcrypt', () => ({
  compare: jest.fn(),
}));

jest.mock('../../src/services/env.service', () => ({
  env: {
    ADMIN_MGMT_PASSWORD_HASH: '',
  },
}));

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

import { verifyManagementPassword } from '../../src/middlewares/management-password.middleware';
import {
  essaisConnexion,
  essaisGestion,
  MAX_ESSAIS_GESTION,
  TROP_D_ESSAIS_GESTION,
} from '../../src/services/auth/limite-essais.store';
import { env } from '../../src/services/env.service';
import logger from '../../src/services/logger.service';

const EMPREINTE = '$2b$12$empreintefeintepourletest1234567890abcdefghi';

function fausseReponse() {
  return {
    send: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
    header: jest.fn().mockReturnThis(),
  } as unknown as FastifyReply;
}

function fausseRequete(entete?: unknown, adminId = 'uuid-admin'): FastifyRequest {
  return {
    headers: entete === undefined ? {} : { 'x-management-password': entete },
    user: { id: adminId },
  } as unknown as FastifyRequest;
}

// La doublure d'env expose un objet modifiable : l'empreinte configurée se règle test par test.
function configurerEmpreinte(valeur: string): void {
  (env as { ADMIN_MGMT_PASSWORD_HASH: string }).ADMIN_MGMT_PASSWORD_HASH = valeur;
}

describe('management-password.middleware : verifyManagementPassword', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    configurerEmpreinte(EMPREINTE);
    // La limite garde ses compteurs en mémoire : chaque test repart de zéro.
    essaisGestion.vider();
    essaisConnexion.vider();
  });

  /* FERMÉ PAR DÉFAUT : sans secret configuré, toute mutation des comptes administrateurs est
     refusée. Un secret absent ne doit jamais valoir « pas de contrôle ». */
  it("répond 503 quand le secret de gestion n'est pas configuré, sans rien comparer", async () => {
    configurerEmpreinte('');
    const reply = fausseReponse();

    await verifyManagementPassword(fausseRequete('peu-importe'), reply);

    expect(reply.status).toHaveBeenCalledWith(503);
    expect(reply.send).toHaveBeenCalledWith({
      error: "La gestion des administrateurs n'est pas configurée.",
    });
    expect(bcrypt.compare).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      'ADMIN_MGMT_PASSWORD_HASH non configuré : gestion des administrateurs verrouillée.'
    );
  });

  it.each([
    ['absent', undefined],
    ['vide', ''],
    // Un en-tête répété arrive en tableau : ce n'est pas un mot de passe.
    ['répété', ['un', 'deux']],
  ])(
    "répond 403 quand l'en-tête x-management-password est %s, sans compter d'essai",
    async (_cas, entete) => {
      for (let i = 0; i < 2 * MAX_ESSAIS_GESTION; i++) {
        const reply = fausseReponse();

        await verifyManagementPassword(fausseRequete(entete), reply);

        expect(reply.status).toHaveBeenCalledWith(403);
        expect(reply.send).toHaveBeenCalledWith({ error: 'Mot de passe de gestion requis.' });
      }
      expect(bcrypt.compare).not.toHaveBeenCalled();
      // Aucun essai n'a été compté : le bon mot de passe passe encore.
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      const reply = fausseReponse();
      await verifyManagementPassword(fausseRequete('bon-secret'), reply);
      expect(reply.status).not.toHaveBeenCalled();
    }
  );

  it('répond 403 quand le mot de passe de gestion est faux, et le journalise sans le secret', async () => {
    (bcrypt.compare as jest.Mock).mockResolvedValue(false);
    const reply = fausseReponse();

    await verifyManagementPassword(fausseRequete('mauvais-secret'), reply);

    expect(bcrypt.compare).toHaveBeenCalledWith('mauvais-secret', EMPREINTE);
    expect(reply.status).toHaveBeenCalledWith(403);
    expect(reply.send).toHaveBeenCalledWith({ error: 'Mot de passe de gestion invalide.' });
    expect(logger.warn).toHaveBeenCalledWith('Mot de passe de gestion invalide.', {
      userId: 'uuid-admin',
    });
    expect(JSON.stringify((logger.warn as jest.Mock).mock.calls)).not.toContain('mauvais-secret');
  });

  it('laisse passer, sans rien répondre, quand le mot de passe de gestion est le bon', async () => {
    (bcrypt.compare as jest.Mock).mockResolvedValue(true);
    const reply = fausseReponse();

    await expect(
      verifyManagementPassword(fausseRequete('bon-secret'), reply)
    ).resolves.toBeUndefined();

    expect(bcrypt.compare).toHaveBeenCalledWith('bon-secret', EMPREINTE);
    expect(reply.status).not.toHaveBeenCalled();
    expect(reply.send).not.toHaveBeenCalled();
  });

  /* Sans limite, le secret pourrait être essayé sans fin, alors qu'il protège la création, la
     modification et la suppression des comptes administrateurs. */
  describe('limite des essais (5 en 15 minutes par administrateur)', () => {
    it('refuse le 6e essai en 429, avec Retry-After, sans même comparer', async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);
      for (let i = 0; i < MAX_ESSAIS_GESTION; i++) {
        await verifyManagementPassword(fausseRequete('mauvais'), fausseReponse());
      }
      (bcrypt.compare as jest.Mock).mockClear();
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      const reply = fausseReponse();

      await verifyManagementPassword(fausseRequete('bon-secret'), reply);

      expect(reply.status).toHaveBeenCalledWith(429);
      expect(reply.header).toHaveBeenCalledWith('Retry-After', expect.stringMatching(/^\d+$/));
      expect(reply.send).toHaveBeenCalledWith({ error: TROP_D_ESSAIS_GESTION });
      // Même le bon secret ne passe plus : le refus précède la comparaison.
      expect(bcrypt.compare).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        'Mot de passe de gestion refusé : trop de tentatives.',
        { userId: 'uuid-admin' }
      );
    });

    it('annonce un délai qui tient dans la fenêtre de 15 minutes', async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);
      for (let i = 0; i < MAX_ESSAIS_GESTION; i++) {
        await verifyManagementPassword(fausseRequete('mauvais'), fausseReponse());
      }
      const reply = fausseReponse();

      await verifyManagementPassword(fausseRequete('mauvais'), reply);

      const secondes = Number((reply.header as jest.Mock).mock.calls[0][1]);
      expect(secondes).toBeGreaterThan(0);
      expect(secondes).toBeLessThanOrEqual(900);
    });

    // La clé est l'identifiant du jeton : chaque administrateur a ses propres essais.
    it("n'est pas touchée par les essais d'un autre administrateur", async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);
      for (let i = 0; i < MAX_ESSAIS_GESTION; i++) {
        await verifyManagementPassword(fausseRequete('mauvais', 'autre-admin'), fausseReponse());
      }
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      const reply = fausseReponse();

      await verifyManagementPassword(fausseRequete('bon-secret'), reply);

      expect(reply.status).not.toHaveBeenCalled();
    });

    it('efface les essais au succès', async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);
      for (let i = 0; i < MAX_ESSAIS_GESTION - 1; i++) {
        await verifyManagementPassword(fausseRequete('mauvais'), fausseReponse());
      }
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      await verifyManagementPassword(fausseRequete('bon-secret'), fausseReponse());

      // Quatre nouveaux échecs ne bloquent pas : le compteur est reparti de zéro.
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);
      for (let i = 0; i < MAX_ESSAIS_GESTION - 1; i++) {
        const reply = fausseReponse();
        await verifyManagementPassword(fausseRequete('mauvais'), reply);
        expect(reply.status).toHaveBeenCalledWith(403);
      }
    });

    // Les essais sont réservés avant bcrypt : une rafale simultanée ne passe pas.
    it('ne compare que 5 essais quand 10 arrivent en même temps', async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);
      const reponses = Array.from({ length: 2 * MAX_ESSAIS_GESTION }, () => fausseReponse());

      await Promise.all(
        reponses.map((reply) => verifyManagementPassword(fausseRequete('x'), reply))
      );

      expect(bcrypt.compare).toHaveBeenCalledTimes(MAX_ESSAIS_GESTION);
      const statuts = reponses.map((reply) => (reply.status as jest.Mock).mock.calls[0][0]);
      expect(statuts.filter((statut) => statut === 403)).toHaveLength(MAX_ESSAIS_GESTION);
      expect(statuts.filter((statut) => statut === 429)).toHaveLength(MAX_ESSAIS_GESTION);
    });

    // Une limite à elle : des connexions échouées n'entament pas les essais du secret de gestion.
    it('ne partage pas son compteur avec la limite de connexion', async () => {
      for (let i = 0; i < 10; i++) essaisConnexion.reserver('uuid-admin');
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      const reply = fausseReponse();

      await verifyManagementPassword(fausseRequete('bon-secret'), reply);

      expect(reply.status).not.toHaveBeenCalled();
    });
  });
});
