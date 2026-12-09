// Comptes administrateurs : liste, création, mise à jour (email, nom, poste) et suppression.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { UniqueConstraintError } from 'sequelize';
import { Admin } from '../../models/index';
import { ADMIN_INTROUVABLE, AUCUN_CHAMP_VALIDE, ERREUR_INTERNE } from '../../routes/schemas';
import { ADMIN_EMAIL_PRIS, adminEmailTaken } from '../../services/auth/admin-email.service';
import { empreinteSansMotDePasse } from '../../services/auth/lien-mot-de-passe.service';
import logger from '../../services/logger.service';

// Les seuls champs qu'une mise à jour peut écrire : tout autre champ du corps est ignoré.
const ALLOWED_UPDATE_FIELDS = ['email', 'name', 'job_title'];

/* Le poste d'un administrateur, tel qu'il s'enregistre : sans espaces de bord, et null quand il
   est vide, pour qu'un champ effacé ne laisse pas une chaîne blanche en base. */
function poste(valeur: unknown): string | null {
  return typeof valeur === 'string' && valeur.trim() ? valeur.trim() : null;
}

const NOM_OBLIGATOIRE = "Le nom de l'administrateur est obligatoire.";

// Ce que les réponses rendent d'un administrateur.
function compte(admin: Admin) {
  return { id: admin.id, email: admin.email, name: admin.name, job_title: admin.job_title ?? null };
}

export async function getAllAdmins(_request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const admins = await Admin.findAll({
      attributes: ['id', 'email', 'name', 'job_title'],
      order: [['name', 'ASC']],
    });
    reply.send({ data: admins, total: admins.length });
  } catch (e) {
    logger.error('Erreur getAllAdmins.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function createAdmin(
  request: FastifyRequest<{ Body: { email: string; name: string; job_title?: string | null } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const { email, job_title } = request.body;
    // Le schéma refuse un nom vide, pas un nom fait d'espaces : c'est ici qu'il s'arrête.
    const name = request.body.name.trim();
    if (!name) return reply.status(400).send({ error: NOM_OBLIGATOIRE });

    // Doublon refusé comme la connexion compare les adresses : sans tenir compte des majuscules.
    if (await adminEmailTaken(email)) {
      return reply.status(409).send({ error: ADMIN_EMAIL_PRIS });
    }

    /* Le compte naît SANS mot de passe connu, et personne n'est prévenu : MiamPlan n'envoie aucun
       email. Le nouvel administrateur choisit le sien par le lien que la commande du serveur crée
       (commands/lien-mot-de-passe). Personne d'autre ne le connaît jamais. */
    const admin = await Admin.create({
      email,
      password_hash: await empreinteSansMotDePasse(),
      name,
      job_title: poste(job_title),
    });

    logger.info('Administrateur créé.', { id: admin.id, userId: request.user.id });
    reply.status(201).send(compte(admin));
  } catch (e) {
    if (e instanceof UniqueConstraintError) {
      logger.warn('Tentative de création avec un email déjà existant.', {
        userId: request.user.id,
      });
      return reply.status(409).send({ error: ADMIN_EMAIL_PRIS });
    }
    logger.error('Erreur createAdmin.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function updateAdmin(
  request: FastifyRequest<{ Params: { id: string }; Body: Record<string, unknown> }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const admin = await Admin.findByPk(request.params.id);
    if (!admin) return reply.status(404).send({ error: ADMIN_INTROUVABLE });

    const fields = Object.fromEntries(
      Object.entries(request.body).filter(([key]) => ALLOWED_UPDATE_FIELDS.includes(key))
    );

    if (!Object.keys(fields).length) {
      return reply.status(400).send({ error: AUCUN_CHAMP_VALIDE });
    }
    if ('job_title' in fields) fields.job_title = poste(fields.job_title);
    if (typeof fields.name === 'string') {
      fields.name = fields.name.trim();
      if (!fields.name) return reply.status(400).send({ error: NOM_OBLIGATOIRE });
    }

    if (typeof fields.email === 'string' && (await adminEmailTaken(fields.email, admin.id))) {
      return reply.status(409).send({ error: ADMIN_EMAIL_PRIS });
    }

    // Le mot de passe de gestion tient lieu du mot de passe actuel qu'exige le profil.
    await admin.update(fields);
    logger.info('Administrateur mis à jour.', { id: request.params.id, userId: request.user.id });
    reply.send(compte(admin));
  } catch (e) {
    if (e instanceof UniqueConstraintError) {
      return reply.status(409).send({ error: ADMIN_EMAIL_PRIS });
    }
    logger.error('Erreur updateAdmin.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function deleteAdmin(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    if (request.params.id === request.user.id) {
      logger.warn('Tentative de suppression de son propre compte.', { userId: request.user.id });
      return reply.status(409).send({ error: 'Impossible de supprimer son propre compte.' });
    }

    const count = await Admin.destroy({ where: { id: request.params.id } });
    if (!count) return reply.status(404).send({ error: ADMIN_INTROUVABLE });

    logger.info('Administrateur supprimé.', { id: request.params.id, userId: request.user.id });
    reply.status(204).send();
  } catch (e) {
    logger.error('Erreur deleteAdmin.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}
