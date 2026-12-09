// Schémas partagés par les fichiers de routes.

// Le corps de toute réponse d'erreur de l'API : { error: "..." }. Le front affiche ce motif.
export const errorSchema = { type: 'object', properties: { error: { type: 'string' } } };

/* La réponse à un refus de validation de schéma (app.ts). Le motif précis, qui nomme le champ,
   va au journal : il est en anglais et technique, et le front affiche ce qu'il reçoit. */
export const REQUETE_INVALIDE = 'Requête invalide : un champ est absent ou mal formé.';

// Les phrases d'erreur que renvoient plusieurs contrôleurs : écrites une seule fois.
export const ERREUR_INTERNE = 'Erreur interne du serveur.';
export const ADMIN_INTROUVABLE = 'Administrateur non trouvé.';
export const AUCUN_CHAMP_VALIDE = 'Aucun champ valide à mettre à jour.';

/* Le paramètre d'adresse d'une fiche (/:id). Les clés primaires sont des UUID : une autre valeur
   est refusée ici (400), avant le contrôleur. Sans ce contrôle, elle irait jusqu'à la base, qui
   lèverait une erreur de type, et une adresse mal recopiée répondrait 500.
   Un motif écrit en clair, et non « format: 'uuid' » : ce format accepte aussi la forme
   « urn:uuid:… », que la base refuserait. */
export const MOTIF_UUID =
  '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

export const idParamsSchema = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: MOTIF_UUID } },
};
