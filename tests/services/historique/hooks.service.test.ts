jest.mock('../../../src/services/historique/historique.service', () => ({
  enregistrer: jest.fn().mockResolvedValue(undefined),
  diffDeLInstance: jest.fn(),
  instantaneDeLInstance: jest.fn(),
}));

function modeleDouble() {
  return { addHook: jest.fn(), removeHook: jest.fn() };
}

jest.mock('../../../src/models/index', () => ({
  Article: modeleDouble(),
  // Présents dans le registre, volontairement NON suivis : ils ne doivent recevoir aucun hook.
  Admin: modeleDouble(),
  EntityHistory: modeleDouble(),
}));

import { brancherHistorique } from '../../../src/services/historique/hooks.service';

/* Branchement des hooks d'historique sur les entités suivies.
 *
 * Ce fichier vérifie la PLOMBERIE, pas le contenu de la trace (cf. historique.service.test.ts) :
 * que les trois hooks sont posés sur le modèle suivi et sur lui seul, qu'ils nomment la bonne
 * entité et le bon identifiant, qu'une modification sans effet n'écrit rien, et qu'une écriture
 * faite dans une transaction attend sa validation.
 */

// biome-ignore lint/suspicious/noExplicitAny: accès aux mocks Jest
const modeles = jest.requireMock('../../../src/models/index') as any;
// biome-ignore lint/suspicious/noExplicitAny: accès aux mocks Jest
const service = jest.requireMock('../../../src/services/historique/historique.service') as any;

type Rappel = (instance: unknown, options?: unknown) => void;

// Retrouve le rappel posé par brancherHistorique pour un modèle et un moment donnés.
function rappel(modele: { addHook: jest.Mock }, moment: string): Rappel {
  const appel = modele.addHook.mock.calls.find((c: unknown[]) => c[0] === moment);
  if (!appel) throw new Error(`hook ${moment} non posé`);
  return appel[2] as Rappel;
}

function instance(valeurs: Record<string, unknown>) {
  return {
    get: (arg?: unknown) => (typeof arg === 'string' ? valeurs[arg] : { ...valeurs }),
  };
}

// Une transaction réduite à ce que les hooks lui demandent : retenir ce qui suit la validation.
function transaction() {
  const apresValidation: Array<() => void> = [];
  return {
    afterCommit: jest.fn((tracer: () => void) => apresValidation.push(tracer)),
    valider: () => {
      for (const tracer of apresValidation) tracer();
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  brancherHistorique();
});

describe('pose des hooks', () => {
  it('pose création, modification et suppression sur l’entité suivie', () => {
    const moments = modeles.Article.addHook.mock.calls.map((c: unknown[]) => c[0]);

    expect(moments.sort()).toEqual(['afterCreate', 'afterDestroy', 'afterUpdate']);
  });

  /* Ni les comptes administrateurs, ni l'historique lui-même : une trace de la trace
     s'écrirait sans fin. */
  it('ne pose rien sur les modèles hors périmètre', () => {
    expect(modeles.Admin.addHook).not.toHaveBeenCalled();
    expect(modeles.EntityHistory.addHook).not.toHaveBeenCalled();
  });

  /* Sequelize empile chaque addHook, même sous un nom déjà pris : chaque hook retire d'abord
     celui du même nom. L'effet réel, sur le vrai modèle, est figé dans les invariants. */
  it('retire chaque hook du même nom avant de le poser', () => {
    for (const [moment, nom] of [
      ['afterCreate', 'historique:article:creation'],
      ['afterUpdate', 'historique:article:modification'],
      ['afterDestroy', 'historique:article:suppression'],
    ]) {
      const retrait = modeles.Article.removeHook.mock.calls.findIndex(
        (c: unknown[]) => c[0] === moment && c[1] === nom
      );
      const pose = modeles.Article.addHook.mock.calls.findIndex(
        (c: unknown[]) => c[0] === moment && c[1] === nom
      );
      expect(retrait).toBeGreaterThanOrEqual(0);
      expect(modeles.Article.removeHook.mock.invocationCallOrder[retrait]).toBeLessThan(
        modeles.Article.addHook.mock.invocationCallOrder[pose]
      );
    }
  });

  // Les hooks sont NOMMÉS, toujours des mêmes noms : c'est ce qui permet de les retirer.
  it('pose ses hooks sous les mêmes noms à chaque branchement', () => {
    const noms = () => modeles.Article.addHook.mock.calls.map((c: unknown[]) => c[1]).sort();
    const attendus = [
      'historique:article:creation',
      'historique:article:modification',
      'historique:article:suppression',
    ];
    expect(noms()).toEqual(attendus);

    // Un second branchement repose EXACTEMENT les mêmes noms.
    modeles.Article.addHook.mockClear();
    brancherHistorique();
    expect(noms()).toEqual(attendus);
  });
});

describe('ce que les hooks enregistrent', () => {
  it('une création : instantané complet, sous le bon type d’entité', () => {
    service.instantaneDeLInstance.mockReturnValue({ name: { avant: null, apres: 'Stylo' } });
    const ligne = instance({ id: 'abc' });

    rappel(modeles.Article, 'afterCreate')(ligne, {});

    expect(service.instantaneDeLInstance).toHaveBeenCalledWith('article', ligne);
    expect(service.enregistrer).toHaveBeenCalledTimes(1);
    expect(service.enregistrer).toHaveBeenCalledWith('article', 'abc', 'created', {
      name: { avant: null, apres: 'Stylo' },
    });
  });

  it('une modification : le diff de l’instance', () => {
    service.diffDeLInstance.mockReturnValue({ comment: { avant: null, apres: 'ok' } });
    const ligne = instance({ id: 'abc' });

    rappel(modeles.Article, 'afterUpdate')(ligne, {});

    expect(service.diffDeLInstance).toHaveBeenCalledWith('article', ligne);
    expect(service.enregistrer).toHaveBeenCalledWith('article', 'abc', 'updated', {
      comment: { avant: null, apres: 'ok' },
    });
  });

  // Une écriture qui ne change rien de suivi n'est pas un événement : rien ne doit paraître.
  it('n’écrit rien quand le diff est vide', () => {
    service.diffDeLInstance.mockReturnValue(null);

    rappel(modeles.Article, 'afterUpdate')(instance({ id: 'abc' }), {});

    expect(service.enregistrer).not.toHaveBeenCalled();
  });

  // C'est le seul événement où l'instantané est tout ce qu'il restera de la ligne.
  it('une suppression : instantané complet de la ligne qui disparaît', () => {
    service.instantaneDeLInstance.mockReturnValue({ reference: { avant: null, apres: 'AB-12' } });

    rappel(modeles.Article, 'afterDestroy')(instance({ id: 'abc' }), {});

    expect(service.enregistrer).toHaveBeenCalledWith('article', 'abc', 'deleted', {
      reference: { avant: null, apres: 'AB-12' },
    });
  });

  /* L'identifiant retenu est la CLÉ PRIMAIRE, en texte, jamais le code métier : une référence
     peut être réattribuée, et la trace changerait alors de propriétaire. */
  it('rattache la trace à la clé primaire, en texte, pas à la référence', () => {
    service.instantaneDeLInstance.mockReturnValue({});

    rappel(modeles.Article, 'afterCreate')(instance({ id: 4871, reference: 'AB-12' }), {});

    expect(service.enregistrer).toHaveBeenCalledWith('article', '4871', 'created', {});
  });

  it('écrit aussitôt quand l’option de transaction est nulle', () => {
    service.instantaneDeLInstance.mockReturnValue({});

    rappel(modeles.Article, 'afterDestroy')(instance({ id: 'abc' }), { transaction: null });

    expect(service.enregistrer).toHaveBeenCalledTimes(1);
  });
});

/* DANS UNE TRANSACTION, LA TRACE ATTEND LA VALIDATION. Une écriture faite dans une transaction
   peut encore être annulée : écrire sa trace aussitôt laisserait dans l'historique un changement
   qui n'a jamais eu lieu. */
describe('dans une transaction', () => {
  it('n’écrit les traces qu’à la validation, et rien du tout si elle n’a jamais lieu', () => {
    const t = transaction();
    service.instantaneDeLInstance.mockReturnValue({ name: { avant: null, apres: 'Stylo' } });
    service.diffDeLInstance.mockReturnValue({ name: { avant: 'A', apres: 'B' } });

    rappel(modeles.Article, 'afterCreate')(instance({ id: 'abc' }), { transaction: t });
    rappel(modeles.Article, 'afterUpdate')(instance({ id: 'abc' }), { transaction: t });
    rappel(modeles.Article, 'afterDestroy')(instance({ id: 'abc' }), { transaction: t });

    // Rien tant que la transaction n'est pas validée : annulée, elle ne laisserait aucune trace.
    expect(service.enregistrer).not.toHaveBeenCalled();
    expect(t.afterCommit).toHaveBeenCalledTimes(3);

    t.valider();
    expect(service.enregistrer.mock.calls.map((appel: unknown[]) => appel[2])).toEqual([
      'created',
      'updated',
      'deleted',
    ]);
  });

  /* Le CONTENU de la trace est calculé tout de suite, tant que l'instance garde ses valeurs
     d'avant : à la validation, Sequelize les a déjà oubliées. */
  it('calcule le diff au moment de l’écriture, pas à la validation', () => {
    const t = transaction();
    service.diffDeLInstance.mockReturnValue({ price: { avant: 10, apres: 12 } });

    rappel(modeles.Article, 'afterUpdate')(instance({ id: 'abc' }), { transaction: t });

    expect(service.diffDeLInstance).toHaveBeenCalledTimes(1);
    // À la validation, le diff a changé de valeur : c'est le premier qui est écrit.
    service.diffDeLInstance.mockReturnValue(null);
    t.valider();
    expect(service.diffDeLInstance).toHaveBeenCalledTimes(1);
    expect(service.enregistrer).toHaveBeenCalledWith('article', 'abc', 'updated', {
      price: { avant: 10, apres: 12 },
    });
  });

  it('n’attend même pas la validation quand la modification n’a rien à écrire', () => {
    const t = transaction();
    service.diffDeLInstance.mockReturnValue(null);

    rappel(modeles.Article, 'afterUpdate')(instance({ id: 'abc' }), { transaction: t });
    t.valider();

    expect(t.afterCommit).not.toHaveBeenCalled();
    expect(service.enregistrer).not.toHaveBeenCalled();
  });
});
