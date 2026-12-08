// Les listes fixes d'un aliment : ses valeurs nutritionnelles, sa source, ses allergènes, son
// régime, ses unités.

/* Chaque liste de valeurs a sa contrainte CHECK en base (script SQL des aliments) et son enum dans
   les schémas des routes, qui la lisent ici : une valeur ajoutée s'ajoute aussi à la contrainte,
   par un script passé AVANT le backend qui l'écrit. Le front en garde une copie, avec ses
   libellés (lib/food.ts). */

// Les colonnes des valeurs nutritionnelles, toutes pour 100 g (models/Food.ts).
export const COLONNES_NUTRITION = [
  'kcal_100g',
  'protein_100g',
  'carbs_100g',
  'sugars_100g',
  'fat_100g',
  'saturated_fat_100g',
  'fiber_100g',
  'salt_100g',
] as const;
export type ColonneNutrition = (typeof COLONNES_NUTRITION)[number];
export type ValeursNutrition = Record<ColonneNutrition, number | null>;

// D'où vient un aliment : la table Ciqual de l'ANSES, ou une saisie de la personne.
const SOURCES = ['ciqual', 'personal'] as const;
export type Source = (typeof SOURCES)[number];

/* Les 14 allergènes à déclaration obligatoire en Europe (règlement UE n° 1169/2011, annexe II),
   dans l'ordre de l'annexe. */
export const ALLERGENES = [
  'gluten',
  'crustaceans',
  'eggs',
  'fish',
  'peanuts',
  'soy',
  'milk',
  'nuts',
  'celery',
  'mustard',
  'sesame',
  'sulphites',
  'lupin',
  'molluscs',
] as const;
export type Allergene = (typeof ALLERGENES)[number];

/* Les marqueurs de régime, dont les régimes se déduisent : végétarien (ni viande ni poisson),
   végan (aucun produit d'origine animale), sans porc. « fish » couvre aussi les fruits de mer. */
export const MARQUEURS_REGIME = ['meat', 'pork', 'fish', 'animal_product'] as const;
export type MarqueurRegime = (typeof MARQUEURS_REGIME)[number];

/* Les unités qui se convertissent en grammes, aliment par aliment (cahier des charges, §5.6).
   « ml » porte la densité, le poids d'un millilitre : les centilitres et les litres s'en
   déduisent. Les grammes et les kilos n'ont besoin d'aucune conversion. */
export const UNITES = [
  'ml',
  'tsp',
  'tbsp',
  'piece',
  'slice',
  'bunch',
  'can',
  'packet',
  'sachet',
  'pinch',
  'drizzle',
  'handful',
] as const;
export type Unite = (typeof UNITES)[number];

// La taille d'une pièce (un petit oignon, un gros œuf) : seule l'unité « piece » en a une.
export const TAILLES = ['small', 'medium', 'large'] as const;
export type Taille = (typeof TAILLES)[number];
