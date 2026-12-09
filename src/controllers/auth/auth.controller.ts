import bcrypt from 'bcrypt';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Op, UniqueConstraintError } from 'sequelize';
import { Admin } from '../../models/index';
import { ADMIN_INTROUVABLE, AUCUN_CHAMP_VALIDE, ERREUR_INTERNE } from '../../routes/schemas';
import { ADMIN_EMAIL_PRIS, adminEmailTaken } from '../../services/auth/admin-email.service';
import {
  changeAdresse,
  envoyerRefusMotDePasseActuel,
  refusMotDePasseActuel,
} from '../../services/auth/changement-adresse.service';
import { comparerEmpreinte } from '../../services/auth/comparaison-empreinte.service';
import { memeAdresse, normaliserIdentifiant } from '../../services/auth/identifiant-email.service';
import {
  cleCompte,
  essaisConnexion,
  TROP_DE_TENTATIVES,
} from '../../services/auth/limite-essais.store';
import {
  MOT_DE_PASSE_FAIBLE,
  motDePasseRobuste,
} from '../../services/auth/politique-mot-de-passe.service';
import { BCRYPT_ROUNDS, signSessionToken } from '../../services/auth/token.service';
import logger from '../../services/logger.service';

// Authentification et profil des administrateurs.

// Ce que les réponses rendent du profil : jamais l'empreinte du mot de passe.
function profil(admin: Admin) {
  return { id: admin.id, email: admin.email, name: admin.name, job_title: admin.job_title ?? null };
}

/* Adresse inconnue et mot de passe faux : la MÊME réponse, pour ne jamais dire si un compte
   existe (comptes-et-securite). */
const IDENTIFIANTS_INVALIDES = 'Identifiants invalides.';

export async function login(
  request: FastifyRequest<{ Body: { email: string; password: string; remember?: boolean } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const { email, password, remember } = request.body;

    // Ni espaces de bord, ni casse (identifiant-email.service).
    const identifiant = normaliserIdentifiant(email);

    /* L'essai est RÉSERVÉ ici, avant toute attente, et effacé si la connexion réussit : des
       requêtes simultanées ne peuvent pas passer toutes avant que la première ne soit comptée
       (limite-essais.store). */
    const cle = cleCompte('admin', identifiant);
    const blocage = essaisConnexion.reserver(cle);
    if (blocage.bloque) {
      logger.warn('Connexion administrateur refusée : trop de tentatives.', { email: identifiant });
      return reply
        .status(429)
        .header('Retry-After', String(blocage.retryAfterSeconds))
        .send({ error: TROP_DE_TENTATIVES });
    }

    const admin = await Admin.findOne({ where: { [Op.and]: [memeAdresse('email', identifiant)] } });
    /* Le mot de passe est comparé MÊME SANS COMPTE, à une empreinte factice : sans quoi le temps
       de réponse dirait si l'adresse existe (comparaison-empreinte.service). */
    const valid = await comparerEmpreinte(password, admin?.password_hash);
    // Le même refus dans les deux cas : la réponse ne dit jamais si le compte existe.
    if (!admin) {
      logger.warn('Tentative de connexion sur une adresse inconnue.', { email: identifiant });
      return reply.status(401).send({ error: IDENTIFIANTS_INVALIDES });
    }
    if (!valid) {
      logger.warn('Tentative de connexion avec un mot de passe incorrect.', { email: identifiant });
      return reply.status(401).send({ error: IDENTIFIANTS_INVALIDES });
    }
    essaisConnexion.effacer(cle);

    // Le jeton porte son type : sans lui, il n'ouvre aucune route (auth.middleware).
    const token = signSessionToken(
      { sub: String(admin.id), type: 'admin', email: admin.email, name: admin.name },
      remember
    );

    logger.info('Connexion administrateur.', { id: admin.id });
    reply.send({ token });
  } catch (e) {
    logger.error('Erreur login.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function getMe(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const admin = await Admin.findByPk(request.user.id, {
      attributes: ['id', 'email', 'name', 'job_title'],
    });
    if (!admin) return reply.status(404).send({ error: ADMIN_INTROUVABLE });
    reply.send(profil(admin));
  } catch (e) {
    logger.error('Erreur getMe.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

// Met à jour le nom et/ou l'email de l'administrateur connecté.
// Le mot de passe a sa route à lui ; le poste se modifie dans « Gestion Admin ».
export async function updateMe(
  request: FastifyRequest<{ Body: { name?: string; email?: string; current_password?: string } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const fields: Partial<{ name: string; email: string }> = {};
    if (typeof request.body.name === 'string') fields.name = request.body.name.trim();
    if (typeof request.body.email === 'string') fields.email = request.body.email;

    if (!Object.keys(fields).length) {
      return reply.status(400).send({ error: AUCUN_CHAMP_VALIDE });
    }
    // Le schéma refuse un nom vide, pas un nom fait d'espaces : c'est ici qu'il s'arrête.
    if (fields.name === '') return reply.status(400).send({ error: 'Le nom est obligatoire.' });

    const admin = await Admin.findByPk(request.user.id);
    if (!admin) return reply.status(404).send({ error: ADMIN_INTROUVABLE });

    // Doublon refusé comme la connexion compare les adresses : sans tenir compte des majuscules.
    if (fields.email !== undefined && (await adminEmailTaken(fields.email, admin.id))) {
      return reply.status(409).send({ error: ADMIN_EMAIL_PRIS });
    }

    /* Une nouvelle adresse de CONNEXION exige le mot de passe actuel (changement-adresse.service).
       Une simple différence de casse n'est pas un changement. */
    const ancienne = admin.email;
    const nouvelleAdresse = changeAdresse(fields.email, ancienne);
    if (nouvelleAdresse) {
      const refus = await refusMotDePasseActuel(
        'admin',
        ancienne,
        request.body.current_password,
        admin.password_hash
      );
      if (refus) return envoyerRefusMotDePasseActuel(reply, refus);
    }

    await admin.update(fields);
    logger.info('Profil administrateur mis à jour.', { id: admin.id });

    // Le profil complet repart : l'écran remplace le compte en mémoire par cette réponse.
    reply.send(profil(admin));
  } catch (e) {
    if (e instanceof UniqueConstraintError) {
      return reply.status(409).send({ error: ADMIN_EMAIL_PRIS });
    }
    logger.error('Erreur updateMe.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

// Change le mot de passe de l'administrateur connecté. Le mot de passe actuel est vérifié avant
// d'enregistrer le nouveau, haché (bcrypt).
export async function changeMyPassword(
  request: FastifyRequest<{ Body: { old_password: string; new_password: string } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    // La règle commune de robustesse (politique-mot-de-passe.service).
    if (!motDePasseRobuste(request.body.new_password)) {
      return reply.status(400).send({ error: MOT_DE_PASSE_FAIBLE });
    }

    const admin = await Admin.findByPk(request.user.id);
    if (!admin) return reply.status(404).send({ error: ADMIN_INTROUVABLE });

    // Le mot de passe actuel, essais limités par compte (changement-adresse.service).
    const refus = await refusMotDePasseActuel(
      'admin',
      admin.email,
      request.body.old_password,
      admin.password_hash
    );
    if (refus) return envoyerRefusMotDePasseActuel(reply, refus);

    const hashedPassword = await bcrypt.hash(request.body.new_password, BCRYPT_ROUNDS);
    await admin.update({ password_hash: hashedPassword });
    logger.info('Mot de passe administrateur modifié.', { id: admin.id });

    reply.status(204).send();
  } catch (e) {
    logger.error('Erreur changeMyPassword.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}
