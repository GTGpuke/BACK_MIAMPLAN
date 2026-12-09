// Recettes : liste, fiche, création, mise à jour.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Op, Sequelize, type Transaction, type WhereOptions } from 'sequelize';
import { Food, FoodConversion, Recipe, RecipeIngredient, RecipeStep } from '../../models/index';
import { AUCUN_CHAMP_VALIDE, ERREUR_INTERNE } from '../../routes/schemas';
import type { Taille } from '../../services/aliments/listes-aliment.service';
import sequelize from '../../services/db/database.service';
import { contientSansAccents } from '../../services/db/recherche.service';
import logger from '../../services/logger.service';
import type { TypeDePlat, UniteRecette } from '../../services/recettes/listes-recette.service';
import {
  type AlimentLu,
  alimentsAVerifier,
  allergenesDeLaRecette,
  type ConversionLue,
  grammesDeLaLigne,
  nutritionDeLaRecette,
  regimeDeLaRecette,
} from '../../services/recettes/nutrition-recette.service';
import {
  type LignesLisibles,
  tracerLignesDeRecette,
} from '../../services/recettes/trace-recette.service';
import { TAILLE_HORS_PIECE } from '../food/food-conversion.controller';

/* Une recette se rend avec ce qu'elle CONTIENT, calculé à la lecture (services/recettes) : le
   poids de chaque ingrédient, ses calories et ses macros, ses allergènes hérités et son régime.
   Ses ingrédients et ses étapes s'écrivent avec elle, dans une transaction : une liste reçue
   remplace la précédente en entier, une liste absente la laisse telle quelle. Aucune recette ne se
   supprime ici : la suppression passera par la corbeille (cahier des charges, §17.2). */

export const RECETTE_INTROUVABLE = 'Recette non trouvée.';
export const TITRE_OBLIGATOIRE = 'Le titre de la recette est obligatoire.';
export const TEMPS_ACTIF_TROP_LONG =
  'Le temps actif ne peut pas dépasser la préparation et la cuisson réunies.';
export const CONGELATEUR_SANS_CONGELATION =
  'Une durée au congélateur suppose une recette congelable.';
export const ALIMENT_INCONNU = "Un ingrédient vise un aliment qui n'existe pas.";
export const ETAPE_VIDE = 'Une étape ne peut pas être vide.';

// ─── Ce que le serveur reçoit ───────────────────────────────────────────────────

export interface CorpsIngredient {
  id_food: string;
  quantity: number;
  unit: UniteRecette;
  size?: Taille | null;
  note?: string | null;
}

export interface CorpsEtape {
  text: string;
  timer_minutes?: number | null;
}

// Le corps d'une création, tel que le schéma de la route l'a validé.
export interface CorpsRecette {
  title: string;
  description?: string | null;
  dish_type: TypeDePlat;
  servings: number;
  prep_minutes?: number | null;
  cook_minutes?: number | null;
  rest_minutes?: number | null;
  active_minutes?: number | null;
  fridge_days?: number | null;
  freezable?: boolean;
  freezer_days?: number | null;
  tags?: string[];
  ingredients?: CorpsIngredient[];
  steps?: CorpsEtape[];
}

export interface FiltresRecettes {
  page?: number;
  limit?: number;
  search?: string;
  dish_type?: TypeDePlat[];
  freezable?: boolean;
  max_minutes?: number;
  tag?: string;
}

// Les colonnes de la recette qu'une écriture peut porter, en plus de ses deux listes.
const CHAMPS_RECETTE = [
  'title',
  'description',
  'dish_type',
  'servings',
  'prep_minutes',
  'cook_minutes',
  'rest_minutes',
  'active_minutes',
  'fridge_days',
  'freezable',
  'freezer_days',
  'tags',
] as const;
const ALLOWED_UPDATE_FIELDS: readonly string[] = [...CHAMPS_RECETTE, 'ingredients', 'steps'];

// ─── Ce que le serveur lit ──────────────────────────────────────────────────────

type LigneChargee = RecipeIngredient & { food: Food & { conversions: FoodConversion[] } };
type RecetteChargee = Recipe & { ingredients: LigneChargee[]; steps: RecipeStep[] };

/* Les lignes se chargent à part (separate) : jointes à la recette, elles se multiplieraient
   entre elles, chaque ingrédient par chaque étape et chaque conversion. */
const LIGNES = {
  model: RecipeIngredient,
  as: 'ingredients',
  separate: true,
  order: [['position', 'ASC']] as [string, string][],
  include: [
    {
      model: Food,
      as: 'food',
      include: [{ model: FoodConversion, as: 'conversions', separate: true }],
    },
  ],
};
const ETAPES = {
  model: RecipeStep,
  as: 'steps',
  separate: true,
  order: [['position', 'ASC']] as [string, string][],
};

function chargerLaFiche(id: string) {
  return Recipe.findByPk(id, { include: [LIGNES, ETAPES] }) as Promise<RecetteChargee | null>;
}

// Le poids de chaque ligne, d'après les conversions de son aliment.
function lignesPesees(recette: RecetteChargee) {
  return recette.ingredients.map((ligne) => ({
    ligne,
    grams: grammesDeLaLigne(ligne, ligne.food.conversions as ConversionLue[]),
  }));
}

// ─── Ce que le serveur rend ─────────────────────────────────────────────────────

function champsDeLaRecette(recette: Recipe) {
  return Object.fromEntries(
    ['id', ...CHAMPS_RECETTE, 'created_at', 'updated_at'].map((champ) => [
      champ,
      recette.get(champ),
    ])
  );
}

// La fiche : la recette, ses lignes et ce qu'elle contient.
function ficheDeLaRecette(recette: RecetteChargee) {
  const pesees = lignesPesees(recette);
  const aliments = recette.ingredients.map((ligne) => ligne.food as unknown as AlimentLu);
  return {
    ...champsDeLaRecette(recette),
    ingredients: pesees.map(({ ligne, grams }) => ({
      id: ligne.id,
      id_food: ligne.id_food,
      food: { id: ligne.food.id, name: ligne.food.name, source: ligne.food.source },
      quantity: ligne.quantity,
      unit: ligne.unit,
      size: ligne.size,
      note: ligne.note,
      grams,
    })),
    steps: recette.steps.map((etape) => ({
      id: etape.id,
      text: etape.text,
      timer_minutes: etape.timer_minutes,
    })),
    nutrition: nutritionDeLaRecette(
      pesees.map(({ ligne, grams }) => ({ grams, food: ligne.food as unknown as AlimentLu })),
      recette.servings
    ),
    allergens: allergenesDeLaRecette(aliments),
    diet: regimeDeLaRecette(aliments),
    allergens_to_check: alimentsAVerifier(aliments),
  };
}

/* Une recette dans la liste : ses champs, et l'énergie d'une portion. Null quand aucun ingrédient
   n'a de poids connu (une recette sans ingrédient comprise) ; « complète » quand chaque
   ingrédient a son poids et son énergie. */
function resumeDeLaRecette(recette: RecetteChargee) {
  const pesees = lignesPesees(recette);
  const nutrition = nutritionDeLaRecette(
    pesees.map(({ ligne, grams }) => ({ grams, food: ligne.food as unknown as AlimentLu })),
    recette.servings
  );
  const aucunPoids = nutrition.missing_grams === pesees.length;
  return {
    ...champsDeLaRecette(recette),
    kcal_per_serving: aucunPoids ? null : nutrition.per_serving.kcal_100g,
    kcal_complete:
      !aucunPoids && nutrition.missing_grams === 0 && !nutrition.unknown.includes('kcal_100g'),
  };
}

// Les lignes sous la forme que garde l'historique : le nom de l'aliment, pas son identifiant.
function lignesLisibles(recette: RecetteChargee): LignesLisibles {
  return {
    ingredients: recette.ingredients.map((ligne) => ({
      food: ligne.food.name,
      quantity: Number(ligne.quantity),
      unit: ligne.unit,
      size: ligne.size,
      note: ligne.note,
    })),
    steps: recette.steps.map((etape) => ({ text: etape.text, timer_minutes: etape.timer_minutes })),
  };
}

// ─── Contrôles ──────────────────────────────────────────────────────────────────

// Un texte facultatif : sans espaces de bord, et null s'il ne reste rien.
function texteOuNull(texte: string | null | undefined): string | null {
  const propre = texte?.trim();
  return propre ? propre : null;
}

// Les étiquettes sans espaces de bord ni vides, chacune une seule fois, à la casse près.
function etiquettesPropres(etiquettes: readonly string[]): string[] {
  const vues = new Set<string>();
  const propres: string[] = [];
  for (const etiquette of etiquettes) {
    const propre = etiquette.trim();
    if (!propre || vues.has(propre.toLocaleLowerCase('fr'))) continue;
    vues.add(propre.toLocaleLowerCase('fr'));
    propres.push(propre);
  }
  return propres;
}

/* Les règles qui croisent plusieurs champs, sur l'état FINAL de la recette (pour une mise à jour,
   ce qui est reçu par-dessus ce qui existe). Rend le motif d'un refus, ou null. */
function controlerRecette(recette: {
  prep_minutes: number | null;
  cook_minutes: number | null;
  active_minutes: number | null;
  freezable: boolean;
  freezer_days: number | null;
}): string | null {
  const { prep_minutes, cook_minutes, active_minutes } = recette;
  if (active_minutes !== null && active_minutes > (prep_minutes ?? 0) + (cook_minutes ?? 0)) {
    return TEMPS_ACTIF_TROP_LONG;
  }
  if (recette.freezer_days !== null && !recette.freezable) return CONGELATEUR_SANS_CONGELATION;
  return null;
}

// Les lignes d'une écriture : chaque liste présente remplace celle de la recette.
interface Lignes {
  ingredients?: CorpsIngredient[];
  steps?: CorpsEtape[];
}

// Les lignes reçues, contrôlées et remises au propre ; ou le motif de leur refus.
async function lignesPropres(
  ingredients: readonly CorpsIngredient[] | undefined,
  etapes: readonly CorpsEtape[] | undefined
): Promise<{ erreur: string } | Lignes> {
  if (ingredients?.some((l) => l.size && l.unit !== 'piece')) return { erreur: TAILLE_HORS_PIECE };
  if (etapes?.some((e) => !e.text.trim())) return { erreur: ETAPE_VIDE };
  if (ingredients?.length) {
    const ids = [...new Set(ingredients.map((l) => l.id_food))];
    if ((await Food.count({ where: { id: ids } })) !== ids.length)
      return { erreur: ALIMENT_INCONNU };
  }
  return {
    ingredients: ingredients?.map((l) => ({
      id_food: l.id_food,
      quantity: l.quantity,
      unit: l.unit,
      size: l.size ?? null,
      note: texteOuNull(l.note),
    })),
    steps: etapes?.map((e) => ({ text: e.text.trim(), timer_minutes: e.timer_minutes ?? null })),
  };
}

/* Remplace les lignes d'une recette par celles reçues. Écriture de MASSE, permise ici : ni les
   ingrédients ni les étapes ne sont suivis par l'historique, leur trace s'écrit à part
   (trace-recette.service). */
async function remplacerLignes(
  idRecette: string,
  lignes: Lignes,
  transaction: Transaction
): Promise<void> {
  if (lignes.ingredients) {
    await RecipeIngredient.destroy({ where: { id_recipe: idRecette }, transaction });
    await RecipeIngredient.bulkCreate(
      lignes.ingredients.map((ligne, position) => ({
        ...ligne,
        size: ligne.size ?? null,
        note: ligne.note ?? null,
        id_recipe: idRecette,
        position,
      })),
      { transaction }
    );
  }
  if (lignes.steps) {
    await RecipeStep.destroy({ where: { id_recipe: idRecette }, transaction });
    await RecipeStep.bulkCreate(
      lignes.steps.map((etape, position) => ({
        text: etape.text,
        timer_minutes: etape.timer_minutes ?? null,
        id_recipe: idRecette,
        position,
      })),
      { transaction }
    );
  }
}

/* Les seules listes reçues qui diffèrent de celles de la recette. L'écran renvoie toute la recette
   à chaque enregistrement : une liste inchangée ne se réécrit pas, et ne date pas la recette. */
function lignesModifiees(recette: RecetteChargee, lignes: Lignes): Lignes {
  const ingredients = recette.ingredients.map((ligne) => ({
    id_food: ligne.id_food,
    quantity: Number(ligne.quantity),
    unit: ligne.unit,
    size: ligne.size,
    note: ligne.note,
  }));
  const etapes = recette.steps.map((etape) => ({
    text: etape.text,
    timer_minutes: etape.timer_minutes,
  }));
  const differe = (recues: unknown, actuelles: unknown) =>
    JSON.stringify(recues) !== JSON.stringify(actuelles);
  return {
    ingredients:
      lignes.ingredients && differe(lignes.ingredients, ingredients)
        ? lignes.ingredients
        : undefined,
    steps: lignes.steps && differe(lignes.steps, etapes) ? lignes.steps : undefined,
  };
}

// ─── Les routes ─────────────────────────────────────────────────────────────────

// Les recettes dont un ingrédient porte le terme cherché, sans casse ni accents.
async function recettesParIngredient(terme: string): Promise<string[]> {
  const lignes = await RecipeIngredient.findAll({
    attributes: ['id_recipe'],
    include: [
      { model: Food, as: 'food', attributes: [], where: contientSansAccents('food.name', terme) },
    ],
  });
  return [...new Set(lignes.map((ligne) => ligne.id_recipe))];
}

/* Liste paginée, triée par titre. La recherche porte sur le titre ET sur les ingrédients
   (« ce que j'ai : poireau ») ; les filtres sur un ou plusieurs types de plat, la congélation, le
   temps de préparation et de cuisson réunis (une recette sans aucun temps n'y répond pas) et une
   étiquette. */
export async function getAllRecipes(
  request: FastifyRequest<{ Querystring: FiltresRecettes }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const { dish_type, freezable, max_minutes, tag } = request.query;
    const page = request.query.page ?? 1;
    const limit = request.query.limit ?? 24;
    const search = request.query.search?.trim();

    const conditions: WhereOptions[] = [];
    if (search) {
      const parIngredient = await recettesParIngredient(search);
      conditions.push({
        [Op.or]: [contientSansAccents('title', search), { id: parIngredient }],
      });
    }
    if (dish_type?.length) conditions.push({ dish_type });
    if (freezable !== undefined) conditions.push({ freezable });
    if (max_minutes !== undefined) {
      conditions.push({
        [Op.or]: [{ prep_minutes: { [Op.ne]: null } }, { cook_minutes: { [Op.ne]: null } }],
      });
      conditions.push(
        Sequelize.where(
          Sequelize.literal('COALESCE(prep_minutes, 0) + COALESCE(cook_minutes, 0)'),
          { [Op.lte]: max_minutes }
        )
      );
    }
    if (tag) conditions.push({ tags: { [Op.contains]: [tag] } });
    const where = { [Op.and]: conditions };

    const [total, recettes] = await Promise.all([
      Recipe.count({ where }),
      Recipe.findAll({
        where,
        include: [LIGNES],
        // L'identifiant départage deux titres égaux : une ligne ne change pas de page d'un appel à l'autre.
        order: [
          ['title', 'ASC'],
          ['id', 'ASC'],
        ],
        limit,
        offset: (page - 1) * limit,
      }) as Promise<RecetteChargee[]>,
    ]);

    reply.send({ data: recettes.map(resumeDeLaRecette), total, page, limit });
  } catch (e) {
    logger.error('Erreur getAllRecipes.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function getRecipeById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const recette = await chargerLaFiche(request.params.id);
    if (!recette) return reply.status(404).send({ error: RECETTE_INTROUVABLE });
    reply.send(ficheDeLaRecette(recette));
  } catch (e) {
    logger.error('Erreur getRecipeById.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function createRecipe(
  request: FastifyRequest<{ Body: CorpsRecette }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const corps = request.body;
    // Le schéma refuse une chaîne vide, pas une chaîne d'espaces : c'est ici qu'elle s'arrête.
    const title = corps.title.trim();
    if (!title) return reply.status(400).send({ error: TITRE_OBLIGATOIRE });

    const champs = {
      title,
      description: texteOuNull(corps.description),
      dish_type: corps.dish_type,
      servings: corps.servings,
      prep_minutes: corps.prep_minutes ?? null,
      cook_minutes: corps.cook_minutes ?? null,
      rest_minutes: corps.rest_minutes ?? null,
      active_minutes: corps.active_minutes ?? null,
      fridge_days: corps.fridge_days ?? null,
      freezable: corps.freezable ?? false,
      freezer_days: corps.freezer_days ?? null,
      tags: etiquettesPropres(corps.tags ?? []),
    };
    const refus = controlerRecette(champs);
    if (refus) return reply.status(400).send({ error: refus });
    const lignes = await lignesPropres(corps.ingredients ?? [], corps.steps ?? []);
    if ('erreur' in lignes) return reply.status(400).send({ error: lignes.erreur });

    const id = await sequelize.transaction(async (transaction) => {
      const recette = await Recipe.create(champs, { transaction });
      await remplacerLignes(recette.id, lignes, transaction);
      return recette.id;
    });

    logger.info('Recette créée.', { id, userId: request.user.id });
    reply.status(201).send(ficheDeLaRecette((await chargerLaFiche(id)) as RecetteChargee));
  } catch (e) {
    logger.error('Erreur createRecipe.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}

export async function updateRecipe(
  request: FastifyRequest<{ Params: { id: string }; Body: Partial<CorpsRecette> }>,
  reply: FastifyReply
): Promise<void> {
  try {
    const recette = await chargerLaFiche(request.params.id);
    if (!recette) return reply.status(404).send({ error: RECETTE_INTROUVABLE });

    const recu: Partial<CorpsRecette> = Object.fromEntries(
      Object.entries(request.body).filter(([key]) => ALLOWED_UPDATE_FIELDS.includes(key))
    );
    if (!Object.keys(recu).length) return reply.status(400).send({ error: AUCUN_CHAMP_VALIDE });

    const champs: Record<string, unknown> = Object.fromEntries(
      CHAMPS_RECETTE.filter((champ) => champ in recu).map((champ) => [champ, recu[champ]])
    );
    if ('title' in champs) {
      champs.title = String(champs.title).trim();
      if (!champs.title) return reply.status(400).send({ error: TITRE_OBLIGATOIRE });
    }
    if ('description' in champs) champs.description = texteOuNull(recu.description);
    if ('tags' in champs) champs.tags = etiquettesPropres(champs.tags as string[]);

    const finale = { ...champsDeLaRecette(recette), ...champs } as Parameters<
      typeof controlerRecette
    >[0];
    const refus = controlerRecette(finale);
    if (refus) return reply.status(400).send({ error: refus });
    const recues = await lignesPropres(recu.ingredients, recu.steps);
    if ('erreur' in recues) return reply.status(400).send({ error: recues.erreur });
    const lignes = lignesModifiees(recette, recues);

    const avant = lignesLisibles(recette);
    await sequelize.transaction(async (transaction) => {
      recette.set(champs);
      /* Des lignes changées modifient la recette : sa date de modification suit. Par save() et non
         update() : update() n'écrit que les champs qu'il reçoit, et n'écrirait rien ici. */
      if (lignes.ingredients || lignes.steps) recette.changed('updated_at', true);
      await recette.save({ transaction });
      await remplacerLignes(recette.id, lignes, transaction);
    });

    const apres = (await chargerLaFiche(recette.id)) as RecetteChargee;
    tracerLignesDeRecette(recette.id, avant, lignesLisibles(apres));
    logger.info('Recette mise à jour.', { id: recette.id, userId: request.user.id });
    reply.send(ficheDeLaRecette(apres));
  } catch (e) {
    logger.error('Erreur updateRecipe.', { error: e });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}
