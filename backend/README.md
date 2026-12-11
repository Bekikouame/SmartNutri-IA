# SmartNutri AI — Backend

API REST de SmartNutri AI.

| | |
|---|---|
| Runtime | Node.js **24.23.0** LTS (voir `.nvmrc`) |
| Framework | NestJS **12.6.3** |
| Langage | TypeScript **6.0.3** (mode `strict`) |
| Format de modules | **ESM** — imposé par NestJS 12 |
| Base de donnees | PostgreSQL **18.7** (conteneur Docker) |
| ORM | **TypeORM 1.1.4** |
| Tests | Jest 30 + Supertest 7 |
| Documentation | Swagger / OpenAPI 3 |

## Prerequis

Node.js 24 est installe dans `~/.local/node`. Pour que `node` et `npm` soient
disponibles dans chaque nouveau terminal, ajoutez cette ligne a votre
`~/.zshrc` :

```bash
export PATH="$HOME/.local/node/bin:$PATH"
```

Puis rechargez le terminal (`source ~/.zshrc`) et verifiez :

```bash
node -v   # v24.23.0
npm -v    # 11.21.3
```

## Installation

```bash
cd backend
cp .env.example .env
npm install
npm run db:up          # demarre PostgreSQL ET le stockage d'images, et attend
npm run storage:init   # cree le seau des images (idempotent)
```

### Base de donnees

Deux bases distinctes vivent dans le meme conteneur :

| Base | Usage | Fichier d'environnement |
|---|---|---|
| `smartnutri_dev` | developpement | `.env` |
| `smartnutri_test` | tests — **contenu jetable** | `.env.test` |

```bash
npm run db:up          # demarrer
npm run db:down        # arreter (donnees CONSERVEES)
npm run db:logs        # journaux
npm run db:psql        # ouvrir un client psql sur la base de developpement
docker compose down -v # arreter ET SUPPRIMER les donnees
```

### Stockage des images

Les photos de repas ne sont **pas** stockees dans PostgreSQL (§9 du cahier des
charges) mais dans un service compatible S3 — MinIO, dans le meme
`compose.yaml`, demarre par `npm run db:up`.

| Seau | Usage | Fichier d'environnement |
|---|---|---|
| `smartnutri-meals` | developpement | `.env` |
| `smartnutri-meals-test` | tests — **contenu jetable** | `.env.test` |

```bash
npm run storage:init        # cree le seau de developpement, si absent
npm run storage:init:test   # cree le seau de TEST, si absent
npm run storage:logs        # journaux du stockage
```

Les deux commandes sont idempotentes. La suite de tests cree son seau
elle-meme, pour rester autonome apres un `docker compose down -v`.

L'image Docker employee est `bitnamilegacy/minio`, **archivee** : les images
officielles de MinIO ne sont plus tirables sans compte depuis fin 2026. Elle ne
recoit plus de correctif de securite, ce qui est acceptable en developpement
local — l'etape 13 doit trancher pour la production (voir D-018).

### Moteur d'analyse d'images

Le moteur est derriere une interface (`FoodAnalysisProvider`), et un seul point
du code decide lequel tourne : la liaison du jeton dans
`src/modules/ai/ai.module.ts`.

**Le fournisseur actuel est une SIMULATION.** Il ne reconnait rien : il prend
l'empreinte de l'image et en tire des resultats. Son nom, `simulation-interne`,
est inscrit en base et renvoye dans chaque reponse de l'API — aucun appelant ne
peut croire a une analyse reelle.

| Variable | Defaut | Role |
|---|---|---|
| `AI_ANALYSIS_TIMEOUT_MS` | 15000 | delai accorde a UNE analyse |
| `AI_SIMULATED_LATENCY_MS` | 0 | latence artificielle, pour rendre le timeout verifiable |

Il n'y a pas de variable choisissant le moteur : une seule implementation
existe, et un reglage a valeur unique serait du code mort (voir D-019).

### Migrations

Les migrations vivent dans `src/database/migrations/`. Elles sont ecrites a la
main plutot que generees sans relecture (voir D-013).

```bash
npm run migration:show         # etat, base de developpement
npm run migration:run          # appliquer, base de DEVELOPPEMENT
npm run migration:run:test     # appliquer, base de TEST
npm run migration:generate -- src/database/migrations/NomDeLaMigration
```

Les commandes s'executent sur le code **compile** (`npm run typeorm` lance
`nest build` au prealable) : une migration est ainsi generee a partir du code
reellement deploye, et non d'une source en cours d'edition.

## Lancement

```bash
npm run start:dev      # mode developpement, rechargement a chaud
npm run start          # mode normal
npm run build          # compilation vers dist/
npm run start:prod     # execution du build
```

| Ressource | URL |
|---|---|
| API | http://localhost:3000/api/v1 |
| Disponibilite — base ET stockage | http://localhost:3000/api/v1/health |
| Vie du processus — aucune dependance | http://localhost:3000/api/v1/health/live |
| Swagger | http://localhost:3000/api/docs |
| OpenAPI JSON | http://localhost:3000/api/docs-json |

Les deux sondes ne servent pas a la meme chose, et les confondre coute cher :
brancher le redemarrage de l'orchestrateur sur `/health` ferait redemarrer en
boucle des instances saines pendant une panne de PostgreSQL. Voir
[`../docs/deploiement.md`](../docs/deploiement.md) §5.

## Qualite et tests

```bash
npm run typecheck      # verification des types, sans emission
npm run lint           # ESLint
npm run format:check   # Prettier
npm test               # tests unitaires
npm run test:cov       # tests unitaires + couverture
npm run test:e2e       # tests de bout en bout + integration PostgreSQL
```

Les tests d'integration exigent les conteneurs demarres (`npm run db:up`), base
**et** stockage. Ils echouent sans eux, et c'est voulu : un test de connexion
qui passerait sans base ne prouverait rien, et un test de depot de photo qui
passerait sans seau prouverait encore moins.

Les memes commandes tournent en integration continue, contre un vrai PostgreSQL
et un vrai stockage : voir [`../.github/workflows/ci.yml`](../.github/workflows/ci.yml).

## Image de production

```bash
docker build -t smartnutri-backend:local .

docker run --rm smartnutri-backend:local
# -> s'arrete en nommant chaque variable manquante. C'est le comportement
#    attendu : aucune valeur par defaut ne doit faire demarrer la production.
```

L'image est en trois etapes et tourne sous l'utilisateur `node`, non
privilegie. Le compilateur NestJS, ESLint et Jest n'y sont pas. Son
`HEALTHCHECK` interroge la sonde de **vie**, pas celle de disponibilite.

L'execution de production est decrite dans
[`compose.prod.yaml`](compose.prod.yaml), et la marche a suivre dans
[`../docs/deploiement.md`](../docs/deploiement.md). **Aucun deploiement n'a ete
effectue** : le cahier des charges l'interdit sans autorisation explicite.

## Limitation de debit

Deux limites, a compteurs separes, reglees par l'environnement :

| Groupe | Variable | Defaut |
|---|---|---|
| Les 4 routes `/auth/*` | `RATE_LIMIT_AUTH_MAX` | 10 / min |
| Toutes les autres | `RATE_LIMIT_MAX` | 120 / min |
| Les 2 sondes de supervision | aucune limite | — |

Une route nouvelle est limitee sans qu'on y pense : le garde est global. Une
route sensible se declare avec `@LimiteStricte()`, une sonde avec
`@SansLimiteDeDebit()` — et jamais avec des chiffres ecrits dans le
decorateur, puisque les limites viennent de l'environnement.

`.env.test` porte des limites enormes, volontairement : les suites de tests
envoient des centaines de requetes depuis la meme adresse. Le limiteur est
eprouve par [`test/rate-limit.e2e-spec.ts`](test/rate-limit.e2e-spec.ts), qui
demarre sa propre application avec des limites minuscules.

**A savoir** : le compteur vit dans la memoire du processus. Avec N instances,
la limite reelle est N fois celle annoncee. Voir
[`../docs/securite.md`](../docs/securite.md) §1.7.

## Donnees de reference : l'ecriture passe par la ligne de commande

Deux catalogues ne sont la propriete de personne et sont partages par tous les
utilisateurs : les aliments et les activites. Le projet n'a **aucun systeme de
role** — la table `users` n'a pas de colonne de role. Ouvrir une route
d'ecriture a tout compte authentifie laisserait donc n'importe qui changer les
calories d'un aliment, ou l'intensite d'une activite, pour tout le monde.

L'ecriture se fait par deux commandes, qui exigent un acces au serveur :

```bash
npm run catalogue:import -- catalogue-exemple.json    # aliments
npm run activites:import  -- activites-exemple.json   # activites

NODE_ENV=test npm run catalogue:import -- catalogue-exemple.json
NODE_ENV=test npm run activites:import  -- activites-exemple.json
```

Les deux sont **idempotentes** : relancer avec le meme fichier ne cree aucun
doublon et met simplement les champs a jour. Les deux sont **tout ou rien** :
une ligne refusee annule l'import entier.

Les deux fichiers `*-exemple.json` servent a montrer le format et a faire
tourner les tests. **Ce ne sont pas des referentiels.** Aucune valeur
nutritionnelle n'a ete inventee par le backend ; pour le catalogue alimentaire,
fournissez un export CIQUAL ou USDA. Pour les activites, le classement en bandes
d'intensite suit la classification ACSM, mais il doit etre valide avant mise en
service — c'est l'entree du calcul des calories depensees.

Voir D-017 et D-020 dans `docs/decisions.md`.

## Architecture

```text
src/
├── main.ts              Point d'entree : securite, prefixe, versionnement, Swagger
├── app.module.ts        Module racine : configuration, filtre et intercepteur globaux
│
├── config/
│   ├── validation.ts    Validation de l'environnement par zod — echec au demarrage
│   ├── env-files.ts     Choix du fichier .env d'apres NODE_ENV
│   ├── config.module.ts Module @Global exposant APP_CONFIG
│   └── configuration.ts Configuration applicative typee, isolee de process.env
│
├── common/
│   ├── filters/         Filtre d'exceptions global : format unique, pas de fuite
│   ├── interceptors/    Journalisation des requetes et de leur duree
│   ├── decorators/      (etape 4 : @Public, @CurrentUser)
│   ├── guards/          (etape 4 : JwtAuthGuard)
│   ├── pipes/           (selon besoin)
│   └── utils/           (selon besoin)
│
├── database/
│   ├── data-source-options.ts  Options TypeORM — garde-fous de schema
│   ├── database.module.ts      Connexion PostgreSQL (TypeOrmModule)
│   ├── data-source.ts          DataSource de la CLI de migrations
│   └── migrations/             Migrations versionnees (6 migrations)
├── modules/             (etapes 4 a 12 : modules metier par domaine)
└── health/              Supervision — seul module fonctionnel a l'etape 1
```

### Principes appliques

- **Separation des responsabilites.** Le controleur recoit et repond ; le
  service porte la logique metier ; le DTO valide et documente. Aucune logique
  metier dans un controleur.
- **Configuration validee au demarrage.** Une variable d'environnement
  manquante ou mal typee empeche le demarrage. Voir `src/config/validation.ts`.
- **Validation globale des entrees.** `whitelist` et `forbidNonWhitelisted`
  sont actifs : tout champ non declare dans un DTO est rejete. C'est la
  protection de base contre l'affectation de masse.
- **Pas de fuite d'information.** Le filtre d'exceptions journalise les
  details techniques cote serveur et ne renvoie au client qu'un message
  generique pour toute erreur non prevue.
- **Versionnement de l'API.** `/api/v1` est obtenu par le mecanisme de
  versionnement de NestJS, pas par un prefixe en dur, afin de pouvoir exposer
  une v2 sans casser les applications mobiles deja installees.

## Le projet est en ESM : ce qu'il faut savoir avant d'écrire du code

NestJS 12 est publié en **ESM pur** : ses paquets déclarent `"type": "module"`
et ne fournissent aucun build CommonJS. Le backend est donc nécessairement ESM.
Trois conséquences pratiques, qui surprennent si on ne les connaît pas :

1. **Tout import relatif porte l'extension `.js`**, même en TypeScript :
   `import { HealthService } from './health.service.js';`
   Ce n'est pas une convention du projet, c'est la résolution de modules de
   Node en ESM.
2. **L'objet `jest` n'est plus global dans les tests.** Il doit être importé :
   `import { jest } from '@jest/globals';`
   Les fonctions `describe`, `it` et `expect` restent, elles, globales.
3. **`__dirname` et `require()` n'existent pas.** Utiliser `import.meta.url`,
   ou `createRequire` si une dépendance CommonJS l'impose.

Détails et conséquences pour l'étape 2 : [`../docs/decisions.md`](../docs/decisions.md) (D-005).

## Pourquoi TypeScript 6.0.3 exactement

Cette version n'est pas un choix arbitraire : c'est la **seule** qui satisfait
les quatre contraintes de l'outillage simultanement.

| Paquet | Contrainte declaree |
|---|---|
| `@nestjs/schematics@12.0.17` | `typescript@^6.0.0` |
| `@nestjs/cli@12.0.15` | `typescript@~6.0.2` |
| `ts-jest@29.4.15` | `typescript >=4.3 <7` |
| `typescript-eslint@8.75.0` | `typescript >=4.8.4 <6.1.0` |

TypeScript 7, bien que publie sous le tag `latest`, est donc **inutilisable**
ici : ni `ts-jest` ni `typescript-eslint` ne le supportent. Les versions sont
epinglees a l'exact dans `package.json` et figees par `package-lock.json`.

## Choix du fichier d'environnement — a comprendre avant de deboguer

Le fichier charge depend de `NODE_ENV`, et **non** d'un ordre de priorite :

| `NODE_ENV` | Fichiers charges |
|---|---|
| `test` | `.env.test` **seul** |
| tout le reste, absent compris | `.env.local`, puis `.env` |

Jest definit `NODE_ENV=test` de lui-meme : les tests visent donc
`smartnutri_test` sans intervention, et rien d'autre ne la vise.

Deux garde-fous verifient cette coherence au demarrage et **arretent le
processus** en cas d'incoherence :

1. `NODE_ENV=test` doit viser une base dont le nom finit par `_test` ;
2. toute autre valeur de `NODE_ENV` ne doit **pas** viser une base `_test`.

Ce n'est pas une precaution theorique : une priorite fixe faisait demarrer
l'application de developpement sur la base de test, en silence. Voir
[`../docs/decisions.md`](../docs/decisions.md) (D-007).

## Trois options TypeORM qui ne doivent jamais changer

| Option | Valeur | Consequence si on l'active |
|---|---|---|
| `synchronize` | `false` | TypeORM **supprimerait des colonnes, donc des donnees**, pour aligner la base sur les entites |
| `migrationsRun` | `false` | Plusieurs instances migreraient simultanement au demarrage |
| `dropSchema` | `false` | Effacement du schema declenche par une option de connexion |

Elles sont verifiees par des tests, en developpement comme en production.

## Regle de configuration a ne pas enfreindre

**Aucun fichier ne lit `process.env`.** La configuration se recupere par
injection du jeton `APP_CONFIG` :

```typescript
constructor(@Inject(APP_CONFIG) private readonly config: AppConfiguration) {}
```

Raison : lorsque `ConfigModule.forRoot` recoit une fonction `validate`,
`@nestjs/config` n'injecte pas les variables du fichier `.env` dans
`process.env`. Un code qui lirait `process.env` ne verrait que les valeurs par
defaut, **sans aucune erreur visible**. Ce defaut a reellement ete constate et
corrige pendant l'etape 1 : voir [`../docs/decisions.md`](../docs/decisions.md) (D-006).
