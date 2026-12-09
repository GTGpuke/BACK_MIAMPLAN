import type { Model } from 'sequelize';

jest.mock('../../../src/services/logger.service', () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

jest.mock('../../../src/models/index', () => ({
  EntityHistory: { create: jest.fn() },
}));

import {
  type ContexteHistorique,
  definirAuteurCourant,
  executerAvecAuteur,
  nouveauContexteRequete,
  poursuivreDansContexte,
} from '../../../src/services/historique/contexte-auteur.service';
import {
  diffDeLInstance,
  enregistrer,
  instantaneDeLInstance,
  terminerGeste,
} from '../../../src/services/historique/historique.service';

/* Historique des fiches : ce que la trace retient, et à qui elle l'attribue.
 *
 * Deux choses se jouent ici, et elles ne pardonnent pas :
 *   • une panne d'historique ne doit JAMAIS faire échouer l'action métier qu'elle observe ;
 *   • l'auteur doit être le bon, sans quoi la trace ne sert à rien.
 *
 * ⚠ BRANCHES NON COUVERTES, ET POURQUOI. Le service sait écarter deux sortes de colonnes : les
 * SECRETS (le champ est nommé, ses valeurs retenues) et les MUETS (le champ est ignoré). Les
 * muets de la recette (ses deux dates) ont leurs cas ici. La liste des SECRETS, privée au module,
 * est VIDE pour la seule entité suivie (« recipe ») : tant qu'aucun champ n'y figure, deux
 * branches ne peuvent pas être prises par l'API publique du service, le bloc d'un champ secret
 * dans diffDeLInstance ({ avant: null, apres: null }, puis son « continue ») et le « null » d'un
 * secret dans instantaneDeLInstance. Elles ne sont pas « couvertes » par un montage : le premier
 * secret inscrit doit arriver avec ses cas ici (secret nommé sans valeur).
 * Le « null » final de diffDeLInstance, lui, est atteint : un prix renvoyé inchangé vide le diff.
 */

// biome-ignore lint/suspicious/noExplicitAny: accès aux mocks Jest
const { EntityHistory } = jest.requireMock('../../../src/models/index') as any;
// biome-ignore lint/suspicious/noExplicitAny: accès aux mocks Jest
const logger = (jest.requireMock('../../../src/services/logger.service') as any).default;

/* Une instance Sequelize réduite à ce que le service lui demande : les champs touchés, la valeur
   précédente, la valeur courante. Une vraie instance apporterait une connexion et rien de plus. */
function instance(
  valeurs: Record<string, unknown>,
  touches: string[] | false,
  precedentes: Record<string, unknown> = {}
): Model & Record<string, unknown> {
  return {
    changed: () => touches,
    previous: (champ: string) => precedentes[champ],
    get: (arg?: unknown) =>
      typeof arg === 'string' ? valeurs[arg] : ({ ...valeurs } as Record<string, unknown>),
  } as unknown as Model & Record<string, unknown>;
}

beforeEach(() => {
  jest.clearAllMocks();
  EntityHistory.create.mockResolvedValue({});
});

describe('ce que le diff retient', () => {
  it('ne garde que les champs touchés, avec leur valeur avant et après', () => {
    const ligne = instance({ name: 'Stylo bille', price: 13 }, ['price'], { price: 12.4 });

    expect(diffDeLInstance('recipe', ligne)).toEqual({ price: { avant: 12.4, apres: 13 } });
  });

  it('garde tous les champs touchés d’une même écriture', () => {
    const ligne = instance(
      { name: 'Stylo plume', price: null, is_active: false },
      ['name', 'price', 'is_active'],
      { name: 'Stylo bille', price: '12.50', is_active: true }
    );

    expect(diffDeLInstance('recipe', ligne)).toEqual({
      name: { avant: 'Stylo bille', apres: 'Stylo plume' },
      price: { avant: '12.50', apres: null },
      is_active: { avant: true, apres: false },
    });
  });

  it('rend null quand rien n’a bougé', () => {
    expect(diffDeLInstance('recipe', instance({ name: 'X' }, false))).toBeNull();
    expect(diffDeLInstance('recipe', instance({ name: 'X' }, []))).toBeNull();
  });

  // La ligne d'historique porte déjà sa date : une recette dont seule la date a bougé n'a rien à dire.
  it('écarte les dates d’une recette, et rend null quand il ne reste qu’elles', () => {
    const datee = new Date('2025-02-12T08:00:00.000Z');
    const seuleLaDate = instance({ updated_at: datee }, ['updated_at'], { updated_at: datee });
    const avecLeTitre = instance(
      { title: 'Ratatouille', updated_at: datee },
      ['title', 'updated_at'],
      {
        title: 'Ratatouille niçoise',
      }
    );

    expect(diffDeLInstance('recipe', seuleLaDate)).toBeNull();
    expect(diffDeLInstance('recipe', avecLeTitre)).toEqual({
      title: { avant: 'Ratatouille niçoise', apres: 'Ratatouille' },
    });
  });

  // Sans normalisation, deux lectures de la même trace ne rendraient pas le même texte.
  it('rend les dates en ISO et les valeurs absentes en null', () => {
    const ligne = instance(
      { published_at: new Date('2025-02-12T08:00:00.000Z'), comment: undefined },
      ['published_at', 'comment'],
      { published_at: new Date('2025-02-11T08:00:00.000Z') }
    );

    expect(diffDeLInstance('recipe', ligne)).toEqual({
      published_at: { avant: '2025-02-11T08:00:00.000Z', apres: '2025-02-12T08:00:00.000Z' },
      comment: { avant: null, apres: null },
    });
  });

  // Seul « undefined » devient null : zéro, faux et la chaîne vide sont de vraies valeurs.
  it('garde telles quelles les valeurs nulles au sens de JavaScript', () => {
    const ligne = instance({ price: 0, is_active: false, comment: '' }, [
      'price',
      'is_active',
      'comment',
    ]);

    expect(diffDeLInstance('recipe', ligne)).toEqual({
      price: { avant: null, apres: 0 },
      is_active: { avant: null, apres: false },
      comment: { avant: null, apres: '' },
    });
  });
});

/* UN NOMBRE ET SA CHAÎNE SONT LA MÊME VALEUR. Une colonne DECIMAL se lit en chaîne (« 12.50 ») et
   se réécrit en nombre (12.5) : Sequelize y voit un changement, alors que rien n'a bougé. Un écran
   qui renvoie toute la fiche à chaque enregistrement écrirait une fausse ligne « 12.50 → 12.5 »
   à chaque fois. Seule la rencontre d'un nombre et d'une chaîne numérique est rapprochée : tout
   le reste demeure un changement. */
describe('un nombre renvoyé inchangé n’est pas un changement', () => {
  it.each([
    ['12.50', 12.5],
    ['12.5', 12.5],
    ['12', 12],
    ['0.00', 0],
    ['-3.10', -3.1],
    ['1234567.89', 1234567.89],
  ])('ne voit aucun changement entre « %s » en base et le nombre %d renvoyé', (avant, apres) => {
    const ligne = instance({ price: apres }, ['price'], { price: avant });

    expect(diffDeLInstance('recipe', ligne)).toBeNull();
  });

  it('ne voit aucun changement non plus dans l’autre sens, du nombre vers sa chaîne', () => {
    const ligne = instance({ price: '12.50' }, ['price'], { price: 12.5 });

    expect(diffDeLInstance('recipe', ligne)).toBeNull();
  });

  it('garde les autres champs quand le prix inchangé les accompagne', () => {
    const ligne = instance({ name: 'Stylo plume', price: 12.5 }, ['name', 'price'], {
      name: 'Stylo bille',
      price: '12.50',
    });

    expect(diffDeLInstance('recipe', ligne)).toEqual({
      name: { avant: 'Stylo bille', apres: 'Stylo plume' },
    });
  });

  it.each([
    ['un nombre différent de la chaîne en base', '12.50', 13],
    ['deux nombres différents', 12.5, 13],
    // Deux TEXTES différents restent un changement, même s'ils valent le même nombre.
    ['deux textes différents', '12.50', '12.5'],
    // Number('') vaut 0 : une chaîne vide n'est pas pour autant le nombre zéro.
    ['une chaîne vide face à zéro', '', 0],
    ['une chaîne d’espaces face à zéro', '   ', 0],
    ['un texte qui n’est pas un nombre', 'douze', 12],
    ['une valeur nulle remplacée par un nombre', null, 12.5],
    ['un nombre remplacé par une valeur nulle', 12.5, null],
    ['une chaîne numérique effacée', '12.50', null],
    ['un booléen face à un nombre', true, 1],
  ])('garde comme un changement %s', (_cas, avant, apres) => {
    const ligne = instance({ price: apres }, ['price'], { price: avant });

    expect(diffDeLInstance('recipe', ligne)).toEqual({ price: { avant, apres } });
  });
});

describe('instantané d’une création ou d’une suppression', () => {
  it('rend la fiche entière, chaque champ sans valeur d’avant', () => {
    const ligne = instance(
      { id: 'abc', reference: 'AB-12', name: 'Stylo bille', price: '12.50', is_active: true },
      false
    );

    expect(instantaneDeLInstance('recipe', ligne)).toEqual({
      id: { avant: null, apres: 'abc' },
      reference: { avant: null, apres: 'AB-12' },
      name: { avant: null, apres: 'Stylo bille' },
      price: { avant: null, apres: '12.50' },
      is_active: { avant: null, apres: true },
    });
  });

  it('rend les dates en ISO et les valeurs absentes en null', () => {
    const ligne = instance(
      { published_at: new Date('2025-02-12T08:00:00.000Z'), comment: undefined, price: null },
      false
    );

    expect(instantaneDeLInstance('recipe', ligne)).toEqual({
      published_at: { avant: null, apres: '2025-02-12T08:00:00.000Z' },
      comment: { avant: null, apres: null },
      price: { avant: null, apres: null },
    });
  });

  it('écarte les dates de création et de modification d’une recette', () => {
    const datee = new Date('2025-02-12T08:00:00.000Z');
    const ligne = instance({ title: 'Ratatouille', created_at: datee, updated_at: datee }, false);

    expect(instantaneDeLInstance('recipe', ligne)).toEqual({
      title: { avant: null, apres: 'Ratatouille' },
    });
  });

  it('rend un instantané vide pour une fiche sans champ', () => {
    expect(instantaneDeLInstance('recipe', instance({}, false))).toEqual({});
  });
});

describe('écriture de la trace', () => {
  it('écrit l’entrée avec son auteur, sans opération hors d’un geste marqué par le front', async () => {
    await executerAvecAuteur({ type: 'admin', id: 'a1' }, () =>
      enregistrer('recipe', 'abc', 'updated', { name: { avant: 'A', apres: 'B' } })
    );

    expect(EntityHistory.create).toHaveBeenCalledTimes(1);
    expect(EntityHistory.create).toHaveBeenCalledWith({
      entity_type: 'recipe',
      entity_id: 'abc',
      action: 'updated',
      changes: { name: { avant: 'A', apres: 'B' } },
      author_type: 'admin',
      author_id: 'a1',
      operation_id: null,
    });
  });

  // Les clés primaires d'un projet sont hétérogènes ; la colonne, elle, est textuelle.
  it('convertit un identifiant numérique en texte, et attribue au système hors contexte', async () => {
    await enregistrer('recipe', 4871, 'deleted', null);

    expect(EntityHistory.create).toHaveBeenCalledWith({
      entity_type: 'recipe',
      entity_id: '4871',
      action: 'deleted',
      changes: null,
      author_type: 'systeme',
      author_id: null,
      operation_id: null,
    });
  });

  /* LE point d'arbitrage du service : la trace est écrite APRÈS l'action métier. Si son échec
     remontait, l'utilisateur verrait « échec » sur une modification pourtant enregistrée. */
  it('avale la panne d’écriture, la journalise, et ne la propage jamais', async () => {
    EntityHistory.create.mockRejectedValue(new Error('table absente'));

    await expect(enregistrer('recipe', 1, 'updated', null)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledTimes(1);
    const [libelle, contexte] = logger.error.mock.calls[0];
    expect(libelle).toContain("l'action métier, elle, a bien eu lieu");
    /* Jamais l'objet d'erreur entier : il porterait la requête SQL et ses paramètres, donc les
       valeurs suivies. Seul son message est écrit. */
    expect(contexte).toEqual({
      entite: 'recipe',
      entiteId: '1',
      action: 'updated',
      erreur: 'table absente',
    });
  });

  it('journalise aussi ce qui n’est pas une Error', async () => {
    EntityHistory.create.mockRejectedValue('panne sans objet');

    await enregistrer('recipe', 1, 'updated', null);

    expect(logger.error.mock.calls[0][1].erreur).toBe('panne sans objet');
  });
});

/* UN GESTE, UNE LIGNE PAR FICHE. Dans une requête, les modifications d'une même fiche attendent
   la fin et s'écrivent en une ligne ; tout le reste garde son ordre, et rien ne se perd. La
   requête est simulée par son contexte, terminé à la main comme le fait requete.service. */
describe('un geste, une ligne par fiche', () => {
  const OPERATION = '11111111-2222-3333-4444-555555555555';
  const ADMIN = { type: 'admin' as const, id: 'a1' };

  // Le corps d'une requête authentifiée, dans son contexte ; la requête reste à terminer.
  function requete(corps: () => void): ContexteHistorique {
    const contexte = nouveauContexteRequete(OPERATION);
    poursuivreDansContexte(contexte, () => {
      definirAuteurCourant(ADMIN);
      corps();
    });
    return contexte;
  }

  // Les lignes écrites, dans l'ordre des insertions.
  interface LigneEcrite {
    entity_id: string;
    action: string;
    changes: Record<string, unknown> | null;
    author_type: string;
  }
  const lignes = (): LigneEcrite[] =>
    EntityHistory.create.mock.calls.map((appel: unknown[]) => appel[0] as LigneEcrite);
  const changement = (avant: unknown, apres: unknown) => ({ avant, apres });

  it('réunit en une ligne toutes les modifications d’une fiche, écrite à la fin de la requête', async () => {
    const attendus: Record<string, { avant: unknown; apres: unknown }> = {};
    const contexte = requete(() => {
      for (let i = 1; i <= 26; i++) {
        attendus[`champ_${i}`] = changement(i, i + 1);
        void enregistrer('recipe', 42, 'updated', { [`champ_${i}`]: changement(i, i + 1) });
      }
      void enregistrer('recipe', 42, 'updated', { is_active: changement(true, false) });
    });
    attendus.is_active = changement(true, false);

    // Rien ne s'écrit tant que la requête n'est pas terminée.
    expect(EntityHistory.create).not.toHaveBeenCalled();
    await terminerGeste(contexte);

    expect(lignes()).toEqual([
      {
        entity_type: 'recipe',
        entity_id: '42',
        action: 'updated',
        changes: attendus,
        author_type: 'admin',
        author_id: 'a1',
        operation_id: OPERATION,
      },
    ]);
  });

  it('écrit une ligne de plus plutôt que de perdre une valeur, quand un champ bouge deux fois', async () => {
    const contexte = requete(() => {
      void enregistrer('recipe', 42, 'updated', {
        price: changement(10, 12),
        name: changement('A', 'B'),
      });
      void enregistrer('recipe', 42, 'updated', { price: changement(12, 15) });
      void enregistrer('recipe', 42, 'updated', { comment: changement(null, 'ok') });
    });
    await terminerGeste(contexte);

    expect(lignes().map((ligne) => ligne.changes)).toEqual([
      { price: changement(10, 12), name: changement('A', 'B') },
      { price: changement(12, 15), comment: changement(null, 'ok') },
    ]);
  });

  // Un champ nommé comme une propriété d'objet ne doit ni fausser ni perdre quoi que ce soit.
  it('traite comme des champs ordinaires des clés nommées « constructor » ou « __proto__ »', async () => {
    const contexte = requete(() => {
      void enregistrer('recipe', 42, 'updated', { price: changement(10, 12) });
      void enregistrer('recipe', 42, 'updated', { constructor: changement(1, 2) });
      void enregistrer(
        'recipe',
        42,
        'updated',
        JSON.parse('{"__proto__": {"avant": 3, "apres": 4}}')
      );
    });
    await terminerGeste(contexte);

    expect(lignes()).toHaveLength(1);
    expect(Object.keys(lignes()[0].changes ?? {})).toEqual(['price', 'constructor', '__proto__']);
    expect(Object.getOwnPropertyDescriptor(lignes()[0].changes, '__proto__')?.value).toEqual(
      changement(3, 4)
    );
  });

  it('écrit la création aussitôt, puis la modification à la fin, dans cet ordre', async () => {
    const contexte = requete(() => {
      void enregistrer('recipe', 42, 'created', { id: changement(null, 42) });
      void enregistrer('recipe', 42, 'updated', { price: changement(null, 10) });
    });
    await contexte.geste?.file;
    expect(lignes().map((ligne) => ligne.action)).toEqual(['created']);

    await terminerGeste(contexte);
    expect(lignes().map((ligne) => ligne.action)).toEqual(['created', 'updated']);
  });

  it('écrit ce que la fiche avait en attente AVANT sa suppression, sans toucher aux autres fiches', async () => {
    const contexte = requete(() => {
      void enregistrer('recipe', 42, 'updated', { price: changement(10, 12) });
      void enregistrer('recipe', 43, 'updated', { name: changement('A', 'B') });
      void enregistrer('recipe', 42, 'deleted', { id: changement(null, 42) });
      void enregistrer('recipe', 42, 'updated', { comment: changement(3, 4) });
    });
    await terminerGeste(contexte);

    expect(
      lignes().map((ligne) => [ligne.entity_id, ligne.action, Object.keys(ligne.changes ?? {})])
    ).toEqual([
      ['42', 'updated', ['price']],
      ['42', 'deleted', ['id']],
      ['43', 'updated', ['name']],
      ['42', 'updated', ['comment']],
    ]);
  });

  // Une modification sans contenu n'a rien à réunir : elle s'écrit à sa place, comme un événement.
  it('écrit à part une modification sans diff, après ce que la fiche avait en attente', async () => {
    const contexte = requete(() => {
      void enregistrer('recipe', 42, 'updated', { price: changement(10, 12) });
      void enregistrer('recipe', 42, 'updated', null);
    });
    await terminerGeste(contexte);

    expect(lignes().map((ligne) => ligne.changes)).toEqual([{ price: changement(10, 12) }, null]);
  });

  it('ne mélange pas deux auteurs : avant et après l’authentification', async () => {
    const contexte = nouveauContexteRequete(OPERATION);
    poursuivreDansContexte(contexte, () => {
      void enregistrer('recipe', 'a', 'updated', { price: changement(1, 2) });
      definirAuteurCourant(ADMIN);
      void enregistrer('recipe', 'a', 'updated', { comment: changement(null, 'Relu') });
    });
    await terminerGeste(contexte);

    expect(
      lignes().map((ligne) => [ligne.author_type, Object.keys(ligne.changes as object)])
    ).toEqual([
      ['systeme', ['price']],
      ['admin', ['comment']],
    ]);
  });

  it('ne mélange pas deux administrateurs sur la même fiche', async () => {
    const contexte = nouveauContexteRequete(OPERATION);
    poursuivreDansContexte(contexte, () => {
      definirAuteurCourant({ type: 'admin', id: 'a1' });
      void enregistrer('recipe', 'a', 'updated', { price: changement(1, 2) });
      definirAuteurCourant({ type: 'admin', id: 'a2' });
      void enregistrer('recipe', 'a', 'updated', { comment: changement(null, 'Relu') });
    });
    await terminerGeste(contexte);

    expect(EntityHistory.create.mock.calls.map((appel: unknown[]) => appel[0])).toEqual([
      expect.objectContaining({ author_id: 'a1', changes: { price: changement(1, 2) } }),
      expect.objectContaining({ author_id: 'a2', changes: { comment: changement(null, 'Relu') } }),
    ]);
  });

  it('garde une ligne par fiche quand deux fiches bougent dans la même requête', async () => {
    const contexte = requete(() => {
      void enregistrer('recipe', 42, 'updated', { price: changement(10, 12) });
      void enregistrer('recipe', 43, 'updated', { price: changement(1, 2) });
      void enregistrer('recipe', 42, 'updated', { name: changement('A', 'B') });
    });
    await terminerGeste(contexte);

    expect(lignes().map((ligne) => [ligne.entity_id, Object.keys(ligne.changes ?? {})])).toEqual([
      ['42', ['price', 'name']],
      ['43', ['price']],
    ]);
  });

  it('écrit aussitôt, derrière le geste, ce qui arrive une fois la requête terminée', async () => {
    const contexte = requete(() => {
      void enregistrer('recipe', 42, 'updated', { price: changement(10, 12) });
    });
    await terminerGeste(contexte);
    // Une transaction validée après la réponse, par exemple : la trace part sans attendre.
    poursuivreDansContexte(contexte, () => {
      void enregistrer('recipe', 42, 'updated', { name: changement('A', 'B') });
    });
    await contexte.geste?.file;

    expect(lignes().map((ligne) => Object.keys(ligne.changes as object))).toEqual([
      ['price'],
      ['name'],
    ]);
  });

  it('garde la ligne retenue telle qu’elle était, même si l’appelant modifie son objet ensuite', async () => {
    const changes: Record<string, unknown> = { price: changement(10, 12) };
    const contexte = requete(() => {
      void enregistrer('recipe', 42, 'updated', changes as never);
    });
    changes.name = changement('A', 'B');
    await terminerGeste(contexte);

    expect(lignes()[0].changes).toEqual({ price: changement(10, 12) });
  });

  it('continue le geste après une ligne refusée par la base, en le journalisant', async () => {
    EntityHistory.create.mockRejectedValueOnce(new Error('Base indisponible.'));
    const contexte = requete(() => {
      void enregistrer('recipe', 42, 'updated', { price: changement(10, 12) });
      void enregistrer('recipe', 43, 'updated', { name: changement('A', 'B') });
    });
    await terminerGeste(contexte);

    expect(EntityHistory.create).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(lignes()[1].entity_id).toBe('43');
  });

  it('écrit chaque trace aussitôt hors requête, comme un travail de fond', async () => {
    await executerAvecAuteur({ type: 'systeme', id: null }, async () => {
      await enregistrer('recipe', 42, 'updated', { price: changement(10, 12) });
      await enregistrer('recipe', 42, 'updated', { name: changement('A', 'B') });
    });

    expect(lignes()).toHaveLength(2);
  });

  it('ne fait rien la seconde fois qu’on termine la même requête, ni sans geste', async () => {
    const contexte = requete(() => {
      void enregistrer('recipe', 42, 'updated', { price: changement(10, 12) });
    });
    await terminerGeste(contexte);
    await terminerGeste(contexte);
    await expect(
      terminerGeste({ auteur: ADMIN, operationId: null, geste: null })
    ).resolves.toBeUndefined();

    expect(EntityHistory.create).toHaveBeenCalledTimes(1);
  });

  it('termine sans rien écrire une requête qui n’a rien modifié', async () => {
    const contexte = requete(() => undefined);

    await expect(terminerGeste(contexte)).resolves.toBeUndefined();

    expect(EntityHistory.create).not.toHaveBeenCalled();
    expect(contexte.geste?.termine).toBe(true);
  });
});
