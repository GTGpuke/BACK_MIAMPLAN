import { NOM_APPLICATION } from '../../src/services/identite.service';

/* L'identité de l'application est écrite UNE fois, et tout ce qui la nomme la lit là. Ce cas ne
   fige pas la valeur : il vérifie qu'elle est utilisable. La documentation de l'API est vérifiée
   avec l'application assemblée (tests d'intégration). */

describe('identite.service', () => {
  it("expose le nom de l'application : un texte non vide, sans espace de bord ni saut de ligne", () => {
    expect(typeof NOM_APPLICATION).toBe('string');
    expect(NOM_APPLICATION.length).toBeGreaterThan(0);
    expect(NOM_APPLICATION).toBe(NOM_APPLICATION.trim());
    expect(NOM_APPLICATION).not.toMatch(/[\r\n]/);
  });
});
