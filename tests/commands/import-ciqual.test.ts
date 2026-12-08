/* Tests de la commande du serveur qui verse la table Ciqual dans `food`
   (src/commands/import-ciqual.ts). Le module s'exécute à son chargement, comme server.ts : chaque
   test pose ses arguments, le charge dans un registre isolé, puis lit ce qu'il a écrit et le code
   de sortie qu'il a laissé. La lecture des fichiers (testée à part, sur de vrais fichiers XML), la
   base et le journal sont doublés ; la correspondance des groupes est la vraie.

   Le registre isolé reconstruit les doublures à chaque chargement : elles renvoient donc toutes
   aux mêmes objets, déclarés ici avant tout chargement. */

import { Op } from 'sequelize';
import type { AlimentCiqual, TableCiqual } from '../../src/services/ciqual/lecture-ciqual.service';

class LectureImpossible extends Error {}
const lireTable = jest.fn();
const modele = { findAll: jest.fn(), bulkCreate: jest.fn(), update: jest.fn() };
const TRANSACTION = { id: 'transaction' };
const base = {
  transaction: jest.fn(async (travail: (t: unknown) => Promise<void>) => travail(TRANSACTION)),
  close: jest.fn(),
};
const journal = { error: jest.fn(), info: jest.fn(), warn: jest.fn() };

jest.mock('../../src/models/index', () => ({ Food: modele }));
jest.mock('../../src/services/ciqual/lecture-ciqual.service', () => ({
  LectureCiqualImpossible: LectureImpossible,
  lireTableCiqual: lireTable,
}));
jest.mock('../../src/services/db/database.service', () => ({ __esModule: true, default: base }));
jest.mock('../../src/services/logger.service', () => ({ __esModule: true, default: journal }));

type Commande = typeof import('../../src/commands/import-ciqual');

const VERSION = '2025-11-03';
const DOSSIER = '/donnees/ciqual-2025';

function aliment(code: string, name: string, kcal: number | null = 42.2): AlimentCiqual {
  return {
    code,
    name,
    sousGroupe: '0503',
    sousSousGroupe: '050303',
    valeurs: {
      kcal_100g: kcal,
      protein_100g: 0.8,
      carbs_100g: null,
      sugars_100g: 0,
      fat_100g: 0.1,
      saturated_fat_100g: 0,
      fiber_100g: 1.5,
      salt_100g: 0,
    },
  };
}

// Un aliment déjà versé, tel que la base le rend en lecture brute : DECIMAL en chaîne.
function ligne(code: string, name: string, kcal: string | null = '42.200') {
  return {
    source_code: code,
    name,
    kcal_100g: kcal,
    protein_100g: '0.800',
    carbs_100g: null,
    sugars_100g: '0.000',
    fat_100g: '0.100',
    saturated_fat_100g: '0.000',
    fiber_100g: '1.500',
    salt_100g: '0.000',
  };
}

function table(aliments: AlimentCiqual[]): TableCiqual {
  return { version: VERSION, aliments };
}

let sortieStandard: jest.SpyInstance;
let sortieErreur: jest.SpyInstance;
const argumentsInitiaux = process.argv;

// Lance la commande avec ces arguments et attend qu'elle ait fini, connexion fermée.
async function lancer(...args: string[]): Promise<Commande> {
  process.argv = ['node', 'import-ciqual', ...args];
  let commande: Commande | undefined;
  jest.isolateModules(() => {
    commande = require('../../src/commands/import-ciqual');
  });
  // Aucune attente réelle : chaque doublure se résout avant ce tour de boucle.
  await new Promise((suite) => setImmediate(suite));
  return commande as Commande;
}

const ecrit = (sortie: jest.SpyInstance) => sortie.mock.calls.map(([texte]) => texte).join('');

beforeEach(() => {
  jest.clearAllMocks();
  // Une lecture qui lève, posée par un test, ne doit pas survivre au suivant.
  lireTable.mockReset();
  modele.findAll.mockResolvedValue([]);
  modele.bulkCreate.mockResolvedValue([]);
  modele.update.mockResolvedValue([0]);
  base.close.mockResolvedValue(undefined);
  sortieStandard = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
  sortieErreur = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  sortieStandard.mockRestore();
  sortieErreur.mockRestore();
  process.argv = argumentsInitiaux;
  // Le code laissé par la commande deviendrait celui de Jest.
  process.exitCode = undefined;
});

it('verse une table neuve : chaque aliment avec sa version et les allergènes proposés, à vérifier', async () => {
  lireTable.mockReturnValue(table([aliment('19034', 'Comté')]));

  await lancer(DOSSIER);

  expect(lireTable).toHaveBeenCalledWith(DOSSIER);
  expect(modele.findAll).toHaveBeenCalledWith({
    where: { source: 'ciqual' },
    attributes: [
      'source_code',
      'name',
      'kcal_100g',
      'protein_100g',
      'carbs_100g',
      'sugars_100g',
      'fat_100g',
      'saturated_fat_100g',
      'fiber_100g',
      'salt_100g',
    ],
    raw: true,
  });
  expect(modele.bulkCreate).toHaveBeenCalledWith(
    [
      {
        name: 'Comté',
        source: 'ciqual',
        source_code: '19034',
        source_version: VERSION,
        ...aliment('19034', 'Comté').valeurs,
        allergens: ['milk'],
        diet_markers: ['animal_product'],
        allergens_checked_at: null,
      },
    ],
    { transaction: TRANSACTION }
  );
  expect(ecrit(sortieStandard)).toBe(
    `Ciqual ${VERSION} : 1 aliments lus, 1 ajoutés, 0 mis à jour, 0 inchangés.\n` +
      "Les allergènes et le régime des aliments ajoutés sont proposés d'après leur groupe : " +
      'à vérifier sur leur fiche.\n'
  );
  expect(journal.info).toHaveBeenCalledWith('Table Ciqual importée.', {
    version: VERSION,
    ajoutes: 1,
    modifies: 0,
    inchanges: 0,
    absents: 0,
  });
  expect(process.exitCode).toBe(0);
  expect(base.close).toHaveBeenCalledTimes(1);
});

it('verse les aliments par lots de 500', async () => {
  const aliments = Array.from({ length: 1001 }, (_, i) => aliment(String(i), `Aliment ${i}`));
  lireTable.mockReturnValue(table(aliments));

  await lancer(DOSSIER);

  expect(modele.bulkCreate.mock.calls.map(([lot]) => lot.length)).toEqual([500, 500, 1]);
});

/* Une nouvelle version : les valeurs changent, les allergènes restent ceux que la personne a
   peut-être vérifiés, et un aliment retiré de Ciqual reste en base. */
it('met à jour les valeurs et le nom sans toucher aux allergènes, et garde les aliments absents', async () => {
  modele.findAll.mockResolvedValue([
    ligne('1', 'Comté'),
    ligne('2', 'Beaufort', '400.000'),
    ligne('3', 'Emmental'),
    ligne('4', 'Fromage retiré'),
  ]);
  lireTable.mockReturnValue(
    table([
      aliment('1', 'Comté'),
      aliment('2', 'Beaufort', 410),
      aliment('3', 'Emmental, au lait cru'),
      aliment('5', 'Fromage nouveau'),
    ])
  );

  await lancer(DOSSIER);

  expect(modele.bulkCreate).toHaveBeenCalledTimes(1);
  expect(
    modele.bulkCreate.mock.calls[0][0].map((l: { source_code: string }) => l.source_code)
  ).toEqual(['5']);
  expect(modele.update).toHaveBeenCalledWith(
    { name: 'Beaufort', ...aliment('2', 'Beaufort', 410).valeurs, source_version: VERSION },
    { where: { source: 'ciqual', source_code: '2' }, transaction: TRANSACTION }
  );
  expect(modele.update).toHaveBeenCalledWith(
    {
      name: 'Emmental, au lait cru',
      ...aliment('3', 'Emmental').valeurs,
      source_version: VERSION,
    },
    { where: { source: 'ciqual', source_code: '3' }, transaction: TRANSACTION }
  );
  // Les inchangés prennent la version, sans réécrire ceux qui l'ont déjà.
  expect(modele.update).toHaveBeenLastCalledWith(
    { source_version: VERSION },
    {
      where: {
        source: 'ciqual',
        source_code: { [Op.in]: ['1', '2', '3', '5'] },
        source_version: { [Op.ne]: VERSION },
      },
      transaction: TRANSACTION,
    }
  );
  for (const [valeurs] of modele.update.mock.calls) {
    expect(Object.keys(valeurs)).not.toContain('allergens');
    expect(Object.keys(valeurs)).not.toContain('diet_markers');
  }
  expect(ecrit(sortieStandard)).toContain('4 aliments lus, 1 ajoutés, 2 mis à jour, 1 inchangés.');
  expect(ecrit(sortieStandard)).toContain(
    '1 aliments déjà versés ne sont plus dans cette version : ils restent en base.'
  );
  expect(process.exitCode).toBe(0);
});

// Une valeur devenue inconnue est un changement ; une valeur égale, écrite autrement, non.
it('compare les valeurs en nombre, inconnues comprises', async () => {
  modele.findAll.mockResolvedValue([ligne('1', 'Comté', '42.200'), ligne('2', 'Beaufort')]);
  lireTable.mockReturnValue(table([aliment('1', 'Comté', 42.2), aliment('2', 'Beaufort', null)]));

  await lancer(DOSSIER);

  expect(modele.update).toHaveBeenCalledTimes(2);
  expect(modele.update.mock.calls[0][1].where.source_code).toBe('2');
  expect(ecrit(sortieStandard)).toBe(
    `Ciqual ${VERSION} : 2 aliments lus, 0 ajoutés, 1 mis à jour, 1 inchangés.\n`
  );
});

it.each([
  ['sans dossier', []],
  ['avec deux dossiers', [DOSSIER, '/autre']],
  ['avec une option', ['--tout']],
])('rappelle l’usage %s, sans rien lire', async (_cas, args) => {
  const commande = await lancer(...args);

  expect(ecrit(sortieErreur)).toBe(`${commande.USAGE}\n`);
  expect(lireTable).not.toHaveBeenCalled();
  expect(modele.findAll).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
  expect(base.close).toHaveBeenCalledTimes(1);
});

it('dit pourquoi la table ne se lit pas, sans toucher à la base', async () => {
  lireTable.mockImplementation(() => {
    throw new LectureImpossible('Aucun fichier alim_AAAA_MM_JJ.xml dans /donnees.');
  });

  await lancer(DOSSIER);

  expect(ecrit(sortieErreur)).toBe('Aucun fichier alim_AAAA_MM_JJ.xml dans /donnees.\n');
  expect(modele.findAll).not.toHaveBeenCalled();
  expect(journal.error).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

it.each([
  ['la base', () => modele.bulkCreate.mockRejectedValue(new Error('connexion perdue'))],
  [
    'la lecture',
    () =>
      lireTable.mockImplementation(() => {
        throw new Error('mémoire insuffisante');
      }),
  ],
])(
  'dit l’échec et le journalise quand %s tombe en panne, puis ferme la connexion',
  async (_cas, panne) => {
    lireTable.mockReturnValue(table([aliment('1', 'Comté')]));
    panne();

    const commande = await lancer(DOSSIER);

    expect(ecrit(sortieErreur)).toBe(`${commande.ECHEC}\n`);
    expect(journal.error).toHaveBeenCalledWith("Échec de l'import de la table Ciqual.", {
      error: expect.any(Error),
    });
    expect(sortieStandard).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(base.close).toHaveBeenCalledTimes(1);
  }
);
