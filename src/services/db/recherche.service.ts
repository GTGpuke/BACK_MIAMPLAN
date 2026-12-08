// Le motif d'une recherche « contient », pour un ILIKE de PostgreSQL.

/* Le terme est cherché TEL QU'IL EST SAISI, n'importe où dans la valeur. « % » et « _ » sont les
   jokers de LIKE : laissés tels quels, « AB_12 » trouverait aussi « AB-12 », et « % » ramènerait
   tout. Ils sont échappés par l'antislash, le caractère d'échappement par défaut de LIKE, qui
   s'échappe donc lui aussi. Sequelize transmet l'antislash tel quel à PostgreSQL. */
export function motifContenant(terme: string): string {
  return `%${terme.replace(/[\\%_]/g, '\\$&')}%`;
}
