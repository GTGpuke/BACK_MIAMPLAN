// Les listes fixes et les bornes d'une recette : ses types de plat, ses unités, ses longueurs.
import { UNITES } from '../aliments/listes-aliment.service';

/* Chaque liste de valeurs a sa contrainte CHECK en base (script SQL des recettes) et son enum dans
   les schémas des routes, qui la lisent ici : une valeur ajoutée s'ajoute aussi à la contrainte,
   par un script passé AVANT le backend qui l'écrit. Le front en garde une copie, avec ses
   libellés (lib/recipe.ts). */

// Le type de plat (cahier des charges, §4.1) : entrée, salade, plat, accompagnement, dessert,
// petit-déjeuner, collation, sauce ou préparation de base.
export const TYPES_DE_PLAT = [
  'starter',
  'salad',
  'main',
  'side',
  'dessert',
  'breakfast',
  'snack',
  'base',
] as const;
export type TypeDePlat = (typeof TYPES_DE_PLAT)[number];

/* Les unités d'un ingrédient : les masses, qui se passent de conversion, les volumes, qui se
   déduisent de la densité de l'aliment (sa conversion « ml »), puis les unités propres à chaque
   aliment (services/aliments/listes-aliment.service.ts), « ml » compris. */
export const UNITES_RECETTE = ['g', 'kg', 'cl', 'l', ...UNITES] as const;
export type UniteRecette = (typeof UNITES_RECETTE)[number];

// Les longueurs des colonnes (models/Recipe.ts et suivants), et les bornes de la saisie.
export const TITRE_MAX = 255;
export const DESCRIPTION_MAX = 2000;
export const NOTE_MAX = 255;
export const ETAPE_MAX = 2000;
export const ETIQUETTE_MAX = 32;
export const ETIQUETTES_MAX = 12;
export const INGREDIENTS_MAX = 60;
export const ETAPES_MAX = 40;
export const PORTIONS_MAX = 100;
// Deux jours : une marinade ou un repos de pâte se comptent en heures, rarement davantage.
export const MINUTES_MAX = 2880;
export const JOURS_FRIGO_MAX = 30;
export const JOURS_CONGELATEUR_MAX = 365;
// Une quantité au plus : celle de la colonne DECIMAL(10,3).
export const QUANTITE_MAX = 1000000;
