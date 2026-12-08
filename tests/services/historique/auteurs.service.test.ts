import { Op } from 'sequelize';

jest.mock('../../../src/models/index', () => ({
  Admin: { findAll: jest.fn() },
}));

import {
  auteursCorrespondants,
  COMPTE_SUPPRIME,
  nomDeLAuteur,
  nomsDesAuteurs,
} from '../../../src/services/historique/auteurs.service';

/* Le nom d'un auteur de l'historique, lu dans son compte au moment de la lecture : l'historique
   ne garde que le type et l'identifiant, qu'on ne peut ni rectifier ni effacer une fois écrits. */

// biome-ignore lint/suspicious/noExplicitAny: accès aux mocks Jest
const { Admin } = jest.requireMock('../../../src/models/index') as any;

const CAMILLE = '11111111-1111-1111-1111-111111111111';
const LEA = '22222222-2222-2222-2222-222222222222';
const SUPPRIME = '33333333-3333-3333-3333-333333333333';

beforeEach(() => {
  jest.clearAllMocks();
  Admin.findAll.mockResolvedValue([]);
});

describe('nomsDesAuteurs', () => {
  it('nomme chaque administrateur d’après son compte, en une seule requête', async () => {
    Admin.findAll.mockResolvedValue([
      { id: CAMILLE, name: 'Camille Rousseau' },
      { id: LEA, name: 'Léa Roux' },
    ]);
    const lignes = [
      { author_type: 'admin' as const, author_id: CAMILLE },
      { author_type: 'admin' as const, author_id: CAMILLE },
      { author_type: 'admin' as const, author_id: LEA },
      { author_type: 'systeme' as const, author_id: null },
    ];

    const noms = await nomsDesAuteurs(lignes);

    expect(lignes.map((ligne) => nomDeLAuteur(noms, ligne))).toEqual([
      'Camille Rousseau',
      'Camille Rousseau',
      'Léa Roux',
      null,
    ]);
    expect(Admin.findAll).toHaveBeenCalledTimes(1);
    // Chaque compte une seule fois, même s'il signe plusieurs lignes ; le nom, et rien d'autre.
    expect(Admin.findAll).toHaveBeenCalledWith({
      where: { id: [CAMILLE, LEA] },
      attributes: ['id', 'name'],
      raw: true,
    });
  });

  it('dit « Compte supprimé » pour un compte qui n’existe plus', async () => {
    Admin.findAll.mockResolvedValue([{ id: CAMILLE, name: 'Camille Rousseau' }]);
    const lignes = [
      { author_type: 'admin' as const, author_id: CAMILLE },
      { author_type: 'admin' as const, author_id: SUPPRIME },
    ];

    const noms = await nomsDesAuteurs(lignes);

    expect(lignes.map((ligne) => nomDeLAuteur(noms, ligne))).toEqual([
      'Camille Rousseau',
      COMPTE_SUPPRIME,
    ]);
    expect(COMPTE_SUPPRIME).toBe('Compte supprimé');
  });

  /* Un identifiant d'administrateur qui n'est pas un UUID ferait échouer toute la requête en
     base : il est écarté, et la ligne se dit « Compte supprimé ». */
  it('écarte un identifiant de compte mal formé au lieu de faire échouer la lecture', async () => {
    const lignes = [
      { author_type: 'admin' as const, author_id: 'essai' },
      { author_type: 'admin' as const, author_id: '' },
      { author_type: 'admin' as const, author_id: null },
    ];

    const noms = await nomsDesAuteurs(lignes);

    expect(Admin.findAll).not.toHaveBeenCalled();
    expect(nomDeLAuteur(noms, lignes[0])).toBe(COMPTE_SUPPRIME);
    // Sans identifiant du tout, il n'y a personne à nommer.
    expect(nomDeLAuteur(noms, lignes[1])).toBeNull();
    expect(nomDeLAuteur(noms, lignes[2])).toBeNull();
  });

  it('ne cherche que les identifiants bien formés d’une page qui en mêle de mauvais', async () => {
    await nomsDesAuteurs([
      { author_type: 'admin', author_id: 'essai' },
      { author_type: 'admin', author_id: CAMILLE },
    ]);

    expect(Admin.findAll.mock.calls[0][0].where).toEqual({ id: [CAMILLE] });
  });

  it('ne lit aucun compte pour une page sans auteur identifié', async () => {
    const noms = await nomsDesAuteurs([{ author_type: 'systeme', author_id: null }]);

    expect(Admin.findAll).not.toHaveBeenCalled();
    expect(noms.size).toBe(0);
  });

  // Le système n'a pas de nom, même si une ligne lui prêtait un identifiant.
  it('ne nomme jamais le système', async () => {
    Admin.findAll.mockResolvedValue([{ id: CAMILLE, name: 'Camille Rousseau' }]);
    const ligne = { author_type: 'systeme' as const, author_id: CAMILLE };

    const noms = await nomsDesAuteurs([ligne]);

    expect(Admin.findAll).not.toHaveBeenCalled();
    expect(nomDeLAuteur(noms, ligne)).toBeNull();
  });

  it('ne lit aucun compte pour une page vide', async () => {
    await expect(nomsDesAuteurs([])).resolves.toEqual(new Map());
    expect(Admin.findAll).not.toHaveBeenCalled();
  });
});

describe('auteursCorrespondants', () => {
  it('cherche le terme dans le nom des administrateurs, sans tenir compte de la casse', async () => {
    Admin.findAll.mockResolvedValue([{ id: CAMILLE }, { id: LEA }]);

    const groupes = await auteursCorrespondants('ca');

    expect(groupes).toEqual([{ author_type: 'admin', ids: [CAMILLE, LEA] }]);
    expect(Admin.findAll).toHaveBeenCalledWith({
      where: { name: { [Op.iLike]: '%ca%' } },
      attributes: ['id'],
      raw: true,
    });
  });

  it('ne rend aucun groupe quand aucun compte ne porte ce nom', async () => {
    await expect(auteursCorrespondants('zzz')).resolves.toEqual([]);
  });

  // La colonne author_id est textuelle : les identifiants sont rendus en texte, quel que soit leur type.
  it('rend les identifiants en texte', async () => {
    Admin.findAll.mockResolvedValue([{ id: 7 }]);

    await expect(auteursCorrespondants('ca')).resolves.toEqual([
      { author_type: 'admin', ids: ['7'] },
    ]);
  });
});
