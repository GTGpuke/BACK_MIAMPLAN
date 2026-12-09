// Le jeton qui autorise à CHOISIR un mot de passe. jsonwebtoken n'est PAS doublé : les jetons
// sont vraiment signés et vraiment vérifiés, expiration comprise.
import jwt from 'jsonwebtoken';

jest.mock('../../src/services/env.service', () => ({
  env: { JWT_SECRET: 'secret-de-test' },
}));

import {
  DUREE_LIEN_HEURES,
  empreinteMotDePasse,
  lireJetonMotDePasse,
  signerJetonMotDePasse,
} from '../../src/services/auth/jeton-mot-de-passe.service';

const EMPREINTE_BCRYPT = '$2b$12$abcdefghijklmnopqrstuuJ9Qm3n0Zx1Yw2Vv3Tt4Ss5Rr6Qq7Pp8';
const AUTRE_EMPREINTE_BCRYPT = '$2b$12$zyxwvutsrqponmlkjihgfeJ9Qm3n0Zx1Yw2Vv3Tt4Ss5Rr6Qq7Pp8';

// Signe un jeton quelconque avec le secret de test, pour forger les cas de refus.
function forger(
  revendications: Record<string, unknown>,
  options: jwt.SignOptions = { algorithm: 'HS256', expiresIn: '15m' },
  secret = 'secret-de-test'
): string {
  return jwt.sign(revendications, secret, options);
}

describe('durée de vie', () => {
  it('laisse 72 heures à un lien, le temps de le transmettre à son titulaire', () => {
    expect(DUREE_LIEN_HEURES).toBe(72);
  });
});

describe('empreinteMotDePasse', () => {
  it('rend une empreinte courte de 32 caractères hexadécimaux', () => {
    expect(empreinteMotDePasse(EMPREINTE_BCRYPT)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('rend toujours la même empreinte pour le même mot de passe enregistré', () => {
    expect(empreinteMotDePasse(EMPREINTE_BCRYPT)).toBe(empreinteMotDePasse(EMPREINTE_BCRYPT));
  });

  it('change dès que le mot de passe enregistré change', () => {
    expect(empreinteMotDePasse(EMPREINTE_BCRYPT)).not.toBe(
      empreinteMotDePasse(AUTRE_EMPREINTE_BCRYPT)
    );
  });
});

describe('signerJetonMotDePasse', () => {
  it('signe en HS256 un jeton de type « password_reset », attaché au mot de passe enregistré', () => {
    const jeton = signerJetonMotDePasse('camille@test.fr', 'admin', EMPREINTE_BCRYPT, '15m');

    const { header, payload } = jwt.decode(jeton, { complete: true }) as jwt.Jwt;
    expect(header.alg).toBe('HS256');
    expect(payload).toMatchObject({
      sub: 'camille@test.fr',
      type: 'password_reset',
      account_type: 'admin',
      mdp: empreinteMotDePasse(EMPREINTE_BCRYPT),
    });
  });

  it('donne au jeton la durée demandée', () => {
    const court = jwt.decode(
      signerJetonMotDePasse('camille@test.fr', 'admin', EMPREINTE_BCRYPT, '15m')
    ) as jwt.JwtPayload;
    const long = jwt.decode(
      signerJetonMotDePasse('camille@test.fr', 'admin', EMPREINTE_BCRYPT, `${DUREE_LIEN_HEURES}h`)
    ) as jwt.JwtPayload;

    expect((court.exp as number) - (court.iat as number)).toBe(15 * 60);
    expect((long.exp as number) - (long.iat as number)).toBe(72 * 3600);
  });

  // L'empreinte bcrypt ne sort jamais du serveur : seul son condensé court est dans le jeton.
  it('n’embarque jamais l’empreinte bcrypt', () => {
    const jeton = signerJetonMotDePasse('camille@test.fr', 'admin', EMPREINTE_BCRYPT, '15m');

    expect(JSON.stringify(jwt.decode(jeton))).not.toContain('$2b$');
  });
});

describe('lireJetonMotDePasse', () => {
  it('rend l’adresse et l’empreinte d’un jeton qu’il a signé', () => {
    const jeton = signerJetonMotDePasse('camille@test.fr', 'admin', EMPREINTE_BCRYPT, '15m');

    expect(lireJetonMotDePasse(jeton, 'admin')).toEqual({
      email: 'camille@test.fr',
      mdp: empreinteMotDePasse(EMPREINTE_BCRYPT),
    });
  });

  it('refuse une chaîne qui n’est pas un jeton', () => {
    expect(lireJetonMotDePasse('pas-un-jeton', 'admin')).toBeNull();
    expect(lireJetonMotDePasse('', 'admin')).toBeNull();
  });

  it('refuse un jeton signé avec un autre secret', () => {
    const jeton = forger(
      { sub: 'camille@test.fr', type: 'password_reset', account_type: 'admin', mdp: 'abc' },
      { algorithm: 'HS256', expiresIn: '15m' },
      'secret-de-quelqu-un-d-autre'
    );

    expect(lireJetonMotDePasse(jeton, 'admin')).toBeNull();
  });

  it('refuse un jeton expiré', () => {
    const passe = Math.floor(Date.now() / 1000) - 3600;
    const jeton = forger(
      {
        sub: 'camille@test.fr',
        type: 'password_reset',
        account_type: 'admin',
        mdp: 'abc',
        iat: passe - 900,
        exp: passe,
      },
      { algorithm: 'HS256' }
    );

    expect(lireJetonMotDePasse(jeton, 'admin')).toBeNull();
  });

  // Seul HS256 est accepté : un jeton signé autrement, même avec le bon secret, ne vaut rien.
  it('refuse un jeton signé avec un autre algorithme', () => {
    const jeton = forger(
      { sub: 'camille@test.fr', type: 'password_reset', account_type: 'admin', mdp: 'abc' },
      { algorithm: 'HS512', expiresIn: '15m' }
    );

    expect(lireJetonMotDePasse(jeton, 'admin')).toBeNull();
  });

  /* Un jeton de SESSION est signé avec le même secret : s'il passait ici, toute session ouverte
     permettrait de remplacer le mot de passe sans le connaître. */
  it('refuse un jeton de session, d’un autre type', () => {
    const jeton = forger({ sub: 'uuid-admin', type: 'admin', email: 'camille@test.fr' });

    expect(lireJetonMotDePasse(jeton, 'admin')).toBeNull();
  });

  it('refuse un jeton émis pour un autre type de compte', () => {
    const jeton = forger({
      sub: 'camille@test.fr',
      type: 'password_reset',
      account_type: 'client',
      mdp: 'abc',
    });

    expect(lireJetonMotDePasse(jeton, 'admin')).toBeNull();
  });

  it.each([
    ['sans adresse', { type: 'password_reset', account_type: 'admin', mdp: 'abc' }],
    ['à l’adresse vide', { sub: '', type: 'password_reset', account_type: 'admin', mdp: 'abc' }],
    ['sans empreinte', { sub: 'camille@test.fr', type: 'password_reset', account_type: 'admin' }],
    [
      'à l’empreinte mal typée',
      { sub: 'camille@test.fr', type: 'password_reset', account_type: 'admin', mdp: 42 },
    ],
  ])('refuse un jeton %s', (_cas, revendications) => {
    expect(lireJetonMotDePasse(forger(revendications), 'admin')).toBeNull();
  });

  /* USAGE UNIQUE, SANS STOCKAGE : le jeton ne dit pas lui-même s'il a servi. C'est l'appelant
     qui compare l'empreinte qu'il porte à celle du mot de passe enregistré : dès que le mot de
     passe change, elles ne correspondent plus. */
  it('porte une empreinte qui ne correspond plus une fois le mot de passe changé', () => {
    const jeton = signerJetonMotDePasse('camille@test.fr', 'admin', EMPREINTE_BCRYPT, '15m');

    const lu = lireJetonMotDePasse(jeton, 'admin');

    expect(lu?.mdp).toBe(empreinteMotDePasse(EMPREINTE_BCRYPT));
    expect(lu?.mdp).not.toBe(empreinteMotDePasse(AUTRE_EMPREINTE_BCRYPT));
  });
});
