/* Doublures d'INSTANCES de modèles pour les tests d'intégration HTTP.

   Les doublures du banc (harness.ts) remplacent les MÉTHODES DE CLASSE (findByPk, findAll…) ; ce
   qu'elles renvoient doit se comporter comme une instance Sequelize, car les contrôleurs y
   accèdent de trois façons : lecture directe des colonnes (`article.id`), sérialisation par
   `toJSON()` (c'est elle que la réponse traverse) et écriture (`update()` / `destroy()`).

   La sérialisation est le vrai sujet de ces tests : les lignes fournies reproduisent donc les
   TYPES que la base rend réellement, en particulier les colonnes DECIMAL, que node-postgres
   renvoie en CHAÎNE (« 12.50 »), et les colonnes JSONB, rendues telles quelles. */

// Identifiants d'exemple : de vrais UUID, seule forme que les routes /:id acceptent.
/* L'administrateur des jetons de test : la suppression de son propre compte compare cet
   identifiant à celui de l'adresse. */
export const ID_ADMIN = 'aaaaaaa1-2222-4333-8444-555555555555';
export const ID_ARTICLE = '7f1c1d6e-0b3a-4c2f-9f1e-2a3b4c5d6e7f';
export const ID_AUTRE_ARTICLE = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
export const ID_AUTRE_ADMIN = 'bbbbbbb2-3333-4444-8555-666666666666';
export const ID_ALIMENT = '3b2f6c1e-8d4a-4f1b-9c2e-5a6b7c8d9e0f';
export const ID_CONVERSION = '6d5c4b3a-2f1e-4d0c-8b9a-7f6e5d4c3b2a';

/* Remet à zéro TOUTES les doublures de modèles (appels et valeurs de retour), files « une seule
   fois » comprises. Sans cela, une valeur de retour posée par un test survit au suivant
   (clearMocks ne vide que les appels), et une doublure oubliée passerait inaperçue. */
export function reinitialiserModeles(modeles: Record<string, Record<string, jest.Mock>>): void {
  for (const modele of Object.values(modeles)) {
    for (const methode of Object.values(modele)) methode.mockReset();
  }
}

export interface InstanceDoublee {
  toJSON(): Record<string, unknown>;
  update: jest.Mock;
  destroy: jest.Mock;
  [colonne: string]: unknown;
}

// Instance doublée : les colonnes sont des propriétés propres (accès direct), toJSON les rend
// sans les méthodes, et update() les met à jour en place, comme une instance rechargée.
export function instance(colonnes: Record<string, unknown>): InstanceDoublee {
  const etat = { ...colonnes } as InstanceDoublee;
  etat.toJSON = () => {
    const copie: Record<string, unknown> = {};
    for (const [cle, valeur] of Object.entries(etat)) {
      if (cle === 'toJSON' || cle === 'update' || cle === 'destroy') continue;
      copie[cle] = valeur;
    }
    return copie;
  };
  etat.update = jest.fn(async (champs: Record<string, unknown>) => {
    Object.assign(etat, champs);
    return etat;
  });
  etat.destroy = jest.fn(async () => undefined);
  return etat;
}

// ─── Lignes de référence, complètes et réalistes ──────────────────────────────

/* Compte administrateur COMPLET : toutes les colonnes du modèle Admin, empreinte du mot de passe
   comprise. C'est justement ce que les réponses ne doivent jamais laisser sortir. */
export function administrateur(surcharges: Record<string, unknown> = {}): InstanceDoublee {
  return instance({
    id: ID_ADMIN,
    email: 'camille.rousseau@exemple.invalid',
    password_hash: '$2b$04$empreintedetestquineserapascomparee0000000000000000000',
    name: 'Camille Rousseau',
    job_title: 'Comptabilité',
    ...surcharges,
  });
}

// Article COMPLET : toutes les colonnes du modèle Article, le prix en CHAÎNE comme la base le rend.
export function article(surcharges: Record<string, unknown> = {}): InstanceDoublee {
  return instance({
    id: ID_ARTICLE,
    reference: 'AB-12',
    name: 'Stylo bille',
    // DECIMAL(10,2) : chaîne côté base.
    price: '12.50',
    comment: 'Vendu par lot de dix.',
    is_active: true,
    ...surcharges,
  });
}

// Les dates d'exemple d'une ligne : objets Date, comme la base les rend.
export const CREE_LE = new Date('2026-12-01T09:00:00.000Z');
export const MODIFIE_LE = new Date('2026-12-06T18:30:00.000Z');

/* Aliment Ciqual COMPLET : toutes les colonnes du modèle Food, les valeurs DECIMAL en CHAÎNE
   comme la base les rend, une valeur inconnue à null, et ses conversions incluses. */
export function aliment(surcharges: Record<string, unknown> = {}): InstanceDoublee {
  return instance({
    id: ID_ALIMENT,
    name: "Huile d'olive vierge extra",
    source: 'ciqual',
    source_code: '17270',
    source_version: '2025-11-03',
    kcal_100g: '899.000',
    protein_100g: '0.250',
    carbs_100g: '0.000',
    sugars_100g: '0.000',
    fat_100g: '99.900',
    saturated_fat_100g: '15.200',
    fiber_100g: null,
    salt_100g: '0.000',
    allergens: [],
    diet_markers: [],
    allergens_checked_at: null,
    created_at: CREE_LE,
    updated_at: CREE_LE,
    conversions: [conversion()],
    ...surcharges,
  });
}

// Conversion COMPLÈTE : le poids en CHAÎNE, comme la base rend un DECIMAL.
export function conversion(surcharges: Record<string, unknown> = {}): InstanceDoublee {
  return instance({
    id: ID_CONVERSION,
    id_food: ID_ALIMENT,
    unit: 'tbsp',
    size: null,
    grams: '13.00',
    created_at: MODIFIE_LE,
    updated_at: MODIFIE_LE,
    ...surcharges,
  });
}

/* Ligne d'historique telle que la base la rend en lecture brute (raw: true) : identifiant BIGINT
   en CHAÎNE, date en objet, diff JSONB tel quel. */
export function entreeHistorique(surcharges: Record<string, unknown> = {}) {
  return {
    id: '9007',
    entity_type: 'article',
    entity_id: ID_ARTICLE,
    action: 'updated',
    changes: { price: { avant: '12.50', apres: '13.00' } },
    author_type: 'admin',
    author_id: ID_ADMIN,
    operation_id: null,
    occurred_at: new Date('2025-01-15T08:00:00.000Z'),
    ...surcharges,
  };
}
