import { Op, Sequelize } from 'sequelize';
import { contientSansAccents, motifContenant } from '../../src/services/db/recherche.service';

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

  /* La même table transforme la colonne dans la requête (translate) et le terme ici : « creme »
     trouve « Crème ». La requête elle-même ne se vérifie que sur une vraie base. */
  describe('contientSansAccents', () => {
    // La condition attendue : la colonne, en minuscules et sans accents, comparée au motif.
    const condition = (motif: string) =>
      Sequelize.where(
        Sequelize.fn(
          'translate',
          Sequelize.fn('lower', Sequelize.col('name')),
          'àâäáãåçéèêëíìîïñóòôöõúùûüýÿ',
          'aaaaaaceeeeiiiinooooouuuuyy'
        ),
        { [Op.like]: motif }
      );

    it('compare la colonne et le terme sans casse ni accents, jokers échappés', () => {
      expect(contientSansAccents('name', 'Crème_')).toEqual(condition('%creme\\_%'));
    });

    it('ramène chaque lettre accentuée du terme à sa lettre de base', () => {
      expect(contientSansAccents('name', 'Crème BRÛLÉE à la Noël, piña')).toEqual(
        condition('%creme brulee a la noel, pina%')
      );
    });

    // Une lettre absente de la table reste telle quelle : la colonne, en base, la garde aussi.
    it('laisse les autres caractères tels quels', () => {
      expect(contientSansAccents('name', 'œuf 100')).toEqual(condition('%œuf 100%'));
    });
  });
});
