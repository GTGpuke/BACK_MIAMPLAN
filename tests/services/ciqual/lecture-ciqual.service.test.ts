import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LectureCiqualImpossible,
  lireTableCiqual,
} from '../../../src/services/ciqual/lecture-ciqual.service';

/* La lecture se vérifie sur de petits fichiers écrits comme ceux de l'ANSES (Ciqual 2025) : UTF-8
   avec BOM, fins de ligne CRLF, espaces autour des valeurs, éléments vides auto-fermants et
   entités XML. Chaque test écrit les siens dans un dossier temporaire, effacé ensuite. */

function fichierXml(balise: string, enregistrements: string[]): string {
  const corps = enregistrements.map((champs) => `   <${balise}>\r\n${champs}   </${balise}>\r\n`);
  return `﻿<?xml version="1.0" encoding="utf-8" ?>\r\n<TABLE>\r\n${corps.join('')}</TABLE>\r\n`;
}

function aliment(code: string, nom: string, sousGroupe = '0603', sousSousGroupe = '060303') {
  return [
    `      <alim_code> ${code} </alim_code>`,
    `      <alim_nom_fr> ${nom} </alim_nom_fr>`,
    '      <alim_nom_eng> Name </alim_nom_eng>',
    '      <alim_nom_sci missing=" " />',
    `      <alim_grp_code> ${sousGroupe.slice(0, 2)} </alim_grp_code>`,
    `      <alim_ssgrp_code> ${sousGroupe} </alim_ssgrp_code>`,
    `      <alim_ssssgrp_code> ${sousSousGroupe} </alim_ssssgrp_code>`,
    '',
  ].join('\r\n');
}

function valeur(code: string, constituant: string, teneur: string) {
  return [
    `      <alim_code> ${code} </alim_code>`,
    `      <const_code> ${constituant} </const_code>`,
    `      <teneur> ${teneur} </teneur>`,
    '      <min missing=" " />',
    '      <max missing=" " />',
    '      <code_confiance> D </code_confiance>',
    '',
  ].join('\r\n');
}

let dossier: string;

function ecrire(nom: string, contenu: string): void {
  writeFileSync(join(dossier, nom), contenu, 'utf8');
}

function ecrireTable(aliments: string[], valeurs: string[], version = '2025_11_03'): void {
  ecrire(`alim_${version}.xml`, fichierXml('ALIM', aliments));
  ecrire(`compo_${version}.xml`, fichierXml('COMPO', valeurs));
}

// Le message de l'erreur levée par la lecture.
function refus(): string {
  try {
    lireTableCiqual(dossier);
  } catch (e) {
    expect(e).toBeInstanceOf(LectureCiqualImpossible);
    return (e as Error).message;
  }
  throw new Error('La lecture devait échouer.');
}

beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'ciqual-'));
});

afterEach(() => {
  rmSync(dossier, { recursive: true, force: true });
});

describe('lireTableCiqual', () => {
  it('lit la version, les aliments, leurs groupes et leurs huit valeurs pour 100 g', () => {
    ecrireTable(
      [aliment('13000', 'Abricot, cru', '0204', '020401')],
      [
        valeur('13000', '328', '42,2'),
        valeur('13000', '25000', '0,81'),
        valeur('13000', '31000', '9,01'),
        valeur('13000', '32000', '6,8'),
        valeur('13000', '40000', '0,1'),
        valeur('13000', '40302', '0,019'),
        valeur('13000', '34100', '1,5'),
        valeur('13000', '10004', '0'),
      ]
    );
    // Les autres fichiers de la table, même datés, ne sont pas pris pour celui des aliments.
    ecrire('alim_grp_2025_11_03.xml', fichierXml('ALIM_GRP', []));

    expect(lireTableCiqual(dossier)).toEqual({
      version: '2025-11-03',
      aliments: [
        {
          code: '13000',
          name: 'Abricot, cru',
          sousGroupe: '0204',
          sousSousGroupe: '020401',
          valeurs: {
            kcal_100g: 42.2,
            protein_100g: 0.81,
            carbs_100g: 9.01,
            sugars_100g: 6.8,
            fat_100g: 0.1,
            saturated_fat_100g: 0.019,
            fiber_100g: 1.5,
            salt_100g: 0,
          },
        },
      ],
    });
  });

  it('décode les entités XML du nom, une seule fois', () => {
    ecrireTable(
      [aliment('2013', 'Jus d&apos;orange, &quot;frais&quot; &amp;lt; test')],
      [valeur('2013', '328', '44,8')]
    );

    expect(lireTableCiqual(dossier).aliments[0].name).toBe('Jus d\'orange, "frais" &lt; test');
  });

  /* « - » : la valeur est inconnue, ce qui n'est pas zéro. « traces » et « < x » : sous le seuil
     que le laboratoire sait mesurer, compté pour zéro. Un constituant absent du fichier est
     inconnu, lui aussi. */
  it('lit une valeur inconnue en null, des traces et « < x » en zéro, et arrondit à trois décimales', () => {
    ecrireTable(
      [aliment('1000', 'Pastis')],
      [
        valeur('1000', '328', '274'),
        valeur('1000', '25000', '-'),
        valeur('1000', '31000', 'traces'),
        valeur('1000', '32000', '&lt; 0,5'),
        valeur('1000', '40000', '&lt; 1'),
        valeur('1000', '40302', '0,000012'),
        valeur('1000', '34100', '12,34567'),
      ]
    );

    expect(lireTableCiqual(dossier).aliments[0].valeurs).toEqual({
      kcal_100g: 274,
      protein_100g: null,
      carbs_100g: 0,
      sugars_100g: 0,
      fat_100g: 0,
      saturated_fat_100g: 0,
      fiber_100g: 12.346,
      salt_100g: null,
    });
  });

  it('ignore les autres constituants, et les valeurs d’un aliment absent du fichier des aliments', () => {
    ecrireTable(
      [aliment('1000', 'Pastis')],
      [
        valeur('1000', '327', '1140'),
        valeur('1000', '400', 'n importe quoi'),
        valeur('9999', '328', '12'),
      ]
    );

    const { aliments } = lireTableCiqual(dossier);
    expect(aliments).toHaveLength(1);
    expect(aliments[0].valeurs.kcal_100g).toBeNull();
  });

  // Une forme inconnue arrête l'import plutôt que d'être devinée.
  it('refuse une valeur qu’il ne sait pas lire, en nommant l’aliment', () => {
    ecrireTable([aliment('1000', 'Pastis')], [valeur('1000', '328', '1.140')]);

    expect(refus()).toBe("Valeur illisible pour l'aliment 1000 : « 1.140 ».");
  });

  it('refuse un aliment sans code ou sans nom', () => {
    ecrireTable([aliment('1000', '')], []);

    expect(refus()).toBe("Un aliment du fichier alim n'a pas de code ou de nom.");
  });

  it('refuse un nom plus long que la colonne', () => {
    ecrireTable([aliment('1000', 'a'.repeat(256))], []);

    expect(refus()).toBe("Le nom de l'aliment 1000 dépasse 255 caractères.");
  });

  it('refuse un dossier qui ne se lit pas', () => {
    rmSync(dossier, { recursive: true, force: true });

    expect(refus()).toBe(`Le dossier ${dossier} ne se lit pas.`);
  });

  it('refuse un dossier sans fichier des aliments', () => {
    ecrire('compo_2025_11_03.xml', fichierXml('COMPO', []));

    expect(refus()).toBe(`Aucun fichier alim_AAAA_MM_JJ.xml dans ${dossier}.`);
  });

  it('refuse un dossier qui mêle deux versions', () => {
    ecrireTable([], [], '2025_11_03');
    ecrireTable([], [], '2020_07_07');

    expect(refus()).toBe(`Plusieurs versions de Ciqual dans ${dossier} : n'en laisser qu'une.`);
  });

  it('refuse une table dont le fichier des valeurs manque', () => {
    ecrire('alim_2025_11_03.xml', fichierXml('ALIM', []));
    ecrire('compo_2020_07_07.xml', fichierXml('COMPO', []));

    expect(refus()).toBe(`Le fichier compo_2025_11_03.xml manque dans ${dossier}.`);
  });
});
