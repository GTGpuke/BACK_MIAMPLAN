// Les allergènes et le régime qu'un aliment Ciqual reçoit d'après son groupe, à son import.
import type { Allergene, MarqueurRegime } from '../aliments/listes-aliment.service';

/* Ciqual ne dit rien des allergènes. Comme le prévoit le cahier des charges (§4.3), l'import les
   PROPOSE d'après le groupe de l'aliment, puis la personne les vérifie, aliment par aliment ; tant
   qu'elle ne l'a pas fait, la fiche les dit « à vérifier » (allergens_checked_at).

   La règle : un groupe ne reçoit que ce que son nom même impose (un fromage contient du lait, un
   pain du gluten). Dans le doute, l'allergène est POSÉ plutôt qu'omis : un invité allergique ne
   doit pas recevoir un plat qui le contient. Les charcuteries sont ainsi toutes marquées « porc »,
   les mollusques et crustacés, réunis dans un même groupe, reçoivent les deux allergènes, et les
   fruits à coque ceux de l'arachide et du sésame : à retirer à la main là où c'est faux. Un
   groupe qui ne tranche rien (plat composé, sauce, farine) ne reçoit rien : ses aliments restent
   à compléter à la main.

   Les codes sont ceux du fichier alim_grp de Ciqual 2025. */

interface Proposition {
  allergens: Allergene[];
  diet_markers: MarqueurRegime[];
}

const AUCUNE: Proposition = { allergens: [], diet_markers: [] };
const GLUTEN: Proposition = { allergens: ['gluten'], diet_markers: [] };
const VIANDE: Proposition = { allergens: [], diet_markers: ['meat', 'animal_product'] };
const PORC: Proposition = { allergens: [], diet_markers: ['meat', 'pork', 'animal_product'] };
const POISSON: Proposition = { allergens: ['fish'], diet_markers: ['fish', 'animal_product'] };
const LAIT: Proposition = { allergens: ['milk'], diet_markers: ['animal_product'] };
const FRUITS_DE_MER: Proposition = {
  allergens: ['crustaceans', 'molluscs'],
  diet_markers: ['fish', 'animal_product'],
};

// Par sous-groupe (quatre chiffres).
const PAR_SOUS_GROUPE: Readonly<Record<string, Proposition>> = {
  '0104': GLUTEN, // pizzas, tartes et crêpes salées
  '0105': GLUTEN, // sandwichs
  '0106': GLUTEN, // feuilletées et autres entrées
  // Fruits à coque et graines oléagineuses : le groupe mêle aussi les cacahuètes et le sésame.
  '0205': { allergens: ['peanuts', 'nuts', 'sesame'], diet_markers: [] },
  '0302': GLUTEN, // pains et assimilés
  '0305': GLUTEN, // pâtes à tarte
  '0401': VIANDE, // viandes cuites
  '0402': VIANDE, // viandes crues
  '0403': PORC, // charcuteries
  '0404': VIANDE, // autres produits à base de viande
  '0405': POISSON, // poissons cuits
  '0406': POISSON, // poissons crus
  '0407': FRUITS_DE_MER, // mollusques et crustacés cuits
  '0408': FRUITS_DE_MER, // mollusques et crustacés crus
  '0409': POISSON, // produits à base de poissons et produits de la mer
  '0410': { allergens: ['eggs'], diet_markers: ['animal_product'] }, // oeufs
  '0501': LAIT, // laits
  '0502': LAIT, // produits laitiers frais
  '0503': LAIT, // fromages
  '0504': LAIT, // crèmes et spécialités à base de crème
  '0705': GLUTEN, // viennoiseries
  '0706': GLUTEN, // biscuits sucrés
  '0709': GLUTEN, // gâteaux et pâtisseries
  '0801': LAIT, // glaces
  '0901': LAIT, // beurres
  '0904': POISSON, // huiles de poissons
};

// Par sous-sous-groupe (six chiffres) : il l'emporte sur son sous-groupe.
const PAR_SOUS_SOUS_GROUPE: Readonly<Record<string, Proposition>> = {
  '010301': VIANDE, // plats de viande sans garniture
  '010302': VIANDE, // plats de viande et féculents
  '010303': VIANDE, // plats de viande et légumes/légumineuses
  '010304': POISSON, // plats de poisson sans garniture
  '010305': POISSON, // plats de poisson et féculents
  '010308': LAIT, // plats de fromage
  '040102': PORC, // viandes cuites : porc
  '040202': PORC, // viandes crues : porc
  '040307': AUCUNE, // quenelles : de poisson, de volaille ou nature
  '040309': AUCUNE, // alternatives végétales aux charcuteries
  '050205': AUCUNE, // desserts végétaux
  '050306': AUCUNE, // alternatives végétales aux fromages
  '060204': LAIT, // boissons rafraîchissantes lactées
};

// Les allergènes et le régime proposés pour un aliment de ce groupe ; aucun si le groupe ne tranche pas.
export function propositionDuGroupe(sousGroupe: string, sousSousGroupe: string): Proposition {
  return PAR_SOUS_SOUS_GROUPE[sousSousGroupe] ?? PAR_SOUS_GROUPE[sousGroupe] ?? AUCUNE;
}
