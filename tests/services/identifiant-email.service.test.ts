import {
  memeAdresse,
  normaliserIdentifiant,
} from '../../src/services/auth/identifiant-email.service';

/* Comparaison d'un identifiant de connexion avec l'adresse enregistrée.
 *
 * Une adresse comparée telle quelle laisse des comptes dehors sans rien expliquer : une espace
 * invisible suffit à ne rien trouver. Les cas ci-dessous fixent ce qui doit être PARDONNÉ, ce qui
 * doit rester une FAUTE, et le fait que les deux côtés de la comparaison sont ramenés en
 * minuscules, pas seulement la saisie.
 */

describe('normaliserIdentifiant', () => {
  it('retire les espaces de bord, y compris l’espace insécable', () => {
    // L'espace insécable vient d'un copier-coller depuis un PDF ou une signature de courriel.
    expect(normaliserIdentifiant('  camille.rousseau@test.fr ')).toBe('camille.rousseau@test.fr');
    expect(normaliserIdentifiant(' camille.rousseau@test.fr ')).toBe('camille.rousseau@test.fr');
    expect(normaliserIdentifiant('\tcamille.rousseau@test.fr\n')).toBe('camille.rousseau@test.fr');
  });

  it('ignore la casse', () => {
    expect(normaliserIdentifiant('Camille.Rousseau@Test.FR')).toBe('camille.rousseau@test.fr');
  });

  /* UNE ESPACE INTÉRIEURE RESTE UNE FAUTE, et c'est voulu : « camille rousseau@test.fr » n'est
     l'adresse de personne. La retirer reviendrait à deviner ce que l'utilisateur voulait taper,
     et à masquer une faute de frappe au lieu de la montrer. */
  it('conserve les espaces intérieures, qui sont de vraies fautes de frappe', () => {
    expect(normaliserIdentifiant(' camille rousseau@test.fr ')).toBe('camille rousseau@test.fr');
  });

  it('ramène une saisie faite d’espaces à une chaîne vide, sans lever', () => {
    expect(normaliserIdentifiant('   ')).toBe('');
  });
});

describe('memeAdresse', () => {
  /* La colonne est mise en minuscules EN BASE, pas seulement la saisie. Sans cela, un compte
     enregistré un jour avec une majuscule deviendrait injoignable sans que rien ne le signale. */
  it('compare la colonne EN MINUSCULES à la saisie normalisée', () => {
    const condition = memeAdresse('email', '  Camille.Rousseau@Test.FR ') as unknown as {
      attribute: { fn: string; args: Array<{ col: string }> };
      comparator: string;
      logic: string;
    };

    expect(condition.attribute.fn).toBe('lower');
    expect(condition.attribute.args).toEqual([{ col: 'email' }]);
    expect(condition.comparator).toBe('=');
    expect(condition.logic).toBe('camille.rousseau@test.fr');
  });

  it('vise la colonne qu’on lui donne', () => {
    const condition = memeAdresse('adresse_de_contact', 'camille.rousseau@test.fr') as unknown as {
      attribute: { args: Array<{ col: string }> };
    };

    expect(condition.attribute.args).toEqual([{ col: 'adresse_de_contact' }]);
  });
});
