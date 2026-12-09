/* Limites d'essais par fenêtre glissante de 15 minutes. L'horloge est pilotée par les faux
   minuteurs, et le module est rechargé APRÈS leur activation : le balayage périodique part au
   chargement (setInterval), il doit donc naître sous l'horloge simulée pour qu'elle le pilote. */

type Store = typeof import('../../src/services/auth/limite-essais.store');

const MINUTE = 60_000;
const FENETRE = 15 * MINUTE;

describe('limite-essais.store', () => {
  let store: Store;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetModules();
    store = require('../../src/services/auth/limite-essais.store');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  describe('réservation d’un essai', () => {
    it('admet les essais jusqu’au maximum, sans délai à annoncer', () => {
      const limite = store.creerLimiteEssais(3);

      for (let i = 0; i < 3; i++) {
        expect(limite.reserver('cle')).toEqual({ bloque: false, retryAfterSeconds: 0 });
      }
    });

    it('refuse l’essai suivant, en disant dans combien de secondes une place se libère', () => {
      const limite = store.creerLimiteEssais(5);
      // Cinq essais à une minute d'intervalle : le premier date de 5 minutes à la lecture.
      for (let i = 0; i < 5; i++) {
        limite.reserver('cle');
        jest.advanceTimersByTime(MINUTE);
      }

      // Le premier essai sort de la fenêtre dans 10 minutes.
      expect(limite.reserver('cle')).toEqual({ bloque: true, retryAfterSeconds: 600 });
    });

    /* LE POINT DE CONCEPTION : la vérification et le comptage se font d'un seul geste, sans
       aucune attente entre les deux. Vérifier d'abord puis compter après la lecture en base et
       bcrypt laisserait passer toute une rafale, chaque requête lisant le compteur avant que la
       première ne l'incrémente. */
    it('compte l’essai dès la réservation : une rafale ne dépasse jamais le maximum', () => {
      const limite = store.creerLimiteEssais(5);

      const rafale = Array.from({ length: 12 }, () => limite.reserver('cle'));

      expect(rafale.map((r) => r.bloque)).toEqual([
        ...Array<boolean>(5).fill(false),
        ...Array<boolean>(7).fill(true),
      ]);
    });

    // Un refus ne compte rien de plus : s'acharner ne prolonge pas le blocage.
    it('ne compte pas un essai refusé', () => {
      const limite = store.creerLimiteEssais(2);
      limite.reserver('cle');
      limite.reserver('cle');

      // Des refus répétés, une fois par minute, pendant toute la fenêtre.
      for (let i = 0; i < 14; i++) {
        jest.advanceTimersByTime(MINUTE);
        expect(limite.reserver('cle').bloque).toBe(true);
      }
      jest.advanceTimersByTime(MINUTE);

      // 15 minutes après les deux essais admis, tout est reparti : les refus n'ont rien retenu.
      expect(limite.reserver('cle')).toEqual({ bloque: false, retryAfterSeconds: 0 });
      expect(limite.reserver('cle').bloque).toBe(false);
      expect(limite.reserver('cle').bloque).toBe(true);
    });

    it('accepte un maximum de 1 : un seul essai par fenêtre', () => {
      const limite = store.creerLimiteEssais(1);

      expect(limite.reserver('cle').bloque).toBe(false);
      expect(limite.reserver('cle')).toEqual({ bloque: true, retryAfterSeconds: 900 });
    });
  });

  describe('fenêtre glissante de 15 minutes', () => {
    it('libère une place à la milliseconde où le plus ancien essai atteint 15 minutes', () => {
      const limite = store.creerLimiteEssais(1);
      limite.reserver('cle');

      // Une milliseconde avant l'échéance : encore bloqué, et l'attente s'arrondit à la seconde
      // supérieure, jamais à zéro (un Retry-After de 0 inviterait à réessayer trop tôt).
      jest.advanceTimersByTime(FENETRE - 1);
      expect(limite.reserver('cle')).toEqual({ bloque: true, retryAfterSeconds: 1 });

      jest.advanceTimersByTime(1);
      expect(limite.reserver('cle')).toEqual({ bloque: false, retryAfterSeconds: 0 });
    });

    it('arrondit l’attente à la seconde supérieure', () => {
      const limite = store.creerLimiteEssais(1);
      limite.reserver('cle');

      jest.advanceTimersByTime(500);
      // Il reste 899,5 secondes : 900 annoncées.
      expect(limite.reserver('cle').retryAfterSeconds).toBe(900);

      jest.advanceTimersByTime(500);
      expect(limite.reserver('cle').retryAfterSeconds).toBe(899);
    });

    /* GLISSANTE et non fixe : chaque essai sort 15 minutes après avoir été fait, un par un. Une
       fenêtre fixe rouvrirait tous les essais d'un coup à heure ronde. */
    it('libère les places une à une, chacune 15 minutes après son essai', () => {
      const limite = store.creerLimiteEssais(3);
      // Un essai à t = 0, puis deux à t = 10 min.
      limite.reserver('cle');
      jest.advanceTimersByTime(10 * MINUTE);
      limite.reserver('cle');
      limite.reserver('cle');

      // À t = 10 min : il faut attendre que l'essai de t = 0 sorte, dans 5 minutes.
      expect(limite.reserver('cle')).toEqual({ bloque: true, retryAfterSeconds: 300 });

      // À t = 15 min : une seule place s'est libérée, pas trois.
      jest.advanceTimersByTime(5 * MINUTE);
      expect(limite.reserver('cle').bloque).toBe(false);
      // La suivante attend l'essai de t = 10 min, soit encore 10 minutes.
      expect(limite.reserver('cle')).toEqual({ bloque: true, retryAfterSeconds: 600 });
    });

    it('oublie entièrement une clé restée 15 minutes sans essai', () => {
      const limite = store.creerLimiteEssais(5);
      for (let i = 0; i < 5; i++) limite.reserver('cle');
      expect(limite.reserver('cle').bloque).toBe(true);

      jest.advanceTimersByTime(FENETRE);

      // Cinq nouveaux essais passent : aucun des anciens ne compte plus.
      for (let i = 0; i < 5; i++) expect(limite.reserver('cle').bloque).toBe(false);
      expect(limite.reserver('cle').bloque).toBe(true);
    });
  });

  describe('clés', () => {
    it('compte chaque clé à part', () => {
      const limite = store.creerLimiteEssais(2);
      limite.reserver('premiere');
      limite.reserver('premiere');

      expect(limite.reserver('premiere').bloque).toBe(true);
      expect(limite.reserver('seconde').bloque).toBe(false);
    });

    it('efface les essais d’une clé, et d’elle seule', () => {
      const limite = store.creerLimiteEssais(2);
      for (const cle of ['premiere', 'seconde']) {
        limite.reserver(cle);
        limite.reserver(cle);
      }

      limite.effacer('premiere');

      // La clé effacée retrouve tous ses essais, pas seulement un.
      expect(limite.reserver('premiere').bloque).toBe(false);
      expect(limite.reserver('premiere').bloque).toBe(false);
      expect(limite.reserver('seconde').bloque).toBe(true);
    });

    it('ne fait rien en effaçant une clé inconnue', () => {
      const limite = store.creerLimiteEssais(1);

      expect(() => limite.effacer('jamais-vue')).not.toThrow();
      expect(limite.reserver('jamais-vue').bloque).toBe(false);
    });

    it('vide toutes les clés de la limite d’un coup', () => {
      const limite = store.creerLimiteEssais(1);
      limite.reserver('premiere');
      limite.reserver('seconde');

      limite.vider();

      expect(limite.reserver('premiere').bloque).toBe(false);
      expect(limite.reserver('seconde').bloque).toBe(false);
    });
  });

  describe('clé d’un compte', () => {
    it('réunit le type de compte et l’adresse, sans casse ni espaces de bord', () => {
      expect(store.cleCompte('admin', '  Camille.Rousseau@Test.FR ')).toBe(
        'admin:camille.rousseau@test.fr'
      );
    });

    // Comparée comme à la connexion : toutes les saisies d'une même adresse partagent un compteur.
    it('donne la même clé à toutes les écritures d’une même adresse', () => {
      const limite = store.creerLimiteEssais(2);

      limite.reserver(store.cleCompte('admin', 'camille.rousseau@test.fr'));
      limite.reserver(store.cleCompte('admin', ' CAMILLE.ROUSSEAU@test.fr'));

      expect(limite.reserver(store.cleCompte('admin', 'Camille.Rousseau@Test.fr\t')).bloque).toBe(
        true
      );
    });
  });

  describe('indépendance des limites', () => {
    it('ne partage rien entre deux limites, même sur la même clé', () => {
      const premiere = store.creerLimiteEssais(1);
      const seconde = store.creerLimiteEssais(1);
      premiere.reserver('cle');

      expect(premiere.reserver('cle').bloque).toBe(true);
      expect(seconde.reserver('cle').bloque).toBe(false);
    });

    it('ne vide et n’efface que la limite visée', () => {
      const premiere = store.creerLimiteEssais(1);
      const seconde = store.creerLimiteEssais(1);
      const troisieme = store.creerLimiteEssais(1);
      for (const limite of [premiere, seconde, troisieme]) limite.reserver('cle');

      premiere.vider();
      seconde.effacer('cle');

      expect(premiere.reserver('cle').bloque).toBe(false);
      expect(seconde.reserver('cle').bloque).toBe(false);
      expect(troisieme.reserver('cle').bloque).toBe(true);
    });

    /* Les trois limites de l'application : épuiser l'une ne doit jamais bloquer une autre. Un
       compte bloqué à la connexion doit pouvoir changer son mot de passe depuis son profil, et un
       administrateur bloqué sur le mot de passe de gestion doit pouvoir changer le sien. */
    it('sépare connexion, mot de passe de gestion et mot de passe actuel', () => {
      const cle = store.cleCompte('admin', 'camille.rousseau@test.fr');
      const limites = [store.essaisConnexion, store.essaisGestion, store.essaisMotDePasseActuel];

      for (const [rang, epuisee] of limites.entries()) {
        for (const limite of limites) limite.vider();
        /* Dix essais épuisent n'importe laquelle des trois limites (5 au plus). La boucle
           est BORNÉE : une limite qui ne bloquerait plus doit faire échouer ce test, pas le
           faire tourner sans fin. */
        for (let i = 0; i < 10; i++) epuisee.reserver(cle);
        expect(epuisee.reserver(cle).bloque).toBe(true);

        for (const [autreRang, autre] of limites.entries()) {
          if (autreRang !== rang) expect(autre.reserver(cle).bloque).toBe(false);
        }
      }
    });
  });

  describe('limites de l’application', () => {
    it('admet 5 échecs de connexion, 5 essais de gestion et 5 du mot de passe actuel', () => {
      expect(store.MAX_ECHECS_CONNEXION).toBe(5);
      expect(store.MAX_ESSAIS_GESTION).toBe(5);
      expect(store.MAX_ESSAIS_MOT_DE_PASSE_ACTUEL).toBe(5);

      for (const limite of [
        store.essaisConnexion,
        store.essaisGestion,
        store.essaisMotDePasseActuel,
      ]) {
        for (let i = 0; i < 5; i++) expect(limite.reserver('cle').bloque).toBe(false);
        expect(limite.reserver('cle').bloque).toBe(true);
      }
    });

    // Chaque refus dit de quelle limite il s'agit : trois messages, trois situations.
    it('donne à chaque limite son propre message de refus', () => {
      const messages = [
        store.TROP_DE_TENTATIVES,
        store.TROP_D_ESSAIS_GESTION,
        store.TROP_D_ESSAIS_MOT_DE_PASSE_ACTUEL,
      ];

      expect(new Set(messages).size).toBe(3);
      expect(store.TROP_DE_TENTATIVES).toContain('connexion');
      expect(store.TROP_D_ESSAIS_GESTION).toContain('mot de passe de gestion');
      // L'issue d'un profil bloqué est nommée dans le refus.
      expect(store.TROP_D_ESSAIS_MOT_DE_PASSE_ACTUEL).toContain('Mot de passe oublié');
    });
  });

  /* Le balayage ne change RIEN au comportement visible : une clé expirée se comporte déjà comme
     une clé absente. Il ne sert qu'à borner la mémoire, et ne s'observe donc que sur le
     compteur lui-même : les suppressions de clés sont espionnées. */
  describe('balayage périodique', () => {
    function clesSupprimees(espion: jest.SpyInstance): unknown[] {
      return espion.mock.calls.map(([cle]) => cle).filter((cle) => typeof cle === 'string');
    }

    it('retire toutes les 10 minutes les clés sorties de la fenêtre, et garde les autres', () => {
      const limite = store.creerLimiteEssais(5);
      // Un essai sur « ancienne » à t = 0, un sur « recente » à t = 8 min.
      limite.reserver('ancienne');
      jest.advanceTimersByTime(8 * MINUTE);
      limite.reserver('recente');
      const suppression = jest.spyOn(Map.prototype, 'delete');

      // Balayage de t = 10 min : les deux clés ont encore un essai dans la fenêtre.
      jest.advanceTimersByTime(2 * MINUTE);
      expect(clesSupprimees(suppression)).toEqual([]);

      // Balayage de t = 20 min : l'essai de t = 0 est sorti, celui de t = 8 min non.
      jest.advanceTimersByTime(10 * MINUTE);
      expect(clesSupprimees(suppression)).toEqual(['ancienne']);

      // Balayage de t = 30 min : la seconde clé est sortie à son tour.
      jest.advanceTimersByTime(10 * MINUTE);
      expect(clesSupprimees(suppression)).toEqual(['ancienne', 'recente']);
    });

    it('garde une clé dont un seul essai reste dans la fenêtre', () => {
      const limite = store.creerLimiteEssais(5);
      // Un essai à t = 0, un autre à t = 9 min.
      limite.reserver('cle');
      jest.advanceTimersByTime(9 * MINUTE);
      limite.reserver('cle');
      const suppression = jest.spyOn(Map.prototype, 'delete');

      // Balayage de t = 20 min : l'essai de t = 0 est sorti, mais celui de t = 9 min compte encore.
      jest.advanceTimersByTime(11 * MINUTE);

      expect(clesSupprimees(suppression)).toEqual([]);
    });

    it('balaie toutes les limites, celles de l’application comme les autres', () => {
      const autre = store.creerLimiteEssais(1);
      autre.reserver('cle-libre');
      store.essaisConnexion.reserver('admin:connexion@test.fr');
      store.essaisGestion.reserver('identifiant-admin');
      store.essaisMotDePasseActuel.reserver('admin:profil@test.fr');
      const suppression = jest.spyOn(Map.prototype, 'delete');

      jest.advanceTimersByTime(20 * MINUTE);

      expect(clesSupprimees(suppression).sort()).toEqual([
        'admin:connexion@test.fr',
        'admin:profil@test.fr',
        'cle-libre',
        'identifiant-admin',
      ]);
    });

    // Balayée ou non, une clé expirée rend ses essais : le balayage ne se voit pas de l'extérieur.
    it('ne change rien à ce que la limite répond', () => {
      const limite = store.creerLimiteEssais(1);
      limite.reserver('balayee');

      jest.advanceTimersByTime(20 * MINUTE);

      expect(limite.reserver('balayee')).toEqual({ bloque: false, retryAfterSeconds: 0 });
      expect(limite.reserver('balayee').bloque).toBe(true);
    });
  });
});

describe('limite-essais.store : minuteur du balayage', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  /* unref() : sans lui, ce minuteur garderait le processus en vie, et un arrêt du serveur
     attendrait indéfiniment (ou jusqu'à ce que l'orchestrateur le tue). */
  it('part au chargement, toutes les 10 minutes, sans retenir le processus', () => {
    const unref = jest.fn();
    const poser = jest
      .spyOn(globalThis, 'setInterval')
      .mockReturnValue({ unref } as unknown as ReturnType<typeof setInterval>);

    jest.isolateModules(() => {
      require('../../src/services/auth/limite-essais.store');
    });

    expect(poser).toHaveBeenCalledTimes(1);
    expect(poser).toHaveBeenCalledWith(expect.any(Function), 10 * 60_000);
    expect(unref).toHaveBeenCalledTimes(1);
  });
});
