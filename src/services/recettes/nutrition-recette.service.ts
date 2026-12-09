// Ce qu'une recette contient : le poids de chaque ingrédient, ses calories et ses macros, ses
// allergènes hérités et son régime.
import {
  ALLERGENES,
  type Allergene,
  COLONNES_NUTRITION,
  type ColonneNutrition,
  type MarqueurRegime,
  type Taille,
} from '../aliments/listes-aliment.service';
import type { UniteRecette } from './listes-recette.service';

/* Tout se CALCULE à la lecture, rien ne se stocke : un aliment personnel corrigé, une conversion
   confirmée changent aussitôt les recettes qui l'emploient (cahier des charges, §5.1).
   Le calcul se fait en décimal, sans arrondi : c'est l'écran qui arrondit à l'affichage (§17.5).
   Les DECIMAL de la base arrivent en chaîne : chaque valeur passe par Number() avant de compter. */

// Une conversion d'aliment, telle que la base la rend (models/FoodConversion.ts).
export interface ConversionLue {
  unit: string;
  size: string | null;
  grams: number | string;
}

// Ce que le calcul lit d'un aliment (models/Food.ts).
export type AlimentLu = { name: string } & Record<ColonneNutrition, number | string | null> & {
    allergens: Allergene[];
    diet_markers: MarqueurRegime[];
    allergens_checked_at: Date | null;
  };

// Une ligne d'ingrédient, telle que la base la rend (models/RecipeIngredient.ts).
export interface LigneLue {
  quantity: number | string;
  unit: UniteRecette;
  size: Taille | null;
}

// Le volume en millilitres des unités qui en sont un : la densité de l'aliment en donne le poids.
const MILLILITRES: Partial<Record<UniteRecette, number>> = { cl: 10, l: 1000, tsp: 5, tbsp: 15 };

function grammesPar(conversions: readonly ConversionLue[], unit: string, size: string | null) {
  const trouvee = conversions.find((c) => c.unit === unit && (c.size ?? null) === size);
  return trouvee ? Number(trouvee.grams) : null;
}

/* Le poids, en grammes, d'une ligne d'ingrédient ; null quand l'aliment n'a pas la conversion de
   cette unité, et que l'écran doit la demander (§5.6). Dans l'ordre :
     • g et kg n'ont besoin de rien ;
     • une cuillère se cherche d'abord telle quelle (« 1 c. à s. d'huile = 13 g »), sinon par la
       densité, comme cl et l ;
     • une pièce d'une taille donnée retombe, à défaut, sur la pièce sans taille de l'aliment ;
     • toute autre unité veut sa conversion. */
export function grammesDeLaLigne(
  ligne: LigneLue,
  conversions: readonly ConversionLue[]
): number | null {
  const quantite = Number(ligne.quantity);
  if (ligne.unit === 'g') return quantite;
  if (ligne.unit === 'kg') return quantite * 1000;

  const directe =
    grammesPar(conversions, ligne.unit, ligne.size) ??
    (ligne.unit === 'piece' && ligne.size ? grammesPar(conversions, 'piece', null) : null);
  if (directe !== null) return quantite * directe;

  const millilitres = MILLILITRES[ligne.unit];
  const densite = grammesPar(conversions, 'ml', null);
  if (millilitres === undefined || densite === null) return null;
  return quantite * millilitres * densite;
}

export type Valeurs = Record<ColonneNutrition, number>;

export interface NutritionDeLaRecette {
  total: Valeurs;
  per_serving: Valeurs;
  // Le nombre d'ingrédients dont le poids manque : ils ne comptent pas dans les totaux.
  missing_grams: number;
  // Les valeurs qu'au moins un ingrédient pesé ne connaît pas (« - » dans Ciqual) : à minima.
  unknown: ColonneNutrition[];
}

function valeursAZero(): Valeurs {
  return Object.fromEntries(COLONNES_NUTRITION.map((colonne) => [colonne, 0])) as Valeurs;
}

// Les totaux de la recette et ceux d'une portion, d'après les lignes et leur poids.
export function nutritionDeLaRecette(
  lignes: ReadonlyArray<{ grams: number | null; food: AlimentLu }>,
  portions: number
): NutritionDeLaRecette {
  const total = valeursAZero();
  const inconnues = new Set<ColonneNutrition>();
  let sansPoids = 0;

  for (const { grams, food } of lignes) {
    if (grams === null) {
      sansPoids += 1;
      continue;
    }
    for (const colonne of COLONNES_NUTRITION) {
      const pour100g = food[colonne];
      if (pour100g === null) inconnues.add(colonne);
      else total[colonne] += (Number(pour100g) * grams) / 100;
    }
  }

  const parPortion = Object.fromEntries(
    COLONNES_NUTRITION.map((colonne) => [colonne, total[colonne] / portions])
  ) as Valeurs;
  return {
    total,
    per_serving: parPortion,
    missing_grams: sansPoids,
    unknown: COLONNES_NUTRITION.filter((colonne) => inconnues.has(colonne)),
  };
}

/* Les allergènes de la recette, hérités de ses aliments, avec leur origine : « contient du lait,
   via le parmesan » (§4.3). Dans l'ordre du règlement ; chaque aliment n'est cité qu'une fois. */
export function allergenesDeLaRecette(
  aliments: readonly AlimentLu[]
): Array<{ allergen: Allergene; via: string[] }> {
  return ALLERGENES.map((allergen) => ({
    allergen,
    via: [...new Set(aliments.filter((a) => a.allergens.includes(allergen)).map((a) => a.name))],
  })).filter(({ via }) => via.length > 0);
}

/* Les régimes se DÉDUISENT des marqueurs des aliments (§4.3) : végétarien sans viande ni poisson,
   végan sans aucun produit d'origine animale, sans porc. Une recette sans ingrédient les a tous. */
export function regimeDeLaRecette(aliments: readonly AlimentLu[]) {
  const porte = (marqueur: MarqueurRegime) =>
    aliments.some((a) => a.diet_markers.includes(marqueur));
  return {
    vegetarian: !porte('meat') && !porte('fish'),
    vegan: !porte('animal_product'),
    pork_free: !porte('pork'),
  };
}

// Les aliments dont les allergènes et le régime sont encore « à vérifier » : la fiche les nomme.
export function alimentsAVerifier(aliments: readonly AlimentLu[]): string[] {
  return [...new Set(aliments.filter((a) => a.allergens_checked_at === null).map((a) => a.name))];
}
