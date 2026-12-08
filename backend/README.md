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
npm run db:up          # demarre PostgreSQL et attend qu'il soit pret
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

### Migrations

Aucune migration n'existe encore : le modele de donnees est l'etape 3.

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
| Etat de sante | http://localhost:3000/api/v1/health |
| Swagger | http://localhost:3000/api/docs |
| OpenAPI JSON | http://localhost:3000/api/docs-json |

## Qualite et tests

```bash
npm run typecheck      # verification des types, sans emission
npm run lint           # ESLint
npm run format:check   # Prettier
npm test               # tests unitaires
npm run test:cov       # tests unitaires + couverture
npm run test:e2e       # tests de bout en bout + integration PostgreSQL
```

Les tests d'integration exigent un conteneur demarre (`npm run db:up`). Ils
echouent sans base, et c'est voulu : un test de connexion qui passerait sans
base ne prouverait rien.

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
│   └── migrations/             Migrations versionnees (vide : etape 3)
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
