import { propositionDuGroupe } from '../../../src/services/ciqual/correspondance-ciqual.service';

/* La correspondance PROPOSE des allergènes et un régime d'après le groupe Ciqual ; la personne les
   vérifie ensuite. Ces cas figent sa règle : ce que le nom du groupe impose, et dans le doute,
   l'allergène posé plutôt qu'omis. */

describe('propositionDuGroupe', () => {
  it.each([
    ['0503', '050303', ['milk'], ['animal_product']], // fromages à pâte pressée
    ['0410', '041001', ['eggs'], ['animal_product']], // oeufs cuits
    ['0406', '000000', ['fish'], ['fish', 'animal_product']], // poissons crus
    ['0302', '030201', ['gluten'], []], // pains
    ['0402', '040201', [], ['meat', 'animal_product']], // boeuf et veau crus
  ])('propose pour le sous-groupe %s (%s) ce que son nom impose', (sg, ssg, allergens, markers) => {
    expect(propositionDuGroupe(sg, ssg)).toEqual({ allergens, diet_markers: markers });
  });

  // Dans le doute, posé : un invité allergique ne doit pas recevoir un plat qui le contient.
  it('pose les deux allergènes des mollusques et crustacés, que Ciqual réunit', () => {
    expect(propositionDuGroupe('0407', '000000').allergens).toEqual(['crustaceans', 'molluscs']);
  });

  it('pose l’arachide et le sésame avec les fruits à coque, que Ciqual réunit', () => {
    expect(propositionDuGroupe('0205', '000000').allergens).toEqual(['peanuts', 'nuts', 'sesame']);
  });

  it('marque toutes les charcuteries « porc »', () => {
    expect(propositionDuGroupe('0403', '040304').diet_markers).toEqual([
      'meat',
      'pork',
      'animal_product',
    ]);
  });

  // Le sous-sous-groupe l'emporte : le porc parmi les viandes, et les alternatives végétales.
  it('fait l’emporter le sous-sous-groupe sur son sous-groupe', () => {
    expect(propositionDuGroupe('0401', '040102').diet_markers).toEqual([
      'meat',
      'pork',
      'animal_product',
    ]);
    expect(propositionDuGroupe('0503', '050306')).toEqual({ allergens: [], diet_markers: [] });
    expect(propositionDuGroupe('0403', '040309')).toEqual({ allergens: [], diet_markers: [] });
  });

  it('marque les plats de viande et de poisson, sans rien supposer des autres plats', () => {
    expect(propositionDuGroupe('0103', '010302').diet_markers).toEqual(['meat', 'animal_product']);
    expect(propositionDuGroupe('0103', '010305').allergens).toEqual(['fish']);
    expect(propositionDuGroupe('0103', '010306')).toEqual({ allergens: [], diet_markers: [] });
  });

  it('ne propose rien pour un groupe qui ne tranche pas', () => {
    expect(propositionDuGroupe('1001', '100101')).toEqual({ allergens: [], diet_markers: [] });
    expect(propositionDuGroupe('0304', '000000')).toEqual({ allergens: [], diet_markers: [] });
  });
});
