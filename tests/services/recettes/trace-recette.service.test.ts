jest.mock('../../../src/services/historique/historique.service', () => ({
  enregistrer: jest.fn(),
}));

import { enregistrer } from '../../../src/services/historique/historique.service';
import {
  type LignesLisibles,
  tracerLignesDeRecette,
} from '../../../src/services/recettes/trace-recette.service';

/* La trace des lignes d'une recette : ses ingrédients et ses étapes, qui se remplacent en masse
   et qu'aucun hook ne voit. Elle s'écrit sur la recette, et seulement pour ce qui a changé. */

const ID = '7f1c1d6e-0b3a-4c2f-9f1e-2a3b4c5d6e7f';

const lignes = (surcharges: Partial<LignesLisibles> = {}): LignesLisibles => ({
  ingredients: [{ food: 'Tomate, crue', quantity: 500, unit: 'g', size: null, note: null }],
  steps: [{ text: 'Couper les tomates.', timer_minutes: null }],
  ...surcharges,
});

beforeEach(() => jest.clearAllMocks());

describe('trace des lignes d’une recette', () => {
  it('n’écrit rien quand ni les ingrédients ni les étapes n’ont changé', () => {
    tracerLignesDeRecette(ID, lignes(), lignes());

    expect(enregistrer).not.toHaveBeenCalled();
  });

  it('écrit les ingrédients seuls quand eux seuls ont changé, avant et après', () => {
    const apres = lignes({
      ingredients: [{ food: 'Tomate, crue', quantity: 600, unit: 'g', size: null, note: null }],
    });

    tracerLignesDeRecette(ID, lignes(), apres);

    expect(enregistrer).toHaveBeenCalledWith('recipe', ID, 'updated', {
      ingredients: { avant: lignes().ingredients, apres: apres.ingredients },
    });
  });

  it('écrit les deux listes quand les deux ont changé, en une seule ligne', () => {
    const apres = lignes({ ingredients: [], steps: [] });

    tracerLignesDeRecette(ID, lignes(), apres);

    expect(enregistrer).toHaveBeenCalledTimes(1);
    expect(enregistrer).toHaveBeenCalledWith('recipe', ID, 'updated', {
      ingredients: { avant: lignes().ingredients, apres: [] },
      steps: { avant: lignes().steps, apres: [] },
    });
  });

  // L'ordre des étapes est leur sens : deux étapes échangées sont un changement.
  it('voit un changement d’ordre des étapes', () => {
    const deux = lignes({
      steps: [
        { text: 'Couper.', timer_minutes: null },
        { text: 'Cuire.', timer_minutes: 20 },
      ],
    });
    const echangees = lignes({ steps: [...deux.steps].reverse() });

    tracerLignesDeRecette(ID, deux, echangees);

    expect(enregistrer).toHaveBeenCalledWith('recipe', ID, 'updated', {
      steps: { avant: deux.steps, apres: echangees.steps },
    });
  });
});
