/* Longueurs maximales des champs d'identification, partagées par les routes de connexion, de mot
   de passe oublié et de profil.
   Sans elles, une route PUBLIQUE accepterait une chaîne d'un mégaoctet : chaque adresse inconnue
   resterait en mémoire dans le compteur de connexion pendant 15 minutes et partirait dans les
   journaux, et un millier de requêtes suffiraient à remplir la mémoire ou le disque. Les bornes
   sont larges : aucune saisie légitime ne les atteint. */

// La longueur maximale d'une adresse électronique utilisable (RFC 5321).
export const EMAIL_MAX = 254;

// Le nom d'une personne : la longueur de sa colonne.
export const NOM_MAX = 255;

// Bien au-delà des 72 octets que bcrypt lit réellement.
export const MOT_DE_PASSE_MAX = 128;

// Un jeton de réinitialisation fait environ 250 caractères.
export const JETON_MAX = 1024;
