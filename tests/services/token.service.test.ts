import jwt from 'jsonwebtoken';
import { BCRYPT_ROUNDS, signSessionToken } from '../../src/services/auth/token.service';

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

describe('token.service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('BCRYPT_ROUNDS', () => {
    it('expose un coût bcrypt de 12', () => {
      expect(BCRYPT_ROUNDS).toBe(12);
    });
  });

  describe('signSessionToken', () => {
    it('signe un jeton de durée courte par défaut (remember absent)', () => {
      const jeton = signSessionToken({ sub: '1' });

      expect(jwt.sign).toHaveBeenCalledWith({ sub: '1' }, 'secret-de-test', {
        algorithm: 'HS256',
        expiresIn: '8h',
      });
      expect(jeton).toBe('jeton-signe');
    });

    it('signe un jeton de durée longue quand « Se souvenir de moi » est coché', () => {
      signSessionToken({ sub: '1' }, true);

      expect(jwt.sign).toHaveBeenCalledWith({ sub: '1' }, 'secret-de-test', {
        algorithm: 'HS256',
        expiresIn: '30d',
      });
    });

    it('signe un jeton de durée courte quand la case est décochée', () => {
      signSessionToken({ sub: '1' }, false);

      expect(jwt.sign).toHaveBeenCalledWith({ sub: '1' }, 'secret-de-test', {
        algorithm: 'HS256',
        expiresIn: '8h',
      });
    });

    it('transmet les revendications telles quelles, type de compte compris', () => {
      const revendications = {
        sub: 'uuid-1',
        type: 'admin',
        email: 'camille.rousseau@test.fr',
        name: 'Camille Rousseau',
      };

      signSessionToken(revendications, true);

      expect(jwt.sign).toHaveBeenCalledWith(
        revendications,
        'secret-de-test',
        expect.objectContaining({ algorithm: 'HS256' })
      );
    });
  });
});
