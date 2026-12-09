import {
  type AlimentLu,
  alimentsAVerifier,
  allergenesDeLaRecette,
  type ConversionLue,
  grammesDeLaLigne,
  nutritionDeLaRecette,
  regimeDeLaRecette,
} from '../../../src/services/recettes/nutrition-recette.service';

/* Ce qu'une recette contient, calculé à la lecture : le poids de chaque ingrédient, ses calories
   et ses macros, ses allergènes hérités et son régime. Les valeurs DECIMAL arrivent de la base en
   CHAÎNE : les cas les donnent ainsi, comme la base. */

// Un aliment tel que la base le rend : toutes ses valeurs pour 100 g, en chaîne.
function aliment(surcharges: Partial<AlimentLu> = {}): AlimentLu {
  return {
    name: 'Tomate, crue',
    kcal_100g: '20.000',
    protein_100g: '0.900',
    carbs_100g: '3.000',
    sugars_100g: '2.500',
    fat_100g: '0.200',
    saturated_fat_100g: '0.040',
    fiber_100g: '1.200',
    salt_100g: '0.010',
    allergens: [],
    diet_markers: [],
    allergens_checked_at: new Date('2026-12-01T09:00:00.000Z'),
    ...surcharges,
  };
}

const conversion = (unit: string, grams: string, size: string | null = null): ConversionLue => ({
  unit,
  size,
  grams,
});

describe('le poids d’une ligne', () => {
  it('lit les grammes et les kilos sans conversion, quantité en chaîne comprise', () => {
    expect(grammesDeLaLigne({ quantity: '250.000', unit: 'g', size: null }, [])).toBe(250);
    expect(grammesDeLaLigne({ quantity: '1.5', unit: 'kg', size: null }, [])).toBe(1500);
  });

  // « 1 c. à s. d'huile = 13 g » : la conversion de l'aliment l'emporte sur sa densité.
  it('prend d’abord la conversion de l’unité elle-même', () => {
    const conversions = [conversion('tbsp', '13.00'), conversion('ml', '0.92')];

    expect(grammesDeLaLigne({ quantity: 2, unit: 'tbsp', size: null }, conversions)).toBe(26);
  });

  it('déduit une cuillère, un centilitre et un litre de la densité de l’aliment', () => {
    const lait = [conversion('ml', '1.03')];

    expect(grammesDeLaLigne({ quantity: 1, unit: 'tsp', size: null }, lait)).toBeCloseTo(5.15);
    expect(grammesDeLaLigne({ quantity: 1, unit: 'tbsp', size: null }, lait)).toBeCloseTo(15.45);
    expect(grammesDeLaLigne({ quantity: 20, unit: 'cl', size: null }, lait)).toBeCloseTo(206);
    expect(grammesDeLaLigne({ quantity: '0.5', unit: 'l', size: null }, lait)).toBeCloseTo(515);
    expect(grammesDeLaLigne({ quantity: 100, unit: 'ml', size: null }, lait)).toBeCloseTo(103);
  });

  it('prend la pièce de la taille demandée, et retombe sur la pièce sans taille', () => {
    const oignon = [conversion('piece', '150.00', 'large'), conversion('piece', '100.00')];

    expect(grammesDeLaLigne({ quantity: 2, unit: 'piece', size: 'large' }, oignon)).toBe(300);
    expect(grammesDeLaLigne({ quantity: 2, unit: 'piece', size: 'small' }, oignon)).toBe(200);
    expect(grammesDeLaLigne({ quantity: 1, unit: 'piece', size: null }, oignon)).toBe(100);
  });

  // Une pièce sans taille ne prend pas celle d'une taille : ce ne serait plus la même pièce.
  it('ne prend pas une pièce d’une taille pour une pièce sans taille', () => {
    const oignon = [conversion('piece', '150.00', 'large')];

    expect(grammesDeLaLigne({ quantity: 1, unit: 'piece', size: null }, oignon)).toBeNull();
  });

  // L'écran demande alors la conversion manquante (cahier des charges, §5.6).
  it('rend null quand l’aliment n’a ni la conversion de l’unité, ni de densité', () => {
    expect(grammesDeLaLigne({ quantity: 1, unit: 'bunch', size: null }, [])).toBeNull();
    expect(grammesDeLaLigne({ quantity: 1, unit: 'tbsp', size: null }, [])).toBeNull();
    // La densité ne sert qu'aux volumes : une botte ne se déduit pas des millilitres.
    expect(
      grammesDeLaLigne({ quantity: 1, unit: 'bunch', size: null }, [conversion('ml', '1.00')])
    ).toBeNull();
  });
});

describe('les calories et les macros', () => {
  it('fait les totaux d’après le poids de chaque ligne, puis ceux d’une portion', () => {
    const huile = aliment({ name: 'Huile', kcal_100g: '899.000', fat_100g: '99.900' });
    const nutrition = nutritionDeLaRecette(
      [
        { grams: 500, food: aliment() },
        { grams: 26, food: huile },
      ],
      4
    );

    expect(nutrition.total.kcal_100g).toBeCloseTo(100 + 233.74);
    expect(nutrition.total.fat_100g).toBeCloseTo(1 + 25.974);
    expect(nutrition.per_serving.kcal_100g).toBeCloseTo((100 + 233.74) / 4);
    expect(nutrition.missing_grams).toBe(0);
    expect(nutrition.unknown).toEqual([]);
  });

  // Un ingrédient sans poids ne compte pas : la recette le dit, plutôt que de l'estimer.
  it('compte les lignes sans poids à part, sans les additionner', () => {
    const nutrition = nutritionDeLaRecette(
      [
        { grams: null, food: aliment() },
        { grams: 100, food: aliment() },
      ],
      2
    );

    expect(nutrition.missing_grams).toBe(1);
    expect(nutrition.total.kcal_100g).toBe(20);
  });

  // « - » dans Ciqual : la valeur est inconnue, le total est donc un minimum.
  it('nomme les valeurs qu’un ingrédient pesé ne connaît pas, dans l’ordre des colonnes', () => {
    const nutrition = nutritionDeLaRecette(
      [
        { grams: 100, food: aliment({ salt_100g: null, fiber_100g: null }) },
        { grams: null, food: aliment({ kcal_100g: null }) },
      ],
      1
    );

    expect(nutrition.unknown).toEqual(['fiber_100g', 'salt_100g']);
    expect(nutrition.total.salt_100g).toBe(0);
  });

  it('rend des totaux à zéro pour une recette sans ingrédient', () => {
    const nutrition = nutritionDeLaRecette([], 4);

    expect(Object.values(nutrition.total)).toEqual(new Array(8).fill(0));
    expect(Object.values(nutrition.per_serving)).toEqual(new Array(8).fill(0));
  });
});

describe('les allergènes hérités', () => {
  it('dit d’où vient chaque allergène, dans l’ordre du règlement, chaque aliment une fois', () => {
    const aliments = [
      aliment({ name: 'Parmesan', allergens: ['milk'] }),
      aliment({ name: 'Pâtes', allergens: ['gluten', 'eggs'] }),
      aliment({ name: 'Parmesan', allergens: ['milk'] }),
      aliment({ name: 'Beurre', allergens: ['milk'] }),
    ];

    expect(allergenesDeLaRecette(aliments)).toEqual([
      { allergen: 'gluten', via: ['Pâtes'] },
      { allergen: 'eggs', via: ['Pâtes'] },
      { allergen: 'milk', via: ['Parmesan', 'Beurre'] },
    ]);
  });

  it('ne rend rien pour une recette sans allergène', () => {
    expect(allergenesDeLaRecette([aliment()])).toEqual([]);
  });
});

describe('le régime', () => {
  it('rend une recette sans ingrédient compatible avec tous les régimes', () => {
    expect(regimeDeLaRecette([])).toEqual({ vegetarian: true, vegan: true, pork_free: true });
  });

  it.each([
    [['meat'], { vegetarian: false, vegan: true, pork_free: true }],
    [['fish'], { vegetarian: false, vegan: true, pork_free: true }],
    [['animal_product'], { vegetarian: true, vegan: false, pork_free: true }],
    [['pork'], { vegetarian: true, vegan: true, pork_free: false }],
  ] as const)('déduit le régime d’un aliment marqué %j', (marqueurs, regime) => {
    expect(regimeDeLaRecette([aliment(), aliment({ diet_markers: [...marqueurs] })])).toEqual(
      regime
    );
  });
});

describe('les aliments à vérifier', () => {
  it('nomme une fois chaque aliment dont les allergènes n’ont pas été vérifiés', () => {
    const aliments = [
      aliment({ name: 'Pesto', allergens_checked_at: null }),
      aliment(),
      aliment({ name: 'Pesto', allergens_checked_at: null }),
    ];

    expect(alimentsAVerifier(aliments)).toEqual(['Pesto']);
  });
});
