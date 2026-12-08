// La lecture des fichiers XML de la table Ciqual de l'ANSES.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  COLONNES_NUTRITION,
  type ColonneNutrition,
  type ValeursNutrition,
} from '../aliments/listes-aliment.service';

/* La table Ciqual se publie en fichiers XML, un par sujet, datés de leur version :
   `alim_2025_11_03.xml` (les aliments et leur groupe) et `compo_2025_11_03.xml` (une valeur par
   aliment et par constituant) sont les deux seuls que l'import lit.

   Leurs enregistrements sont plats, un élément par champ, sans imbrication : une expression
   régulière les lit, sans bibliothèque XML. ⚠ Si l'ANSES change ce format, la lecture ÉCHOUE
   (LectureCiqualImpossible) au lieu de deviner : une valeur mal lue fausserait les calories de
   toutes les recettes qui s'en servent. */

// Les constituants lus, par leur code Ciqual (fichier const), et la colonne qui les reçoit.
const COLONNE_PAR_CONSTITUANT: Readonly<Record<string, ColonneNutrition>> = {
  '328': 'kcal_100g', // Énergie, règlement UE n° 1169/2011 (kcal/100 g)
  '25000': 'protein_100g', // Protéines, N x facteur de Jones
  '31000': 'carbs_100g', // Glucides
  '32000': 'sugars_100g', // Sucres
  '40000': 'fat_100g', // Lipides
  '40302': 'saturated_fat_100g', // AG saturés
  '34100': 'fiber_100g', // Fibres alimentaires
  '10004': 'salt_100g', // Sel chlorure de sodium
};

// La longueur de la colonne du nom (models/Food.ts).
const NOM_MAX = 255;

// Le nom du fichier des aliments, qui donne la version : alim_AAAA_MM_JJ.xml.
const MOTIF_FICHIER_ALIMENTS = /^alim_(\d{4})_(\d{2})_(\d{2})\.xml$/;

export interface AlimentCiqual {
  code: string;
  name: string;
  // Les codes de groupe de Ciqual (fichier alim_grp) : « 0401 », « 040102 ».
  sousGroupe: string;
  sousSousGroupe: string;
  valeurs: ValeursNutrition;
}

export interface TableCiqual {
  // La date des fichiers : « 2025-11-03 ».
  version: string;
  aliments: AlimentCiqual[];
}

// Une table qui ne se lit pas : le message dit pourquoi, à qui a lancé l'import.
export class LectureCiqualImpossible extends Error {}

// Les seules entités que les fichiers emploient. Un seul passage : « &amp;lt; » reste « &lt; ».
const ENTITES: Readonly<Record<string, string>> = {
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&amp;': '&',
};

function decoder(texte: string): string {
  return texte.replace(/&(?:lt|gt|quot|apos|amp);/g, (entite) => ENTITES[entite]);
}

// Les enregistrements <balise>…</balise> d'un fichier, chacun en champs texte sans espaces de bord.
function* enregistrements(texte: string, balise: string): Generator<Record<string, string>> {
  for (const [, contenu] of texte.matchAll(new RegExp(`<${balise}>([^]*?)</${balise}>`, 'g'))) {
    const champs: Record<string, string> = {};
    for (const [, nom, valeur] of contenu.matchAll(/<([A-Za-z_]+)>([^<]*)<\/\1>/g)) {
      champs[nom] = valeur.trim();
    }
    yield champs;
  }
}

// La base garde trois décimales : la comparaison avec une valeur déjà importée se fait sur elles.
function arrondir(valeur: number): number {
  return Math.round(valeur * 1000) / 1000;
}

/* Une valeur de Ciqual : « 12,5 », « - » (inconnue), « traces » ou « < 0,5 » (sous le seuil que
   le laboratoire sait mesurer). Inconnue, elle vaut null ; « traces » et « < x » comptent pour 0,
   leur part étant négligeable. Toute autre forme arrête l'import. */
function lireValeur(brut: string, code: string): number | null {
  const texte = decoder(brut);
  if (texte === '-') return null;
  if (texte === 'traces' || texte.startsWith('<')) return 0;
  if (!/^\d+(,\d+)?$/.test(texte)) {
    throw new LectureCiqualImpossible(`Valeur illisible pour l'aliment ${code} : « ${texte} ».`);
  }
  return arrondir(Number(texte.replace(',', '.')));
}

function valeursInconnues(): ValeursNutrition {
  return Object.fromEntries(
    COLONNES_NUTRITION.map((colonne) => [colonne, null])
  ) as ValeursNutrition;
}

// Les deux fichiers à lire, et la version qu'ils portent. Une seule version par dossier.
function trouverFichiers(dossier: string): { version: string; alim: string; compo: string } {
  let noms: string[];
  try {
    noms = readdirSync(dossier);
  } catch {
    throw new LectureCiqualImpossible(`Le dossier ${dossier} ne se lit pas.`);
  }
  const versions = noms.map((nom) => MOTIF_FICHIER_ALIMENTS.exec(nom)).filter((m) => m !== null);
  if (versions.length === 0) {
    throw new LectureCiqualImpossible(`Aucun fichier alim_AAAA_MM_JJ.xml dans ${dossier}.`);
  }
  if (versions.length > 1) {
    throw new LectureCiqualImpossible(
      `Plusieurs versions de Ciqual dans ${dossier} : n'en laisser qu'une.`
    );
  }
  const [alim, annee, mois, jour] = versions[0];
  const compo = `compo_${annee}_${mois}_${jour}.xml`;
  if (!noms.includes(compo)) {
    throw new LectureCiqualImpossible(`Le fichier ${compo} manque dans ${dossier}.`);
  }
  return {
    version: `${annee}-${mois}-${jour}`,
    alim: join(dossier, alim),
    compo: join(dossier, compo),
  };
}

// Lit la table Ciqual du dossier : ses aliments, chacun avec ses valeurs pour 100 g.
export function lireTableCiqual(dossier: string): TableCiqual {
  const fichiers = trouverFichiers(dossier);

  const aliments = new Map<string, AlimentCiqual>();
  for (const champs of enregistrements(readFileSync(fichiers.alim, 'utf8'), 'ALIM')) {
    const code = champs.alim_code;
    const name = decoder(champs.alim_nom_fr);
    if (!code || !name) {
      throw new LectureCiqualImpossible("Un aliment du fichier alim n'a pas de code ou de nom.");
    }
    if (name.length > NOM_MAX) {
      throw new LectureCiqualImpossible(
        `Le nom de l'aliment ${code} dépasse ${NOM_MAX} caractères.`
      );
    }
    aliments.set(code, {
      code,
      name,
      sousGroupe: champs.alim_ssgrp_code,
      sousSousGroupe: champs.alim_ssssgrp_code,
      valeurs: valeursInconnues(),
    });
  }

  for (const champs of enregistrements(readFileSync(fichiers.compo, 'utf8'), 'COMPO')) {
    const colonne = COLONNE_PAR_CONSTITUANT[champs.const_code];
    const aliment = aliments.get(champs.alim_code);
    if (colonne && aliment) aliment.valeurs[colonne] = lireValeur(champs.teneur, aliment.code);
  }

  return { version: fichiers.version, aliments: [...aliments.values()] };
}
