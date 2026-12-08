import {
  AUTEUR_SYSTEME,
  auteurCourant,
  auteurDepuisUtilisateur,
  definirAuteurCourant,
  executerAvecAuteur,
  gesteCourant,
  nouveauContexteRequete,
  operationCourante,
  poursuivreDansContexte,
} from '../../../src/services/historique/contexte-auteur.service';

/* Qui a fait l'action : traduction du jeton en auteur, et transport du contexte.
 *
 * C'est le SEUL mécanisme implicite du projet : sans lui, il faudrait passer l'auteur en option
 * de chaque écriture, et un seul oubli attribuerait l'action à personne sans que rien ne le dise.
 * Ces cas verrouillent les deux propriétés dont tout dépend : le contexte descend jusqu'au fond
 * d'une chaîne asynchrone, et il ne déborde jamais d'une requête sur la suivante.
 */

describe('attribution de l’auteur', () => {
  /* Ni nom, ni adresse e-mail : l'historique est conservé des années, et le nom se lit dans le
     compte au moment de la lecture. Le jeton en porte pourtant : ils doivent rester dehors. */
  it('ne retient que le type et l’identifiant du compte, quoi que porte le jeton', () => {
    const utilisateur = {
      id: 'a1',
      type: 'admin',
      name: 'Camille Rousseau',
      email: 'camille.rousseau@exemple.invalid',
    };

    expect(auteurDepuisUtilisateur(utilisateur)).toEqual({ type: 'admin', id: 'a1' });
  });

  // Un jeton sans identifiant reste attribué à son type, sans rien inventer.
  it('n’invente aucun identifiant quand le jeton n’en porte aucun', () => {
    expect(auteurDepuisUtilisateur({ type: 'admin' })).toEqual({ type: 'admin', id: null });
  });

  it('attribue au système un utilisateur absent, sans type ou d’un type inconnu', () => {
    expect(auteurDepuisUtilisateur(undefined)).toEqual(AUTEUR_SYSTEME);
    expect(auteurDepuisUtilisateur({ id: 'x' })).toEqual(AUTEUR_SYSTEME);
    expect(auteurDepuisUtilisateur({ id: 'x', type: 'robot' })).toEqual(AUTEUR_SYSTEME);
    // « systeme » n'est pas un type de compte : personne ne peut s'en réclamer par son jeton.
    expect(auteurDepuisUtilisateur({ id: 'x', type: 'systeme' })).toEqual(AUTEUR_SYSTEME);
  });

  it('décrit le système sans identifiant', () => {
    expect(AUTEUR_SYSTEME).toEqual({ type: 'systeme', id: null });
  });
});

describe('transport du contexte', () => {
  it('rend le système, sans opération ni geste, hors de tout contexte', () => {
    expect(auteurCourant()).toEqual(AUTEUR_SYSTEME);
    expect(operationCourante()).toBeNull();
    expect(gesteCourant()).toBeNull();
  });

  it('porte l’auteur jusqu’au fond d’une chaîne asynchrone', async () => {
    const auteur = { type: 'admin' as const, id: 'a1' };

    const vu = await executerAvecAuteur(auteur, async () => {
      await Promise.resolve();
      await new Promise((suite) => setTimeout(suite, 1));
      return auteurCourant();
    });

    expect(vu).toEqual(auteur);
  });

  it('rend ce que rend l’action exécutée pour un auteur', () => {
    expect(executerAvecAuteur(AUTEUR_SYSTEME, () => 42)).toBe(42);
  });

  it('ne mélange pas deux chaînes qui s’exécutent en même temps', async () => {
    const lire = (id: string, attente: number) =>
      executerAvecAuteur({ type: 'admin', id }, async () => {
        await new Promise((suite) => setTimeout(suite, attente));
        return auteurCourant().id;
      });

    // La première attend plus longtemps que la seconde : leurs contextes se croisent.
    await expect(Promise.all([lire('a1', 5), lire('a2', 1)])).resolves.toEqual(['a1', 'a2']);
  });

  /* Le contexte s'ouvre AVANT l'authentification, qui le renseigne ensuite : c'est ce qui permet
     de n'avoir qu'un seul point de branchement pour toutes les routes. */
  it('se laisse renseigner après ouverture, et le voit partout ensuite', () => {
    let pendant = AUTEUR_SYSTEME;
    poursuivreDansContexte(nouveauContexteRequete(undefined), () => {
      expect(auteurCourant()).toEqual(AUTEUR_SYSTEME);
      definirAuteurCourant({ type: 'admin', id: 'a1' });
      pendant = auteurCourant();
    });

    expect(pendant).toEqual({ type: 'admin', id: 'a1' });
    // Hors du contexte, on est revenu au système : rien ne fuit d'une requête à l'autre.
    expect(auteurCourant()).toEqual(AUTEUR_SYSTEME);
  });

  it('ne fait rien quand on renseigne un auteur sans contexte ouvert', () => {
    definirAuteurCourant({ type: 'admin', id: 'a1' });

    expect(auteurCourant()).toEqual(AUTEUR_SYSTEME);
  });

  // Renseigner l'auteur d'une requête ne doit jamais toucher la constante partagée du système.
  it('ne modifie jamais l’auteur « système » partagé', () => {
    const contexte = nouveauContexteRequete(undefined);
    poursuivreDansContexte(contexte, () => definirAuteurCourant({ type: 'admin', id: 'a1' }));

    expect(AUTEUR_SYSTEME).toEqual({ type: 'systeme', id: null });
    expect(nouveauContexteRequete(undefined).auteur).toEqual({ type: 'systeme', id: null });
  });

  /* Le geste : une requête retient ses modifications jusqu'à sa fin ; un traitement lancé pour un
     auteur (travail de fond) n'a pas de fin de requête et écrit aussitôt. */
  it('donne un geste à une requête, et aucun à un traitement lancé pour un auteur', () => {
    let dansLaRequete: unknown = 'non lu';
    poursuivreDansContexte(nouveauContexteRequete(undefined), () => {
      dansLaRequete = gesteCourant();
    });
    const dansLeTraitement = executerAvecAuteur(AUTEUR_SYSTEME, () => gesteCourant());

    expect(dansLaRequete).toEqual({
      enAttente: new Map(),
      termine: false,
      file: expect.any(Promise),
    });
    expect(dansLeTraitement).toBeNull();
    expect(gesteCourant()).toBeNull();
  });

  it('donne à chaque requête son propre geste', () => {
    const premiere = nouveauContexteRequete(undefined);
    const seconde = nouveauContexteRequete(undefined);

    expect(premiere.geste).not.toBe(seconde.geste);
    expect(premiere.geste?.enAttente).not.toBe(seconde.geste?.enAttente);
  });
});

/* L'OPÉRATION VIENT DU CLIENT : lui seul sait que ses cinq requêtes ne font qu'un geste. */
describe('opération reçue de la requête', () => {
  const UUID = '11111111-2222-3333-4444-555555555555';

  it('retient un identifiant bien formé pour toute la requête', () => {
    let vu: string | null = null;
    poursuivreDansContexte(nouveauContexteRequete(UUID), () => {
      vu = operationCourante();
    });

    expect(vu).toBe(UUID);
  });

  it('accepte un identifiant écrit en majuscules', () => {
    expect(nouveauContexteRequete(UUID.replace(/1/g, 'A')).operationId).toBe(
      'AAAAAAAA-2222-3333-4444-555555555555'
    );
  });

  /* Une valeur fantaisiste est IGNORÉE et non refusée : la colonne est de type UUID, une
     mauvaise valeur ferait échouer l'insertion et perdre la trace, alors qu'un en-tête mal
     formé ne doit pas faire échouer l'écriture métier. */
  it("ignore ce qui n'est pas un identifiant, sans rien faire échouer", () => {
    const mauvais = ['pas-un-uuid', '', `${UUID}0`, ` ${UUID}`, [UUID], 42, null, undefined, {}];

    for (const valeur of mauvais) {
      let vu: string | null = UUID;
      poursuivreDansContexte(nouveauContexteRequete(valeur), () => {
        vu = operationCourante();
      });
      expect(vu).toBeNull();
    }
  });

  it('n’attribue aucune opération à un traitement lancé pour un auteur', () => {
    expect(executerAvecAuteur(AUTEUR_SYSTEME, () => operationCourante())).toBeNull();
  });
});
