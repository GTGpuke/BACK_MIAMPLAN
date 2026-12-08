// Le motif d'une recherche « contient », pour un ILIKE de PostgreSQL, et sa variante sans accents.
import { Op, Sequelize, type WhereOptions } from 'sequelize';

/* Le terme est cherché TEL QU'IL EST SAISI, n'importe où dans la valeur. « % » et « _ » sont les
   jokers de LIKE : laissés tels quels, « AB_12 » trouverait aussi « AB-12 », et « % » ramènerait
   tout. Ils sont échappés par l'antislash, le caractère d'échappement par défaut de LIKE, qui
   s'échappe donc lui aussi. Sequelize transmet l'antislash tel quel à PostgreSQL. */
export function motifContenant(terme: string): string {
  return `%${terme.replace(/[\\%_]/g, '\\$&')}%`;
}

/* Les lettres accentuées et leur lettre de base, pour une recherche qui ignore les accents
   (« creme » trouve « Crème »), sans l'extension unaccent de PostgreSQL. La même table transforme
   le terme ici et la colonne dans la requête (translate) : les deux côtés se comparent après la
   même transformation. Une lettre absente de la table reste telle quelle des deux côtés. */
const ACCENTUEES = 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿ';
const DE_BASE = 'aaaaaaceeeeiiiinooooouuuuyy';

// Le texte en minuscules, chaque lettre accentuée de la table remplacée par sa lettre de base.
function sansAccents(texte: string): string {
  return [...texte.toLowerCase()]
    .map((lettre) => {
      const position = ACCENTUEES.indexOf(lettre);
      return position === -1 ? lettre : DE_BASE[position];
    })
    .join('');
}

// La condition « la colonne contient le terme », sans tenir compte ni de la casse ni des accents.
export function contientSansAccents(colonne: string, terme: string): WhereOptions {
  return Sequelize.where(
    Sequelize.fn('translate', Sequelize.fn('lower', Sequelize.col(colonne)), ACCENTUEES, DE_BASE),
    { [Op.like]: motifContenant(sansAccents(terme)) }
  );
}
