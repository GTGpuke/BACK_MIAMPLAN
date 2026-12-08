import { REQUETE_INVALIDE } from '../../src/routes/schemas';
import {
  aliment,
  CREE_LE,
  conversion,
  ID_ALIMENT,
  ID_CONVERSION,
  instance,
  MODIFIE_LE,
  reinitialiserModeles,
} from './doublures';
import { entetes, fermerApplication, modeles, motifsRefuses, obtenirApplication } from './harness';

/* Tests d'INTÉGRATION HTTP des aliments (/api/foods).
 *
 * Le sujet est ce qu'aucun test de contrôleur ne voit : la VALIDATION de ce qui entre et la
 * SÉRIALISATION de ce qui sort. Les valeurs nutritionnelles et les grammes sont des colonnes
 * DECIMAL, que la base rend en CHAÎNE : le schéma doit les servir en NOMBRE. Une valeur inconnue
 * sort à null, jamais à 0 ; les dates sortent au format ISO.
 */

const CONVERSION_SERVIE = {
  id: ID_CONVERSION,
  unit: 'tbsp',
  size: null,
  grams: 13,
  created_at: MODIFIE_LE.toISOString(),
  updated_at: MODIFIE_LE.toISOString(),
};

const ALIMENT_SERVI = {
  id: ID_ALIMENT,
  name: "Huile d'olive vierge extra",
  source: 'ciqual',
  source_code: '17270',
  source_version: '2025-11-03',
  kcal_100g: 899,
  protein_100g: 0.25,
  carbs_100g: 0,
  sugars_100g: 0,
  fat_100g: 99.9,
  saturated_fat_100g: 15.2,
  fiber_100g: null,
  salt_100g: 0,
  allergens: [],
  diet_markers: [],
  allergens_checked_at: null,
  created_at: CREE_LE.toISOString(),
  updated_at: CREE_LE.toISOString(),
};

function appeler(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  return obtenirApplication().then((app) =>
    app.inject({ method, url, headers: entetes('admin'), payload })
  );
}

beforeEach(() => {
  reinitialiserModeles(modeles);
});

afterAll(async () => {
  await fermerApplication();
});

describe('GET /api/foods', () => {
  it('sert la page, chaque valeur en NOMBRE, sans les conversions', async () => {
    modeles.Food.findAndCountAll.mockResolvedValue({ count: 3484, rows: [aliment()] });

    const reponse = await appeler('GET', '/api/foods?search=huile&page=2&limit=10');

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual({ data: [ALIMENT_SERVI], total: 3484, page: 2, limit: 10 });
    expect(reponse.body).toContain('"kcal_100g":899,');
    expect(modeles.Food.findAndCountAll).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 10, offset: 10 })
    );
  });

  it('refuse une recherche trop longue, sans interroger la base', async () => {
    const reponse = await appeler('GET', `/api/foods?search=${'a'.repeat(121)}`);

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(modeles.Food.findAndCountAll).not.toHaveBeenCalled();
  });
});

describe('GET /api/foods/:id', () => {
  it('sert la fiche entière, ses conversions comprises, le poids en nombre', async () => {
    modeles.Food.findByPk.mockResolvedValue(aliment());

    const reponse = await appeler('GET', `/api/foods/${ID_ALIMENT}`);

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual({ ...ALIMENT_SERVI, conversions: [CONVERSION_SERVIE] });
  });

  it('répond 404 au format { error } pour un aliment absent', async () => {
    modeles.Food.findByPk.mockResolvedValue(null);

    const reponse = await appeler('GET', `/api/foods/${ID_ALIMENT}`);

    expect(reponse.statusCode).toBe(404);
    expect(reponse.json()).toEqual({ error: 'Aliment non trouvé.' });
  });
});

describe('POST /api/foods', () => {
  it('crée un aliment personnel et le sert avec une liste de conversions vide', async () => {
    modeles.Food.create.mockImplementation(async (valeurs: Record<string, unknown>) =>
      instance({ id: ID_ALIMENT, created_at: CREE_LE, updated_at: CREE_LE, ...valeurs })
    );

    const reponse = await appeler('POST', '/api/foods', {
      name: 'Granola maison',
      kcal_100g: 450,
      allergens: ['nuts', 'gluten'],
    });

    expect(reponse.statusCode).toBe(201);
    expect(reponse.json()).toEqual({
      id: ID_ALIMENT,
      name: 'Granola maison',
      source: 'personal',
      kcal_100g: 450,
      protein_100g: null,
      carbs_100g: null,
      sugars_100g: null,
      fat_100g: null,
      saturated_fat_100g: null,
      fiber_100g: null,
      salt_100g: null,
      allergens: ['gluten', 'nuts'],
      diet_markers: [],
      allergens_checked_at: expect.any(String),
      created_at: CREE_LE.toISOString(),
      updated_at: CREE_LE.toISOString(),
      conversions: [],
    });
  });

  it.each([
    ['sans nom', { kcal_100g: 100 }, 'name'],
    ['avec un allergène inconnu', { name: 'Pain', allergens: ['wheat'] }, 'allergens'],
    [
      'avec deux fois le même allergène',
      { name: 'Pain', allergens: ['gluten', 'gluten'] },
      'allergens',
    ],
    ['avec plus de 900 kcal', { name: 'Huile', kcal_100g: 901 }, 'kcal_100g'],
    ['avec plus de 100 g pour 100 g', { name: 'Sel', salt_100g: 100.5 }, 'salt_100g'],
    ['avec une valeur négative', { name: 'Eau', sugars_100g: -1 }, 'sugars_100g'],
    ['avec un régime inconnu', { name: 'Tofu', diet_markers: ['vegan'] }, 'diet_markers'],
  ])('refuse un aliment %s, sans rien écrire', async (_cas, corps, champ) => {
    const reponse = await appeler('POST', '/api/foods', corps);

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses().join(' ')).toContain(champ);
    expect(modeles.Food.create).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/foods/:id', () => {
  it('écrit les allergènes d’un aliment Ciqual et sert la fiche datée de la vérification', async () => {
    const fiche = aliment();
    modeles.Food.findByPk.mockResolvedValue(fiche);

    const reponse = await appeler('PATCH', `/api/foods/${ID_ALIMENT}`, {
      allergens: [],
      diet_markers: [],
    });

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual({
      ...ALIMENT_SERVI,
      allergens_checked_at: expect.any(String),
      conversions: [CONVERSION_SERVIE],
    });
    expect(fiche.update).toHaveBeenCalledTimes(1);
  });

  it('refuse de changer les valeurs d’un aliment Ciqual (400), avec le motif', async () => {
    modeles.Food.findByPk.mockResolvedValue(aliment());

    const reponse = await appeler('PATCH', `/api/foods/${ID_ALIMENT}`, { kcal_100g: 850 });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({
      error:
        "Les valeurs d'un aliment Ciqual viennent de la table de l'ANSES : seuls ses allergènes et son régime se modifient.",
    });
  });
});

describe('conversions', () => {
  const adresse = `/api/foods/${ID_ALIMENT}/conversions`;

  it('ajoute une conversion et la sert, le poids en nombre (201)', async () => {
    modeles.Food.findByPk.mockResolvedValue(aliment());
    modeles.FoodConversion.count.mockResolvedValue(0);
    modeles.FoodConversion.create.mockImplementation(async (valeurs: Record<string, unknown>) =>
      instance({
        id: ID_CONVERSION,
        ...valeurs,
        grams: '63.00',
        created_at: MODIFIE_LE,
        updated_at: MODIFIE_LE,
      })
    );

    const reponse = await appeler('POST', adresse, { unit: 'piece', size: 'large', grams: 63 });

    expect(reponse.statusCode).toBe(201);
    expect(reponse.json()).toEqual({
      ...CONVERSION_SERVIE,
      unit: 'piece',
      size: 'large',
      grams: 63,
    });
  });

  it('répond 409 au format { error } pour une unité déjà convertie', async () => {
    modeles.Food.findByPk.mockResolvedValue(aliment());
    modeles.FoodConversion.count.mockResolvedValue(1);

    const reponse = await appeler('POST', adresse, { unit: 'tbsp', grams: 14 });

    expect(reponse.statusCode).toBe(409);
    expect(reponse.json()).toEqual({
      error: 'Cet aliment a déjà une conversion pour cette unité : modifie-la plutôt.',
    });
  });

  it.each([
    ['une unité inconnue', { unit: 'cup', grams: 240 }, 'unit'],
    ['une taille inconnue', { unit: 'piece', size: 'xl', grams: 80 }, 'size'],
    ['un poids nul', { unit: 'tbsp', grams: 0 }, 'grams'],
    ['un poids démesuré', { unit: 'packet', grams: 100001 }, 'grams'],
    ['sans poids', { unit: 'tbsp' }, 'grams'],
  ])('refuse %s, sans rien chercher', async (_cas, corps, champ) => {
    const reponse = await appeler('POST', adresse, corps);

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses().join(' ')).toContain(champ);
    expect(modeles.Food.findByPk).not.toHaveBeenCalled();
  });

  it('change le poids d’une conversion et la sert', async () => {
    modeles.FoodConversion.findOne.mockResolvedValue(conversion());

    const reponse = await appeler('PATCH', `${adresse}/${ID_CONVERSION}`, { grams: 12.5 });

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual({ ...CONVERSION_SERVIE, grams: 12.5 });
  });

  it('supprime une conversion et répond 204, sans corps', async () => {
    const ligne = conversion();
    modeles.FoodConversion.findOne.mockResolvedValue(ligne);

    const reponse = await appeler('DELETE', `${adresse}/${ID_CONVERSION}`);

    expect(reponse.statusCode).toBe(204);
    expect(reponse.body).toBe('');
    expect(ligne.destroy).toHaveBeenCalledTimes(1);
  });

  it('refuse un identifiant de conversion mal formé, sans rien chercher', async () => {
    const reponse = await appeler('DELETE', `${adresse}/pas-un-identifiant`);

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(modeles.FoodConversion.findOne).not.toHaveBeenCalled();
  });
});
