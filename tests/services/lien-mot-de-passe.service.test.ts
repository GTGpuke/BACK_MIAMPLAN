// Liens « choisir mon mot de passe » : espace du compte, page, jeton, et empreinte d'un compte neuf.
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';

jest.mock('../../src/services/env.service', () => ({
  env: {
    JWT_SECRET: 'secret-de-test',
    FRONT_ADMIN_URL: 'https://admin.exemple.invalid',
  },
}));

import { empreinteMotDePasse } from '../../src/services/auth/jeton-mot-de-passe.service';
import {
  empreinteSansMotDePasse,
  lienMotDePasse,
  urlEspace,
} from '../../src/services/auth/lien-mot-de-passe.service';
import { BCRYPT_ROUNDS } from '../../src/services/auth/token.service';

const EMPREINTE = '$2b$12$enregistre';

describe('lien-mot-de-passe.service', () => {
  describe('urlEspace', () => {
    it('mène un administrateur à l’espace d’administration', () => {
      expect(urlEspace('admin')).toBe('https://admin.exemple.invalid');
    });
  });

  describe('lienMotDePasse', () => {
    it('mène à la page « Nouveau mot de passe » par défaut', () => {
      expect(lienMotDePasse('admin', 'camille@test.fr', EMPREINTE)).toMatch(
        /^https:\/\/admin\.exemple\.invalid\/reset-password\?token=/
      );
    });

    it('mène un premier mot de passe à la page « Bienvenue »', () => {
      expect(lienMotDePasse('admin', 'camille@test.fr', EMPREINTE, true)).toMatch(
        /^https:\/\/admin\.exemple\.invalid\/welcome\?token=/
      );
    });

    it('porte un jeton de 72 heures, attaché au mot de passe enregistré', () => {
      const lien = lienMotDePasse('admin', 'camille@test.fr', EMPREINTE);

      const jeton = decodeURIComponent(lien.split('token=')[1]);
      const revendications = jwt.verify(jeton, 'secret-de-test') as jwt.JwtPayload;
      expect(revendications).toMatchObject({
        sub: 'camille@test.fr',
        type: 'password_reset',
        account_type: 'admin',
        mdp: empreinteMotDePasse(EMPREINTE),
      });
      expect((revendications.exp as number) - (revendications.iat as number)).toBe(72 * 3600);
    });

    // Un jeton contient des points et parfois des caractères réservés : il est encodé dans l'URL.
    it('encode le jeton pour qu’il tienne dans une adresse', () => {
      const lien = lienMotDePasse('admin', 'camille@test.fr', EMPREINTE);

      expect(new URL(lien).searchParams.get('token')).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
    });
  });

  /* L'empreinte d'un compte créé sans mot de passe : celle d'une chaîne aléatoire jetée aussitôt.
     bcrypt n'est pas doublé ici : c'est une vraie empreinte, au vrai coût. */
  describe('empreinteSansMotDePasse', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('hache 32 octets aléatoires au coût commun, et jamais deux fois les mêmes', async () => {
      const hacher = jest.spyOn(bcrypt, 'hash');

      const premiere = await empreinteSansMotDePasse();
      const seconde = await empreinteSansMotDePasse();

      const [[secretUn, coutUn], [secretDeux]] = hacher.mock.calls;
      expect(secretUn).toMatch(/^[0-9a-f]{64}$/);
      expect(secretDeux).toMatch(/^[0-9a-f]{64}$/);
      expect(secretUn).not.toBe(secretDeux);
      expect(coutUn).toBe(BCRYPT_ROUNDS);
      expect(bcrypt.getRounds(premiere)).toBe(BCRYPT_ROUNDS);
      expect(premiere).not.toBe(seconde);
    });
  });
});
