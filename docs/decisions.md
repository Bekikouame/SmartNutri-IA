# Decisions techniques — SmartNutri AI backend

Journal des choix structurants, avec leur justification. Toute remise en cause
ultérieure doit se faire en connaissance de ces raisons.

---

## D-001 — TypeORM plutôt que Prisma

**Date :** 2026-12-07 · **Étape :** 1 · **Statut :** acté, **reconfirmé le 2026-12-08**

Le cahier des charges initial imposait Prisma. Le choix a été modifié en
faveur de **TypeORM** sur décision du responsable projet.

Le message de validation de l'étape 3 mentionnait de nouveau Prisma. La
question a été posée explicitement et la réponse du 2026-12-08 est sans
ambiguïté : **TypeORM**. Aucune reprise des étapes 1 et 2 n'est donc
nécessaire. Ce point est clos et ne sera plus rouvert sans décision écrite.

**Conséquences sur le plan de développement :**

| Sujet | Avec Prisma (prévu) | Avec TypeORM (retenu) |
|---|---|---|
| Déclaration du schéma | `prisma/schema.prisma` | Entités TypeScript décorées dans `src/modules/*/entities/` |
| Source de vérité | Le fichier `.prisma` | Les classes d'entités |
| Migrations | `prisma migrate` (SQL généré) | Classes TypeScript générées par `typeorm migration:generate` |
| Client | `PrismaClient` généré | `Repository<T>` / `DataSource` injectés |
| Emplacement | `prisma/` | `src/database/` |

**Points de vigilance introduits par ce choix :**

1. `synchronize: true` de TypeORM modifie le schéma de la base automatiquement
   d'après les entités. Cette option ne sera **jamais** activée ailleurs qu'en
   test : en développement ou en production, elle peut supprimer des colonnes
   et donc des données. Toute évolution de schéma passera par une migration
   explicite et versionnée.
2. TypeORM déduit le type SQL des colonnes via les métadonnées de décorateurs.
   `emitDecoratorMetadata` est donc obligatoire dans `tsconfig.json`.
3. `strictPropertyInitialization` entre en conflit avec les propriétés
   d'entités, qui sont renseignées par l'ORM et non par le constructeur. Elles
   seront déclarées avec l'assertion d'affectation définie (`!`), et non en
   désactivant l'option pour tout le projet.

---

## D-002 — TypeScript 6.0.3, et non la version `latest`

**Date :** 2026-12-07 · **Étape :** 1 · **Statut :** acté

Le registre npm publie TypeScript **7.0.2** sous le tag `latest`. Cette
version est inutilisable dans ce projet.

Contraintes relevées sur les paquets réellement installés :

| Paquet | Contrainte `typescript` |
|---|---|
| `@nestjs/schematics@12.0.17` | `^6.0.0` |
| `@nestjs/cli@12.0.15` | `~6.0.2` |
| `ts-jest@29.4.15` | `>=4.3 <7` |
| `typescript-eslint@8.75.0` | `>=4.8.4 <6.1.0` |

L'intersection de ces quatre intervalles est `>=6.0.0 <6.1.0`. La dernière
version publiée dans cet intervalle est **6.0.3**.

Conclusion : installer `typescript@latest` casserait la compilation des tests
et le linter. Une mise à jour vers TypeScript 7 ne sera envisageable que
lorsque `ts-jest` et `typescript-eslint` l'auront déclarée supportée.

---

## D-003 — Versionnement de l'API par le mécanisme NestJS

**Date :** 2026-12-07 · **Étape :** 1 · **Statut :** acté

`/api/v1` est obtenu par `setGlobalPrefix('api')` combiné à
`enableVersioning({ type: VersioningType.URI, defaultVersion: '1' })`, et non
par un préfixe `'api/v1'` écrit en dur.

**Raison :** une application mobile déjà installée chez un utilisateur ne peut
pas être mise à jour de force. Lorsqu'une évolution incompatible sera
nécessaire, il faudra exposer `/api/v2` **à côté** de `/api/v1`, conservée le
temps que le parc se renouvelle. Le mécanisme de NestJS permet de poser
`@Controller({ path: 'meals', version: '2' })` sans toucher au reste.

---

## D-004 — Filtre et intercepteur globaux déclarés dans `AppModule`

**Date :** 2026-12-07 · **Étape :** 1 · **Statut :** acté

Ils sont enregistrés comme fournisseurs `APP_FILTER` / `APP_INTERCEPTOR` dans
`app.module.ts`, et non par `app.useGlobalFilters()` dans `main.ts`.

**Raison :** les tests construits avec `Test.createTestingModule` ne passent
pas par `main.ts`. Un filtre déclaré dans `main.ts` serait absent des tests,
qui vérifieraient alors un comportement différent de la production. La
déclaration par fournisseur garantit l'identité des deux environnements et
permet au filtre de recevoir des dépendances injectées.

---

## D-005 — Le backend est un projet ESM (contrainte de NestJS 12)

**Date :** 2026-12-07 · **Étape :** 1 · **Statut :** acté — contrainte subie, non choisie

`@nestjs/common`, `@nestjs/core`, `@nestjs/config` et `@nestjs/swagger` en
version 12 déclarent `"type": "module"` et **ne fournissent aucun build
CommonJS**. Un backend CommonJS ne peut donc pas les charger : TypeScript
remonte l'erreur `TS1479` et Node échouerait à l'exécution.

Le projet est donc ESM. Conséquences concrètes :

| Point | Règle à respecter |
|---|---|
| `package.json` | `"type": "module"` |
| `tsconfig.json` | `"module": "node16"`, `"moduleResolution": "node16"` |
| Imports relatifs | **extension `.js` obligatoire**, même en TypeScript : `import { X } from './x.js'` |
| Jest | `extensionsToTreatAsEsm`, `moduleNameMapper` pour retirer le `.js`, `ts-jest` en `useESM: true`, exécution avec `NODE_OPTIONS=--experimental-vm-modules` |
| Objet `jest` dans les tests | **non global en ESM** : `import { jest } from '@jest/globals'` |
| `__dirname` / `__filename` | indisponibles — utiliser `import.meta.url` |
| `require()` | indisponible — utiliser `createRequire` si une dépendance CommonJS l'exige |

À anticiper pour l'étape 2 : la CLI TypeORM et le chargement des entités en
ESM demandent une attention particulière (chemins de `migrations` et
`entities` en `.js`, `DataSource` exporté depuis un fichier dédié).

---

## D-006 — La configuration est construite depuis `ConfigService`, jamais depuis `process.env`

**Date :** 2026-12-07 · **Étape :** 1 · **Statut :** acté — correction d'un défaut constaté

### Le défaut

La fabrique de configuration lisait `process.env`. Le backend démarrait sans
aucune erreur, mais **ignorait silencieusement le fichier `.env`** : seules
les valeurs par défaut s'appliquaient. Détecté en interrogeant le serveur
réel : l'origine CORS `http://localhost:8080`, pourtant déclarée dans `.env`,
était refusée.

### La cause

Quand `ConfigModule.forRoot` reçoit une fonction `validate`,
`@nestjs/config` **n'injecte pas** les variables du fichier `.env` dans
`process.env`. Il ne conserve que l'objet retourné par la validation,
accessible uniquement via `ConfigService`.

### La correction

Un fournisseur `APP_CONFIG` construit la configuration depuis
`ConfigService`, et `main.ts` le récupère par `app.get(APP_CONFIG)`.

### Pourquoi ce défaut était dangereux

Il était **silencieux**. En production, il aurait pu refuser les origines
CORS légitimes du client mobile, ou — pire — laisser Swagger exposé parce que
`SWAGGER_ENABLED=false` n'était pas lu. Aucun log n'aurait signalé l'anomalie.

### Garde-fous ajoutés

- `src/config/configuration.spec.ts` contient un test de non-régression qui
  place une valeur parasite dans `process.env` et vérifie qu'elle est ignorée.
- Un commentaire explicite dans `configuration.ts` documente le piège.
- **Règle générale : aucun fichier du projet ne lit `process.env`,** à la
  seule exception de `app.module.ts` pour `ignoreEnvFile`, qui doit être
  évalué avant toute validation.

---

## D-007 — Le fichier d'environnement est choisi d'après `NODE_ENV`

**Date :** 2026-12-07 · **Étape :** 2 · **Statut :** acté — correction d'un défaut constaté

### Le défaut

La configuration utilisait une liste de priorité **fixe** :

```
envFilePath: ['.env.test', '.env.local', '.env']
```

L'intention était d'empêcher une suite de tests d'atteindre la base de
développement. L'effet réel était l'inverse : dès que `.env.test` a existé sur
la machine, il a été chargé **en permanence**.

Constaté par l'observation, pas par lecture du code : lancée normalement,
l'application écoutait sur le **port 3001** au lieu de 3000, Swagger était
désactivé, le journal était muet (`LOG_LEVEL=error`) — et surtout elle était
connectée à **`smartnutri_test`**, la base que la suite de tests efface. La
commande `npm run migration:run` visait elle aussi la base de test en croyant
toucher celle de développement.

Aucune erreur n'était émise. Le travail de développement aurait été détruit au
lancement suivant de la suite de tests.

### La correction

`src/config/env-files.ts` calcule la liste depuis `NODE_ENV` :

| `NODE_ENV` | Fichiers chargés |
|---|---|
| `test` | `.env.test` **seul** |
| tout le reste, absent compris | `.env.local`, puis `.env` |

Jest définit `NODE_ENV=test` de lui-même : les tests obtiennent `.env.test`
sans intervention, et rien d'autre ne l'obtient. La même fonction est utilisée
par `AppConfigModule` et par `data-source.ts`, afin que l'application et la
CLI de migrations ne puissent pas divergER.

Commandes de migration :

```bash
npm run migration:run         # base de DÉVELOPPEMENT
npm run migration:run:test    # base de TEST
```

### Garde-fous ajoutés — vérifiés dans les deux sens

`assertTestIsolation` refuse désormais de démarrer si :

1. `NODE_ENV=test` et `DATABASE_NAME` ne finit pas par `_test` ;
2. `NODE_ENV` ≠ `test` et `DATABASE_NAME` finit par `_test`.

C'est une protection **mécanique** : elle ne dépend d'aucune vigilance et
rattraperait le même défaut quelle qu'en soit la cause future.

`src/config/env-files.spec.ts` verrouille la règle de sélection.

---

## D-008 — `AppConfigModule`, module de configuration dédié et global

**Date :** 2026-12-07 · **Étape :** 2 · **Statut :** acté — contrainte d'injection

Un module dynamique créé par `forRootAsync` — c'est le cas de
`TypeOrmCoreModule` — **ne voit pas** les fournisseurs déclarés dans
`AppModule`. L'injection de `APP_CONFIG` échouait au démarrage avec
`Nest can't resolve dependencies of the TypeOrmModuleOptions`.

La configuration a donc été extraite dans `src/config/config.module.ts`, un
module `@Global` qui fournit et exporte `APP_CONFIG`. `DatabaseModule` le
déclare en outre explicitement dans `imports` de `forRootAsync`.

---

## D-009 — PostgreSQL 18 : point de montage du volume Docker

**Date :** 2026-12-07 · **Étape :** 2 · **Statut :** acté — piège de l'image officielle

Depuis la majeure 18, les images officielles `postgres` rangent les données
dans un sous-répertoire portant le numéro de majeure
(`/var/lib/postgresql/18/docker`), afin que `pg_upgrade --link` fonctionne sans
franchir une frontière de montage.

Monter le volume sur `/var/lib/postgresql/data` — la convention des versions
≤ 17, encore présente dans la plupart des exemples en ligne — fait **échouer
le conteneur au démarrage, en boucle**. Le montage correct est
`/var/lib/postgresql`.

---

## D-010 — Trois garde-fous de schéma, non négociables

**Date :** 2026-12-07 · **Étape :** 2 · **Statut :** acté

| Option | Valeur | Raison |
|---|---|---|
| `synchronize` | **`false`** partout, tests compris | TypeORM alignerait le schéma sur les entités et **supprimerait des colonnes, donc des données**, sans confirmation |
| `migrationsRun` | **`false`** | Plusieurs instances démarrant en parallèle tenteraient de migrer simultanément. Migrer est une étape de déploiement distincte et volontaire |
| `dropSchema` | **`false`** | L'effacement de la base de test est déclenché par le code de test, jamais par une option de connexion qu'une erreur de configuration pourrait activer ailleurs |

`src/database/data-source-options.spec.ts` et `test/database.e2e-spec.ts`
vérifient ces trois valeurs, y compris en mode production.

En production, `DATABASE_SSL=true` est **exigé** par la validation, et
`rejectUnauthorized: true` est imposé : sans vérification du certificat, le
TLS ne protège pas d'une attaque par interposition. `DATABASE_LOGGING=true` y
est **interdit**, car les requêtes journalisées contiennent les valeurs des
paramètres — donc des données de santé et des adresses e-mail.

---

## D-011 — Listes explicites d'entités et de migrations, et non des chemins à jokers

**Date :** 2026-12-08 · **Étape :** 3 · **Statut :** acté

TypeORM accepte de désigner les entités par un glob
(`dist/modules/**/entities/*.entity.js`). C'était la première version. Elle a
produit **deux défauts silencieux**, découverts l'un après l'autre à l'étape 3.

### Défaut 1 — percent-encodage du nom de répertoire

Le glob était construit avec `new URL(..., import.meta.url).pathname`. Or
`URL.pathname` renvoie un chemin **percent-encodé**. Le répertoire du projet
s'appelant « smartNutri AI », le chemin obtenu était :

```
/Users/kouamebecca/smartNutri%20AI/backend/dist/modules/**/entities/*.entity.js
```

Aucun fichier n'y correspond. TypeORM chargeait donc **zéro entité et zéro
migration**, sans aucune erreur : `migration:generate` répondait « No changes
in database schema were found » alors que la base était vide et que les 20
entités existaient.

Le défaut était passé inaperçu aux étapes 1 et 2 parce qu'il n'y avait alors
ni entité ni migration à trouver : **un glob vide et un glob faux donnent le
même résultat.**

### Défaut 2 — divergence entre les sources et le build

`fileURLToPath` corrige l'encodage, mais le glob visait toujours le code
compilé (`dist/**.js`). Les tests, qui importent les entités depuis les
sources TypeScript, obtenaient alors des **classes différentes** de celles
connues de TypeORM. Toute requête par entité échouait sur
`No metadata for "User" was found`.

### Décision

`src/database/entities.ts` et `src/database/migrations.ts` déclarent les
classes une à une. Conséquences :

| | Glob | Liste explicite |
|---|---|---|
| Chemin faux | silence | **erreur de compilation** |
| Sources vs build | deux jeux de classes | **les mêmes classes** |
| Groupeur / bundler | fragile | sans effet |
| Entité oubliée | impossible | détectée par `entities.spec.ts` |

Le prix à payer est qu'une entité nouvelle doit être ajoutée à la main.
`src/database/entities.spec.ts` compare donc la liste au contenu réel de
`src/modules` : un oubli fait échouer les tests. C'est la seule chose
qu'apportait le glob, et elle est rendue par un test.

---

## D-012 — Les colonnes `numeric` sont exposées en `string`, et l'arithmétique est faite par PostgreSQL

**Date :** 2026-12-08 · **Étape :** 3 · **Statut :** acté

Le pilote `pg` renvoie les colonnes `numeric` sous forme de **chaîne**. Il
serait tentant d'installer un « transformer » TypeORM les convertissant en
`number` pour le confort d'écriture. Ce choix est **écarté**.

```sql
SELECT (0.1 + 0.2 = 0.3);                    -- numeric -> true
SELECT (0.1::float8 + 0.2::float8 = 0.3);    -- float8  -> false
```

Convertir en `number` à la lecture réintroduirait côté applicatif exactement
le problème que le type `numeric` évite côté base. Le cahier des charges
interdit `float` pour les valeurs nutritionnelles ; le faire rentrer par la
porte de l'ORM serait contourner cette règle sans le dire.

**Règle qui en découle, à respecter dans tous les services :** toute
arithmétique sur ces valeurs est faite par PostgreSQL, dans la requête. En
particulier le calcul du §7.6 :

```sql
round(quantity_g / 100 * valeur_pour_100g, 2)
```

Le type `NumericString` de `src/database/numeric.ts` rend la règle visible à
la lecture d'une entité. Vérifié par test : 180 g à 239 kcal/100 g donnent
exactement `430.20`, et une somme de 300 lignes de 3,33 donne exactement
`999.00`.

**Si cette contrainte s'avère trop lourde à l'usage**, la décision est
réversible — un transformer peut être ajouté plus tard — mais elle devra
l'être explicitement, et non par commodité au premier service qui additionne.

---

## D-013 — `typeorm migration:generate` ne doit jamais être appliqué sans relecture

**Date :** 2026-12-08 · **Étape :** 3 · **Statut :** acté, **impératif**

Cinq mécanismes du schéma ne sont pas exprimables dans les métadonnées d'une
entité TypeORM :

1. les index sur expression (`lower(email)`, `lower(allergy_name)`,
   `lower(name)`) ;
2. la classe d'opérateurs `gin_trgm_ops` de l'index de recherche ;
3. la **clé étrangère composite** de `ai_analyses` ;
4. les **déclencheurs** d'ajout seul de `user_consents` ;
5. l'extension `pg_trgm`.

Ils vivent donc dans la migration seule. Conséquence **vérifiée** : relancé
sur une base déjà migrée, `migration:generate` ne les voit pas dans les
entités, les considère comme des objets à supprimer et produit cette
migration :

```ts
await queryRunner.query(`ALTER TABLE "ai_analyses" DROP CONSTRAINT "ai_analyses_image_coherente"`);
await queryRunner.query(`DROP INDEX "public"."food_items_name_source_unique"`);
await queryRunner.query(`DROP INDEX "public"."food_items_name_trgm"`);
await queryRunner.query(`DROP INDEX "public"."user_allergies_nom_unique"`);
```

Appliquée, elle détruirait la cohérence image/repas et trois unicités, sans
perdre une seule ligne de données — donc **sans rien de visible**.

**Règle de travail :** toute migration générée est relue avant d'être
conservée, et tout `DROP` portant sur l'un de ces objets est retiré. Le
garde-fou automatique est `test/schema.e2e-spec.ts`, qui vérifie la présence
des huit objets en base et échoue en les nommant.

---

## D-014 — Effacement d'un compte : suppression réelle

**Date :** 2026-12-08 · **Étape :** 3 · **Statut :** acté sur décision du responsable projet

Deux voies étaient possibles : anonymisation (`users.status = 'deleted'`,
profil écrasé, repas conservés) ou suppression réelle.

**Décision : suppression réelle.** L'anonymisation laisse en base le poids,
les allergies et les repas — des données de santé — rattachés à un
identifiant qui reste corrélable aux photos du stockage S3 et aux
horodatages. Ce n'est pas un effacement.

Mise en œuvre, vérifiée par test :

```sql
BEGIN;
  SET LOCAL smartnutri.effacement_compte = 'on';
  DELETE FROM users WHERE id = $1;
COMMIT;
```

Le drapeau est nécessaire parce que le déclencheur d'ajout seul de
`user_consents` bloque sinon la cascade. Il n'autorise **que** le `DELETE` :
un `UPDATE` reste refusé même drapeau posé, l'effacement n'ayant jamais besoin
de modifier une ligne de consentement.

**Reste à traiter à l'étape 7 :** la base ne peut pas supprimer les objets du
stockage S3. L'effacement devra les supprimer dans la même opération logique,
et `meal_images.storage_key` est la seule trace permettant de les retrouver —
elle disparaît avec la cascade. L'ordre des opérations est donc contraint :
lire les clés, supprimer les objets, puis supprimer le compte.
