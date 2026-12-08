import { motifContenant } from '../../src/services/db/recherche.service';

describe('recherche.service', () => {
  it('encadre le terme de jokers, pour le chercher n’importe où dans la valeur', () => {
    expect(motifContenant('stylo')).toBe('%stylo%');
  });

  // Saisis, « _ » et « % » sont des caractères, pas des jokers : « AB_12 » ne trouve pas « AB-12 ».
  it.each([
    ['AB_12', '%AB\\_12%'],
    ['100%', '%100\\%%'],
    ['%', '%\\%%'],
    ['C:\\dossier', '%C:\\\\dossier%'],
  ])('échappe les jokers et l’antislash de « %s »', (terme, motif) => {
    expect(motifContenant(terme)).toBe(motif);
  });
});
