/* Tests de la commande du serveur qui crée un lien « choisir mon mot de passe »
   (src/commands/lien-mot-de-passe.ts). Le module s'exécute à son chargement, comme server.ts :
   chaque test pose ses arguments, le charge dans un registre isolé, puis lit ce qu'il a écrit et
   le code de sortie qu'il a laissé. La base et le journal sont doublés ; le jeton du lien est le
   vrai, relu par le service qui le contrôlera à l'ouverture de la page.

   Le registre isolé reconstruit les doublures à chaque chargement : elles renvoient donc toutes
   aux mêmes objets, déclarés ici avant tout chargement. */

const configuration = {
  JWT_SECRET: 'secret-de-test',
  FRONT_ADMIN_URL: 'https://admin.exemple.invalid',
};
const chercherCompte = jest.fn();
const fermerConnexion = jest.fn();
const journal = { error: jest.fn(), info: jest.fn(), warn: jest.fn() };

jest.mock('../../src/models/index', () => ({ Admin: { findOne: chercherCompte } }));
jest.mock('../../src/services/db/database.service', () => ({
  __esModule: true,
  default: { close: fermerConnexion },
}));
jest.mock('../../src/services/logger.service', () => ({ __esModule: true, default: journal }));
jest.mock('../../src/services/env.service', () => ({ env: configuration }));

import { Op } from 'sequelize';
import { memeAdresse } from '../../src/services/auth/identifiant-email.service';
import {
  empreinteMotDePasse,
  lireJetonMotDePasse,
} from '../../src/services/auth/jeton-mot-de-passe.service';

type Commande = typeof import('../../src/commands/lien-mot-de-passe');

const EMPREINTE = '$2b$12$empreinteenregistree';
const ADRESSE = 'camille.rousseau@exemple.invalid';
const JOURNAL_DU_LIEN = 'Lien de mot de passe créé par la commande du serveur.';

let sortieStandard: jest.SpyInstance;
let sortieErreur: jest.SpyInstance;
const argumentsInitiaux = process.argv;

// Lance la commande avec ces arguments et attend qu'elle ait fini, connexion fermée.
async function lancer(...args: string[]): Promise<Commande> {
  process.argv = ['node', 'lien-mot-de-passe', ...args];
  let commande: Commande | undefined;
  jest.isolateModules(() => {
    commande = require('../../src/commands/lien-mot-de-passe');
  });
  // Aucune attente réelle : la recherche et la fermeture se résolvent avant ce tour de boucle.
  await new Promise((suite) => setImmediate(suite));
  return commande as Commande;
}

const ecrit = (sortie: jest.SpyInstance) => sortie.mock.calls.map(([texte]) => texte).join('');

// Le lien écrit dans le terminal.
function lienEcrit(): URL {
  const [lien] = /https:\/\/\S+/.exec(ecrit(sortieStandard)) ?? [];
  expect(lien).toBeDefined();
  return new URL(lien as string);
}

beforeEach(() => {
  configuration.FRONT_ADMIN_URL = 'https://admin.exemple.invalid';
  chercherCompte.mockResolvedValue({ email: ADRESSE, password_hash: EMPREINTE });
  fermerConnexion.mockResolvedValue(undefined);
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

it('écrit le lien « nouveau mot de passe » du compte, valable et attaché à son mot de passe', async () => {
  await lancer(ADRESSE);

  const lien = lienEcrit();
  expect(`${lien.origin}${lien.pathname}`).toBe('https://admin.exemple.invalid/reset-password');
  expect(lireJetonMotDePasse(lien.searchParams.get('token') as string, 'admin')).toEqual({
    email: ADRESSE,
    mdp: empreinteMotDePasse(EMPREINTE),
  });
  expect(ecrit(sortieStandard)).toContain(
    `Lien de ${ADRESSE}, valable 72 heures et une seule fois`
  );
  expect(sortieErreur).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(0);
  expect(fermerConnexion).toHaveBeenCalledTimes(1);
});

// Le compte se retrouve comme à la connexion, et seules les colonnes utiles sont lues.
it('retrouve le compte sans tenir compte de la casse ni des espaces de bord', async () => {
  await lancer(' Camille.Rousseau@EXEMPLE.invalid ');

  expect(chercherCompte).toHaveBeenCalledWith({
    where: { [Op.and]: [memeAdresse('email', ' Camille.Rousseau@EXEMPLE.invalid ')] },
    attributes: ['email', 'password_hash'],
  });
  expect(process.exitCode).toBe(0);
});

it.each([
  ['après', [ADRESSE, '--bienvenue']],
  ['avant', ['--bienvenue', ADRESSE]],
])('écrit le lien « Bienvenue » avec l’option placée %s l’adresse', async (_place, args) => {
  await lancer(...args);

  expect(lienEcrit().pathname).toBe('/welcome');
  expect(journal.info).toHaveBeenCalledWith(JOURNAL_DU_LIEN, { email: ADRESSE, creation: true });
});

// Le lien donne la main sur le compte : il ne s'écrit que dans le terminal, jamais au journal.
it('journalise la création sans le lien ni son jeton', async () => {
  await lancer(ADRESSE);

  expect(journal.info).toHaveBeenCalledWith(JOURNAL_DU_LIEN, { email: ADRESSE, creation: false });
  const jeton = lienEcrit().searchParams.get('token') as string;
  expect(JSON.stringify(journal.info.mock.calls)).not.toContain(jeton);
});

it('dit qu’aucun compte ne porte cette adresse, sans rien écrire d’autre', async () => {
  chercherCompte.mockResolvedValue(null);

  const commande = await lancer('inconnue@exemple.invalid');

  expect(ecrit(sortieErreur)).toBe(`${commande.COMPTE_INTROUVABLE}\n`);
  expect(sortieStandard).not.toHaveBeenCalled();
  expect(journal.info).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
  expect(fermerConnexion).toHaveBeenCalledTimes(1);
});

it.each([
  ['sans adresse', []],
  ['avec la seule option', ['--bienvenue']],
  ['avec deux adresses', [ADRESSE, 'autre@exemple.invalid']],
  ['avec une option inconnue', ['--autre']],
])('rappelle l’usage %s, sans chercher de compte', async (_cas, args) => {
  const commande = await lancer(...args);

  expect(ecrit(sortieErreur)).toBe(`${commande.USAGE}\n`);
  expect(chercherCompte).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
  expect(fermerConnexion).toHaveBeenCalledTimes(1);
});

// Sans adresse du front, le lien ne mènerait nulle part : mieux vaut ne pas le créer.
it('refuse de créer un lien quand l’adresse du front n’est pas renseignée', async () => {
  configuration.FRONT_ADMIN_URL = '';

  const commande = await lancer(ADRESSE);

  expect(ecrit(sortieErreur)).toBe(`${commande.ESPACE_NON_CONFIGURE}\n`);
  expect(chercherCompte).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

it('dit l’échec et le journalise quand la base ne répond pas, puis ferme la connexion', async () => {
  const panne = new Error('connexion perdue');
  chercherCompte.mockRejectedValue(panne);

  const commande = await lancer(ADRESSE);

  expect(ecrit(sortieErreur)).toBe(`${commande.ECHEC}\n`);
  expect(journal.error).toHaveBeenCalledWith("Échec de la création d'un lien de mot de passe.", {
    error: panne,
  });
  expect(sortieStandard).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
  expect(fermerConnexion).toHaveBeenCalledTimes(1);
});
