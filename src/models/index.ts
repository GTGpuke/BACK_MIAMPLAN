import Admin from './Admin';
import Article from './Article';
/* Historique des fiches. AUCUNE association n'est déclarée avec les tables suivies, et c'est un
   choix : la trace doit SURVIVRE à ce qu'elle décrit (cf. EntityHistory.ts). */
import EntityHistory from './EntityHistory';

/* POINT D'ENTRÉE UNIQUE DES MODÈLES. Tout le code importe les modèles d'ici, jamais du fichier
   d'un modèle : c'est ce module que les tests doublent, et c'est ici que les relations sont
   déclarées, une seule fois.

   Une relation se déclare des DEUX côtés, sous un titre, avec la clé étrangère écrite en clair :

   // ─── Commande ↔ LigneDeCommande ───────────────────────────────────────────
   Commande.hasMany(LigneDeCommande, { foreignKey: 'id_commande', as: 'lignes' });
   LigneDeCommande.belongsTo(Commande, { foreignKey: 'id_commande', as: 'commande' });

   Un alias (`as`) dont le code dépend se fige par un test de non-régression : le renommer ne
   casse rien de visible, la relation revient simplement vide. */

export { Admin, Article, EntityHistory };
