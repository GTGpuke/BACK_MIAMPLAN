// Changement d'adresse de connexion : mot de passe actuel exigé, essais limités par compte.
// bcrypt n'est PAS doublé : les comparaisons sont les vraies.
import bcrypt from 'bcrypt';

jest.mock('../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

import {
  changeAdresse,
  envoyerRefusMotDePasseActuel,
  refusMotDePasseActuel,
} from '../../src/services/auth/changement-adresse.service';
import {
  cleCompte,
  essaisMotDePasseActuel,
  MAX_ESSAIS_MOT_DE_PASSE_ACTUEL,
  TROP_D_ESSAIS_MOT_DE_PASSE_ACTUEL,
} from '../../src/services/auth/limite-essais.store';
import logger from '../../src/services/logger.service';

function fausseReponse() {
  return {
    header: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
    send: jest.fn(),
  };
}

describe('changement-adresse.service', () => {
  let empreinte: string;

  beforeAll(async () => {
    empreinte = await bcrypt.hash('MotDePasse1!', 4);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    essaisMotDePasseActuel.vider();
  });

  describe('changeAdresse', () => {
    it("ne voit un changement que si l'adresse change vraiment", () => {
      expect(changeAdresse(undefined, 'camille@test.fr')).toBe(false);
      expect(changeAdresse('camille@test.fr', 'camille@test.fr')).toBe(false);
      // La casse et les espaces de bord ne changent pas l'adresse de connexion.
      expect(changeAdresse(' Camille@Test.FR ', 'camille@test.fr')).toBe(false);
      expect(changeAdresse('autre@test.fr', 'camille@test.fr')).toBe(true);
    });
  });

  describe('refusMotDePasseActuel', () => {
    it('exige le mot de passe actuel, et le bon', async () => {
      await expect(
        refusMotDePasseActuel('admin', 'camille@test.fr', undefined, empreinte)
      ).resolves.toEqual({
        statut: 400,
        error: "Saisis ton mot de passe actuel pour changer d'adresse de connexion.",
      });
      await expect(
        refusMotDePasseActuel('admin', 'camille@test.fr', 'PasLeBon1!', empreinte)
      ).resolves.toEqual({ statut: 400, error: 'Le mot de passe actuel est incorrect.' });
      await expect(
        refusMotDePasseActuel('admin', 'camille@test.fr', 'MotDePasse1!', empreinte)
      ).resolves.toBeNull();
    });

    // Des essais répétés depuis une session ouverte doivent se voir, sans la valeur saisie.
    it('journalise un mot de passe actuel incorrect, sans la valeur saisie', async () => {
      await refusMotDePasseActuel('admin', 'camille@test.fr', 'PasLeBon1!', empreinte);

      expect(logger.warn).toHaveBeenCalledWith('Mot de passe actuel incorrect.', {
        typeDeCompte: 'admin',
        email: 'camille@test.fr',
      });
      expect(JSON.stringify((logger.warn as jest.Mock).mock.calls)).not.toContain('PasLeBon1!');
    });

    it('journalise le blocage après trop de tentatives', async () => {
      for (let i = 0; i <= MAX_ESSAIS_MOT_DE_PASSE_ACTUEL; i++) {
        await refusMotDePasseActuel('admin', 'camille@test.fr', 'PasLeBon1!', empreinte);
      }

      expect(logger.warn).toHaveBeenCalledWith('Mot de passe actuel refusé : trop de tentatives.', {
        typeDeCompte: 'admin',
        email: 'camille@test.fr',
      });
    });

    // Un champ laissé vide n'est pas une tentative de deviner : il ne coûte aucun essai.
    it('ne compte pas un champ vide comme un essai', async () => {
      for (let i = 0; i < 2 * MAX_ESSAIS_MOT_DE_PASSE_ACTUEL; i++) {
        await refusMotDePasseActuel('admin', 'camille@test.fr', i % 2 ? '' : undefined, empreinte);
      }

      await expect(
        refusMotDePasseActuel('admin', 'camille@test.fr', 'MotDePasse1!', empreinte)
      ).resolves.toBeNull();
    });

    /* 5 refus en 15 minutes pour un compte, puis 429, même avec le bon mot de passe : sans
       limite, qui tient une session ouverte pourrait l'essayer en boucle. */
    it('limite les essais par compte, puis refuse en 429 en disant quand réessayer', async () => {
      for (let i = 0; i < MAX_ESSAIS_MOT_DE_PASSE_ACTUEL; i++) {
        await expect(
          refusMotDePasseActuel('admin', 'camille@test.fr', 'PasLeBon1!', empreinte)
        ).resolves.toMatchObject({ statut: 400 });
      }

      const refus = await refusMotDePasseActuel(
        'admin',
        'camille@test.fr',
        'MotDePasse1!',
        empreinte
      );

      expect(refus).toEqual({
        statut: 429,
        error: TROP_D_ESSAIS_MOT_DE_PASSE_ACTUEL,
        retryAfterSeconds: expect.any(Number),
      });
      expect(refus?.retryAfterSeconds).toBeGreaterThan(0);
      expect(refus?.retryAfterSeconds).toBeLessThanOrEqual(900);
      // Un autre compte n'est pas bloqué.
      await expect(
        refusMotDePasseActuel('admin', 'autre@test.fr', 'MotDePasse1!', empreinte)
      ).resolves.toBeNull();
    });

    it('compte la même adresse quelle que soit sa casse ou ses espaces de bord', async () => {
      for (let i = 0; i < MAX_ESSAIS_MOT_DE_PASSE_ACTUEL; i++) {
        await refusMotDePasseActuel(
          'admin',
          i % 2 ? ' Camille@Test.FR ' : 'camille@test.fr',
          'PasLeBon1!',
          empreinte
        );
      }

      await expect(
        refusMotDePasseActuel('admin', 'CAMILLE@test.fr', 'MotDePasse1!', empreinte)
      ).resolves.toMatchObject({ statut: 429 });
    });

    it('efface les essais du compte au bon mot de passe', async () => {
      for (let i = 0; i < MAX_ESSAIS_MOT_DE_PASSE_ACTUEL - 1; i++) {
        await refusMotDePasseActuel('admin', 'camille@test.fr', 'PasLeBon1!', empreinte);
      }
      await expect(
        refusMotDePasseActuel('admin', 'camille@test.fr', 'MotDePasse1!', empreinte)
      ).resolves.toBeNull();

      // Les compteurs repartent de zéro : quatre nouveaux refus ne bloquent pas.
      for (let i = 0; i < MAX_ESSAIS_MOT_DE_PASSE_ACTUEL - 1; i++) {
        await refusMotDePasseActuel('admin', 'camille@test.fr', 'PasLeBon1!', empreinte);
      }
      await expect(
        refusMotDePasseActuel('admin', 'camille@test.fr', 'MotDePasse1!', empreinte)
      ).resolves.toBeNull();
    });

    // L'essai est réservé avant la comparaison : une rafale simultanée ne passe pas.
    it('ne compare que 5 mots de passe quand 10 essais arrivent en même temps', async () => {
      const compare = jest.spyOn(bcrypt, 'compare');
      try {
        const refus = await Promise.all(
          Array.from({ length: 2 * MAX_ESSAIS_MOT_DE_PASSE_ACTUEL }, () =>
            refusMotDePasseActuel('admin', 'camille@test.fr', 'PasLeBon1!', empreinte)
          )
        );

        expect(compare).toHaveBeenCalledTimes(MAX_ESSAIS_MOT_DE_PASSE_ACTUEL);
        expect(refus.filter((r) => r?.statut === 400)).toHaveLength(MAX_ESSAIS_MOT_DE_PASSE_ACTUEL);
        expect(refus.filter((r) => r?.statut === 429)).toHaveLength(MAX_ESSAIS_MOT_DE_PASSE_ACTUEL);
      } finally {
        compare.mockRestore();
      }
    });

    it('range ses essais sous la clé du compte, dans la limite du mot de passe actuel', async () => {
      await refusMotDePasseActuel('admin', 'camille@test.fr', 'PasLeBon1!', empreinte);

      // Un essai déjà compté : il n'en reste que quatre avant le blocage.
      const cle = cleCompte('admin', 'camille@test.fr');
      for (let i = 0; i < MAX_ESSAIS_MOT_DE_PASSE_ACTUEL - 1; i++) {
        expect(essaisMotDePasseActuel.reserver(cle).bloque).toBe(false);
      }
      expect(essaisMotDePasseActuel.reserver(cle).bloque).toBe(true);
    });
  });

  describe('envoyerRefusMotDePasseActuel', () => {
    it('envoie un 429 avec son en-tête Retry-After', () => {
      const reply = fausseReponse();

      envoyerRefusMotDePasseActuel(reply as never, {
        statut: 429,
        error: TROP_D_ESSAIS_MOT_DE_PASSE_ACTUEL,
        retryAfterSeconds: 600,
      });

      expect(reply.header).toHaveBeenCalledWith('Retry-After', '600');
      expect(reply.status).toHaveBeenCalledWith(429);
      expect(reply.send).toHaveBeenCalledWith({ error: TROP_D_ESSAIS_MOT_DE_PASSE_ACTUEL });
    });

    it("n'ajoute pas d'en-tête Retry-After à un refus 400", () => {
      const reply = fausseReponse();

      envoyerRefusMotDePasseActuel(reply as never, {
        statut: 400,
        error: 'Le mot de passe actuel est incorrect.',
      });

      expect(reply.header).not.toHaveBeenCalled();
      expect(reply.status).toHaveBeenCalledWith(400);
      expect(reply.send).toHaveBeenCalledWith({ error: 'Le mot de passe actuel est incorrect.' });
    });
  });
});
