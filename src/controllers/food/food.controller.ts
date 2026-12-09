// Aliments : liste, fiche, création d'un aliment personnel, mise à jour.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Order } from 'sequelize';
import { Food, FoodConversion } from '../../models/index';
import { AUCUN_CHAMP_VALIDE, ERREUR_INTERNE } from '../../routes/schemas';
import {
  ALLERGENES,
  type Allergene,
  COLONNES_NUTRITION,
  MARQUEURS_REGIME,
  type MarqueurRegime,
  type ValeursNutrition,
} from '../../services/aliments/listes-aliment.service';
import { contientSansAccents } from '../../services/db/recherche.service';
import logger from '../../services/logger.service';

/* Un aliment Ciqual garde les valeurs de la table de l'ANSES : seuls ses allergènes et son régime,
   que l'import a seulement PROPOSÉS, se modifient. Un aliment personnel se modifie en entier.
   Toute écriture des allergènes ou du régime les date comme vérifiés (allergens_checked_at) : la
   personne les a eus sous les yeux. Aucun aliment ne se supprime ici : la suppression passera par
   la corbeille (cahier des charges, §17.2). */

export const ALIMENT_INTROUVABLE = 'Aliment non trouvé.';
export const VALEURS_CIQUAL =
  "Les valeurs d'un aliment Ciqual viennent de la table de l'ANSES : seuls ses allergènes et son régime se modifient.";
const NOM_OBLIGATOIRE = "Le nom de l'aliment est obligatoire.";

// Les allergènes et le régime : les seuls champs qu'un aliment Ciqual laisse modifier.
const CHAMPS_REGIME = ['allergens', 'diet_markers'];
// Les seuls champs qu'une mise à jour peut écrire.
const ALLOWED_UPDATE_FIELDS = ['name', ...COLONNES_NUTRITION, ...CHAMPS_REGIME];

// La fiche se rend avec ses conversions, dans l'ordre où elles ont été ajoutées.
const AVEC_CONVERSIONS = {
  include: [{ model: FoodConversion, as: 'conversions' }],
  order: [
    ['conversions', 'created_at', 'ASC'],
    ['conversions', 'id', 'ASC'],
  ] as Order,
};

// Une liste reçue, remise dans l'ordre de référence : la fiche les affiche toujours de même.
function dansLOrdre<T extends string>(liste: readonly T[], reference: readonly T[]): T[] {
  return reference.filter((valeur) => liste.includes(valeur));
}

// Liste paginée, triée par nom. Recherche facultative sur le nom, sans casse ni accents.
export async function getAllFoods(
  request: FastifyRequest<{ Querystring: { page?: number; limit?: number; search?: string } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const page = request.query.page ?? 1;
    const limit = request.query.limit ?? 25;
    const search = request.query.search?.trim();

    const { count, rows } = await Food.findAndCountAll({
      where: search ? contientSansAccents('name', search) : undefined,
      // L'identifiant départage deux noms égaux : une ligne ne change pas de page d'un appel à l'autre.
      order: [
        ['name', 'ASC'],
        ['id', 'ASC'],
      ],
      limit,
      offset: (page - 1) * limit,
    });

    reply.send({ data: rows, total: count, page, limit });
  } catch (e) {
    logger.error('Erreur getAllFoods.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function getFoodById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const food = await Food.findByPk(request.params.id, AVEC_CONVERSIONS);
    if (!food) return reply.status(404).send({ error: ALIMENT_INTROUVABLE });
    reply.send(food);
  } catch (e) {
    logger.error('Erreur getFoodById.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

// Le corps d'une création, tel que le schéma de la route l'a validé.
export type CorpsCreationAliment = { name: string } & Partial<ValeursNutrition> & {
    allergens?: Allergene[];
    diet_markers?: MarqueurRegime[];
  };

export async function createFood(
  request: FastifyRequest<{ Body: CorpsCreationAliment }>,
  reply: FastifyReply
): Promise<void> {
  try {
    // Le schéma refuse une chaîne vide, pas une chaîne d'espaces : c'est ici qu'elle s'arrête.
    const name = request.body.name.trim();
    if (!name) return reply.status(400).send({ error: NOM_OBLIGATOIRE });

    const valeurs = Object.fromEntries(
      COLONNES_NUTRITION.map((colonne) => [colonne, request.body[colonne] ?? null])
    ) as ValeursNutrition;

    // Saisis par la personne, les allergènes et le régime sont vérifiés dès la création.
    const food = await Food.create({
      name,
      source: 'personal',
      ...valeurs,
      allergens: dansLOrdre(request.body.allergens ?? [], ALLERGENES),
      diet_markers: dansLOrdre(request.body.diet_markers ?? [], MARQUEURS_REGIME),
      allergens_checked_at: new Date(),
    });

    logger.info('Aliment créé.', { id: food.id, userId: request.user.id });
    // Un aliment neuf n'a encore aucune conversion : la fiche la rend vide, comme à la lecture.
    reply.status(201).send({ ...food.toJSON(), conversions: [] });
  } catch (e) {
    logger.error('Erreur createFood.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function updateFood(
  request: FastifyRequest<{ Params: { id: string }; Body: Record<string, unknown> }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const food = await Food.findByPk(request.params.id, AVEC_CONVERSIONS);
    if (!food) return reply.status(404).send({ error: ALIMENT_INTROUVABLE });

    const fields: Record<string, unknown> = Object.fromEntries(
      Object.entries(request.body).filter(([key]) => ALLOWED_UPDATE_FIELDS.includes(key))
    );
    if (!Object.keys(fields).length) {
      return reply.status(400).send({ error: AUCUN_CHAMP_VALIDE });
    }
    if (food.source === 'ciqual' && Object.keys(fields).some((k) => !CHAMPS_REGIME.includes(k))) {
      return reply.status(400).send({ error: VALEURS_CIQUAL });
    }

    if (typeof fields.name === 'string') {
      fields.name = fields.name.trim();
      if (!fields.name) return reply.status(400).send({ error: NOM_OBLIGATOIRE });
    }
    if (Array.isArray(fields.allergens)) {
      fields.allergens = dansLOrdre(fields.allergens, ALLERGENES);
    }
    if (Array.isArray(fields.diet_markers)) {
      fields.diet_markers = dansLOrdre(fields.diet_markers, MARQUEURS_REGIME);
    }
    if (CHAMPS_REGIME.some((champ) => champ in fields)) {
      fields.allergens_checked_at = new Date();
    }

    await food.update(fields);
    logger.info('Aliment mis à jour.', { id: food.id, userId: request.user.id });
    reply.send(food);
  } catch (e) {
    logger.error('Erreur updateFood.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}
