import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { Op, UniqueConstraintError } from 'sequelize';
import { NOM_MAX } from '../../src/routes/auth/bornes';
import { REQUETE_INVALIDE } from '../../src/routes/schemas';
import { memeAdresse } from '../../src/services/auth/identifiant-email.service';
import { empreinteMotDePasse as empreinteDuJeton } from '../../src/services/auth/jeton-mot-de-passe.service';
import { lienMotDePasse } from '../../src/services/auth/lien-mot-de-passe.service';
import { administrateur, reinitialiserModeles } from './doublures';
import {
  ADRESSE_DU_FRONT,
  CLE_APPLICATIVE,
  entetes,
  fermerApplication,
  ID_ADMIN,
  modeles,
  motifsRefuses,
  obtenirApplication,
  reinitialiserLimites,
} from './harness';

/* Tests d'INTÉGRATION HTTP de l'authentification des administrateurs (/api/auth). Deux points
   de fond :
     • ANTI-ÉNUMÉRATION : une adresse inconnue et un mauvais mot de passe donnent EXACTEMENT la
       même réponse (même statut, même corps) ; rien ne doit permettre de savoir si un compte
       existe.
     • SÉRIALISATION du profil : un champ absent du schéma de réponse disparaît en silence, et
       l'empreinte du mot de passe ne doit sortir d'aucune route.
   bcrypt et jsonwebtoken ne sont pas doublés : les empreintes et les jetons sont les vrais. */

const MOT_DE_PASSE = 'MotDePasse1!';
const ADRESSE = 'camille.rousseau@exemple.invalid';
let empreinteMotDePasse: string;

const JETON_REFUSE = 'Session de réinitialisation invalide ou expirée.';

beforeAll(async () => {
  // Coût réduit : seule la suite compare à cette empreinte.
  empreinteMotDePasse = await bcrypt.hash(MOT_DE_PASSE, 4);
});

beforeEach(() => {
  reinitialiserModeles(modeles);
  reinitialiserLimites();
});

afterAll(async () => {
  await fermerApplication();
});

// Le compte du jeton de test, avec un mot de passe que la suite connaît.
function compte(surcharges: Record<string, unknown> = {}) {
  return administrateur({ id: ID_ADMIN, password_hash: empreinteMotDePasse, ...surcharges });
}

describe('POST /api/auth/login', () => {
  function connecter(payload: Record<string, unknown>) {
    return obtenirApplication().then((app) =>
      app.inject({ method: 'POST', url: '/api/auth/login', headers: entetes(), payload })
    );
  }

  it('émet un jeton exploitable sur les routes protégées', async () => {
    const app = await obtenirApplication();
    modeles.Admin.findOne.mockResolvedValue(compte());

    const connexion = await connecter({ email: ADRESSE, password: MOT_DE_PASSE });

    expect(connexion.statusCode).toBe(200);
    expect(Object.keys(connexion.json())).toEqual(['token']);
    const jeton = connexion.json().token as string;
    // Le jeton porte son type et l'identifiant du compte, signés en HS256.
    expect(jwt.verify(jeton, process.env.JWT_SECRET as string, { algorithms: ['HS256'] })).toEqual(
      expect.objectContaining({
        sub: ID_ADMIN,
        type: 'admin',
        email: ADRESSE,
        name: 'Camille Rousseau',
      })
    );

    modeles.Admin.findByPk.mockResolvedValue(compte());
    const suite = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { 'x-app-key': CLE_APPLICATIVE, authorization: `Bearer ${jeton}` },
    });
    expect(suite.statusCode).toBe(200);
    expect(suite.json().email).toBe(ADRESSE);
    expect(modeles.Admin.findByPk).toHaveBeenCalledWith(ID_ADMIN, expect.anything());
  });

  it("ne révèle JAMAIS si l'adresse existe : réponse identique dans les deux cas", async () => {
    modeles.Admin.findOne.mockResolvedValue(null);
    const inconnue = await connecter({ email: 'inconnue@exemple.invalid', password: MOT_DE_PASSE });

    modeles.Admin.findOne.mockResolvedValue(compte());
    const mauvaisMotDePasse = await connecter({ email: ADRESSE, password: 'PasLeBon1!' });

    expect(inconnue.statusCode).toBe(401);
    expect(mauvaisMotDePasse.statusCode).toBe(401);
    // Même corps, au caractère près.
    expect(inconnue.body).toBe(mauvaisMotDePasse.body);
    expect(inconnue.json()).toEqual({ error: 'Identifiants invalides.' });
  });

  /* UNE ADRESSE MAL FORMÉE EST CHERCHÉE, PUIS REFUSÉE COMME LES AUTRES. La refuser par le schéma
     paraîtrait économe : le refus ne serait écrit nulle part, et une simple espace de bord
     suffirait à y tomber. */
  it('cherche une adresse mal formée au lieu de la refuser en silence', async () => {
    modeles.Admin.findOne.mockResolvedValue(null);

    const reponse = await connecter({ email: 'pas-une-adresse', password: MOT_DE_PASSE });

    expect(reponse.statusCode).toBe(401);
    // Le même corps que pour un mot de passe faux : rien ne distingue les deux cas dehors.
    expect(reponse.json()).toEqual({ error: 'Identifiants invalides.' });
    expect(modeles.Admin.findOne).toHaveBeenCalled();
  });

  /* LES ESPACES DE BORD NE BLOQUENT PERSONNE : un clavier mobile ou un copier-coller ajoute une
     espace invisible. La casse non plus : l'adresse est comparée en minuscules des deux côtés. */
  it('connecte malgré une espace de bord et une majuscule dans l’adresse', async () => {
    modeles.Admin.findOne.mockResolvedValue(compte());

    const reponse = await connecter({
      email: '  Camille.Rousseau@Exemple.invalid  ',
      password: MOT_DE_PASSE,
    });

    expect(reponse.statusCode).toBe(200);
    // La base est interrogée sur l'adresse NORMALISÉE, pas sur la frappe brute.
    expect(modeles.Admin.findOne).toHaveBeenCalledWith({
      where: { [Op.and]: [memeAdresse('email', ADRESSE)] },
    });
  });

  it('étend la durée du jeton quand « Se souvenir de moi » est demandé', async () => {
    modeles.Admin.findOne.mockResolvedValue(compte());

    const [court, long] = await Promise.all(
      [false, true].map((remember) =>
        connecter({ email: ADRESSE, password: MOT_DE_PASSE, remember })
      )
    );

    const expiration = (reponse: { json(): { token: string } }) =>
      (jwt.decode(reponse.json().token) as { exp: number }).exp;
    expect(expiration(long)).toBeGreaterThan(expiration(court));
  });

  it('refuse la 6e tentative en 429, avec l’en-tête Retry-After, quel que soit le mot de passe', async () => {
    modeles.Admin.findOne.mockResolvedValue(compte());
    for (let i = 0; i < 5; i++) {
      expect((await connecter({ email: ADRESSE, password: 'PasLeBon1!' })).statusCode).toBe(401);
    }
    modeles.Admin.findOne.mockClear();

    const reponse = await connecter({ email: ADRESSE, password: MOT_DE_PASSE });

    expect(reponse.statusCode).toBe(429);
    expect(reponse.json()).toEqual({
      error: 'Trop de tentatives de connexion. Réessaie dans quelques minutes.',
    });
    expect(Number(reponse.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(reponse.headers['retry-after'])).toBeLessThanOrEqual(900);
    expect(modeles.Admin.findOne).not.toHaveBeenCalled();
  });

  it('rend 500 au format { error } quand la base ne répond pas', async () => {
    modeles.Admin.findOne.mockRejectedValue(new Error('connexion perdue'));

    const reponse = await connecter({ email: ADRESSE, password: MOT_DE_PASSE });

    expect(reponse.statusCode).toBe(500);
    expect(reponse.json()).toEqual({ error: 'Erreur interne du serveur.' });
  });
});

describe('GET /api/auth/me', () => {
  it('sert le profil, chaque champ passant le schéma, sans l’empreinte du mot de passe', async () => {
    const app = await obtenirApplication();
    // Le compte porte l'empreinte et une colonne que le schéma ne connaît pas.
    modeles.Admin.findByPk.mockResolvedValue(compte({ colonne_future: 'à ne pas servir' }));

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: entetes('admin'),
    });

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toEqual({
      id: ID_ADMIN,
      email: ADRESSE,
      name: 'Camille Rousseau',
      job_title: 'Comptabilité',
    });
    expect(reponse.body).not.toContain('$2b$');
  });

  it('sert un poste nul, et non absent, quand le compte n’en a pas', async () => {
    const app = await obtenirApplication();
    modeles.Admin.findByPk.mockResolvedValue(compte({ job_title: null }));

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: entetes('admin'),
    });

    expect(reponse.statusCode).toBe(200);
    expect(reponse.json()).toHaveProperty('job_title', null);
  });

  it("rend 404 quand le compte du jeton n'existe plus", async () => {
    const app = await obtenirApplication();
    modeles.Admin.findByPk.mockResolvedValue(null);

    const reponse = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: entetes('admin'),
    });

    expect(reponse.statusCode).toBe(404);
    expect(reponse.json()).toEqual({ error: 'Administrateur non trouvé.' });
  });
});

describe('PATCH /api/auth/me', () => {
  function modifier(payload: Record<string, unknown>) {
    return obtenirApplication().then((app) =>
      app.inject({ method: 'PATCH', url: '/api/auth/me', headers: entetes('admin'), payload })
    );
  }

  it('met à jour le nom et rend le profil complet, sans l’empreinte', async () => {
    const admin = compte();
    modeles.Admin.findByPk.mockResolvedValue(admin);

    const reponse = await modifier({ name: 'Camille R.' });

    expect(reponse.statusCode).toBe(200);
    expect(admin.update).toHaveBeenCalledWith({ name: 'Camille R.' });
    expect(reponse.json()).toEqual({
      id: ID_ADMIN,
      email: ADRESSE,
      name: 'Camille R.',
      job_title: 'Comptabilité',
    });
  });

  /* Le profil affiche le poste sans pouvoir le modifier : envoyé quand même, il est retiré du
     corps par le schéma, et le poste enregistré repart tel quel. */
  it('ne modifie jamais le poste, même envoyé dans le corps', async () => {
    const admin = compte();
    modeles.Admin.findByPk.mockResolvedValue(admin);

    const reponse = await modifier({ name: 'Camille R.', job_title: 'Direction' });

    expect(reponse.statusCode).toBe(200);
    expect(admin.update).toHaveBeenCalledWith({ name: 'Camille R.' });
    expect(reponse.json().job_title).toBe('Comptabilité');
  });

  it('rend 400 quand aucun champ connu ne reste après élagage du corps', async () => {
    for (const payload of [{}, { job_title: 'Direction' }, { password_hash: 'forgee' }]) {
      const reponse = await modifier(payload);

      expect(reponse.statusCode).toBe(400);
      expect(reponse.json()).toEqual({ error: 'Aucun champ valide à mettre à jour.' });
    }
    expect(modeles.Admin.findByPk).not.toHaveBeenCalled();
  });

  it('enregistre et rend le nom sans ses espaces de bord', async () => {
    const admin = compte();
    modeles.Admin.findByPk.mockResolvedValue(admin);

    const reponse = await modifier({ name: '  Camille R. \t' });

    expect(reponse.statusCode).toBe(200);
    expect(admin.update).toHaveBeenCalledWith({ name: 'Camille R.' });
    expect(reponse.json().name).toBe('Camille R.');
  });

  // Le schéma laisse passer un nom fait d'espaces (il n'est pas vide) : le contrôleur le refuse.
  it('rend 400 sur un nom fait d’espaces, sans lire le compte', async () => {
    const reponse = await modifier({ name: '   ' });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: 'Le nom est obligatoire.' });
    expect(modeles.Admin.findByPk).not.toHaveBeenCalled();
  });

  // La colonne garde 255 caractères : au-delà, la base lèverait, et la réponse serait un 500.
  it('rend 400 sur un nom de 256 caractères, sans lire le compte, et accepte 255', async () => {
    const tropLong = await modifier({ name: 'N'.repeat(NOM_MAX + 1) });
    expect(tropLong.statusCode).toBe(400);
    expect(tropLong.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual(['body/name must NOT have more than 255 characters']);
    expect(modeles.Admin.findByPk).not.toHaveBeenCalled();

    modeles.Admin.findByPk.mockResolvedValue(compte());
    const aLaBorne = await modifier({ name: 'N'.repeat(NOM_MAX) });
    expect(aLaBorne.statusCode).toBe(200);
    expect(aLaBorne.json().name).toHaveLength(255);
  });

  // Ici une adresse s'ENREGISTRE : son format est validé, contrairement à la connexion.
  it('rend 400 sur une adresse mal formée, sans lire le compte', async () => {
    const reponse = await modifier({ email: 'pas-une-adresse' });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual(['body/email must match format "email"']);
    expect(modeles.Admin.findByPk).not.toHaveBeenCalled();
  });

  it('change l’adresse de connexion avec le mot de passe actuel', async () => {
    const admin = compte();
    modeles.Admin.findByPk.mockResolvedValue(admin);
    modeles.Admin.count.mockResolvedValue(0);

    const reponse = await modifier({
      email: 'nouvelle@exemple.invalid',
      current_password: MOT_DE_PASSE,
    });

    expect(reponse.statusCode).toBe(200);
    // Le mot de passe actuel sert à vérifier, il ne s'écrit pas.
    expect(admin.update).toHaveBeenCalledWith({ email: 'nouvelle@exemple.invalid' });
    expect(reponse.json().email).toBe('nouvelle@exemple.invalid');
  });

  it('refuse de changer l’adresse sans le mot de passe actuel, ou avec un faux', async () => {
    const admin = compte();
    modeles.Admin.findByPk.mockResolvedValue(admin);
    modeles.Admin.count.mockResolvedValue(0);

    const sans = await modifier({ email: 'nouvelle@exemple.invalid' });
    const faux = await modifier({
      email: 'nouvelle@exemple.invalid',
      current_password: 'PasLeBon1!',
    });

    expect(sans.statusCode).toBe(400);
    expect(sans.json()).toEqual({
      error: "Saisis ton mot de passe actuel pour changer d'adresse de connexion.",
    });
    expect(faux.statusCode).toBe(400);
    expect(faux.json()).toEqual({ error: 'Le mot de passe actuel est incorrect.' });
    expect(admin.update).not.toHaveBeenCalled();
  });

  it('refuse en 429, avec Retry-After, après 5 mots de passe actuels faux', async () => {
    modeles.Admin.findByPk.mockResolvedValue(compte());
    modeles.Admin.count.mockResolvedValue(0);
    const essai = { email: 'nouvelle@exemple.invalid', current_password: 'PasLeBon1!' };
    for (let i = 0; i < 5; i++) expect((await modifier(essai)).statusCode).toBe(400);

    const reponse = await modifier({ ...essai, current_password: MOT_DE_PASSE });

    expect(reponse.statusCode).toBe(429);
    expect(reponse.json().error).toContain('Trop de tentatives sur le mot de passe actuel');
    expect(Number(reponse.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('rend 409 quand un autre administrateur porte déjà cette adresse', async () => {
    modeles.Admin.findByPk.mockResolvedValue(compte());
    modeles.Admin.count.mockResolvedValue(1);

    const reponse = await modifier({
      email: 'deja.prise@exemple.invalid',
      current_password: MOT_DE_PASSE,
    });

    expect(reponse.statusCode).toBe(409);
    expect(reponse.json()).toEqual({ error: 'Un administrateur avec cet email existe déjà.' });
  });

  // Deux écritures simultanées : la contrainte de la base reste le dernier filet.
  it('rend 409 quand la contrainte d’unicité de la base refuse l’écriture', async () => {
    const admin = compte();
    admin.update = jest.fn(async () => {
      throw new UniqueConstraintError({});
    });
    modeles.Admin.findByPk.mockResolvedValue(admin);
    modeles.Admin.count.mockResolvedValue(0);

    const reponse = await modifier({
      email: 'deja.prise@exemple.invalid',
      current_password: MOT_DE_PASSE,
    });

    expect(reponse.statusCode).toBe(409);
    expect(reponse.json()).toEqual({ error: 'Un administrateur avec cet email existe déjà.' });
  });
});

describe('PATCH /api/auth/me/password', () => {
  function changer(payload: Record<string, unknown>) {
    return obtenirApplication().then((app) =>
      app.inject({
        method: 'PATCH',
        url: '/api/auth/me/password',
        headers: entetes('admin'),
        payload,
      })
    );
  }

  it('remplace le mot de passe et rend 204 avec un corps vide', async () => {
    const admin = compte();
    modeles.Admin.findByPk.mockResolvedValue(admin);

    const reponse = await changer({
      old_password: MOT_DE_PASSE,
      new_password: 'NouveauMotDePasse1!',
    });

    expect(reponse.statusCode).toBe(204);
    expect(reponse.body).toBe('');
    // Seule l'empreinte est écrite, au coût commun, jamais le mot de passe en clair.
    const champs = admin.update.mock.calls[0][0] as { password_hash: string };
    expect(Object.keys(champs)).toEqual(['password_hash']);
    expect(bcrypt.getRounds(champs.password_hash)).toBe(12);
    expect(await bcrypt.compare('NouveauMotDePasse1!', champs.password_hash)).toBe(true);
  });

  it('rend 400 sur un mot de passe actuel incorrect, sans rien écrire', async () => {
    const admin = compte();
    modeles.Admin.findByPk.mockResolvedValue(admin);

    const reponse = await changer({
      old_password: 'PasLeBon1!',
      new_password: 'NouveauMotDePasse1!',
    });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: 'Le mot de passe actuel est incorrect.' });
    expect(admin.update).not.toHaveBeenCalled();
  });

  it('rend 400 sur un nouveau mot de passe trop court (schéma), sans lire le compte', async () => {
    const reponse = await changer({ old_password: MOT_DE_PASSE, new_password: 'Court1!' });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual([
      expect.stringMatching(/new_password must NOT have fewer than 8 characters/),
    ]);
    expect(modeles.Admin.findByPk).not.toHaveBeenCalled();
  });

  // Assez long pour le schéma, trop faible pour la règle commune : c'est le contrôleur qui refuse.
  it('rend 400 sur un nouveau mot de passe assez long mais trop faible', async () => {
    const reponse = await changer({ old_password: MOT_DE_PASSE, new_password: 'motdepasse' });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({
      error: 'Le mot de passe ne respecte pas tous les critères de sécurité.',
    });
    expect(modeles.Admin.findByPk).not.toHaveBeenCalled();
  });

  it('rend 404 quand le compte du jeton n’existe plus', async () => {
    modeles.Admin.findByPk.mockResolvedValue(null);

    const reponse = await changer({
      old_password: MOT_DE_PASSE,
      new_password: 'NouveauMotDePasse1!',
    });

    expect(reponse.statusCode).toBe(404);
    expect(reponse.json()).toEqual({ error: 'Administrateur non trouvé.' });
  });
});

describe('Lien « choisir mon mot de passe »', () => {
  function poster(etape: 'reset' | 'check', payload: Record<string, unknown>) {
    return obtenirApplication().then((app) =>
      app.inject({
        method: 'POST',
        url: `/api/auth/forgot-password/${etape}`,
        headers: entetes(),
        payload,
      })
    );
  }

  // Un jeton de réinitialisation forgé avec le bon secret, pour les cas de refus.
  function jetonDeReinitialisation(revendications: Record<string, unknown>) {
    return jwt.sign(
      {
        sub: ADRESSE,
        type: 'password_reset',
        account_type: 'admin',
        mdp: empreinteDuJeton(empreinteMotDePasse),
        ...revendications,
      },
      process.env.JWT_SECRET as string,
      { algorithm: 'HS256', expiresIn: '15m' }
    );
  }

  /* MiamPlan n'envoie aucun email : le lien se crée sur le serveur (commands/lien-mot-de-passe),
     et aucune route ne délivre ni code ni lien. */
  it.each(['/api/auth/forgot-password', '/api/auth/forgot-password/verify'])(
    'ne sert aucune demande de code (%s, 404)',
    async (url) => {
      const app = await obtenirApplication();

      const reponse = await app.inject({
        method: 'POST',
        url,
        headers: entetes(),
        payload: { email: ADRESSE, code: '123456' },
      });

      expect(reponse.statusCode).toBe(404);
      expect(modeles.Admin.count).not.toHaveBeenCalled();
      expect(modeles.Admin.findOne).not.toHaveBeenCalled();
    }
  );

  /* Le parcours ENTIER, depuis le vrai lien que crée la commande du serveur : lien contrôlé à
     l'ouverture de la page, nouveau mot de passe, puis le même jeton rejoué. La base est simulée
     par un compte dont l'empreinte change à l'écriture. */
  it('mène du lien au nouveau mot de passe, et le jeton ne sert qu’une fois', async () => {
    let empreinteEnBase = empreinteMotDePasse;
    modeles.Admin.findOne.mockImplementation(async () => ({ password_hash: empreinteEnBase }));
    modeles.Admin.update.mockImplementation(
      async (valeurs: { password_hash: string }, options: { where: Record<symbol, unknown[]> }) => {
        // Comme la base : n'écrit que si l'empreinte attendue est encore celle enregistrée.
        const [, condition] = options.where[Op.and] as [unknown, { password_hash: string }];
        if (condition.password_hash !== empreinteEnBase) return [0];
        empreinteEnBase = valeurs.password_hash;
        return [1];
      }
    );

    // 1. Le lien mène à la page dédiée de l'espace d'administration.
    const lien = new URL(lienMotDePasse('admin', ADRESSE, empreinteMotDePasse));
    expect(`${lien.origin}${lien.pathname}`).toBe(`${ADRESSE_DU_FRONT}/reset-password`);
    const jeton = lien.searchParams.get('token') as string;

    // Ce jeton n'est PAS un jeton de session : il n'ouvre aucune route protégée.
    const app = await obtenirApplication();
    const session = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { 'x-app-key': CLE_APPLICATIVE, authorization: `Bearer ${jeton}` },
    });
    expect(session.statusCode).toBe(403);
    expect(modeles.Admin.findByPk).not.toHaveBeenCalled();

    // 2. La page contrôle le lien à l'ouverture.
    const controle = await poster('check', { reset_token: jeton });
    expect(controle.statusCode).toBe(200);
    expect(controle.json()).toEqual({ valid: true, email: ADRESSE });

    // 3. Un mot de passe faible est refusé, un robuste est enregistré, haché.
    const faible = await poster('reset', { reset_token: jeton, new_password: 'motdepasse' });
    expect(faible.statusCode).toBe(400);
    expect(faible.json()).toEqual({
      error: 'Le mot de passe ne respecte pas tous les critères de sécurité.',
    });
    const reinitialisation = await poster('reset', {
      reset_token: jeton,
      new_password: 'NouveauMotDePasse1!',
    });
    expect(reinitialisation.statusCode).toBe(200);
    expect(reinitialisation.json()).toEqual({ message: 'Mot de passe modifié.' });
    expect(await bcrypt.compare('NouveauMotDePasse1!', empreinteEnBase)).toBe(true);
    expect(bcrypt.getRounds(empreinteEnBase)).toBe(12);

    // 4. USAGE UNIQUE : le même jeton, rejoué, ne vaut plus rien.
    const rejoue = await poster('reset', {
      reset_token: jeton,
      new_password: 'EncoreUnAutre1!',
    });
    expect(rejoue.statusCode).toBe(400);
    expect(rejoue.json()).toEqual({ error: JETON_REFUSE });
    expect((await poster('check', { reset_token: jeton })).statusCode).toBe(400);
    expect(await bcrypt.compare('NouveauMotDePasse1!', empreinteEnBase)).toBe(true);
  });

  it('rend 400 sur un jeton de réinitialisation illisible', async () => {
    const reponse = await poster('reset', {
      reset_token: 'jeton.forge.invalide',
      new_password: 'NouveauMotDePasse1!',
    });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: JETON_REFUSE });
    expect(modeles.Admin.update).not.toHaveBeenCalled();
  });

  /* Un jeton de SESSION est signé avec le même secret : il ne doit pas permettre de remplacer
     le mot de passe sans le connaître. */
  it('refuse un jeton de session à la place du jeton de réinitialisation', async () => {
    modeles.Admin.findOne.mockResolvedValue(compte());
    const jetonDeSession = jwt.sign(
      { sub: ADRESSE, type: 'admin', email: ADRESSE, name: 'Camille Rousseau' },
      process.env.JWT_SECRET as string,
      { algorithm: 'HS256' }
    );

    for (const etape of ['reset', 'check'] as const) {
      const reponse = await poster(etape, {
        reset_token: jetonDeSession,
        new_password: 'NouveauMotDePasse1!',
      });

      expect(reponse.statusCode).toBe(400);
      expect(reponse.json()).toEqual({ error: JETON_REFUSE });
    }
    expect(modeles.Admin.update).not.toHaveBeenCalled();
  });

  it('refuse un jeton de réinitialisation émis pour un AUTRE type de compte', async () => {
    modeles.Admin.findOne.mockResolvedValue(compte());

    const reponse = await poster('reset', {
      reset_token: jetonDeReinitialisation({ account_type: 'client' }),
      new_password: 'NouveauMotDePasse1!',
    });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: JETON_REFUSE });
    expect(modeles.Admin.update).not.toHaveBeenCalled();
  });

  it('refuse un jeton émis pour un mot de passe qui a changé depuis', async () => {
    modeles.Admin.findOne.mockResolvedValue(compte({ password_hash: '$2b$12$autreempreinte' }));

    const reponse = await poster('check', { reset_token: jetonDeReinitialisation({}) });

    expect(reponse.statusCode).toBe(400);
    expect(reponse.json()).toEqual({ error: JETON_REFUSE });
  });

  it('rend 500 au format { error } quand la base ne répond pas', async () => {
    modeles.Admin.findOne.mockRejectedValue(new Error('connexion perdue'));

    const reponse = await poster('check', { reset_token: jetonDeReinitialisation({}) });

    expect(reponse.statusCode).toBe(500);
    expect(reponse.json()).toEqual({ error: 'Erreur interne du serveur.' });
  });
});

/* BORNES DES CHAMPS D'IDENTIFICATION. Sans elles, une route publique accepterait une chaîne de
   n'importe quelle longueur : chaque adresse inconnue resterait 15 minutes en mémoire dans le
   compteur de connexion et partirait dans les journaux. Au-delà de la borne, le schéma refuse en
   400, AVANT toute recherche en base ; à la borne, la saisie passe. */
describe("Bornes des champs d'identification", () => {
  const DOMAINE = '@exemple.invalid';
  // Une adresse de cette longueur exacte.
  const adresse = (longueur: number) => `${'a'.repeat(longueur - DOMAINE.length)}${DOMAINE}`;
  // 129 caractères : un de trop.
  const MOT_DE_PASSE_TROP_LONG = `Aa1!${'a'.repeat(125)}`;

  function poster(url: string, payload: Record<string, unknown>) {
    return obtenirApplication().then((app) =>
      app.inject({ method: 'POST', url, headers: entetes(), payload })
    );
  }

  it('connexion : refuse une adresse ou un mot de passe trop long sans chercher le compte', async () => {
    const adresseTropLongue = await poster('/api/auth/login', {
      email: adresse(255),
      password: MOT_DE_PASSE,
    });
    const motDePasseTropLong = await poster('/api/auth/login', {
      email: ADRESSE,
      password: MOT_DE_PASSE_TROP_LONG,
    });

    expect(adresseTropLongue.statusCode).toBe(400);
    expect(motDePasseTropLong.statusCode).toBe(400);
    expect(adresseTropLongue.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual([
      expect.stringMatching(/email must NOT have more than 254 characters/),
      expect.stringMatching(/password must NOT have more than 128 characters/),
    ]);
    expect(modeles.Admin.findOne).not.toHaveBeenCalled();
  });

  it('connexion : accepte une adresse de 254 caractères et un mot de passe de 128', async () => {
    modeles.Admin.findOne.mockResolvedValue(null);

    const reponse = await poster('/api/auth/login', {
      email: adresse(254),
      password: MOT_DE_PASSE_TROP_LONG.slice(0, 128),
    });

    // La borne est incluse : le contrôleur a cherché le compte, et ne l'a pas trouvé.
    expect(reponse.statusCode).toBe(401);
    expect(modeles.Admin.findOne).toHaveBeenCalled();
  });

  it('réinitialisation : refuse un jeton ou un mot de passe trop long', async () => {
    const jetonTropLong = await poster('/api/auth/forgot-password/reset', {
      reset_token: 'j'.repeat(1025),
      new_password: 'NouveauMotDePasse1!',
    });
    const motDePasseTropLong = await poster('/api/auth/forgot-password/reset', {
      reset_token: 'jeton',
      new_password: MOT_DE_PASSE_TROP_LONG,
    });
    const lienTropLong = await poster('/api/auth/forgot-password/check', {
      reset_token: 'j'.repeat(1025),
    });

    expect(jetonTropLong.statusCode).toBe(400);
    expect(motDePasseTropLong.statusCode).toBe(400);
    expect(lienTropLong.statusCode).toBe(400);
    expect(jetonTropLong.json()).toEqual({ error: REQUETE_INVALIDE });
    expect(motifsRefuses()).toEqual([
      expect.stringMatching(/reset_token must NOT have more than 1024/),
      expect.stringMatching(/new_password must NOT have more than 128/),
      expect.stringMatching(/reset_token must NOT have more than 1024/),
    ]);
  });

  it('changement de mot de passe : refuse un nouveau mot de passe trop long', async () => {
    const app = await obtenirApplication();

    const reponse = await app.inject({
      method: 'PATCH',
      url: '/api/auth/me/password',
      headers: entetes('admin'),
      payload: { old_password: MOT_DE_PASSE, new_password: MOT_DE_PASSE_TROP_LONG },
    });

    expect(reponse.statusCode).toBe(400);
    expect(modeles.Admin.findByPk).not.toHaveBeenCalled();
  });
});
