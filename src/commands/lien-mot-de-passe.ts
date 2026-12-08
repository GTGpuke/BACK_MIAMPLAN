import { Op } from 'sequelize';
import { Admin } from '../models/index';
import { memeAdresse } from '../services/auth/identifiant-email.service';
import { DUREE_LIEN_HEURES } from '../services/auth/jeton-mot-de-passe.service';
import { lienMotDePasse, urlEspace } from '../services/auth/lien-mot-de-passe.service';
import sequelize from '../services/db/database.service';
import logger from '../services/logger.service';

/* LA COMMANDE « lien-mot-de-passe ». MiamPlan n'envoie aucun email : le premier mot de passe d'un
   compte, comme un mot de passe oublié, passe par un lien que crée qui a la main sur le serveur,
   et qu'il transmet au titulaire du compte. Le titulaire y choisit son mot de passe ; personne
   d'autre ne le connaît jamais.

     npm run lien-mot-de-passe -- <adresse>               un mot de passe oublié
     npm run lien-mot-de-passe -- <adresse> --bienvenue   le premier mot de passe d'un compte

   Une fois compilée (production) : node dist/commands/lien-mot-de-passe.js <adresse> [--bienvenue].

   ⚠ Le lien s'écrit dans le TERMINAL de qui lance la commande, JAMAIS dans les journaux : il donne
   la main sur le compte pendant 72 heures. Le journal garde seulement qu'un lien a été créé, et
   pour quel compte.
   Le lien ne sert qu'une fois, et il ne vaut plus rien dès que le mot de passe change
   (jeton-mot-de-passe.service). */

const OPTION_BIENVENUE = '--bienvenue';

export const USAGE = 'Usage : npm run lien-mot-de-passe -- <adresse> [--bienvenue]';
export const ESPACE_NON_CONFIGURE =
  "FRONT_ADMIN_URL n'est pas renseignée : le lien ne mènerait nulle part.";
export const COMPTE_INTROUVABLE = 'Aucun compte à cette adresse.';
export const ECHEC = "Le lien n'a pas pu être créé : le détail est dans les journaux.";

// Écrit le lien du compte demandé ; rend le code de sortie du processus.
async function creerLien(args: string[]): Promise<number> {
  const creation = args.includes(OPTION_BIENVENUE);
  const adresses = args.filter((arg) => arg !== OPTION_BIENVENUE);
  if (adresses.length !== 1 || adresses[0].startsWith('-')) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  if (!urlEspace('admin')) {
    process.stderr.write(`${ESPACE_NON_CONFIGURE}\n`);
    return 1;
  }

  // Le compte se retrouve comme à la connexion : sans tenir compte de la casse ni des espaces.
  const admin = await Admin.findOne({
    where: { [Op.and]: [memeAdresse('email', adresses[0])] },
    attributes: ['email', 'password_hash'],
  });
  if (!admin) {
    process.stderr.write(`${COMPTE_INTROUVABLE}\n`);
    return 1;
  }

  const lien = lienMotDePasse('admin', admin.email, admin.password_hash, creation);
  process.stdout.write(
    `Lien de ${admin.email}, valable ${DUREE_LIEN_HEURES} heures et une seule fois :\n${lien}\n`
  );
  logger.info('Lien de mot de passe créé par la commande du serveur.', {
    email: admin.email,
    creation,
  });
  return 0;
}

/* La commande s'exécute dès son chargement, comme server.ts. La connexion à la base se ferme à la
   fin : ouverte, elle retiendrait le processus. */
creerLien(process.argv.slice(2))
  .catch((e) => {
    logger.error("Échec de la création d'un lien de mot de passe.", { error: e });
    process.stderr.write(`${ECHEC}\n`);
    return 1;
  })
  .then(async (code) => {
    await sequelize.close();
    process.exitCode = code;
  });
