import {
  MOT_DE_PASSE_FAIBLE,
  motDePasseRobuste,
} from '../../src/services/auth/politique-mot-de-passe.service';

/* La règle de robustesse, la même partout où un mot de passe est CHOISI : changement depuis le
   profil, réinitialisation, premier mot de passe d'un compte. Elle doit dire la même chose que la
   jauge du front : un critère qui manque ici laisserait passer ce que l'écran refuse. */

describe('motDePasseRobuste', () => {
  it('accepte un mot de passe qui réunit les cinq critères', () => {
    expect(motDePasseRobuste('MotDePasse1!')).toBe(true);
  });

  // La longueur minimale est incluse : huit caractères suffisent quand tout le reste y est.
  it('accepte huit caractères exactement', () => {
    expect(motDePasseRobuste('Abcdef1!')).toBe(true);
  });

  it.each([
    ['trop court (sept caractères)', 'Abcde1!'],
    ['sans majuscule', 'motdepasse1!'],
    ['sans minuscule', 'MOTDEPASSE1!'],
    ['sans chiffre', 'MotDePasse!!'],
    ['sans caractère spécial', 'MotDePasse12'],
    ['vide', ''],
  ])('refuse un mot de passe %s', (_cas, motDePasse) => {
    expect(motDePasseRobuste(motDePasse)).toBe(false);
  });

  // Tout ce qui n'est ni une lettre non accentuée ni un chiffre compte comme caractère spécial.
  it.each([
    ['une espace', 'MotDe Passe1'],
    ['un tiret bas', 'MotDePasse_1'],
    ['une lettre accentuée', 'MotDePassé12'],
  ])('compte %s comme un caractère spécial', (_cas, motDePasse) => {
    expect(motDePasseRobuste(motDePasse)).toBe(true);
  });

  // Les majuscules et minuscules attendues sont les lettres non accentuées.
  it('ne compte pas une lettre accentuée comme majuscule ou minuscule', () => {
    expect(motDePasseRobuste('ÉÉÉÉÉÉ1!a')).toBe(false);
    expect(motDePasseRobuste('éééééé1!A')).toBe(false);
  });
});

describe('MOT_DE_PASSE_FAIBLE', () => {
  it('est le refus affiché tel quel par les écrans', () => {
    expect(MOT_DE_PASSE_FAIBLE).toBe(
      'Le mot de passe ne respecte pas tous les critères de sécurité.'
    );
  });
});
