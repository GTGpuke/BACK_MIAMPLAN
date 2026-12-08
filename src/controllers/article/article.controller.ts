// Articles (la ressource d'exemple) : liste, fiche, création, mise à jour, suppression.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Op, Sequelize, UniqueConstraintError, type WhereOptions } from 'sequelize';
import { Article } from '../../models/index';
import { AUCUN_CHAMP_VALIDE, ERREUR_INTERNE } from '../../routes/schemas';
import { motifContenant } from '../../services/db/recherche.service';
import logger from '../../services/logger.service';

/* LE PATRON D'UN CONTRÔLEUR DE CE PROJET, à suivre pour toute nouvelle ressource :
     • une fonction exportée par route, entièrement dans un try/catch ;
     • un refus attendu répond { error: "phrase en français" } avec son statut (400, 404, 409) ;
     • une panne est journalisée (logger.error) et répond 500, sans rien dire de sa cause ;
     • une écriture réussie est journalisée (logger.info) avec l'identifiant de la fiche et celui
       de l'administrateur (userId), jamais avec les valeurs saisies ;
     • l'historique n'est PAS appelé ici : les hooks du modèle l'écrivent (hooks.service). */

const ARTICLE_INTROUVABLE = 'Article non trouvé.';
export const REFERENCE_PRISE = 'Un article avec cette référence existe déjà.';
const NOM_OBLIGATOIRE = "Le nom de l'article est obligatoire.";
const REFERENCE_OBLIGATOIRE = "La référence de l'article est obligatoire.";

// Les seuls champs qu'une mise à jour peut écrire.
const ALLOWED_UPDATE_FIELDS = ['reference', 'name', 'price', 'comment', 'is_active'];

// Un texte facultatif tel qu'il s'enregistre : sans espaces de bord, et null quand il est vide.
function texteOuNull(valeur: unknown): string | null {
  return typeof valeur === 'string' && valeur.trim() ? valeur.trim() : null;
}

/* Vrai si un AUTRE article (hors `excludeId`) porte déjà cette référence, casse ignorée :
   « ab-12 » et « AB-12 » désignent le même article pour qui les lit. La contrainte d'unicité de
   la base, elle, distingue les majuscules : elle reste le dernier filet, pour deux écritures
   simultanées. */
async function referencePrise(reference: string, excludeId?: string): Promise<boolean> {
  const conditions: WhereOptions[] = [
    Sequelize.where(Sequelize.fn('lower', Sequelize.col('reference')), reference.toLowerCase()),
  ];
  if (excludeId) conditions.push({ id: { [Op.ne]: excludeId } });
  return (await Article.count({ where: { [Op.and]: conditions } })) > 0;
}

// Liste paginée, triée par nom. Recherche facultative sur le nom ou la référence.
export async function getAllArticles(
  request: FastifyRequest<{ Querystring: { page?: number; limit?: number; search?: string } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const page = request.query.page ?? 1;
    const limit = request.query.limit ?? 25;
    const search = request.query.search?.trim();

    // iLike : insensible à la casse (LIKE la distingue, en PostgreSQL).
    const where: WhereOptions | undefined = search
      ? {
          [Op.or]: [
            { name: { [Op.iLike]: motifContenant(search) } },
            { reference: { [Op.iLike]: motifContenant(search) } },
          ],
        }
      : undefined;

    const { count, rows } = await Article.findAndCountAll({
      where,
      // L'identifiant départage deux noms égaux : sans lui, une ligne pourrait changer de page
      // d'un appel à l'autre.
      order: [
        ['name', 'ASC'],
        ['id', 'ASC'],
      ],
      limit,
      offset: (page - 1) * limit,
    });

    reply.send({ data: rows, total: count, page, limit });
  } catch (e) {
    logger.error('Erreur getAllArticles.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function getArticleById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const article = await Article.findByPk(request.params.id);
    if (!article) return reply.status(404).send({ error: ARTICLE_INTROUVABLE });
    reply.send(article);
  } catch (e) {
    logger.error('Erreur getArticleById.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

// Le corps d'une création, tel que le schéma de la route l'a validé.
export interface CorpsCreationArticle {
  reference: string;
  name: string;
  price?: number | null;
  comment?: string | null;
  is_active?: boolean;
}

export async function createArticle(
  request: FastifyRequest<{ Body: CorpsCreationArticle }>,
  reply: FastifyReply
): Promise<void> {
  try {
    // Le schéma refuse une chaîne vide, pas une chaîne d'espaces : c'est ici qu'elle s'arrête.
    const reference = request.body.reference.trim();
    const name = request.body.name.trim();
    if (!reference) return reply.status(400).send({ error: REFERENCE_OBLIGATOIRE });
    if (!name) return reply.status(400).send({ error: NOM_OBLIGATOIRE });

    if (await referencePrise(reference)) {
      return reply.status(409).send({ error: REFERENCE_PRISE });
    }

    const article = await Article.create({
      reference,
      name,
      price: request.body.price ?? null,
      comment: texteOuNull(request.body.comment),
      is_active: request.body.is_active ?? true,
    });

    logger.info('Article créé.', { id: article.id, userId: request.user.id });
    reply.status(201).send(article);
  } catch (e) {
    if (e instanceof UniqueConstraintError) {
      return reply.status(409).send({ error: REFERENCE_PRISE });
    }
    logger.error('Erreur createArticle.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function updateArticle(
  request: FastifyRequest<{ Params: { id: string }; Body: Record<string, unknown> }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const article = await Article.findByPk(request.params.id);
    if (!article) return reply.status(404).send({ error: ARTICLE_INTROUVABLE });

    const fields = Object.fromEntries(
      Object.entries(request.body).filter(([key]) => ALLOWED_UPDATE_FIELDS.includes(key))
    );
    if (!Object.keys(fields).length) {
      return reply.status(400).send({ error: AUCUN_CHAMP_VALIDE });
    }

    if (typeof fields.reference === 'string') {
      fields.reference = fields.reference.trim();
      if (!fields.reference) return reply.status(400).send({ error: REFERENCE_OBLIGATOIRE });
      if (await referencePrise(fields.reference as string, article.id)) {
        return reply.status(409).send({ error: REFERENCE_PRISE });
      }
    }
    if (typeof fields.name === 'string') {
      fields.name = fields.name.trim();
      if (!fields.name) return reply.status(400).send({ error: NOM_OBLIGATOIRE });
    }
    if ('comment' in fields) fields.comment = texteOuNull(fields.comment);

    // Écriture sur l'INSTANCE : c'est elle qui déclenche l'historique (hooks.service).
    await article.update(fields);
    logger.info('Article mis à jour.', { id: article.id, userId: request.user.id });
    reply.send(article);
  } catch (e) {
    if (e instanceof UniqueConstraintError) {
      return reply.status(409).send({ error: REFERENCE_PRISE });
    }
    logger.error('Erreur updateArticle.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function deleteArticle(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const article = await Article.findByPk(request.params.id);
    if (!article) return reply.status(404).send({ error: ARTICLE_INTROUVABLE });

    /* Suppression de l'INSTANCE, pas un `Article.destroy({ where })` : une suppression de masse
       ne déclenche aucun hook, et la fiche disparaîtrait sans que l'historique en garde
       l'instantané. */
    await article.destroy();
    logger.info('Article supprimé.', { id: request.params.id, userId: request.user.id });
    reply.status(204).send();
  } catch (e) {
    logger.error('Erreur deleteArticle.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}
