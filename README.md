# MiamPlan : backend

API REST de MiamPlan, l'application personnelle de recettes, de planning des repas, de meal prep et de
courses : Fastify 5, Sequelize 6 sur PostgreSQL, TypeScript strict, Jest, Biome.

Elle sert le front de MiamPlan (son propre dépôt), protégée par une clé applicative et par un jeton de session.

## Démarrage rapide

```bash
npm install
cp .env.example .env     # voir « Configuration »
npm run dev
```

Le serveur démarre sur `http://localhost:3000`. La documentation de l'API est sur
`http://localhost:3000/docs` (jamais servie en production).

```bash
npm test                 # toute la suite
npm run test:watch       # en continu
npm run test:coverage    # avec le plancher de couverture, comme la CI
npm run lint             # format et lint (Biome)
npm run lint:fix         # corrige ce qui peut l'être
npm run build            # compile vers dist/
npm start                # lance le build compilé
```

## Configuration

Prérequis : Node 26 ou plus (comme la CI et l'image Docker), PostgreSQL 13 ou plus (pour `gen_random_uuid()`).

Toutes les variables sont décrites dans `.env.example`. Le serveur refuse de démarrer s'il en manque une
requise.

| Variable | Requise | Rôle |
|---|---|---|
| `NODE_ENV` | non | `development` (par défaut), `production` ou `test` |
| `PORT`, `HOST` | non | Adresse d'écoute (`3000`, `0.0.0.0`) |
| `DB_NAME`, `DB_USER` | oui | Base PostgreSQL (`DB_HOST`, `DB_PORT`, `DB_PASSWORD`, `DB_SSL` en option) |
| `CORS_ORIGIN` | oui | Origines autorisées, séparées par des virgules |
| `APP_KEY` | oui | Clé applicative, identique à `VITE_APP_KEY` du front (`openssl rand -hex 32`) |
| `JWT_SECRET` | oui | Signature des jetons (`openssl rand -hex 32`) |
| `JWT_EXPIRES_IN`, `JWT_REMEMBER_EXPIRES_IN` | non | Durée d'une session (8 h) et de « Se souvenir de moi » (30 j) |
| `FRONT_ADMIN_URL` | en production | Adresse du front, où mène le lien « choisir mon mot de passe » |
| `ADMIN_MGMT_PASSWORD_HASH` | pour gérer les admins | Hachage bcrypt du mot de passe de gestion |
| `LOG_LEVEL`, `LOG_DIR` | non | Journaux (`info`, `logs`) |

**Sans mot de passe de gestion**, la création, la modification et la suppression d'un administrateur
répondent 503 ; la lecture reste possible.

**Avec `DB_SSL=true`**, le certificat de la base est toujours vérifié. S'il est signé par une autorité
privée, son certificat racine se déclare par `NODE_EXTRA_CA_CERTS` (chemin du fichier PEM), posée dans
l'environnement du processus : Node la lit au démarrage, avant le `.env`.

### Le premier administrateur, et le choix des mots de passe

Il n'y a pas d'inscription : un administrateur est créé par un autre. Le premier se pose en base, par un
script SQL passé à la main. Un compte naît toujours sans mot de passe connu.

**MiamPlan n'envoie aucun email.** Le mot de passe d'un compte, le premier comme celui qu'on a oublié, se
choisit par un lien que crée une commande du serveur. Qui la lance transmet le lien au titulaire du compte :

```bash
npm run lien-mot-de-passe -- <adresse> --bienvenue   # premier mot de passe : page « Bienvenue »
npm run lien-mot-de-passe -- <adresse>               # mot de passe oublié : page « Nouveau mot de passe »
node dist/commands/lien-mot-de-passe.js <adresse>    # la même, une fois compilée (production, Docker)
```

La commande lit la base et `FRONT_ADMIN_URL` comme le serveur, dans le `.env`. Le lien s'écrit dans le
terminal, jamais dans les journaux. Il vaut 72 heures, ne sert qu'une fois, et ne vaut plus rien dès que le
mot de passe change.

### La table Ciqual

Les aliments génériques viennent de la table Ciqual de l'ANSES (licence ouverte Etalab 2.0), téléchargée à la
main sur [entrepot.recherche.data.gouv.fr](https://entrepot.recherche.data.gouv.fr/dataset.xhtml?persistentId=doi:10.57745/RDMHWY) :
les fichiers XML `alim_AAAA_MM_JJ.xml` et `compo_AAAA_MM_JJ.xml`, posés seuls dans un dossier.

```bash
npm run import-ciqual -- <dossier>               # depuis les sources
node dist/commands/import-ciqual.js <dossier>    # la même, une fois compilée (production, Docker)
```

La commande lit la base dans le `.env`, comme le serveur. Elle ajoute les aliments nouveaux et met à jour le
nom et les valeurs de ceux qui ont changé, en une seule transaction : en cas d'échec, rien n'est modifié.
Relancée sur une version déjà importée, elle ne change rien. Un aliment absent de la nouvelle version reste en
base. Les allergènes et le régime ne sont jamais réécrits : ils appartiennent à qui les a vérifiés.

Ce que la lecture décide :

- une valeur « - » (inconnue) s'enregistre vide, distincte de zéro ; « traces » et « < x » valent 0 ;
- les valeurs sont arrondies à trois décimales, comme la colonne ;
- Ciqual ne donne aucun allergène : ceux d'un aliment ajouté, et son régime, sont **proposés d'après son
  groupe** (`services/ciqual/correspondance-ciqual.service.ts`), posés plutôt qu'omis dans le doute, et
  l'aliment reste « à vérifier » tant que personne ne les a confirmés.

### La base de données

En développement, le serveur synchronise les modèles avec la base à chaque démarrage
(`sync({ alter: true })`). **En production, jamais** : le schéma ne change que par un script SQL, passé à
la main. Les scripts sont gardés hors de ce dépôt.

## Architecture

```
src/
├── server.ts                 Point d'entrée : connexion, écoute, arrêt propre
├── app.ts                    buildApp() : assemble l'application sans la démarrer
├── commands/                 Commandes du serveur : le lien « choisir mon mot de passe », l'import de Ciqual
├── middlewares/
│   ├── app-key.middleware.ts               Clé applicative (toutes les routes /api)
│   ├── auth.middleware.ts                  Jeton de session, par type de compte
│   └── management-password.middleware.ts   Mot de passe de gestion
├── models/
│   ├── Admin.ts, EntityHistory.ts, Food.ts, FoodConversion.ts
│   ├── Recipe.ts, RecipeIngredient.ts, RecipeStep.ts
│   └── index.ts              Point d'entrée unique des modèles, et leurs relations
├── routes/
│   ├── schemas.ts            Schémas partagés (erreur, identifiant)
│   ├── auth/                 Connexion, profil, lien de mot de passe, bornes des champs
│   ├── admin/                Gestion des administrateurs
│   ├── food/                 Les aliments et leurs conversions
│   ├── recipe/               Les recettes, leurs ingrédients et leurs étapes
│   └── historique/           Lecture de l'historique d'une fiche
├── controllers/              Une fonction par route, mêmes dossiers que routes/
├── services/
│   ├── env.service.ts        Variables d'environnement, lues une seule fois
│   ├── identite.service.ts   Nom de l'application
│   ├── logger.service.ts     Journaux (Winston)
│   ├── db/                   Connexion Sequelize, recherches (jokers échappés, sans accents)
│   ├── aliments/             Listes de référence : valeurs, allergènes, régimes, unités
│   ├── ciqual/               Lecture des fichiers de Ciqual, allergènes proposés par groupe
│   ├── recettes/             Listes et bornes d'une recette ; poids, calories, allergènes et régime
│   │                         calculés à la lecture ; trace de ses lignes dans l'historique
│   ├── auth/                 Jetons, limites d'essais, mots de passe, liens, adresses
│   └── historique/           Hooks, contexte de l'auteur, écriture, lecture des noms
```

### Choix de structure

**`buildApp()` construit, `server.ts` démarre.** L'application se monte sans ouvrir de port ni de connexion :
les tests d'intégration construisent la vraie et l'interrogent par `app.inject()`.

**Les routes décrivent, les contrôleurs décident.** Un fichier de routes déclare l'adresse, le droit d'accès,
ce qui entre et ce qui sort. Le schéma de réponse sert à écrire la réponse : un champ qui n'y figure pas
disparaît, un type faux fait répondre 500. D'où les tests d'intégration.

**Toutes les erreurs sortent au format `{ error: "phrase" }`**, refus de validation compris. Un refus de
validation répond une phrase française (`REQUETE_INVALIDE`) ; son motif précis, en anglais, est journalisé
avec le gabarit de la route, jamais avec le corps.

**L'historique est écrit par les hooks des modèles**, pas par les contrôleurs : un chemin d'écriture oublié
est tracé quand même. L'auteur voyage dans un `AsyncLocalStorage`, déposé par le middleware
d'authentification. Dans une requête, les modifications d'une même fiche s'écrivent en une seule ligne, à la
fin. Une écriture de masse ne déclenche aucun hook : sur une table suivie, on écrit sur l'instance.
Les ingrédients et les étapes d'une recette, eux, se remplacent en masse et ne sont pas suivis : leur trace
s'écrit sur la recette, explicitement (`services/recettes/trace-recette.service.ts`).

**Ce qu'une recette contient se calcule à la lecture**, jamais stocké : le poids de chaque ingrédient (par
les conversions de son aliment, ou sa densité pour un volume), ses calories et ses macros, ses allergènes
hérités et son régime. Un aliment corrigé change aussitôt les recettes qui l'emploient.

**Les limites d'essais sont en mémoire du processus** (`services/auth/limite-essais.store.ts`). Elles
supposent une seule instance du backend ; réparti sur plusieurs, cet état doit passer sur un support partagé.

## Routes

Toutes les routes `/api/*` exigent l'en-tête `X-App-Key` : absent ou faux, elles répondent 403 (et non
401, que le front lit comme une session expirée). Les routes protégées exigent en plus
`Authorization: Bearer <jeton>`.

### Authentification : `/api/auth`

| Méthode | Route | Accès | Rôle |
|---|---|---|---|
| POST | `/login` | public | Connexion ; 5 échecs en 15 minutes par adresse, puis 429 |
| GET | `/me` | admin | Profil du compte connecté |
| PATCH | `/me` | admin | Nom, adresse (mot de passe actuel exigé pour l'adresse) |
| PATCH | `/me/password` | admin | Changement de mot de passe |
| POST | `/forgot-password/check` | public | Dit si un lien est encore valable |
| POST | `/forgot-password/reset` | public | Choisit le nouveau mot de passe |

Aucune route ne délivre de lien : il se crée sur le serveur (`npm run lien-mot-de-passe`).

### Administrateurs : `/api/admins`

| Méthode | Route | Accès | Rôle |
|---|---|---|---|
| GET | `/` | admin | Liste |
| POST | `/` | admin + gestion | Création, sans mot de passe connu |
| PATCH | `/:id` | admin + gestion | Email, nom, poste |
| DELETE | `/:id` | admin + gestion | Suppression (jamais de son propre compte) |

« gestion » : l'en-tête `x-management-password`.

### Aliments : `/api/foods`

| Méthode | Route | Accès | Rôle |
|---|---|---|---|
| GET | `/` | admin | Liste paginée (`page`, `limit`, `search` sans casse ni accents) : `{ data, total, page, limit }` |
| GET | `/:id` | admin | Fiche, avec ses conversions |
| POST | `/` | admin | Création d'un aliment personnel |
| PATCH | `/:id` | admin | Modification ; un aliment Ciqual n'accepte que ses allergènes et son régime (400) |
| POST | `/:id/conversions` | admin | Ajout d'une conversion ; une seule par unité et taille (409) |
| PATCH | `/:id/conversions/:conversionId` | admin | Poids d'une conversion |
| DELETE | `/:id/conversions/:conversionId` | admin | Suppression d'une conversion |

Écrire les allergènes ou le régime d'un aliment les date comme vérifiés (`allergens_checked_at`). Un aliment
ne se supprime pas encore : il attend la corbeille.

### Recettes : `/api/recipes`

| Méthode | Route | Accès | Rôle |
|---|---|---|---|
| GET | `/` | admin | Liste paginée, triée par titre (`page`, `limit`, `search` dans le titre et les ingrédients, `dish_type`, répétable pour plusieurs types, `freezable`, `max_minutes` : préparation et cuisson réunies, `tag`) : `{ data, total, page, limit }`, chaque recette avec `kcal_per_serving` |
| GET | `/:id` | admin | Fiche : ingrédients (avec leur poids `grams`), étapes, `nutrition` (totaux et par portion), `allergens` (avec leur origine), `diet`, `allergens_to_check` |
| POST | `/` | admin | Création, avec ses ingrédients et ses étapes, dans une transaction |
| PATCH | `/:id` | admin | Modification ; une liste reçue (`ingredients`, `steps`) remplace la précédente si elle diffère |

Une recette ne se supprime pas encore : elle attend la corbeille.

### Historique : `/api/history`

| Méthode | Route | Accès | Rôle |
|---|---|---|---|
| GET | `/:entity/:id` | admin | Historique d'une fiche (`limit`, `cursor`, `action`, `author`, `search`, `order` : `newest` ou `oldest`) : `{ entries, has_more, total }` |

### Système

| Méthode | Route | Rôle |
|---|---|---|
| GET | `/health` | Contrôle de santé (vérifie la base) |
| GET | `/docs` | Documentation de l'API, hors production |

## Tests

`npm test` tourne sans base de données : Sequelize est doublé.

- **Unitaires** (`tests/controllers`, `services`, `middlewares`, `commands`) : une fonction, un contrôleur, un
  middleware, une commande pris isolément.
- **Intégration** (`tests/integration`) : l'application réelle, construite par `buildApp()` et interrogée par
  `app.inject()` avec de vrais jetons signés. C'est le seul niveau qui traverse les schémas de réponse.
- **Non-régression** (`tests/non-regression`) : les décisions du projet, figées. Si l'un de ces tests casse, ce
  n'est pas le test qu'il faut adapter.

Aucun fichier de `src/` n'est exclu de la mesure. Le plancher de couverture vit dans `jest.config.ts` : il se
relève, il ne se baisse jamais.

## Intégration continue et déploiement

| Workflow | Déclencheur | Rôle |
|---|---|---|
| `ci-quality.yml` | tout push hors `main`, demandes de fusion vers `dev` et `main` | Biome, types des tests, audit, tests avec couverture, build |
| `ci-deploy.yml` | push sur `main` | Les mêmes portes. Le job de déploiement (SSH, pm2) est écrit mais **coupé** |

**Rien ne se déploie pour l'instant** : le job `deploy` porte `if: false`. Un push sur `main` ne lance que
les portes de qualité. Pour l'ouvrir : remplir son bloc « À ADAPTER » (dossier, processus pm2, port, clé du
dépôt), poser ses secrets (`SSH_HOST`, `SSH_USER`, `SSH_PRIVATE_KEY`), puis remplacer `false` par la condition
écrite en commentaire au-dessus.

Une fois ouvert, le déploiement prépare la nouvelle version à côté de l'application, bascule par renommage,
interroge `/health` et revient en arrière seul en cas d'échec. Le `.env` de production vit sur la machine,
jamais dans le dépôt.

L'audit ne porte que sur les dépendances de production. Ne jamais lancer `npm audit fix --force`.

### Dépendances imposées (`overrides`)

| Override | Raison |
|---|---|
| `@fastify/static` figé à `10.1.2` | Les versions suivantes chargent `content-disposition`, publié en modules ES seulement, que Jest ne sait pas charger : 404 tests tombent. À réessayer à chaque montée de `@fastify/swagger-ui` |
| `glob` | Alerte modérée, tirée par `@fastify/static` et par Jest |
| `minimatch` | Alerte modérée, tirée par `glob` |
| `uuid` | Alerte modérée, tirée par `sequelize` |

Un override qui ne corrige plus rien se retire, après l'avoir vérifié sur une copie.

Une image Docker est décrite par le `Dockerfile` (exécution sans droits root, contrôle de santé intégré).
