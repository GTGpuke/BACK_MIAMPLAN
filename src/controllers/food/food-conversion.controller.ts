// Conversions d'un aliment : ajout, modification, suppression.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { UniqueConstraintError } from 'sequelize';
import { Food, FoodConversion } from '../../models/index';
import { ERREUR_INTERNE } from '../../routes/schemas';
import type { Taille, Unite } from '../../services/aliments/listes-aliment.service';
import logger from '../../services/logger.service';
import { ALIMENT_INTROUVABLE } from './food.controller';

/* Une conversion appartient à son aliment : elle se cherche toujours par son identifiant ET celui
   de l'aliment de l'adresse, sans quoi une adresse recopiée modifierait la conversion d'un autre.
   Une conversion n'est l'historique de rien et rien ne s'en sert encore : elle se supprime pour
   de bon. */

export const CONVERSION_INTROUVABLE = 'Conversion non trouvée.';
export const CONVERSION_EXISTANTE =
  'Cet aliment a déjà une conversion pour cette unité : modifie-la plutôt.';
export const TAILLE_HORS_PIECE = 'Seule une pièce a une taille.';

type ParamsConversion = { id: string; conversionId: string };

// Le corps d'un ajout, tel que le schéma de la route l'a validé.
export interface CorpsConversion {
  unit: Unite;
  size?: Taille | null;
  grams: number;
}

function trouverConversion(params: ParamsConversion) {
  return FoodConversion.findOne({ where: { id: params.conversionId, id_food: params.id } });
}

export async function createFoodConversion(
  request: FastifyRequest<{ Params: { id: string }; Body: CorpsConversion }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const { unit, grams } = request.body;
    const size = request.body.size ?? null;
    if (size && unit !== 'piece') return reply.status(400).send({ error: TAILLE_HORS_PIECE });

    const food = await Food.findByPk(request.params.id);
    if (!food) return reply.status(404).send({ error: ALIMENT_INTROUVABLE });

    // L'index unique de la base reste le dernier filet, pour deux ajouts simultanés.
    if ((await FoodConversion.count({ where: { id_food: food.id, unit, size } })) > 0) {
      return reply.status(409).send({ error: CONVERSION_EXISTANTE });
    }

    const conversion = await FoodConversion.create({ id_food: food.id, unit, size, grams });
    logger.info('Conversion ajoutée.', {
      id: conversion.id,
      foodId: food.id,
      userId: request.user.id,
    });
    reply.status(201).send(conversion);
  } catch (e) {
    if (e instanceof UniqueConstraintError) {
      return reply.status(409).send({ error: CONVERSION_EXISTANTE });
    }
    logger.error('Erreur createFoodConversion.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function updateFoodConversion(
  request: FastifyRequest<{ Params: ParamsConversion; Body: { grams: number } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const conversion = await trouverConversion(request.params);
    if (!conversion) return reply.status(404).send({ error: CONVERSION_INTROUVABLE });

    await conversion.update({ grams: request.body.grams });
    logger.info('Conversion mise à jour.', { id: conversion.id, userId: request.user.id });
    reply.send(conversion);
  } catch (e) {
    logger.error('Erreur updateFoodConversion.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function deleteFoodConversion(
  request: FastifyRequest<{ Params: ParamsConversion }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const conversion = await trouverConversion(request.params);
    if (!conversion) return reply.status(404).send({ error: CONVERSION_INTROUVABLE });

    await conversion.destroy();
    logger.info('Conversion supprimée.', {
      id: request.params.conversionId,
      userId: request.user.id,
    });
    reply.status(204).send();
  } catch (e) {
    logger.error('Erreur deleteFoodConversion.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}
