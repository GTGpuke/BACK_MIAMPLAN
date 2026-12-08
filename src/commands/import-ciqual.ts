import { Op } from 'sequelize';
import { Food } from '../models/index';
import { COLONNES_NUTRITION } from '../services/aliments/listes-aliment.service';
import { propositionDuGroupe } from '../services/ciqual/correspondance-ciqual.service';
import {
  type AlimentCiqual,
  LectureCiqualImpossible,
  lireTableCiqual,
  type TableCiqual,
} from '../services/ciqual/lecture-ciqual.service';
import sequelize from '../services/db/database.service';
import logger from '../services/logger.service';

/* LA COMMANDE « import-ciqual ». Elle verse dans la table `food` la table Ciqual de l'ANSES, dont
   les fichiers XML se téléchargent sur recherche.data.gouv.fr (« Table de composition
   nutritionnelle des aliments Ciqual », licence Etalab 2.0) :

     npm run import-ciqual -- <dossier des fichiers XML>

   Une fois compilée (production) : node dist/commands/import-ciqual.js <dossier>.

   Elle se relance à chaque nouvelle version de Ciqual, sans rien perdre :
     • un aliment nouveau s'ajoute, avec les allergènes et le régime que propose son groupe, à
       vérifier (correspondance-ciqual.service) ;
     • un aliment déjà versé reçoit les nouvelles valeurs, et GARDE ses allergènes et son régime :
       la personne les a peut-être vérifiés ;
     • un aliment absent de la nouvelle version reste en base : une recette peut s'en servir.
   Tout se fait dans une transaction : une panne en route ne laisse rien d'importé à moitié. */

export const USAGE = 'Usage : npm run import-ciqual -- <dossier des fichiers XML de Ciqual>';
export const ECHEC =
  "L'import n'a pas pu se faire, rien n'a été modifié : le détail est dans les journaux.";

// Les aliments s'ajoutent par lots : une requête pour toute la table serait démesurée.
const TAILLE_LOT = 500;

type LigneExistante = Record<string, unknown> & { source_code: string; name: string };

// Vrai si l'aliment déjà versé n'a plus le nom ou les valeurs de la nouvelle version.
function aChange(existant: LigneExistante, aliment: AlimentCiqual): boolean {
  if (existant.name !== aliment.name) return true;
  // Les colonnes DECIMAL reviennent en chaîne (« 12.500 ») : la comparaison se fait en nombre.
  return COLONNES_NUTRITION.some((colonne) => {
    const avant = existant[colonne];
    return (avant === null ? null : Number(avant)) !== aliment.valeurs[colonne];
  });
}

// Importe la table du dossier demandé ; rend le code de sortie du processus.
async function importer(args: string[]): Promise<number> {
  if (args.length !== 1 || args[0].startsWith('-')) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }

  let table: TableCiqual;
  try {
    table = lireTableCiqual(args[0]);
  } catch (e) {
    if (!(e instanceof LectureCiqualImpossible)) throw e;
    process.stderr.write(`${e.message}\n`);
    return 1;
  }
  const { version, aliments } = table;

  const existants = (await Food.findAll({
    where: { source: 'ciqual' },
    attributes: ['source_code', 'name', ...COLONNES_NUTRITION],
    raw: true,
  })) as unknown as LigneExistante[];
  const parCode = new Map(existants.map((ligne) => [ligne.source_code, ligne]));

  const nouveaux = aliments.filter((aliment) => !parCode.has(aliment.code));
  const modifies = aliments.filter((aliment) => {
    const existant = parCode.get(aliment.code);
    return existant !== undefined && aChange(existant, aliment);
  });
  const codesLus = aliments.map((aliment) => aliment.code);
  const absents = existants.length - (aliments.length - nouveaux.length);

  await sequelize.transaction(async (transaction) => {
    for (let debut = 0; debut < nouveaux.length; debut += TAILLE_LOT) {
      const lot = nouveaux.slice(debut, debut + TAILLE_LOT).map((aliment) => ({
        name: aliment.name,
        source: 'ciqual' as const,
        source_code: aliment.code,
        source_version: version,
        ...aliment.valeurs,
        ...propositionDuGroupe(aliment.sousGroupe, aliment.sousSousGroupe),
        allergens_checked_at: null,
      }));
      await Food.bulkCreate(lot, { transaction });
    }
    for (const aliment of modifies) {
      await Food.update(
        { name: aliment.name, ...aliment.valeurs, source_version: version },
        { where: { source: 'ciqual', source_code: aliment.code }, transaction }
      );
    }
    // Les aliments inchangés viennent eux aussi de cette version, désormais.
    await Food.update(
      { source_version: version },
      {
        where: {
          source: 'ciqual',
          source_code: { [Op.in]: codesLus },
          source_version: { [Op.ne]: version },
        },
        transaction,
      }
    );
  });

  const inchanges = aliments.length - nouveaux.length - modifies.length;
  process.stdout.write(
    `Ciqual ${version} : ${aliments.length} aliments lus, ${nouveaux.length} ajoutés, ` +
      `${modifies.length} mis à jour, ${inchanges} inchangés.\n`
  );
  if (nouveaux.length > 0) {
    process.stdout.write(
      "Les allergènes et le régime des aliments ajoutés sont proposés d'après leur groupe : " +
        'à vérifier sur leur fiche.\n'
    );
  }
  if (absents > 0) {
    process.stdout.write(
      `${absents} aliments déjà versés ne sont plus dans cette version : ils restent en base.\n`
    );
  }
  logger.info('Table Ciqual importée.', {
    version,
    ajoutes: nouveaux.length,
    modifies: modifies.length,
    inchanges,
    absents,
  });
  return 0;
}

/* La commande s'exécute dès son chargement, comme server.ts. La connexion à la base se ferme à la
   fin : ouverte, elle retiendrait le processus. */
importer(process.argv.slice(2))
  .catch((e) => {
    logger.error("Échec de l'import de la table Ciqual.", { error: e });
    process.stderr.write(`${ECHEC}\n`);
    return 1;
  })
  .then(async (code) => {
    await sequelize.close();
    process.exitCode = code;
  });
