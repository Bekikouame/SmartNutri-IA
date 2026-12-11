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

---

## D-015 — Une 21ᵉ table, `refresh_tokens`, hors des 20 du cahier des charges

**Étape 4.** Le §5 du cahier des charges énumère 20 tables ; le §9 interdit
d'en supprimer, d'en fusionner ou d'en renommer une sans accord. L'étape 4
demande des jetons de rafraîchissement et une déconnexion. Les deux ensemble
exigent un état serveur : **aucune des 20 tables ne peut l'accueillir.**

### Pourquoi un état serveur est inévitable

Un jeton de rafraîchissement signé — un JWT — serait sans état, donc sans
table. Mais il resterait valable après une déconnexion : il n'existe aucun
moyen de retirer une signature déjà émise. « Déconnexion » ne déconnecterait
alors rien pendant toute la durée de vie du jeton, c'est-à-dire des semaines.

Le jeton de rafraîchissement est donc **opaque** : 32 octets aléatoires, sans
sens par eux-mêmes, dont la validité dépend entièrement d'une ligne en base.
Révoquer la ligne révoque le jeton, immédiatement.

### Pourquoi pas dans une table existante

| Piste écartée | Raison |
|---|---|
| Colonne dans `users` | Une seule session : se connecter sur le téléphone déconnecterait la tablette. |
| Colonne tableau dans `users` | Perd l'expiration, la révocation et la lignée par jeton ; chaque rotation réécrirait la ligne du compte. |
| `user_settings` | Ce sont les préférences de l'utilisateur, pas son état d'authentification. Les mêler rendrait l'export de ses préférences risqué. |
| `notifications` ou autre | Détournement de sens. Le §9 interdit justement ce genre de glissement. |

Aucune des 20 tables n'est modifiée, aucune n'est renommée, aucune n'est
fusionnée. La table est **ajoutée**, et signalée comme telle : les tests du
schéma la listent dans `TABLES_TECHNIQUES`, séparément des 20 officielles,
pour que la frontière entre le modèle du cahier des charges et nos ajouts
reste visible dans le code.

### Ce que la table contient, et ce qu'elle ne contient pas

| Colonne | Rôle |
|---|---|
| `token_hash` | **SHA-256 du jeton**, jamais le jeton. Unique, indexé. |
| `family_id` | La lignée : une par connexion. Permet de fermer une session entière sans toucher aux autres appareils. |
| `expires_at` | Expiration, vérifiée à chaque rotation. |
| `revoked_at`, `revoked_reason` | `rotated`, `logout`, `reuse_detected` ou `account_erasure`. |

**SHA-256 et non argon2.** L'empreinte sert à *retrouver* la ligne : elle doit
être déterministe pour être indexable. Argon2 est salé, donc chaque calcul
donne un résultat différent — il faudrait parcourir toute la table et comparer
une par une. Et le compromis de sécurité ne se pose pas dans les mêmes termes
qu'un mot de passe : un jeton est 32 octets tirés au hasard, pas un mot
mémorisable. Il n'y a rien à deviner par force brute.

**Ni adresse IP ni agent utilisateur,** contrairement à l'usage courant. Ce
sont des données personnelles, et leur seul usage ici serait d'afficher une
liste de sessions — une fonctionnalité que le cahier des charges ne demande
pas. Le §9 protège les informations personnelles : ne pas les collecter est
plus sûr que les protéger.

**Les jetons consommés ne sont pas supprimés.** Une ligne `rotated` est la
seule trace permettant de détecter qu'un jeton déjà utilisé est présenté une
seconde fois. Les supprimer rendrait la détection de réutilisation impossible :
un jeton volé et rejoué serait simplement « inconnu ». Une purge des lignes
expirées depuis longtemps sera à prévoir, mais c'est une tâche d'exploitation,
pas une suppression à la volée.

### Effacement du compte

La clé étrangère `fk_refresh_tokens_user` est en `ON DELETE CASCADE`, comme
les douze autres rattachements au compte (D-014). Sans elle, des empreintes de
jetons survivraient à leur propriétaire. Vérifié par test.

---

## D-016 — Conception des routes de « Profils et confidentialité » (étape 5)

Quatre ressources, treize routes, toutes sous `/api/v1/users/me/...`. Cinq
décisions méritent d'être écrites, parce qu'elles ne sont pas déductibles du
code et qu'une étape ultérieure pourrait les défaire par inadvertance.

### 1. `me` dans l'URL, et jamais d'identifiant d'utilisateur

Il n'existe pas de route `/users/:id/profile`. C'est la décision la plus
importante de l'étape.

Le §9 impose : « Ne laisse jamais un utilisateur consulter les données d'un
autre utilisateur. » Avec un identifiant dans l'URL, respecter cette règle
demande de le comparer à celui du jeton **sur chaque route** — et un seul oubli
ouvre l'accès aux données de santé d'un tiers. Avec `me`, il n'y a rien à
comparer : l'identifiant vient du jeton vérifié, et le client n'a aucun moyen
d'en désigner un autre.

La même logique s'applique aux services : toutes leurs clauses `WHERE` portent
sur `user_id`, et sur `(id, user_id)` pour les ressources de collection. **Il
n'y a aucune vérification de propriété à écrire, donc aucune à oublier.**

Un accès administrateur, le jour où il sera nécessaire, demandera des routes
distinctes avec leur propre contrôle de rôle. Ce ne sera pas un aménagement de
celles-ci.

### 2. Un identifiant appartenant à autrui donne **404**, jamais 403

Répondre « interdit » confirmerait que la ligne existe. En essayant des
identifiants, un tiers pourrait compter les allergies d'un autre compte sans
jamais en lire une seule. Déduire l'existence d'une donnée de santé est déjà
une fuite.

Vérifié par test sur les trois verbes (`GET`, `PATCH`, `DELETE`), avec en plus
le contrôle que la donnée visée est restée intacte.

### 3. `PUT` pour le profil, `PATCH` pour les réglages — l'asymétrie est voulue

| Ressource | Verbe | Pourquoi |
|---|---|---|
| Profil | `PUT` (remplacement) | Les six champs sont **annulables**. Avec `PATCH`, un champ absent serait ambigu : « ne touche pas » ou « efface » ? Le client ne pourrait pas savoir. |
| Réglages | `PATCH` (partiel) | Aucun réglage n'est annulable. Un champ absent ne peut signifier que « ne change pas ». Et un remplacement obligerait à renvoyer la langue pour changer le thème — un client qui l'oublierait la remettrait silencieusement à `fr`. |

Conséquence documentée dans Swagger : `PUT /users/me/profile` avec un corps
vide **vide le profil**. C'est le comportement correct d'un remplacement.

Le `PUT` utilise `upsert` et non `findOne` suivi d'un `save` : deux requêtes
simultanées du même utilisateur verraient toutes deux l'absence de profil et
tenteraient deux insertions, la seconde violant l'unicité de `user_id`. Un
double appui donnerait un 500. Vérifié par un test de simultanéité.

### 4. Les consentements n'ont ni `PATCH` ni `DELETE`

Ce ne sont pas des routes oubliées : `user_consents` est en ajout seul, et un
déclencheur PostgreSQL refuse tout `UPDATE` et tout `DELETE`, même lancés à la
main en production. Un test le prouve en contournant l'API.

Retirer un consentement se fait donc par un `POST` avec `isGranted: false`,
qui **ajoute** une ligne. L'accord précédent reste visible dans l'historique :
un journal dont les lignes peuvent disparaître ne prouve plus rien.

Deux conséquences qui pourraient surprendre, et qui sont voulues :
- un acte **identique** au précédent est quand même enregistré — c'est un acte
  réel de l'utilisateur, à une date réelle ;
- `GET /users/me/consents` renvoie **les sept types**, y compris ceux jamais
  répondus, avec `isGranted: null`. Sans distinguer `null` (jamais répondu) de
  `false` (refusé), le client devrait soit redemander des choix déjà faits,
  soit ne jamais demander ceux qui manquent.

### 5. La gravité d'une allergie est obligatoire

Elle pourrait avoir `mild` par défaut. Ce serait dangereux : une allergie
anaphylactique enregistrée comme légère parce que le client a omis le champ
produirait une alerte non bloquante là où elle doit l'être. Le §9 distingue
explicitement `anaphylactic` des autres niveaux pour cette raison.

Mieux vaut un 400 qui oblige le client à poser la question qu'un défaut
silencieux sur une donnée de santé.

### Ce que l'étape 5 ne livre pas, et pourquoi

| Manque | Raison |
|---|---|
| **Version du texte consenti** | `user_consents` enregistre qu'un consentement a été accordé, et quand — mais pas **à quoi**. Le jour où les conditions changent, le journal ne dit plus qui doit être resollicité. Combler ce manque demande une colonne `consent_version`, donc une migration, donc l'accord du propriétaire (§9). Le champ n'a **pas** été ajouté au DTO en attendant : un champ que l'API accepte et jette silencieusement serait pire que son absence. |
| **Conséquence d'un retrait de consentement** | Retirer `privacy_policy` est accepté et enregistré, mais le compte continue de fonctionner. Refuser l'acte serait pire — l'utilisateur a le droit de retirer son consentement. Ce qui devrait alors se produire (blocage, effacement, relance) est une décision du propriétaire, signalée plutôt que tranchée en silence. Un test documente explicitement cette limite. |
| **Route d'effacement du compte** | Non demandée par l'étape 5, et contrainte par l'étape 7 : les objets S3 doivent être supprimés dans la même opération logique (D-014). L'étape 5 livre `DELETE /users/me/profile`, qui efface les informations personnelles **et conserve le compte et l'historique** — un besoin distinct. |

---

## D-017 — Catalogue alimentaire : recherche, écriture et index (étape 6)

**Date :** 2026-12-08 · **Étape :** 6 · **Statut :** acté

Le catalogue est la première ressource du projet **sans `user_id`** : une donnée
de référence, partagée par tous les comptes. Ce seul fait a entraîné six
décisions qui ne sont pas déductibles du code.

### 1. L'écriture passe par la ligne de commande, pas par l'API

`food_categories` et `food_items` n'appartiennent à personne. Une route
`POST /food/items` protégée par le garde global serait ouverte à **n'importe
quel compte authentifié** : le premier utilisateur venu pourrait modifier les
valeurs nutritionnelles vues par tous les autres.

Restreindre cette route demanderait un rôle administrateur. Or `users` n'a
**aucune colonne de rôle** — le §5 ne la prévoit pas, et le §9 interdit de
modifier une table sans accord. Inventer un rôle, ou pire une liste d'adresses
privilégiées en dur, aurait été une décision silencieuse sur le modèle de
sécurité.

L'écriture se fait donc par `npm run catalogue:import -- <fichier.json>`, qui
exige un accès au serveur. L'opération est auditable (journal Nest), rejouable
(idempotente) et transactionnelle. **L'API ne propose que la lecture : quatre
routes `GET`.**

Le jour où un rôle administrateur existera, la décision pourra être revue —
l'import restera utile pour les chargements massifs.

### 2. Le catalogue n'est pas public

On pourrait croire qu'une donnée de référence peut être lue sans jeton. Elle ne
l'est pas : aucune route du catalogue ne porte `@Public()`. Deux raisons — ne
pas offrir un référentiel nutritionnel complet à l'aspiration anonyme, et ne pas
ouvrir une surface non authentifiée avant qu'une limitation de débit existe
(elle n'existe pas encore, cf. étape 4). Quatre tests vérifient qu'on n'a pas
ajouté `@Public()` par commodité.

### 3. `unaccent` dans un index : enveloppe `IMMUTABLE` et qualification du schéma

`unaccent(text)` est déclarée `STABLE`, pas `IMMUTABLE` — elle dépend du
dictionnaire en vigueur — et PostgreSQL refuse donc de l'employer dans une
expression d'index. Une enveloppe était nécessaire :

```sql
CREATE FUNCTION sans_accent(texte text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, texte) $$;
```

Deux détails ont coûté chacun un échec de migration, et sont écrits en tête du
fichier de migration :

- **le dictionnaire doit être nommé explicitement**, et **qualifié par son
  schéma**. PostgreSQL restreint le `search_path` quand il planifie une
  expression d'index ; sans qualification l'erreur est
  `text search dictionary "unaccent" does not exist ... during inlining` ;
- **le littéral doit être typé** (`::regdictionary`), sinon il reste `unknown`
  et l'erreur devient `function unaccent(unknown, text) does not exist`.

Effet de bord **constaté puis conservé volontairement** : `sans_accent` replie
aussi la ligature `œ` en `oe` et l'apostrophe typographique `’` en `'`. C'est un
bénéfice réel — « boeuf » trouve « Bœuf », et les référentiels nutritionnels
mélangent les deux apostrophes. Deux tests le verrouillent pour que personne ne
remplace la fonction par un simple retrait de diacritiques.

### 4. `word_similarity` (`%>`) et non `similarity` (`%`)

Choix **corrigé en cours d'étape**, après mesure. `similarity()` compare le
terme au nom **entier** : plus le nom est long, plus le score est dilué, donc
une faute de frappe sur un nom long n'est jamais rattrapée.

| | `similarity` | `word_similarity` |
|---|---|---|
| « galete » → « Galette de riz soufflé » | 0,25 — **introuvable** (seuil 0,3) | 0,71 — trouvé |
| « cremme » → « Crème fraîche épaisse » | sous le seuil | trouvé |

`%>` compare le terme à la **meilleure suite de mots** du nom, ce qui neutralise
la longueur du reste. Sur les termes essayés il trouve tout ce que `%` trouvait,
et deux cas de plus. `EXPLAIN` confirme que **le même index `gin_trgm_ops` sert
les deux opérateurs** : le choix ne coûte rien.

Deux pièges notés dans le code : `word_similarity` est **asymétrique** (le terme
cherché en premier argument), et son seuil est
`pg_trgm.word_similarity_threshold` (0,6), **distinct** de celui de `%` (0,3).

### 5. Le tri se fait en quatre rangs, pas sur le score

Faiblesse **constatée en interrogeant l'API**, pas en relisant le code : un tri
sur le seul score favorise mécaniquement les noms courts, si bien qu'un aliment
dont le nom *commence* par le terme pouvait sortir derrière un nom plus court
qui ne le contenait qu'au milieu.

| Rang | Cas | Exemple pour « galette » |
|---|---|---|
| 0 | le nom **est** le terme | `Galette` |
| 1 | le nom **commence** par le terme | `Galette de riz soufflé` |
| 2 | le nom **contient** le terme | `Mini galette salée` |
| 3 | approchant seulement | `Gallette de froment` |

Le score n'ordonne plus que l'intérieur d'un rang, et le nom tranche les
égalités — sans quoi la pagination par décalage pourrait afficher deux fois la
même ligne ou en sauter une. Un test vérifie l'**ordre complet** des cinq
aliments, un autre qu'aucune ligne n'est répétée ni omise sur trois pages.

### 6. Pagination par décalage, et non par curseur

Le projet emploie `uuidv7()` partout justement parce que ces identifiants
permettent une pagination par curseur (D-012). Elle est **inapplicable ici** :
les résultats sont triés par *pertinence*, qui dépend du terme recherché. Un
curseur ne saurait pas exprimer « la suite, par pertinence décroissante » —
deux termes différents n'ont pas le même ordre. Le défaut connu du décalage, son
coût sur les pages lointaines, est sans portée : `limit` est plafonné à 100 et
une recherche d'aliment n'a pas de raison d'aller au-delà de quelques pages.

### Correction d'un défaut de l'étape 3

L'index unique était `(lower(name), source)` : la **source** restait sensible à
la casse, donc « CIQUAL » et « ciqual » créaient deux fiches du même aliment,
avec des valeurs potentiellement différentes. Il est devenu
`(lower(name), lower(source))`, et le filtre `source` de la recherche est
insensible à la casse pour la même raison.

Le test de l'étape 3 qui **documentait ce défaut** (« la SOURCE, elle, reste
sensible à la casse ») a été **inversé, pas supprimé**, avec un commentaire
expliquant l'inversion.

### Ce que l'étape 6 ne livre pas, et pourquoi

| Manque | Raison |
|---|---|
| **Données nutritionnelles réelles** | `catalogue-exemple.json` contient 5 catégories et 6 aliments, dont les valeurs sont **inventées** et marquées comme telles par un champ `_avertissement`. Le §9 interdit de faire passer une simulation pour un vrai traitement : un faux CIQUAL serait la pire forme de cette faute, puisque les valeurs sont plausibles. Un export CIQUAL ou USDA réel doit être fourni. |
| **Garde-fou des 4 caractères : actuellement redondant** | La recherche approchante n'est activée qu'à partir de 4 caractères. Mesure faite en SQL : au seuil par défaut (0,6), **aucun** terme de 3 caractères ne l'atteint de toute façon — une lettre changée sur trois plafonne à 0,5. Le garde-fou est conservé parce qu'il protège d'un abaissement futur du seuil, qui est un réglage de la base et non du code. Le test correspondant vérifie le comportement observable et **dit explicitement** qu'il ne prouve pas le contraire. |
| **Recherche par code-barres, par marque, par portion** | Non demandées par l'étape 6. `food_items` n'a ni colonne `barcode` ni colonne `brand`. |

## D-018 — Repas, calcul nutritionnel et stockage des images (étape 7)

### 1. Le stockage d'objets : MinIO, et une image d'archive

Le §9 impose : « Les images ne doivent pas être stockées directement dans
PostgreSQL. Utilise un service de stockage de fichiers indépendant, compatible
avec S3. » MinIO dans Docker Compose répond aux deux exigences sans compte chez
un fournisseur et sans frais.

**Vérifié le 2026-12-08, et c'est un problème :** les images publiques de MinIO
ont été fermées. `docker pull minio/minio` et `quay.io/minio/minio` répondent
tous deux **401** en anonyme. L'image retenue est
`bitnamilegacy/minio:2025.7.23-debian-12-r5`, encore tirable sans compte, native
arm64, et c'est le même logiciel.

C'est une image **archivée** : elle ne recevra plus de correctif de sécurité.
Acceptable pour le développement local ; **l'étape 13 doit trancher** pour la
production — service S3 géré, ou compte permettant de tirer l'image officielle.

Conséquence concrète découverte à l'usage : cette image **ne contient pas `mc`**,
le client en ligne de commande de MinIO. La variable `MINIO_DEFAULT_BUCKETS` est
donc **ignorée en silence** — aucune erreur, aucun seau. Le seau est créé par le
SDK, via `npm run storage:init`, et la suite de tests le crée elle-même pour
rester autonome après un `docker compose down -v`.

### 2. L'envoi passe par l'API, pas par une URL pré-signée en écriture

Deux chemins étaient possibles. Le second est plus économe : le client déposerait
directement dans le seau, sans faire transiter les octets par Node.

Il a été écarté pour une raison qui n'est pas une question de coût : **seul le
serveur qui voit les octets peut les vérifier**. Une URL pré-signée en écriture
accepte ce qu'on lui envoie. Le client déclare `image/jpeg`, et dépose un
exécutable. Le §9 demande que les photos soient protégées ; un seau où n'importe
quel fichier peut entrer sous un nom d'image ne l'est pas.

### 3. Le type MIME est déduit des octets, jamais de ce que le client annonce

`detecterTypeImage` lit la signature : `FF D8 FF` pour JPEG, les 8 octets de PNG,
`RIFF`/`WEBP` en 0-3 et 8-11, `ftyp` plus la marque pour HEIC. L'en-tête
`Content-Type` de la requête n'est **jamais** consulté.

Les tests le prouvent dans les deux sens : les quatre formats sont acceptés alors
que le client annonce `application/octet-stream`, et un script shell nommé
`photo.jpg` annoncé `image/jpeg` reçoit **415**. Un GIF est refusé aussi — c'est
une vraie image, mais pas d'un format accepté, et le message le dit.

La vérification `RIFF` **et** `WEBP` compte : un fichier WAV commence aussi par
`RIFF`. Un test le vérifie.

### 4. L'ordre des écritures entre PostgreSQL et le seau

Les deux systèmes n'ont **aucune transaction commune**. Une panne entre les deux
laisse forcément une incohérence ; le seul choix réel est *laquelle*.

| Incohérence | Conséquence |
|---|---|
| objet orphelin, sans ligne en base | invisible, inoffensive, récupérable par un balayage |
| ligne en base sans objet | image cassée côté client, et l'étape 8 échouerait à l'analyser |

D'où les deux règles, opposées :

- **Dépôt** : l'objet d'abord, la ligne ensuite. Si l'insertion échoue, l'objet
  est retiré ; si ce retrait échoue à son tour, il reste un orphelin, journalisé.
- **Suppression** : la ligne d'abord, l'objet ensuite.

Corollaire qui ne va pas de soi : `ON DELETE CASCADE` ne sait **rien** du
stockage. Les clés d'un repas sont donc relevées **avant** son `DELETE`, sinon
chaque photo resterait dans le seau pour toujours, sans que rien ne permette de
la retrouver. Un test vérifie que les objets disparaissent réellement.

Et le miroir : une clé que le seau refuse ne doit pas rendre un repas
**indestructible**. L'utilisateur doit pouvoir effacer ses données malgré un
incident de stockage. Deux tests provoquent ce refus pour de vrai.

### 5. La lecture passe par une URL pré-signée, et ce que cela implique

Le seau n'est jamais public. Chaque lecture demande une URL signée, valable
`STORAGE_URL_TTL_SECONDS` (300 s par défaut).

Le choix a un coût qu'il faut nommer : **une fois émise, cette URL donne accès à
la photo sans jeton**, jusqu'à son expiration. L'alternative — faire transiter
les octets par l'API — garderait le contrôle sur chaque lecture, mais ferait
passer jusqu'à 15 Mo par image dans un processus Node dont ce n'est pas le rôle,
à chaque affichage. La durée courte est la contrepartie assumée.

Les URL ne sont **pas** émises par la liste des photos : dix photos listées
produiraient dix URL signées dont le client n'affichera peut-être qu'une.

`storage_key` n'est **jamais** sérialisée. Elle n'apprendrait rien d'utile au
client, qui passe par l'URL signée, et un test vérifie son absence.

### 6. Le calcul nutritionnel est fait par PostgreSQL, et figé dans `meal_items`

`round($3::numeric / 100 * f.calories_per_100g, 2)` : le calcul est dans la
requête, conformément à D-012. Aucune arithmétique en JavaScript, donc aucune
erreur de binaire flottant.

Les valeurs sont **recopiées** dans `meal_items` au lieu d'être recalculées à la
lecture. Ce n'est pas une optimisation : le catalogue est **mutable**. Si une
fiche est corrigée, un repas déjà enregistré doit garder ce qui a été mangé, et
non suivre la correction. Un relevé qui change tout seul n'est plus un relevé.

Conséquence assumée : la correction d'une fiche ne se propage pas aux repas
passés. C'est le comportement voulu.

Et le recalcul après changement de quantité **repart de la fiche**, pas de
l'ancienne valeur ajustée proportionnellement : un ajustement répété dérive, un
recalcul depuis la source non. Les cinq valeurs de référence des tests sont
**toutes différentes** (200 / 10 / 30 / 5 / 2,50), pour qu'une formule visant la
mauvaise colonne fasse échouer le test au lieu de passer par coïncidence.

### 7. Le réseau des statuts, et ce que le client peut demander

`meals.status` a cinq valeurs, mais le client ne peut en demander que **deux** :
`confirmed` et `discarded`. `draft` est posé à la création ; `analyzing` et
`pending_confirmation` appartiennent au moteur d'analyse de l'étape 8 — un
client qui pourrait écrire `analyzing` ferait croire à une analyse en cours
qu'aucun traitement ne mènerait jamais à terme. La demande est refusée par
**400**.

Un repas `confirmed` ou `discarded` n'accepte plus aucune modification : son
contenu est comptabilisé dans les résumés quotidiens (étape 11), et le modifier
sans recalculer ces résumés les rendrait faux. Toute tentative donne **409**, et
les tests parcourent le réseau complet.

`DELETE` reste possible sur un repas figé, et c'est volontaire : refuser
l'effacement d'un repas confirmé empêcherait l'utilisateur de supprimer ses
propres données. `discarded` est un marqueur métier — « ce repas n'a pas été
mangé » — et non un effacement logique.

### 8. Un plafond de 5 photos par repas

Sans plafond, un compte authentifié remplit le stockage à coût nul. Il n'y a pas
encore de limitation de débit (D-016), donc la seule borne est celle-ci. Cinq
photos d'un même plat couvrent l'usage réel ; la 6ᵉ reçoit **400**.

### 9. Un garde-fou sur le nom du seau, dans les deux sens

Comme pour la base de données à l'étape 2 : en `NODE_ENV=test`, le seau doit
porter un nom se terminant par `-test`, et hors test il ne doit **pas** en
porter un. Sans cela, une suite de tests effacerait les photos de développement
— ou l'inverse.

### 10. Un défaut réel de validation, trouvé en écrivant les tests

`z.string().url()` de zod 4 **accepte** `localhost:9000` : il y voit un protocole
`localhost:`. Il accepte aussi `ftp://`. Un `.refine()` exige donc explicitement
`http://` ou `https://`. Le test qui a mis le défaut au jour est conservé.

### 11. Un défaut réel de code, trouvé en mesurant la couverture

`EntityManager.query` **ne rend pas la même chose selon le verbe SQL** — une
compatibilité ascendante de TypeORM, mesurée et non supposée :

| Requête | Retour |
|---|---|
| `SELECT ...` | `[{ ... }, ...]` |
| `INSERT ... RETURNING` | `[{ ... }, ...]` |
| `UPDATE` / `DELETE ... RETURNING` | `[[{ ... }, ...], nombreAffecté]` |

La garde de `updateQuantity` comparait `resultat[0]` à `undefined`. Sur zéro
ligne modifiée, `resultat[0]` est un **tableau vide**, jamais `undefined` : la
garde était donc **morte**. Le défaut ne se voyait pas de l'extérieur, parce que
la relecture qui suit levait la même 404 — mais au prix d'une requête inutile et
d'un code qui ne faisait pas ce qu'il annonçait.

C'est la mesure de couverture qui l'a révélé, et non un test en échec : aucun
test ne pouvait le voir, puisque la réponse HTTP était correcte. Deux tests
**verrouillent maintenant les deux formes de retour**, pour que la prochaine
mise à jour de TypeORM se signale par un test rouge et non par une garde morte.

### Ce que l'étape 7 ne livre pas, et pourquoi

| Manque | Raison |
|---|---|
| **Image MinIO maintenue** | `bitnamilegacy/minio` est archivée : plus aucun correctif de sécurité. Les images officielles sont fermées en anonyme depuis fin 2026. **À trancher à l'étape 13.** |
| **Fixture WebP partielle** | Le fichier WebP des tests a un conteneur `RIFF`/`WEBP` conforme, mais sa charge VP8L **n'est pas décodable**. `sips` ne sait pas écrire de WebP sur cette machine, et ni `cwebp`, ni `magick`, ni `ffmpeg` n'y sont installés. La détection de format ne lit que les 16 premiers octets, donc le test porte bien sur ce qu'il prétend tester — mais la fixture n'est pas une vraie image, et c'est écrit dans le fichier. Les fixtures JPEG, PNG et HEIC, elles, sont de vrais fichiers. |
| **Pas de route `GET /meals/:mealId/items/:itemId`** | Une ligne d'aliment ne s'affiche pas seule : elle arrive avec le repas ou avec la collection. La route n'existe donc pas, et Nest répond **404** avant tout pipe de validation — ce qui a d'abord ressemblé à un défaut de validation. Un test documente cette absence pour qu'on ne la prenne pas pour un oubli. |
| **Pas de miniatures** | Le client reçoit l'image d'origine, jusqu'à 15 Mo. Une génération de miniatures demande une bibliothèque de traitement d'image, donc une dépendance à choisir ; non demandée par l'étape 7. |
| **Pas de balayage des orphelins** | L'ordre des écritures garantit que les incohérences possibles sont des objets orphelins, inoffensifs. Rien ne les ramasse encore ; ils sont journalisés. |
| **Deux branches défensives non couvertes** | L'échec du nettoyage **après** un échec d'insertion (double panne), et la relecture d'une ligne qui vient d'être écrite. La première demanderait de faire échouer le seau exactement entre deux appels ; la seconde ne survient que si une autre transaction efface la ligne dans l'intervalle. Les provoquer demanderait un faux client, qui ne prouverait que ce que j'aurais écrit moi-même. Déclarées plutôt que simulées. |

## D-019 — Analyse par intelligence artificielle (étape 8)

### 1. L'interface existe ici, alors que le stockage n'en a pas

À l'étape 7, `StorageService` n'a volontairement **pas** d'interface : une seule
implémentation, et le §10 demande de ne pas multiplier les abstractions.

Ici, c'est le cahier des charges lui-même qui l'exige (§8) : « Crée une
interface de service permettant de remplacer facilement un moteur simulé par un
véritable modèle IA. » Deux implémentations sont annoncées, dont une qui
n'existe pas encore et vivra peut-être dans un autre langage.

La signature est celle du §8, et le choix de l'**URL** plutôt que des octets
n'est pas cosmétique : « le fournisseur réel pourra être un service Python
indépendant », et un service distinct ne peut pas recevoir un `Buffer`. Les URL
pré-signées de l'étape 7 répondent exactement à ce besoin.

Un seul point du projet décide quel moteur tourne — la liaison du jeton dans
`ai.module.ts`. Il n'y a **pas** de variable d'environnement pour choisir : une
seule implémentation existe, et un réglage à valeur unique donnerait l'illusion
d'un choix tout en restant du code mort.

### 2. L'analyse est synchrone, et c'est un choix à connaître

`POST .../analyses` attend le résultat avant de répondre. Le cahier des charges
ne demande pas de file d'attente, et en ajouter une signifierait ajouter Redis et
un processus ouvrier — de l'infrastructure non demandée.

La conception reste prête pour l'asynchrone : `status` traverse réellement
`pending` puis `processing`, et l'index anti-double-traitement porte sur ces deux
valeurs. Le jour où une file sera introduite, **la table n'aura pas à changer**.

Le défaut assumé : une requête HTTP reste ouverte pendant toute l'analyse,
bornée par `AI_ANALYSIS_TIMEOUT_MS` (15 s par défaut).

### 3. Les sept exigences du §8 sont tenues par l'appelant, jamais par le moteur

| Exigence | Où elle est tenue |
|---|---|
| Timeout | `AiAnalysesService.avecDelai` |
| Gestion des erreurs | `AiAnalysesService.terminerEnEchec` |
| Validation des réponses | `foodAnalysisResultSchema`, appliqué par le service |
| Journalisation | le service, à chaque transition |
| Version du modèle | lue **sur le fournisseur**, écrite en base par le service |
| Réanalyse | une ligne par tentative, jamais d'écrasement |
| Anti-double-traitement | index unique **partiel**, en base |

C'est la raison d'être de cette répartition : le moteur réel sera un service
extérieur, et sa réponse est une entrée non fiable comme n'importe quel corps de
requête. Un fournisseur qui oublierait l'une de ces précautions ne peut pas
affaiblir la garantie.

**Le timeout borne l'attente, pas le travail du moteur.** La signature imposée
par le §8 ne transporte pas de signal d'annulation : un fournisseur déjà parti
continue après le dépassement. C'est sans conséquence ici — un fournisseur ne
fait que renvoyer une valeur, ignorée passé le délai. Le jour où un moteur réel
appellera un service distant, l'interface gagnera un `AbortSignal`, et ce sera
une modification consciente de l'interface.

### 4. Un échec d'analyse n'est pas une erreur HTTP

Si le moteur tombe, l'API renvoie **201** avec `status: "failed"` et son
`errorMessage`. La demande, elle, a réussi : une ligne a été créée, horodatée et
conservée dans l'historique — ce que le §8 exige.

Lever une 502 détruirait exactement ce que l'étape doit produire : le client
n'aurait pas l'identifiant de l'analyse, ne pourrait pas afficher la cause, et
l'historique des échecs — le plus utile à diagnostiquer — serait le seul à ne pas
être consultable.

**Le risque est réel et il faut le nommer** : un client qui ignorerait `status`
croirait l'analyse réussie en lisant un 201. D'où trois contreparties : `status`
n'est jamais facultatif, `detectedFoods` est alors vide, et le repas ne passe
**pas** en attente de confirmation.

### 5. Le fournisseur simulé ne reconnaît rien, et le dit

`modelName` vaut `simulation-interne`, valeur inscrite en base et renvoyée dans
chaque réponse. Le §8 interdit d'inventer un modèle YOLO ; le §13 interdit de
faire passer une simulation pour un vrai traitement. Cette colonne est l'endroit
où le dire, et un test vérifie que le nom ne ressemble à aucun moteur réel.

Deux choix moins évidents :

- **Il télécharge vraiment l'image.** Il pourrait ignorer l'URL et tirer au
  hasard. Lire les octets exerce le maillon que le moteur réel utilisera — on
  découvrirait sinon en production qu'une URL pré-signée n'est pas joignable — et
  rend le résultat **reproductible** : deux analyses de la même photo donnent le
  même résultat, deux photos différentes des résultats différents. Un tirage au
  hasard rendrait toute la suite de tests instable.
- **Son vocabulaire ne vient pas du catalogue.** Le rapprochement réussirait
  toujours, et le code aurait l'air de mieux fonctionner. Ce serait faux : un
  vrai moteur de vision a ses propres classes, fixées à l'entraînement, qui ne
  connaissent rien de notre catalogue. Un vocabulaire indépendant garde ce
  travail réel et testable dans ses trois cas — rapproché, ambigu, sans
  correspondance.

La confiance tirée reste entre 0,70 et 0,99 : **jamais 1,00**, qu'aucun moteur
réel n'atteint.

### 6. Le rapprochement au catalogue : ambigu vaut « aucun »

Mesure faite en SQL sur le catalogue réel : `word_similarity` rend **1,000** dès
que l'étiquette est un mot entier du nom. Parfait pour « poulet » → « Poulet
rôti », seul à 1,000.

Mais **« riz » vaut 1,000 pour « Riz blanc cuit » ET « Riz au lait »** — 130 kcal
d'un côté, un entremets sucré de l'autre. Prendre le premier des deux, par ordre
alphabétique ou d'insertion, rattacherait une détection de riz à un dessert sans
que rien ne signale le choix arbitraire.

**Quand plusieurs fiches atteignent le meilleur score, aucune n'est retenue.** Le
§7 demande d'associer « lorsque cela est possible » : ce n'est justement pas
possible, et l'utilisateur tranchera à la confirmation. Le nom détecté est
toujours conservé.

Un rapprochement approchant reste acceptable ici parce que le lien n'est qu'une
**suggestion** : rien n'entre dans `meal_items` sans que l'utilisateur ait
confirmé un `foodItemId` explicite. C'est cette confirmation obligatoire qui
rend la tolérance aux fautes sans danger.

Tout le calcul est fait par PostgreSQL, comparaison des scores incluse :
comparer deux flottants en JavaScript pour décider d'une égalité serait fragile.

### 7. La validation par l'utilisateur : un seul corps pour les cinq actions

Le §7 énumère ce que l'utilisateur doit pouvoir faire. Aucune action n'a besoin
de sa propre route :

| Action demandée (§7) | Comment elle s'exprime |
|---|---|
| Confirmer un aliment | la ligne figure dans `items` |
| Modifier un aliment | `foodItemId` diffère de celui rapproché |
| Corriger la quantité | `quantityG` diffère de `estimatedQuantityG` |
| Supprimer une détection erronée | la ligne est **absente** de `items` |
| Ajouter un aliment non détecté | une ligne sans détection correspondante |

L'alternative — `PATCH`/`DELETE` sur chaque détection — laisserait croire que
l'utilisateur **corrige** le moteur. Il ne le corrige pas : les lignes de
`detected_foods` restent intactes, y compris celles qu'il a rejetées. Elles
disent ce que le moteur a proposé ; `meal_items` dit ce que l'utilisateur
déclare avoir mangé. Confondre les deux rendrait impossible de mesurer la
qualité du moteur — sans la trace de ses propositions, on ne saurait jamais à
quelle fréquence l'utilisateur le corrige.

**Aucun `detectedFoodId` n'est accepté.** Il serait naturel de rattacher chaque
ligne confirmée à sa détection d'origine, mais `meal_items` n'a pas de colonne
pour cela (§5.10) et en ajouter une demande une migration, donc votre accord.
Accepter le champ sans le conserver serait pire : le client croirait que la
traçabilité existe.

**Une liste vide est refusée.** « Rien de tout cela n'est juste » n'est pas une
confirmation : le repas passerait à `confirmed` sans aucun aliment, donc
compterait comme mangé avec zéro calorie dans les résumés de l'étape 11. Pour
abandonner un repas, `discarded` existe.

La confirmation est **transactionnelle** : les lignes et le passage à `confirmed`
sont indivisibles, et la transition est conditionnelle au statut courant. Deux
confirmations simultanées ne peuvent donc pas compter les aliments deux fois —
vérifié par un test de concurrence qui atteint réellement cette garde.

### 8. Une URL pré-signée n'est jamais inscrite dans un message d'erreur

C'est une fuite, pas une question de confort. Le moteur reçoit une URL signée qui
donne accès à la photo **sans jeton** jusqu'à son expiration. Une erreur de
téléchargement contient naturellement cette URL ; la conserver l'écrirait dans
`ai_analyses.error_message`, donc en base, dans les journaux et dans la réponse
de l'API, où quiconque la lit pourrait récupérer l'image.

Toute sous-chaîne ressemblant à une URL est remplacée par `[URL retiree]`, et le
message est borné à 500 caractères. Un test le vérifie **en base**, pas seulement
dans la réponse.

### 9. Les alertes d'allergie sont calculées à la lecture — et leur limite est mesurée

Le §9 : « Une allergie déclarée doit être prise en compte dans les
recommandations et les alertes. Une simple détection visuelle ne suffit jamais à
confirmer l'absence d'allergènes. »

Les deux phrases sont traitées séparément.

**La première** : chaque détection porte les allergies déclarées qu'elle pourrait
concerner, rapprochées par PostgreSQL avec la même mécanique que le catalogue —
une allergie « lait » est signalée sur « Riz au lait ». Le calcul est fait **à la
lecture**, pas figé à l'analyse : un utilisateur qui déclare une allergie après
coup doit la voir sur ses analyses passées, qui sont justement celles qu'il
relit.

**La seconde**, et c'est le point grave. Mesure faite en SQL :

```
word_similarity('lait', 'creme fraiche epaisse')  =  0,000
word_similarity('lait', 'riz au lait')            =  1,000
```

Autrement dit : **le rapprochement par le nom ne trouve l'allergène que si le nom
le porte.** De la crème fraîche contient du lait, l'utilisateur a déclaré une
allergie au lait, et **aucune alerte ne se déclenche**. Vérifié en vrai, puis
inscrit dans un test qui documente la limite pour qu'elle ne soit pas prise pour
une garantie.

Lever cette limite demande une table de composition en allergènes, que
`food_items` n'a pas — donc une migration, donc votre accord. En attendant,
l'avertissement est renvoyé **systématiquement**, y compris et surtout quand
aucune correspondance n'est trouvée : un avertissement conditionnel apprendrait
au lecteur à l'ignorer, et le silence est précisément le cas dangereux.

### 10. Aucune valeur nutritionnelle sur une détection

Ni calories, ni protéines. Conséquence directe du §9 : « Ne pas utiliser les
détections IA non validées pour alimenter les statistiques définitives. »

Rien n'empêcherait de calculer les calories d'une détection rapprochée. Ce serait
la pire conception possible : le client afficherait un total, l'utilisateur le
lirait comme un fait, et personne ne saurait plus qu'il repose sur une estimation
de poids faite depuis une photo. Les valeurs n'apparaissent qu'après
confirmation, dans `meal_items`.

### 11. Ni `PATCH` ni `DELETE` sur une analyse

Une analyse est le **compte-rendu d'une tentative**. La modifier reviendrait à
réécrire l'histoire, et la supprimer à effacer la trace que le §8 demande de
conserver. Pour obtenir un autre résultat, on en relance une : `POST` crée une
nouvelle ligne et laisse la précédente intacte. Les analyses disparaissent avec
leur repas, par cascade — pas autrement.

### Ce que l'étape 8 ne livre pas, et pourquoi

| Manque | Raison |
|---|---|
| **Un moteur réel** | Le §8 l'interdit explicitement à ce stade : « Commence avec un fournisseur simulé. N'invente pas un modèle YOLO ou une API inexistante. » Le fournisseur simulé ne reconnaît rien et le déclare dans chaque réponse. |
| **Alerte d'allergène par composition** | Le rapprochement par le nom ne voit pas le lait dans la crème fraîche (mesuré, §9 ci-dessus). Il faudrait une table de composition en allergènes : nouvelle colonne ou nouvelle table, donc une migration et votre accord. C'est, de loin, le manque le plus important de cette étape. |
| **Analyse en tâche de fond** | Pas de file d'attente : ni Redis ni processus ouvrier, non demandés. La table est déjà prête pour le jour où ce sera nécessaire. |
| **Annulation réelle d'une analyse trop lente** | Le timeout borne l'attente, pas le travail du moteur : la signature du §8 ne transporte pas de signal d'annulation. Sans conséquence avec un fournisseur en processus ; à revoir avec un moteur distant. |
| **Traçabilité détection → ligne confirmée** | `meal_items` n'a pas de colonne pour la porter. Accepter un `detectedFoodId` sans le conserver ferait croire à une traçabilité absente. |
| **Trois gardes défensives non couvertes** | Le renvoi d'une erreur d'écriture qui n'est pas la violation de l'index, une erreur qui n'est pas un objet, et la disparition du repas entre la vérification et la lecture de son statut. Les provoquer demanderait de simuler une panne du pilote PostgreSQL ; déclarées plutôt que simulées. |

---

## D-020 — Activités physiques : qui calcule les calories, et comment (étape 9)

Les deux tables `activities` et `activity_sessions` existaient depuis l'étape 3.
L'étape 9 n'a créé **aucune table, aucune colonne et aucune migration** : elle
n'a ajouté que des routes, et une décision — celle qui détermine tout le reste.

### 1. Les calories brûlées sont calculées par le serveur, jamais reçues

Le §5.15 impose : « Les calories brûlées doivent être présentées comme des
estimations et non comme des mesures exactes. » Trois conceptions étaient
possibles :

| Conception | Pourquoi écartée, ou retenue |
|---|---|
| Le client envoie le chiffre | **Écartée.** Invérifiable, et gonfler sa dépense énergétique est exactement la manipulation qu'une application de nutrition doit rendre impossible — non par défiance, mais parce qu'une statistique qu'on peut écrire soi-même n'apprend rien. |
| Le serveur ne calcule rien, la colonne reste vide | **Écartée.** La colonne existe et le §5.15 parle d'estimations : la laisser toujours vide serait livrer une table morte. |
| Le serveur calcule | **Retenue.** Même règle qu'au §7.6 pour les valeurs nutritionnelles d'un repas : ce que le client envoie, c'est ce qu'il a fait, pas ce que cela vaut. |

Aucune route n'accepte de champ de calories, ni à la création ni à la
modification. Quatre tests le vérifient, précisément pour que personne ne
l'ajoute par commodité.

### 2. La méthode : le MET, et ses trois imprécisions assumées

    kcal = MET × poids_en_kg × durée_en_heures

Les bornes des bandes d'intensité ne sont pas choisies par le projet. Ce sont
celles de l'American College of Sports Medicine, reprises par le CDC et les
recommandations fédérales américaines de 2018 : **léger 1,6–2,9 MET**,
**modéré 3,0–5,9 MET**, **intense 6,0 MET et plus**. Les trois coefficients
appliqués sont des représentants de bande : 2,5 / 4,5 / 7,0.

Trois imprécisions, aucune corrigeable par du code :

1. **La bande, pas l'activité.** `activities` porte une intensité, pas un MET.
   La course à 12 km/h (11,5 MET) et la natation tranquille (6 MET) sont toutes
   deux « intenses » et reçoivent 7,0. Une colonne `met` par activité
   corrigerait cela — **elle demande une migration, donc votre accord.**
2. **Le poids, pas la composition corporelle.** La dépense réelle dépend aussi
   de la masse maigre, de l'âge, du sexe et de l'entraînement.
3. **Dépense brute.** La formule inclut le métabolisme de repos, qui aurait eu
   lieu sans la séance. La dépense *supplémentaire* est plus faible d'environ
   `1 × poids × heures`. C'est la convention de presque tous les outils grand
   public, retenue pour la même raison — mais c'est une convention.

C'est précisément parce que ces trois limites sont dans la méthode que le
résultat n'est jamais présenté autrement que comme une estimation : nom de
colonne `calories_burned_estimated`, nom de champ `caloriesBurnedEstimated`,
et un champ `estimationMethod` versionné renvoyé avec **chaque** séance.

### 3. Sans poids connu, l'estimation est vide — pas par défaut

Le poids vient de `weight_records`, dont les routes d'écriture arrivent à
l'étape 11. Sans aucun relevé, `caloriesBurnedEstimated` et `estimationMethod`
valent tous deux `null`. Aucune valeur par défaut — pas de « 70 kg » supposé :
ce serait affirmer quelque chose sur le corps de l'utilisateur, et lui attribuer
une dépense qu'il n'a aucun moyen de corriger. Absence et zéro ne disent pas la
même chose.

### 4. Le relevé de poids retenu est **le plus proche dans le temps**

Trois règles étaient possibles :

- *le dernier relevé connu* — estimerait une séance de mars avec le poids de
  décembre ;
- *le dernier relevé antérieur à la séance* — plus fidèle en principe, mais rend
  `null` pour toute séance saisie après coup par un compte neuf, c'est-à-dire
  dans le cas le plus courant ;
- *le plus proche dans le temps, dans les deux sens* — **retenue** : la masse
  corporelle varie lentement, et un relevé fait une semaine après la séance la
  décrit mieux qu'un relevé fait six mois plus tard. Défini dès qu'un seul relevé
  existe.

Vérifié en base sur trois séances et trois relevés avant d'être écrit dans le
code.

### 5. L'estimation est un instantané stocké, pas une vue recalculée

Elle est écrite à la création, et non recalculée à chaque lecture. Recalculer
ferait **changer l'historique** chaque fois que l'utilisateur se pèse : une
séance de mars verrait son estimation bouger en décembre, et les résumés
quotidiens de l'étape 11 ne seraient plus reproductibles.

Un `PATCH` relance le calcul dès que l'activité, la durée ou l'instant change —
c'est-à-dire dès qu'une de ses trois entrées bouge. Une modification des seules
`notes` ne le relance pas : faire bouger le chiffre d'une séance ancienne parce
qu'une faute de frappe a été corrigée serait absurde.

### 6. Un champ d'explication a été retiré après l'avoir mesuré faux

Une première version renvoyait `estimationWeightKg`, pour rendre le chiffre
vérifiable. Le champ était **relu** à chaque lecture au lieu d'être stocké, et
pouvait donc contredire le chiffre qu'il prétendait expliquer. Mesuré en vrai :

    séance du 09/12, estimée sur un relevé de 70 kg  →  490,00 kcal
    l'utilisateur saisit ensuite 65 kg, plus proche de la séance
    la lecture renvoyait alors : 490,00 kcal « pour 65 kg »

Or 7,0 × 65 × 1 h = 455,00. Le poids affiché ne produisait pas le chiffre
affiché, et un client l'aurait présenté comme si. **Un champ d'explication faux
est pire que pas d'explication.** Le rendre exact demande de stocker le poids
retenu au moment du calcul, donc une colonne, donc votre accord.

### 7. Le catalogue est en lecture seule, pour une raison plus forte qu'à l'étape 6

Même situation qu'au catalogue alimentaire (D-017) : donnée de référence
partagée, aucun système de rôle dans le projet. Mais l'enjeu est plus direct ici
— `intensity` est **l'entrée du calcul de calories**. Faire passer « Yoga » de
`low` à `high` multiplierait par 2,8 les estimations de toutes les séances de
yoga de **tous** les utilisateurs. L'écriture passe donc par
`npm run activites:import`, et `activites-exemple.json` porte un avertissement
disant que son classement doit être validé avant mise en service.

### 8. Deux routes racines, et non des séances imbriquées dans le catalogue

`/api/v1/activity-sessions` et non `/api/v1/activities/:id/sessions`. Une séance
appartient à un utilisateur ; on ne liste jamais « les séances de l'activité
Course, tous utilisateurs confondus », qui serait justement la lecture que le §9
interdit. Imbriquer la ressource suggérerait cette lecture dans l'URL même.

### 9. Les bornes de l'historique sont des instants, pas des dates

`performed_at` est un `timestamptz` : l'heure d'une séance a un sens. Filtrer
par date seule obligerait le serveur à choisir un fuseau pour décider ce qu'est
« le 9 décembre », et ce choix serait faux pour une partie des utilisateurs. Le
client envoie donc des instants **avec décalage obligatoire**. Le regroupement
journalier viendra avec `daily_summaries` (étape 11), où le fuseau devra être
tranché explicitement.

### 10. La recherche du catalogue n'a pas de tolérance aux fautes de frappe

Contrairement à `GET /food/items`. Il n'existe pas d'index trigramme sur
`activities.name`, et en créer un demanderait une migration — mais surtout, ce
serait du zèle mesurable à l'envers : un référentiel alimentaire compte des
milliers de fiches, un catalogue d'activités quelques dizaines. À cette échelle,
le parcours complet coûte moins cher que la lecture d'un index.

La recherche utilise `position(lower(sans_accent($1)) in lower(sans_accent(name)))`.
Deux points mesurés, non supposés :

- **`sans_accent` ne replie pas la casse.** `sans_accent('Vélo')` vaut `'Velo'`,
  V majuscule compris. L'étape 6 s'en passait parce qu'elle compare avec `ILIKE`
  et `%>`, tous deux insensibles à la casse par eux-mêmes. Ici il n'y a aucun
  opérateur pour le faire, donc `lower()` est indispensable : sans lui,
  `q=velo` ne trouvait pas « Vélo ».
- **`position` plutôt que `ILIKE '%terme%'`.** Le terme vient de l'utilisateur,
  et `%` comme `_` sont des métacaractères de LIKE. `position` n'en connaît
  aucun, donc il n'y a rien à échapper — et rien à échapper incomplètement.

### Ce que l'étape 9 ne livre pas, et pourquoi

| Manque | Raison |
|---|---|
| **Un MET par activité** | `activities` n'a pas de colonne `met`. C'est la première source d'imprécision de l'estimation, et la seule corrigeable — mais elle demande une migration, donc votre accord. |
| **Le poids retenu, stocké avec l'estimation** | Rendrait le chiffre vérifiable à long terme. Demande une colonne, donc une migration. Le champ relu a été retiré parce qu'il était faux (§6 ci-dessus). |
| **Un rattrapage des estimations vides** | Une séance créée sans poids connu garde `null` même après le premier relevé. Combler automatiquement demanderait un traitement déclenché par l'écriture d'un relevé — donc l'étape 11. Un `PATCH` sur la séance la comble dès maintenant. |
| **Des statistiques d'activité** | Totaux hebdomadaires, séries, moyennes : c'est `daily_summaries`, étape 11. L'historique renvoie la pagination, pas des agrégats. |
| **Une saisie du poids par l'API** | `weight_records` n'a pas encore de route (étape 11). Tant qu'elle n'existe pas, un utilisateur réel ne peut obtenir **aucune** estimation : la colonne restera vide en production. C'est une conséquence de l'ordre du plan, pas un oubli. |
| **L'unicité insensible à la casse du nom d'activité** | `activities_name_unique` porte sur `name` tel quel : « Marche » et « marche » seraient deux activités. Corriger demande un index sur expression, donc une migration. |

## D-021 — Objectifs et recommandations : ce qui est observé, ce qui est dit (étape 10)

L'étape 10 n'ajoute aucune table. `user_goals` et `recommendations` existent
depuis l'étape 3. Elle ajoute onze routes et, surtout, le seul morceau du
backend qui **écrit du texte destiné à être lu par un humain à propos de sa
santé**. C'est ce qui a dicté toutes les décisions ci-dessous.

### 1. Un seul objectif actif à la fois, refusé par un 409 et par un index

Le §5.3 demande de « prévoir plusieurs objectifs historiques par
utilisateur » : l'historique est donc conservé, et seul le nombre d'objectifs
**simultanément actifs** est borné à un.

Créer un objectif alors qu'un autre est actif renvoie **409**, avec
l'identifiant de l'objectif en cours dans le message. Le serveur ne bascule pas
automatiquement l'ancien : il devrait choisir entre « atteint » et
« abandonné », donc se tromper une fois sur deux, et cette erreur serait
inscrite dans l'historique que le §5.3 demande de garder. C'est à l'utilisateur
de clôturer.

Deux remparts, pas un :

- le `WHERE NOT EXISTS` de l'insertion conditionnelle, qui produit le 409 ;
- l'index unique partiel `user_goals_un_seul_actif`, qui refuse la ligne même
  si elle arrive par un autre chemin que le service.

Les deux sont éprouvés : un test insère directement en SQL et attend le refus
de l'index.

### 2. Le statut `expired` n'est jamais posé par le serveur

La route de clôture n'accepte que `achieved` et `abandoned`. Un objectif dont
l'échéance est passée **reste actif**, et le moteur se contente de le signaler.

Décider à la place de l'utilisateur ce qu'est devenu son objectif de poids
reviendrait à inscrire dans son dossier une conclusion sur sa santé que
personne n'a vérifiée. La règle R4 dit « votre objectif arrive à échéance » ;
elle ne dit pas s'il est réussi.

### 3. Les cibles sont des repères, jamais des prescriptions

Le §5.3 l'interdit explicitement : « Ne transforme pas automatiquement un
objectif en prescription médicale ou en restriction alimentaire. » Trois
conséquences dans le code :

- `target_calories` n'est **jamais calculé** par le serveur. Pas de formule de
  Harris-Benedict, pas de métabolisme de base : ce sont des calculs cliniques,
  et le backend n'a ni les données ni la légitimité pour les faire. La valeur
  vient du client, bornée à 500–10 000 kcal par `ck_user_goals_target_calories`
  — des bornes de **saisie**, qui attrapent une faute de frappe, pas des bornes
  médicales.
- Aucun DTO d'objectif ne porte de liste d'aliments autorisés ou interdits. Il
  n'y a pas de champ à remplir, donc rien à transformer en régime.
- Le dépassement d'une cible ne déclenche **aucun** blocage : ni sur la
  création d'un repas, ni sur l'ajout d'un aliment. L'étape 7 n'a pas été
  touchée.

### 4. Le moteur part d'observations mesurées, pas d'un profil

`ObservationsService` exécute **une** requête, avec trois CTE agrégées, et
renvoie une structure de faits. Tout le reste — les cinq règles — est du code
pur, sans accès à la base, donc vérifiable sans serveur. C'est pour cela que
`rules.ts` et `wording.ts` sont à 100 % de couverture, branches comprises, en
tests unitaires.

Les faits lus : jours avec repas confirmés sur sept jours, kcal par jour suivi,
séances dans la fenêtre et avant elle, hydratation sur sept jours et sur
trente, l'objectif actif, les allergies déclarées, les analyses de photo
récentes, l'âge du compte.

### 5. La moyenne porte sur les jours **suivis**, pas sur les jours de la fenêtre

La décision la plus lourde de conséquences du fichier, et la plus facile à
rater. `round(total_kcal / nullif(jours, 0), 2)` divise par le nombre de
journées où l'utilisateur a effectivement enregistré quelque chose.

Diviser par sept ferait apparaître un déficit chez quiconque oublie d'ouvrir
l'application le week-end. Le moteur annoncerait alors un écart alimentaire qui
ne mesure en réalité qu'un oubli de saisie — un reproche faux, exactement ce
que le §5.16 interdit. Un test le fige : six journées à 1 400 kcal donnent
1 400 kcal/jour, et le motif rendu au client dit « 6 journées enregistrées ».

### 6. Chaque règle a un seuil de couverture, et son silence est testé

En dessous de cinq journées enregistrées sur sept, la règle nutritionnelle **se
tait**, quel que soit l'écart. En dessous de trois séances antérieures, la règle
d'activité se tait — sinon elle dirait « bougez » à quelqu'un qui n'a jamais
demandé cette partie de l'application. Sans habitude d'hydratation à quoi
comparer, la règle d'hydratation se tait.

Les tests du silence sont plus nombreux que ceux du déclenchement, et c'est
voulu : un moteur bavard sur des données insuffisantes est un moteur qui
invente.

### 7. Seuls les repas **confirmés** sont comptés

Le §9 l'exige : « Ne pas utiliser les détections IA non validées pour alimenter
les statistiques définitives. » Un repas en `draft` ou en
`pending_confirmation` peut encore changer de contenu ; conclure dessus
reviendrait à conclure sur du provisoire. Un test crée sept journées de
brouillons et vérifie que rien n'est produit.

### 8. « Non culpabilisant » et « non médical » sont vérifiés, pas promis

`wording.ts` tient trois familles de termes bannis — culpabilisants, médicaux,
faussement rassurants — et `verifierFormulation` est appelé sur **chaque** texte
avant insertion. Un texte en faute est **écarté et journalisé en erreur**, jamais
corrigé : corriger automatiquement une phrase culpabilisante produirait une
phrase que personne n'a relue.

Deux points mesurés :

- **Le motif est ancré au début du mot et ouvert à la fin** (`\bterme\w*`).
  `\binsuffisant\b` ne trouvait pas « insuffisants », et « Vos apports sont
  insuffisants » passait le contrôle. La forme actuelle attrape les pluriels et
  les accords sans liste d'inflexions, tout en ne confondant pas « pirate »
  avec « raté ».
- **La liste s'est révélée incomplète par un test**, non par relecture : elle
  bannissait « trop gras » mais laissait passer « vous avez trop mangé ». Trois
  termes ont été ajoutés, dont « mangez » sous toutes ses formes — l'application
  n'a pas à donner d'ordre alimentaire.

### 9. La garantie sur les allergies est structurelle, pas lexicale

Le §9 demande qu'une allergie déclarée soit prise en compte dans les
recommandations. La façon évidente — comparer les noms d'aliments suggérés aux
allergies déclarées — a été mesurée défaillante à l'étape 8 : un rapprochement
par nom ne voit pas le lait dans la crème fraîche.

Le moteur ne lit donc **jamais** `food_items.name`. Il ne suggère aucun aliment,
donc aucune recommandation ne peut entrer en conflit avec une allergie
déclarée, ni constituer une restriction alimentaire au sens du §5.3. Ce n'est
pas une intention : un test de bout en bout relit les noms réels du catalogue et
vérifie qu'aucun n'apparaît dans un texte produit.

La règle R5 fait l'inverse d'un rassurement : quand une allergie est déclarée
**et** qu'une analyse de photo a servi récemment, elle rappelle que l'analyse
d'image ne permet jamais de savoir ce qu'un plat contient. Un test vérifie
qu'elle n'affirme jamais l'absence d'un allergène.

### 10. Un conseil par type et par génération, un par type et par 24 heures

Deux protections différentes, pour deux problèmes différents :

- **Un seul conseil par type et par génération** : un `Set` des types déjà
  servis dans la boucle. Deux règles sont de type `general` ; l'ordre de
  `REGLES` décide laquelle passe, et R4 (l'échéance, actionnable) est
  volontairement placée avant R5 (le rappel, informatif).
- **Anti-répétition de 24 heures** : l'insertion est conditionnelle sur
  l'absence d'un conseil `new` du même type dans la tranche. Passer un conseil
  en `dismissed` libère la place — « écarter ce conseil » signifie « celui-ci ne
  m'intéresse pas », pas « ne me parlez plus de nutrition ».

### 11. Le verrou n'attend pas — mesuré, puis corrigé

La génération est enveloppée dans une transaction qui prend d'abord un verrou
consultatif par utilisateur. Le `NOT EXISTS` seul ne suffirait pas : deux appels
concurrents le passeraient tous les deux avant que l'un n'insère.

La première version **attendait** le verrou. Un test de six appels simultanés,
sur un pool de cinq connexions, a produit un **500** :

    Error: timeout exceeded when trying to connect

Chaque appel en attente garde sa connexion pendant toute la file. Un
utilisateur qui tape deux fois sur un bouton pouvait donc assécher le pool pour
tout le monde. Le service utilise désormais
`pg_try_advisory_xact_lock` : s'il n'obtient pas le verrou, il répond
immédiatement avec une liste vide et le motif « une autre génération est déjà en
cours ».

Attendre n'avait de toute façon aucun intérêt : l'appel en attente aurait
trouvé, à son tour, le conseil que le premier venait d'inscrire, et n'aurait
rien créé. Le test vérifie maintenant que six appels simultanés créent
exactement un conseil, et qu'aucun ne repart sans explication.

### 12. Les gardes du moteur ont été sorties pour pouvoir être éprouvées

Une règle qui lève une exception, ou qui produit un texte en faute, est écartée
sans emporter les autres. C'était une méthode privée — donc deux branches
qu'**aucun** test n'atteignait, ni unitaire ni de bout en bout, parce qu'elles
ne se déclenchent qu'avec une règle défectueuse et qu'aucune des cinq ne l'est.

La mesure de couverture l'a montrée. La méthode est devenue une fonction de
module, `evaluerAvecGardes`, à laquelle un test passe des règles volontairement
fautives et un journal espion. Un filet de sécurité jamais éprouvé n'est pas un
filet de sécurité : c'est une intention.

### 13. Pas de route de suppression, pas de route de création directe

`DELETE /recommendations/:id` n'existe pas : le §10 demande l'historique des
recommandations, et `dismissed` exprime déjà le refus tout en conservant la
trace. Sans elle, personne ne pourrait vérifier après coup ce que
l'application a conseillé.

`POST /recommendations` n'existe pas non plus. Un client qui pourrait écrire
`content` et `reason` inscrirait dans son propre dossier de santé un conseil que
l'application n'a jamais produit. La seule écriture est
`POST /recommendations/generate`, qui n'accepte aucun corps.

### 14. Le cloisonnement vaut aussi pour les données qui ne servent qu'au calcul

404 et non 403 sur toutes les routes des deux ressources, comme depuis l'étape 5 :
un 403 confirmerait l'existence de l'identifiant. Et la génération de Bob ne lit
que les lignes de Bob — un conseil dérivé des repas d'autrui serait une fuite
indirecte, qu'aucun contrôle d'accès sur les routes n'attraperait. Un test le
vérifie.

### Ce que l'étape 10 ne livre pas, et pourquoi

| Manque | Raison |
|---|---|
| **Une génération automatique** | Les conseils ne naissent que sur `POST /recommendations/generate`. Un déclenchement périodique demande un ordonnanceur, qui n'est pas au programme avant l'étape 12. |
| **Le rattachement d'un conseil à un repas** | La colonne `meal_id` existe et est renseignable, mais aucune règle ne la remplit : les cinq portent sur des agrégats de période, pas sur un repas précis. Le `ON DELETE SET NULL` est néanmoins éprouvé. |
| **Une cible d'hydratation** | R3 compare l'utilisateur à sa **propre** habitude, jamais à une norme. Fixer une cible en millilitres serait un conseil médical, et `user_goals` n'a pas de colonne pour la porter. |
| **Un suivi de la progression vers la cible de poids** | Demande `weight_records`, qui n'a pas encore de route d'écriture (étape 11). `target_weight_kg` est donc stockée et rendue, mais comparée à rien. |
| **Des statistiques d'efficacité des conseils** | Savoir si un conseil `accepted` change quelque chose demande `daily_summaries` et une fenêtre d'observation : étape 11 au plus tôt. |
| **Le réglage des seuils par utilisateur** | Les sept seuils sont des constantes exportées de `rules.ts`. Les rendre configurables demanderait une table, donc une migration — et un seuil réglé par l'utilisateur ne mesurerait plus rien d'objectif. |
| **La localisation des textes** | Les cinq règles écrivent en français, en dur. Aucune table de traduction n'est prévue par la spécification. |

## D-022 — Suivi : le découpage des journées, et ce qui tient les totaux à jour (étape 11)

L'étape 11 n'ajoute aucune table. `weight_records`, `water_intake` et
`daily_summaries` existent depuis l'étape 3. Elle ajoute quatorze routes, et
elle tranche la question que l'étape 9 avait explicitement renvoyée ici : **à
quelle journée appartient un instant**.

### 1. Le découpage journalier est en UTC, et à un seul endroit

Un résumé quotidien agrège trois sources qui ne portent pas la même notion de
temps :

- `meals.meal_date` est une **date nue**, choisie par le client. Aucun fuseau
  n'intervient : si l'utilisateur dit « c'était mon déjeuner du 9 décembre »,
  c'est le 9 décembre.
- `activity_sessions.performed_at` et `water_intake.consumed_at` sont des
  **instants**. Décider à quelle journée appartient un instant demande un
  fuseau, et ce choix n'a pas de réponse neutre.

Le découpage se fait en **UTC**. Ce n'est pas le bon choix pour tout le monde :
un verre d'eau bu à 00 h 30 à Paris en hiver est compté la veille. Un test de
bout en bout le vérifie explicitement, pour que la conséquence soit visible
plutôt que découverte en production.

Le bon choix serait un fuseau par utilisateur, mais `user_settings` n'a pas de
colonne pour le porter, et en ajouter une demande une migration — donc votre
accord. **La limite est confinée à `modules/tracking/jour.ts`** : le jour où un
fuseau par utilisateur sera approuvé, c'est la seule expression à changer.

### 2. Deux formes d'écriture mesurées, deux pièges évités

**Le cast direct dépend du fuseau de la session PostgreSQL.** On pourrait
croire que `$2::date::timestamptz` suffit. Mesuré, pour le 9 décembre :

    SET timezone = 'Pacific/Kiritimati';  ->  2026-12-09 00:00:00+14
    SET timezone = 'Pacific/Niue';        ->  2026-12-09 00:00:00-11

Soit deux instants distants de **25 heures**. Le contenu des résumés
dépendrait du réglage du serveur, et changerait sans qu'aucune donnée ne bouge.
La forme retenue, `($2::date)::timestamp AT TIME ZONE 'UTC'`, donne le même
instant sous les deux fuseaux — vérifié par la même mesure, et figé par un test.

**Un `::date` sur la colonne la rend inutilisable par l'index.** Deux formes
donnent le même résultat :

    (w.consumed_at AT TIME ZONE 'UTC')::date = $2::date
    w.consumed_at >= <borne basse> AND w.consumed_at < <borne haute>

`EXPLAIN`, avec l'index `idx_water_intake_user_date (user_id, consumed_at)` :

| Forme | Plan |
|---|---|
| `::date` sur la colonne | `Bitmap Heap Scan`, condition d'index sur `user_id` seul, puis **filtre sur chaque ligne de l'utilisateur** |
| intervalle | `Index Scan`, condition d'index sur **les deux colonnes** |

Les deux formes coexistent donc à bon droit dans le code : l'intervalle dans le
`WHERE`, le `::date` dans le `GROUP BY` — où il ne filtre rien, il nomme la
journée.

### 3. Une seule expression d'agrégation, partagée

Trois besoins portent sur les mêmes totaux : le recalcul qui les stocke, la
suppression des journées devenues vides, et les statistiques. Les écrire trois
fois, c'est se donner trois occasions de divergence — et la divergence serait
invisible, chaque chemin restant cohérent avec lui-même.

`agregationDesJoursSql()` rend une expression de table qui produit **une ligne
par journée d'une plage**, bornée à 93 jours. Conséquence utile : recalculer un
trimestre tient en **deux instructions**, et non en 93 allers-retours.

Deux détails qui ne sont pas des détails :

- **`count(DISTINCT m.id)` et non `count(*)`** : la jointure avec `meal_items`
  multiplie la ligne du repas par son nombre d'aliments.
- **`LEFT JOIN meal_items`** : un repas confirmé sans aucun aliment doit tout de
  même compter pour un repas.

### 4. Seuls les repas confirmés entrent, et il n'y a pas de filtre à oublier

Le §5.19 l'exige, et le §9 l'exige deux fois : « Ne pas utiliser les détections
IA non validées pour alimenter les statistiques définitives. » C'est tenu
**structurellement** : un repas non confirmé n'a pas de `meal_items`, donc il
n'apporte rien à sommer. `detected_foods` n'est jamais lue.

### 5. Une journée sans donnée n'a pas de ligne — et une ligne vidée est supprimée

C'est la décision la moins évidente de l'étape, et c'est la leçon de
l'étape 10 (D-021 §5). Une ligne à zéro affirmerait « 0 kcal consommée », ce qui
est **faux** : l'utilisateur a mangé, il n'a simplement rien enregistré. Les
statistiques divisent par les journées **suivies**, et une fausse journée à zéro
y entrerait comme une vraie.

Le recalcul écrit donc les journées qui portent au moins une donnée, et
**supprime** les lignes dont la journée s'est vidée. Les lignes supprimées sont
entièrement dérivées : un nouveau recalcul les reconstruirait à l'identique si
les sources revenaient. Aucune donnée saisie par l'utilisateur n'est touchée.

La présence de données est décidée par des **compteurs de lignes**
(`meals_count`, `sessions_count`, `intakes_count`), jamais par les sommes : une
séance dont l'estimation de calories est `null` a bien eu lieu.

### 6. L'idempotence du recalcul, mesurée

Le §5.19 demande « une méthode de recalcul idempotente ». Elle l'est par
construction :

- les valeurs sont **entièrement recalculées** depuis les sources, jamais
  incrémentées. Un `SET calories_consumed = calories_consumed + $1` serait faux
  dès le second passage ;
- `INSERT ... ON CONFLICT (user_id, summary_date) DO UPDATE`, grâce à l'index
  unique. L'opération est atomique : il n'existe aucun instant où la ligne du
  jour serait absente parce qu'elle vient d'être supprimée pour être recréée.

Mesuré : cinq passages consécutifs laissent les mêmes valeurs **et le même
identifiant de ligne** ; seul `updated_at` avance. Cinq recalculs simultanés
laissent une seule ligne. Et l'index unique refuse une seconde ligne même en
contournant l'API.

### 7. Les totaux restent à jour sans route à appeler — deux points d'accroche, pas onze

Un résumé qui ne serait recalculé que sur demande serait une photographie
périmée, et le §5.19 demande qu'il soit calculé depuis les trois sources. Les
écritures qui peuvent changer une journée appellent donc `recalculerJour`.

Il n'y en a que **cinq**, et c'est le dessin de l'étape 7 qui le permet :

| Module | Point d'accroche | Pourquoi lui, et pas les autres |
|---|---|---|
| Suivi | création, modification, suppression d'une prise d'eau | les trois changent un cumul |
| Repas | `changeStatus` vers `confirmed` | **seule** transition qui fait entrer un repas dans une journée. Un repas écarté n'y était pas |
| Repas | `remove` | **seul** chemin par lequel un repas confirmé peut quitter une journée |
| Activités | création, modification, suppression d'une séance | les trois changent un cumul |

Les routes qui modifient un repas ou ses aliments **n'ont besoin d'aucun
recalcul** : `STATUTS_MODIFIABLES` les refuse dès que le repas est confirmé.
Autrement dit, la règle « un repas confirmé est figé », posée à l'étape 7 pour
une autre raison, fait ici tout le travail.

Une modification d'instant touche **deux** journées — celle qu'on quitte et
celle qu'on rejoint. Les deux sont recalculées. Ne recalculer que la nouvelle
laisserait un cumul périmé derrière soi, et c'est le genre d'erreur qu'aucune
lecture ne signale.

Le sens de la dépendance est à noter : `MealsModule` et `ActivitiesModule`
importent `TrackingModule`, qui ne connaît ni l'un ni l'autre — il lit leurs
tables en SQL. Il n'y a donc aucun cycle.

### 8. L'échec d'un recalcul ne fait pas échouer l'écriture

Quand le recalcul s'exécute, l'écriture de l'appelant est **déjà validée**.
Propager l'échec rendrait un 500 pour une opération réussie : le client croirait
avoir perdu sa saisie et la referait, **créant un vrai doublon par peur d'un
faux**.

L'incident est donc journalisé en erreur, et la conséquence est assumée : un
résumé peut rester périmé. Elle est visible (`updatedAt` le dit), bornée (une
journée), et réparable (le recalcul est idempotent). C'est le même raisonnement
qu'à l'étape 7 pour les objets de stockage orphelins.

La route de recalcul, elle, **propage** l'échec : son appelant n'a rien écrit
d'autre, et un succès silencieux lui ferait croire que ses résumés sont à jour.
Les deux comportements coexistent à bon droit, et un test unitaire fige chacun.

### 9. Les doublons d'hydratation sont des données, pas des erreurs

Le §5.18 l'autorise : « Un utilisateur peut avoir plusieurs enregistrements par
jour. » Il n'y a donc aucune unicité, et **deux prises identiques à la même
seconde sont toutes les deux conservées**.

On pourrait vouloir deviner un double envoi accidentel. C'est refusé : le
serveur ne peut pas distinguer un double clic d'un second verre, et se tromper
signifie **perdre une donnée saisie**. Un test de bout en bout fige ce
comportement, parce qu'un futur « garde-fou anti-doublon » serait une
régression. Même raisonnement pour deux relevés de poids identiques.

### 10. Le poids est stocké et rendu ; il n'est jamais commenté

Le §5.17 impose : « Ne pas imposer de saisie de poids. Ne pas générer de
messages culpabilisants ou d'objectifs de variation automatique. » Cinq refus
en découlent :

1. **Aucune fréquence attendue** : pas d'unicité sur la date, pas de rappel, pas
   de notion de relevé manquant. Se peser trois fois le même jour, ou pas du
   tout pendant un mois, sont deux usages également valides.
2. **Aucune variation calculée à l'écriture.** Les réponses de la ressource ne
   contiennent que quatre champs : identifiant, poids, instant du relevé,
   instant de la saisie. Un test vérifie cette liste exacte.
3. **Aucun objectif touché**, pas même lorsque le poids atteint exactement
   `target_weight_kg`. Le serveur ne sait pas si un objectif est atteint ; le
   deviner inscrirait une conclusion sur la santé de quelqu'un. Un test le
   vérifie.
4. **Le poids n'alimente aucun résumé.** Le §5.19 ne l'a pas mis dans les
   totaux, et un relevé seul ne crée donc pas de journée suivie.
5. **Aucune phrase dans les statistiques.** La différence entre le dernier et le
   premier relevé de la période est rendue — c'est une soustraction entre deux
   valeurs déclarées — mais sans adjectif, sans tendance, sans score.

### 11. Les statistiques lisent les résumés stockés, pas les sources

Les totaux pourraient être calculés directement depuis `meal_items`,
`activity_sessions` et `water_intake`. Ils le sont par la table de synthèse,
pour une raison qui compte : **l'utilisateur doit retrouver dans la statistique
les chiffres qu'il a vus jour par jour**.

La contrepartie est réelle : une période jamais recalculée rend des totaux
incomplets. Elle est rendue visible par `daysTracked`, qui dit sur combien de
journées la réponse porte.

Le poids est la seule exception, et il n'en est pas vraiment une :
`weight_records` n'alimente aucune colonne des résumés, donc il n'y a qu'un seul
chemin possible.

**Les moyennes sont par jour suivi**, pas par jour de période. Le `nullif` du
diviseur évite une division par zéro **et** un faux zéro : sans journée suivie,
la moyenne est `null`, pas 0 — affirmer 0 kcal serait affirmer que l'utilisateur
n'a rien mangé.

### 12. Un format de nombre mesuré faux, et corrigé

`coalesce(sum(calories_consumed), 0)` rend, sur un compte vide, l'**entier** 0,
donc la chaîne `"0"` — alors qu'avec des lignes il rend `"2000.00"`. L'API
livrait deux formats pour la même grandeur, et un client qui compare ou formate
ces chaînes se serait trompé précisément sur le cas vide. Le défaut a été
trouvé par un test, pas par relecture. Les cinq totaux `numeric` portent
désormais un cast explicite à l'échelle de leur colonne.

### 13. Les vérifications de dates sont extraites, après trois copies

À l'étape 11, c'était la **troisième** écriture de la même vérification :
étape 9 pour les séances, étape 10 pour les objectifs, celle-ci. Trois copies
d'un contrôle subtil, c'est trois occasions pour l'une de dériver.

Le contrôle vit désormais dans `src/common/utils/dates.ts`, avec le savoir
mesuré qu'il porte : `new Date` **reporte** silencieusement un jour impossible
(le 30 février devient le 2 mars), un mois impossible donne `Invalid Date`, et
une comparaison avec une date recalculée par `Date.UTC` ne peut rien détecter
puisqu'elle applique le même report. Les étapes 9 et 10 n'ont **pas** été
réécrites pour l'utiliser : ce serait toucher du code validé, et c'est un
nettoyage à faire sur votre accord.

Même traitement pour la fenêtre de jours des deux historiques de suivi, qui
était écrite deux fois : elle est devenue `fenetreDeJours`.

### Ce que l'étape 11 ne livre pas, et pourquoi

| Manque | Raison |
|---|---|
| **Un fuseau horaire par utilisateur** | `user_settings` n'a pas de colonne pour le porter : migration, donc votre accord. C'est la limite la plus visible de l'étape, et elle est confinée à une seule expression SQL. |
| **Un recalcul automatique périodique** | Les résumés suivent les écritures, mais rien ne balaie les journées anciennes. Un ordonnanceur n'est pas au programme avant l'étape 12. |
| **Des mesures corporelles autres que le poids** | Le §5.17 ne liste que `weight_kg`. Tour de taille, masse grasse, tension : aucune colonne, et aucune n'a été inventée. |
| **Une cible d'hydratation** | Fixer une quantité à boire serait un conseil médical. L'étape 10 compare l'utilisateur à sa **propre** habitude, jamais à une norme. |
| **Un suivi de la progression vers la cible de poids** | `target_weight_kg` est stockée depuis l'étape 10 et comparée à rien. La comparer produirait exactement le message de variation que le §5.17 interdit. Si vous la voulez, il faudra décider comment la formuler. |
| **Des statistiques par semaine ou par mois** | Une seule granularité : la période demandée. Des agrégats hebdomadaires se déduisent des résumés quotidiens côté client. |
| **Le rattrapage des estimations de calories vides** | L'étape 9 laisse `calories_burned_estimated` à `null` quand aucun poids n'est connu. Maintenant que la saisie du poids existe, un premier relevé **ne comble pas** les séances antérieures : l'estimation est une photographie, pas une vue. Un `PATCH` sur la séance la comble. |

## D-023 — Notifications : qui les écrit, qui les autorise, et ce qui n'existe pas encore (étape 12)

L'étape 12 n'ajoute aucune table. `notifications` existe depuis l'étape 3. Elle
ajoute cinq routes, dont **aucune ne crée de notification**, et elle revient sur
une intention écrite à l'étape 3 au sujet du consentement.

### 1. La création est interne, et il n'y a pas de `POST /notifications`

Deux raisons qui se cumulent :

- **`users` n'a pas de colonne de rôle.** C'est le constat de l'étape 6, repris
  à l'étape 9 pour le catalogue d'activités. Une route d'écriture serait donc
  ouverte à n'importe quel compte authentifié, et il faudrait l'empêcher
  d'écrire chez autrui par une règle applicative plutôt que par l'absence de
  route.
- **Une notification que son destinataire a rédigée n'est pas une
  notification.** Elle n'informe de rien : son contenu est déjà connu de la
  seule personne qui la lira.

Un rappel programmé — « boire de l'eau à 15 heures » — serait un besoin
légitime, mais il demande un ordonnanceur, qui n'existe pas dans le projet.
Voir §5 et le tableau final.

Un test de bout en bout verrouille cette absence : `POST /notifications` répond
404. Si la route était ajoutée un jour, ce serait en connaissance de cause.

### 2. Un verrou à l'écriture, et non deux — revirement assumé

Le commentaire de l'entité, écrit à l'étape 3, annonçait que deux verrous
conditionneraient l'écriture : la préférence `user_settings.notifications_enabled`
**et** le consentement `push_notifications`, avec la phrase « Les deux sont
nécessaires. »

**L'étape 12 n'en retient qu'un**, et le commentaire de l'entité a été corrigé
pour que le code ne contredise pas sa documentation.

La raison : ce consentement porte, par son nom même, sur l'envoi **push** vers
un appareil — un traitement qui sort de l'application. Une notification interne,
affichée quand l'utilisateur ouvre son écran, est une partie du service rendu,
conséquence directe d'une action qu'il a lui-même déclenchée.

L'exiger aurait une conséquence concrète et mauvaise : un compte neuf ne possède
que les deux consentements de l'inscription, donc il ne recevrait **aucune**
notification — pas même « votre analyse est terminée » — sans que rien le lui
dise.

Le consentement `push_notifications` reste donc le verrou de l'envoi push, le
jour où l'envoi push existera. **C'est une décision de confidentialité, et elle
est signalée au propriétaire du projet plutôt que tranchée en silence.** Un test
de bout en bout la fige : un consentement push explicitement **refusé**
n'empêche pas une notification interne.

### 3. La préférence est respectée en n'écrivant pas

`notifications_enabled = false` n'empêche pas l'affichage : elle empêche la
**création**. Écrire quand même, pour montrer plus tard, contredirait le
réglage — l'utilisateur retrouverait à l'ouverture la pile de ce qu'il avait
refusé de recevoir.

Rien n'est perdu pour autant : **la notification est l'alerte, pas
l'information.** L'analyse, la recommandation, le résumé restent dans leurs
tables, consultables par leurs routes.

Quand la ligne de réglages est introuvable — incohérence de la base, puisque
l'inscription la crée dans la même transaction que le compte — la notification
n'est pas écrite non plus, et l'incident est journalisé en erreur. L'absence de
réglage n'est pas interprétée comme un accord.

### 4. Les textes passent le contrôle de formulation de l'étape 10

Une notification est un texte **poussé** vers l'utilisateur : il ne l'a pas
demandé, et il le lira peut-être sur un écran verrouillé. Le contrôle de
`wording.ts` — ni reproche, ni affirmation médicale, ni assurance sur un
allergène — s'y applique donc avec plus de force encore qu'aux recommandations,
qu'on consulte en ouvrant un écran.

Les textes vivent dans `templates.ts` et nulle part ailleurs, pour une raison
précise : **réunis, ils sont énumérables.** Un seul test passe le contrôle sur
tous les textes que l'application peut produire, variantes de pluriel comprises.
Des textes éparpillés dans les services échapperaient à toute vérification
groupée.

Le contrôle a mordu dès l'écriture : **« échec » est un terme banni**, famille
culpabilisante. Le gabarit de l'analyse qui n'aboutit pas dit donc « n'a pas
abouti », ce qui est d'ailleurs plus juste — un moteur qui ne répond pas n'est
pas un échec de l'utilisateur.

Un texte fautif est **écarté et journalisé en erreur, jamais corrigé
automatiquement** : même discipline qu'à l'étape 10. Corriger reviendrait à
livrer autre chose que ce que le code dit livrer.

Les gabarits ne contiennent par ailleurs **aucun détail technique** : ni message
d'erreur du moteur, ni identifiant, ni URL. L'étape 8 retire déjà les URL
pré-signées des messages conservés en base ; les recopier dans un texte
affichable annulerait cette précaution, et une URL pré-signée donne accès à la
photo.

### 5. Un seul producteur réel, et quatre types sans producteur

| Type de `NotificationType` | Producteur | État |
|---|---|---|
| `analysis_ready` | `AiAnalysesService.start`, aux deux sorties — terminée et interrompue | **livré** |
| `meal_reminder` | un ordonnanceur | absent |
| `hydration_reminder` | un ordonnanceur | absent |
| `activity_reminder` | un ordonnanceur | absent |
| `goal_progress` | l'échéance d'un objectif, donc un ordonnanceur | absent |
| `system` | aucun événement système n'est aujourd'hui notifiable | absent |

Les trois rappels et la progression d'objectif ont le même manque : **il n'y a
ni ordonnanceur ni file dans le projet**, et en ajouter un n'est pas une
décision technique neutre. Il faudrait une dépendance supplémentaire, un verrou
pour éviter que deux instances n'envoient le même rappel deux fois, et surtout
**le fuseau horaire de l'utilisateur** : un rappel de dîner envoyé à 19 heures
UTC tombe à 6 heures du matin à Nouméa. C'est exactement la colonne sur
`user_settings` que l'étape 11 a signalée comme son manque le plus visible.

Ce manque est **nommé, pas comblé par un faux déclencheur**. Un rappel déclenché
« à la première requête du jour » existerait dans le code sans correspondre à
rien : l'utilisateur qui ouvre l'application n'a pas besoin qu'on lui rappelle
de l'ouvrir.

### 6. La notification ne fait jamais échouer l'écriture qu'elle annonce

`notifierSansEchouer` journalise et rend la main. Même raisonnement qu'au
recalcul des résumés de l'étape 11, et même conclusion : l'écriture utile est
celle de l'appelant — une analyse, un repas, une séance. Laisser une panne de
notification annuler une analyse réussie rendrait **l'alerte plus importante que
l'information qu'elle annonce**.

Une notification perdue se constate et se renvoie ; l'analyse perdue obligerait
l'utilisateur à rephotographier son repas — lequel sera mangé.

Un test de bout en bout le vérifie à l'endroit qui compte : avec les
notifications désactivées, l'analyse de photo répond toujours `completed`.

### 7. Consulter et marquer lu sont deux opérations

`GET /notifications/:id` **ne marque rien comme lu**. Un `GET` qui modifierait
l'état serait un `GET` non idempotent : un rafraîchissement d'écran, un prefetch
du client ou un passage de robot videraient le compteur de non-lues sans que
personne ait rien lu.

Deux tests le figent : deux `GET` successifs laissent le compteur à 1, et la
colonne `is_read` est relue **en base** pour ne pas dépendre de ce que l'API
veut bien montrer.

### 8. `read_at` garde la date de PREMIÈRE lecture

`read_at = coalesce(read_at, now())` : rappeler la route sur une notification
déjà lue répond 200 et ne déplace pas la date. La seule information que cette
colonne porte est **quand l'utilisateur a su** ; la remplacer à chaque ouverture
d'écran la remplacerait par « quand il a regardé pour la dernière fois », qui
n'intéresse personne, et qui détruirait la première.

Le marquage global porte le même soin : `WHERE is_read = false` n'est pas une
optimisation. Sans lui, un second appel réécrirait `read_at` sur tout
l'historique, et le nombre renvoyé dirait « 40 notifications marquées » alors
que rien n'aurait changé.

L'appartenance est dans le `WHERE` de l'`UPDATE`, jamais dans une vérification
préalable : une notification d'autrui n'est donc pas modifiée, même un instant,
même si deux requêtes arrivent ensemble. Un test tente le marquage avec le jeton
d'un autre compte, puis **relit la ligne en base** pour vérifier qu'elle est
intacte.

### 9. L'ordre de déclaration des routes est significatif

`GET /notifications/unread-count` est déclarée **avant** `GET /notifications/:id`.
NestJS teste les routes dans l'ordre de déclaration : l'inverse ferait tomber
« unread-count » dans le paramètre `:id`, et le `ParseUUIDPipe` répondrait 400 à
une route parfaitement valide — la plus appelée de l'application, puisqu'elle
est interrogée à chaque ouverture d'écran.

Un test vérifie qu'elle répond 200, sans quoi un réordonnancement anodin
casserait cette route en silence.

### 10. Il n'y a pas de `DELETE`

Même raison qu'à l'étape 10 pour les recommandations : le §12 demande
l'« historique ». Marquer lu fait disparaître la notification du compteur et de
la liste des non-lues, ce qui est le besoin réel ; la supprimer effacerait en
plus la trace de ce que l'application a signalé, et quand.

Il n'existe pas non plus de route pour revenir à « non lue » : l'utilisateur a
lu, et l'application n'a pas à prétendre le contraire.

### 11. Un défaut mesuré : `isRead=false` renvoyait l'inverse

Le `ValidationPipe` global active `enableImplicitConversion`. Pour une propriété
déclarée `boolean`, class-transformer applique alors l'équivalent de
`Boolean(valeur)`, et **toute chaîne non vide devient vraie**. Mesuré par un
test de cette étape, avant correction :

| Requête | Comportement mesuré | Attendu |
|---|---|---|
| `isRead=false` | `true` — renvoyait les notifications **déjà lues** | `false` |
| `isRead=oui` | `true`, accepté en silence | 400 |

Le premier cas est le plus grave : le filtre répondait exactement l'inverse de
ce qui était demandé, sans erreur, et le client n'avait aucun moyen de s'en
apercevoir.

La correction est la fonction `booleenDeRequete`, qui n'accepte que `true` et
`false` et laisse `@IsBoolean` refuser le reste. Elle relit la valeur dans
l'objet **source** et non dans la valeur convertie : la conversion implicite a
déjà pu s'appliquer, et « oui » y serait devenu `true` avant tout contrôle.

C'est le premier filtre booléen de l'API. Les étapes précédentes n'en avaient
aucun, ce qui explique que le piège n'ait pas été rencontré plus tôt — et qu'il
faille y penser à chaque nouveau filtre de ce type.

### 12. Deux fonctions pures importées d'autres modules

`chercherTermeInterdit` vient de `recommendations/wording.ts` et
`fenetreDeJours` de `tracking/jour.ts`. Ce sont des fonctions **pures** : aucun
module n'a besoin d'être importé, et aucune instance n'est partagée.

Les déplacer dans `src/common/` serait plus propre à lire, mais toucherait du
code déjà validé aux étapes 10 et 11. La question est posée au propriétaire du
projet, à côté de celle — identique — de `src/common/utils/dates.ts`, que les
étapes 9 et 10 n'utilisent pas encore.

### Ce que l'étape 12 ne livre pas

| Manque | Pourquoi, et ce qu'il faudrait |
|---|---|
| **Les notifications push** | Aucun jeton d'appareil n'est stocké, et le §5.20 ne prévoit pas de colonne pour cela. Il faudrait une table `device_tokens`, donc une migration, un fournisseur d'envoi réel — et le consentement `push_notifications` comme verrou. Inventer un service d'envoi serait exactement ce que le §9 interdit. |
| **Les rappels de repas, d'hydratation et d'activité** | Un ordonnanceur, un verrou multi-instances, et le fuseau de l'utilisateur. Trois types de `NotificationType` restent sans producteur. |
| **Les notifications de progression d'objectif** | Même manque. L'étape 10 refuse déjà de conclure elle-même qu'un objectif est atteint ou abandonné : une notification automatique devrait choisir, ce qu'elle ne peut pas. |
| **Une route de création** | Volontaire, voir §1. À rouvrir s'il faut un rappel que l'utilisateur programme lui-même — mais ce serait alors une table de rappels, pas une notification. |
| **La suppression d'une notification** | Volontaire, voir §10. |
| **Un regroupement des notifications semblables** | Trois analyses de suite donnent trois notifications. Avec un seul producteur déclenché par une action explicite de l'utilisateur, le regroupement n'a pas d'objet ; il en aura le jour où un ordonnanceur enverra des rappels. |
| **Un marquage « lu » par lot choisi** | `read-all` marque tout, ou rien. Marquer une sélection demanderait un corps de requête et une liste d'identifiants, dont aucun écran n'a besoin aujourd'hui. |
| **La traduction des textes** | `user_settings.language` existe et n'est pas lue : les gabarits sont en français. Traduire demande de décider où vivent les traductions, et de refaire passer chaque texte traduit par le contrôle de formulation — dont les termes bannis sont, eux aussi, en français. |

## D-024 — Production et CI/CD : ce que l'étape 13 durcit, et le paquet qu'elle a dû retirer (étape 13)

L'étape 13 n'ajoute aucune table et aucune migration. Elle ajoute **une route**
(la sonde de vie), **un garde global** (la limitation de débit), **quatre
variables d'environnement**, une image de production, une chaîne d'intégration
continue, et deux documents — l'audit de sécurité et la préparation du
déploiement.

**Aucun déploiement n'a été effectué.**

### 1. `@nestjs/throttler` installé, branché, puis retiré

Le §9 exige une limitation de débit, et c'était la seule des treize exigences
qui n'était pas implémentée. Le paquet officiel de NestJS a donc été installé
en version 6.8.0 — dont les dépendances de pair annoncent `@nestjs/core ^12.0.0`,
donc compatible —, puis branché avec un limiteur dont la limite se calcule par
route.

Il a ensuite fallu le retirer. Il est publié en **CommonJS** et importe
`@nestjs/common`, qui est en **ESM** dans NestJS 12 :

```
Cannot require() ES Module @nestjs/common/index.js in a cycle
(from @nestjs/throttler/dist/throttler.decorator.js)
```

Mesure, dans l'ordre où elle est venue :

| Essai | Conséquence mesurée |
|---|---|
| `@SkipThrottle()` dans `health.controller.ts` | le test **unitaire** de ce contrôleur ne démarre plus |
| import confiné à `app.module.ts` | les **treize** suites de bout en bout tombent d'un coup, puisqu'elles chargent toutes `AppModule` |

En exécution réelle, le paquet se charge sans erreur — vérifié avec Node. C'est
le registre de modules de Jest qui refuse le cycle. Mais une dépendance qui
rend la suite de tests inexécutable ne peut pas rester : le §11 interdit de
déclarer une fonctionnalité validée sans tests exécutés, et il n'y aurait plus
eu de tests du tout.

Le limiteur est donc écrit dans le projet, en deux fichiers :

- `common/rate-limit.counter.ts` — le comptage, **pur** : il ne connaît ni
  HTTP, ni NestJS, ni l'horloge, qui lui est passée en paramètre. C'est ce qui
  permet de tester le passage d'une fenêtre à l'autre en avançant un nombre,
  plutôt qu'en attendant soixante secondes ;
- `common/rate-limit.guard.ts` — le garde, qui traduit une requête en clé et en
  limite.

Les deux sont à **100 % d'instructions, de branches et de fonctions**.

### 2. Deux limites, à compteurs séparés

| Groupe | Variable | Défaut | Protège |
|---|---|---|---|
| Les 4 routes `/auth/*`, marquées `@LimiteStricte()` | `RATE_LIMIT_AUTH_MAX` | 10 / min | les **comptes**, contre la force brute |
| Les 74 autres | `RATE_LIMIT_MAX` | 120 / min | le serveur et la base |
| Les 2 sondes, marquées `@SansLimiteDeDebit()` | — | aucune | l'orchestrateur, qui doit pouvoir insister |

Compteurs séparés, et c'est le point important : un attaquant qui épuise la
limite d'authentification ne doit pas priver l'utilisateur de la consultation
de ses données.

Les décorateurs ne portent **aucun chiffre**. Ils déclarent ce que la route
*est* ; le garde décide ce que cela vaut en requêtes par minute, d'après
l'environnement validé. Une limite se change donc sans toucher au code — et
aucun fichier hors de `src/config` ne lit `process.env`.

### 3. Une fenêtre fixe, et une mémoire bornée

Fenêtre **fixe** et non glissante. Sa faiblesse est connue : un client peut
envoyer la limite entière à la fin d'une fenêtre et de nouveau au début de la
suivante, soit le double en un instant. C'est accepté — une fenêtre glissante
exige de conserver l'horodatage de *chaque* requête, donc une liste par clé qui
grandit avec le trafic, précisément ce qu'un limiteur doit éviter puisqu'il est
sur le chemin des attaques. Contre une force brute sur un mot de passe, le
facteur deux ne change rien.

Le nombre de clés est **plafonné** à 10 000. Une table qui garde une entrée par
adresse IP est une fuite de mémoire offerte à l'attaquant : il suffit de varier
l'adresse source. Au plafond, après une purge infructueuse, une clé **inconnue**
passe sans être retenue — les deux autres conduites sont pires : refuser rendrait
le service indisponible pour tout nouveau client dès qu'un attaquant a saturé la
table, et retenir quand même finirait par tuer le processus. Les clés **déjà
connues** continuent d'être comptées, donc une force brute en cours reste
limitée. Trois tests tiennent ces trois comportements.

### 4. Trois limites de ce limiteur, mesurées et non masquées

1. **Le compteur vit dans la mémoire du processus.** Avec N instances derrière
   un répartiteur, la limite réelle est N fois celle annoncée. Une limite
   partagée demande Redis, donc un service et une dépendance de plus :
   **décision du propriétaire**, pas tranchée ici.
2. **Les URL inconnues ne sont pas limitées.** Mesuré : une route inexistante
   répond 404 sans consommer de budget, même limite dépassée, car les gardes de
   NestJS ne s'exécutent que sur une route reconnue. Un balayage d'URL n'est
   donc pas ralenti par l'application. Un test fige ce constat, avec le mot
   « limite mesurée » dans son nom.
3. **`TRUST_PROXY_HOPS` doit être réglé au déploiement.** À 0 derrière un
   répartiteur, toutes les requêtes portent son adresse et sont comptées
   ensemble : le premier client emballé fait répondre 429 à tous les autres.
   Trop haut, n'importe quel client falsifie `X-Forwarded-For` et contourne la
   limite. Express ne lit cet en-tête que si on le lui dit, et c'est un **nombre
   de sauts** qui lui est déclaré, pas un booléen.

### 5. Une sonde de vie, distincte de la sonde de disponibilité

| Sonde | Vérifie | Un échec doit déclencher |
|---|---|---|
| `GET /health/live` | que le processus répond | un **redémarrage** |
| `GET /health` | PostgreSQL **et** le stockage | le **retrait du trafic** |

La distinction n'est pas cosmétique. Brancher la sonde de vie sur l'état de la
base ferait redémarrer en boucle **toutes** les instances pendant une panne de
PostgreSQL — alors qu'elles sont saines et repartiraient seules. Le redémarrage,
lui, vide les pools et allonge la panne.

Le contrat de la sonde de vie le dit par sa forme : son DTO ne porte **pas** de
champ `dependencies`. Le montrer inviterait à y brancher le redémarrage.

Le `HEALTHCHECK` de l'image interroge donc `/health/live`, et un test vérifie
qu'avec la base *et* le stockage en panne, la vie répond toujours `ok` tandis
que la disponibilité répond `error`.

### 6. Le stockage est enfin sondé

`checkDependencies` ne vérifiait que PostgreSQL. L'étape 7 avait ajouté le
stockage S3 sans l'ajouter à la supervision : l'orchestrateur déclarait donc le
service **prêt** alors que tout envoi de photo échouait — exactement la panne
qu'une sonde est censée empêcher.

`StorageService.verifierAcces()` fait un `HeadBucketCommand` : la requête la
moins coûteuse qui prouve le trajet complet — réseau, identifiants, existence du
seau. Elle **n'écrit rien**, contrairement à `creerLeSeauSiAbsent` : une sonde
ne doit jamais modifier l'état du système qu'elle observe.

### 7. L'image : trois étapes, et ce qui n'y est pas

L'intérêt du multi-étapes n'est pas la taille — 588 Mo. C'est que le compilateur
NestJS, ESLint, Jest et les 1 752 tests **ne sont pas** dans l'image qui tourne.
Vérifié dans le conteneur : `jest`, `eslint` et `@nestjs/cli` sont absents.

Ce qui a été vérifié en **exécutant** l'image, et non en la construisant :

| Vérification | Résultat |
|---|---|
| Sans configuration | s'arrête, code 1, en nommant `DATABASE_HOST`, `JWT_SECRET`, `STORAGE_BUCKET`… |
| Sept configurations dangereuses en production | refusées, chacune avec son motif (voir `docs/securite.md` §3) |
| Démarrage contre la base et le stockage locaux | `HEALTHCHECK` Docker : **healthy** |
| Les deux sondes | 200, dépendances `database: ok` et `storage: ok` |
| Utilisateur du processus | `uid=1000(node)` — non privilégié |
| Une inscription réelle à travers le conteneur | 201, et **aucun `password_hash`** dans la réponse |
| `docker stop` | code de sortie **0** : le SIGTERM atteint Node, qui est PID 1 |
| `.env` dans l'image | aucun |
| Secrets dans les couches | aucun (`docker history --no-trunc`) |

L'inscription réelle est la vérification qui compte le plus : elle éprouve
`@node-rs/argon2`, un module **natif**, dans l'image Linux. Une compilation
réussie sur macOS ne dit rien de cela.

**Point connu, non corrigé** : `typescript` et `ts-node` sont dans l'image
d'exécution. Ce ne sont pas des oublis — `@nestjs/swagger` dépend de l'un,
`typeorm` de l'autre, et `npm ci --omit=dev` les installe donc à bon droit. Un
compilateur est ainsi disponible dans le conteneur ; atténué par la lecture
seule, l'utilisateur non privilégié et `cap_drop: ALL`.

### 8. `compose.prod.yaml` ne déclare ni base, ni stockage

Ce n'est pas un oubli, c'est le sujet du fichier.

Une base de production demande des sauvegardes vérifiées, une restauration
éprouvée, un chiffrement au repos et des montées de version planifiées. Un
conteneur PostgreSQL à côté de l'application ne donne rien de cela et donne
l'illusion du contraire. Quant au stockage, l'image MinIO du développement est
une **archive** sans correctif de sécurité (D-018) : elle ne doit pas tourner en
production.

Le fichier décrit donc l'application, et une commande de migration — avec du
durcissement réel : `read_only: true`, `/tmp` en mémoire non exécutable,
`no-new-privileges`, `cap_drop: ALL`, port lié à 127.0.0.1, journaux et mémoire
bornés.

### 9. Un piège mesuré : `docker compose` lit le `.env` du dossier

Chaque variable critique est écrite `${VARIABLE:?message}`, pour que Compose
refuse de démarrer sur une configuration incomplète. Sauf que Compose résout les
`${…}` en lisant **automatiquement** le fichier `.env` du dossier courant.
Mesuré sur ce fichier même, depuis `backend/` :

```
docker compose -f compose.prod.yaml config
  -> DATABASE_HOST: localhost
  -> SWAGGER_ENABLED: "true"
```

Une « exécution de production » partait donc sur la base locale du développeur
et publiait la documentation de l'API, **sans qu'aucun refus ne se déclenche** :
les `${VAR:?}` étaient satisfaits par le `.env`. Avec `--env-file /dev/null`,
Compose refuse et nomme chaque variable manquante.

Le piège est documenté en tête du fichier et dans la liste de contrôle, parce
qu'aucun réglage interne au fichier ne peut l'empêcher.

### 10. Les migrations ne sont pas jouées au démarrage

Avec deux instances ou plus, chacune tenterait de migrer en même temps : au
mieux l'une attend un verrou, au pire deux migrations concurrentes laissent le
schéma dans un état qu'aucune version du code n'attend. Et un échec de migration
empêcherait l'application de démarrer, donc de servir, alors que l'ancienne
version fonctionnait.

La migration est donc une **commande séparée**, `profiles: ['migrations']`, à
jouer avant la bascule et dont le résultat se lit. Deux scripts ont été ajoutés
pour cela : `migration:run:dist` et `migration:show:dist`, qui n'appellent pas
`npm run build` au préalable — le `dist` est déjà dans l'image, et le CLI NestJS
n'y est pas.

### 11. La CI vérifie ce qui casse en production, et ne publie rien

Trois tâches : contrôles et tests, audit des dépendances, construction de
l'image.

Les tests de bout en bout tournent contre un **vrai** PostgreSQL 18.7 et un
**vrai** stockage compatible S3, aux versions exactes de `compose.yaml`. Les
remplacer par des doubles en CI reviendrait à vérifier autre chose que ce qui
est vérifié en local, et les écarts de SQL — ceux qui cassent en production —
ne seraient jamais vus.

L'audit distingue deux périmètres : **bloquant** dès « high » sur les
dépendances de production, informatif sur celles de développement. Bloquer la CI
sur une alerte sans correctif conduit à désactiver l'audit, donc à ne plus rien
voir. Relevé du jour : **0 vulnérabilité en production**, 19 en développement,
toutes venant de `@nestjs/cli` → `minimatch`, dont le correctif proposé est une
**rétrogradation cassante** — que le §9 interdit d'appliquer à l'aveugle.

La tâche d'image **construit sans publier** (`push: false`, explicite) : publier
une image est un acte de déploiement. Elle vérifie ensuite le contraire de ce
qu'on attend d'habitude — que le conteneur **refuse** de démarrer sans
configuration — en traitant un démarrage réussi comme un échec.

### 12. `SWAGGER_ENABLED=true` en production n'est qu'un avertissement

Sept configurations dangereuses empêchent le démarrage. Celle-ci ne le fait pas,
et c'est un choix : Swagger expose la carte complète de l'API, mais rien n'y est
accessible sans jeton, et certaines équipes exposent légitimement la
documentation derrière un réseau privé. Refuser de démarrer les en empêcherait.

Un avertissement est donc inscrit à **chaque** démarrage, et le réglage figure
dans la liste de contrôle. En faire un refus est une ligne de code, si vous le
souhaitez.

### Ce que l'étape 13 ne livre pas

| Manque | Pourquoi, et ce qu'il faudrait |
|---|---|
| **Le déploiement** | Interdit sans votre autorisation. Aucun hébergeur contacté, aucune image publiée, aucun secret de production créé. |
| **Un registre d'images** | Publier est un acte de déploiement. La CI construit, charge, teste. |
| **Une limitation de débit partagée** | Redis, ou une limitation en amont au répartiteur. |
| **La protection des URL inconnues** | Impossible dans un garde applicatif ; demande une limitation en amont. |
| **Des métriques et des traces** | Pas de `/metrics`, pas d'OpenTelemetry. Les journaux et les deux sondes sont tout ce qu'il y a. Ajouter un exporteur est une dépendance de plus. |
| **Un test d'intrusion, une revue de sécurité par un tiers** | Une application qui traite des données de santé le mérite avant une ouverture au public. C'est une décision du propriétaire. |
| **Un chiffrement au repos** | Dépend de l'hébergeur : volume de la base et seau S3. À inscrire au contrat. |
| **Une procédure de déploiement sans interruption détaillée** | La séquence suppose un répartiteur capable de retirer une instance ; les détails dépendent de l'hébergeur retenu. |
| **Le statut `degraded`** | `aggregateStatus` sait le produire depuis l'étape 1, mais aucune sonde ne le renvoie : les deux vérifications répondent `ok` ou `error`. La branche est donc morte, et la couverture le montre. À utiliser le jour où une dépendance aura un état intermédiaire — un stockage lent, par exemple. |

## D-025 — Allergènes : la composition des aliments, et les trois états d'une fiche (correction, 2026-12-10)

Première correction de la phase de finalisation, et la plus urgente : c'était
le défaut le plus grave du projet.

Autorisée explicitement par le propriétaire du projet le 2026-12-10, migration
et source de données comprises.

### 1. La cause était un défaut de conception, pas un bug

L'alerte d'allergie se faisait sur le **nom** de l'aliment, par similarité
trigramme. Mesure en SQL sur le catalogue réel :

```
word_similarity('lait', 'riz au lait')           = 1,000
word_similarity('lait', 'creme fraiche epaisse')  = 0,000
```

Une crème fraîche contient du lait, et aucune alerte ne se déclenchait. Trois
causes qui se cumulaient :

1. **`food_items` ne portait aucune information de composition.** L'information
   n'existait pas en base : aucune requête ne pouvait la trouver.
2. **`user_allergies.allergy_name` était un champ libre** sans lien vers une
   référence. « lait », « lactose » et « produits laitiers » étaient trois
   chaînes que rien ne reliait.
3. **Le nom d'un plat ne nomme pas ses ingrédients.**

Un quatrième point, aggravant : l'alerte n'existait **que** sur le chemin
photo. Ajouter un aliment du catalogue à la main ne vérifiait rien — alors que
c'est le chemin où l'aliment est connu avec certitude.

### 2. Deux tables, et le projet passe de 21 à 23

```
allergens              reference fermee, 14 lignes semees par la migration
  code (unique), label_fr, is_regulated, synonyms text[]

food_item_allergens    la composition
  food_item_id -> CASCADE, allergen_id -> RESTRICT, presence, source
  UNIQUE (food_item_id, allergen_id)
```

Les deux politiques de suppression sont **délibérément différentes** : une
composition n'a aucun sens sans sa fiche (CASCADE), mais supprimer « lait » de
la référence alors que 400 fiches le déclarent ferait disparaître 400 alertes
en silence (RESTRICT).

Les 14 allergènes ne sont pas un choix de conception : ce sont ceux du
**règlement (UE) n° 1169/2011, annexe II**. Leurs codes sont ceux d'Open Food
Facts (`milk`, `gluten`, `nuts`…), ce qui permet d'importer une composition
sans table de correspondance.

### 3. La colonne qui empêche une fausse assurance

`food_items.allergens_reviewed_at`, ajoutée par la même migration. Sans elle,
deux situations opposées seraient indistinguables :

| Lignes de composition | `allergens_reviewed_at` | Ce que l'API répond |
|---|---|---|
| aucune | `NULL` | **composition inconnue** |
| aucune | renseignée | aucun allergène déclaré dans cette fiche |
| une ou plusieurs | renseignée | la liste, avec son niveau de présence |

Confondre les deux premières lignes reviendrait à répondre « aucun allergène »
pour une fiche que personne n'a jamais regardée. C'est précisément ce que le §9
interdit : « Une simple détection visuelle ne suffit jamais à confirmer
l'absence d'allergènes. »

C'est pourquoi `AllergenPresence` n'a **que deux valeurs** — `contains` et
`may_contain` — et surtout pas de valeur « absent » : elle finirait par être
lue comme une garantie d'innocuité.

### 4. `contains` et `may_contain` ne sont pas la même information

Juridiquement, le règlement impose la première mention ; la seconde relève
d'une déclaration volontaire du fabricant sur un risque de contamination
croisée. Médicalement, la distinction change la décision d'un allergique léger,
alors que les deux doivent alerter un anaphylactique.

Les fusionner priverait le premier d'une information utile ; les confondre
priverait le second d'une alerte.

### 5. Le texte libre est conservé, et relié quand c'est possible

`user_allergies.allergen_id`, nullable, ajoutée par la même migration. **Les
deux colonnes coexistent**, et ce n'est pas une redondance :

| `allergen_id` | L'alerte est calculée par | Fiabilité |
|---|---|---|
| renseigné | la **composition** de la fiche | exacte |
| `NULL` | un rapprochement sur le **nom** de l'aliment | indicative, et signalée comme telle |

Le code seul aurait obligé à refuser « fraise » ou « kiwi », qui sont de vraies
allergies hors des 14 réglementaires. Le texte seul ne permettait aucun
rapprochement fiable — c'était le défaut.

**La résolution est exacte, jamais approchante.** Sur le texte replié
(minuscules, sans accent), contre le code et contre les synonymes. Mesuré :

| Déclaré | Résolu en |
|---|---|
| `lait`, `Lait`, `LACTOSE`, `produits laitiers`, `Beurre`, `crème` | `milk` |
| `Blé` | `gluten` |
| `fruits à coque` | `nuts` |
| `sulfites` | `sulphur-dioxide-and-sulphites` |
| **`laitue`** | **rien** |
| `fraise`, `kiwi`, `sarrasin` | rien |

« laitue » est le piège qui justifie l'exactitude : un rapprochement approchant
le résoudrait vers « lait » et déclencherait une alerte au lait sur une salade.
**Une alerte fausse apprend à l'utilisateur à les ignorer**, ce qui est pire
que pas d'alerte.

La migration résout aussi les allergies **déjà déclarées** : réserver la
correction aux nouveaux comptes aurait laissé sans protection ceux qui avaient
déclaré « lait » la veille. Et renommer une allergie **recalcule** le lien —
passer de « lait » à « fraise » doit le retirer, sinon l'alerte par composition
se déclencherait pour toujours.

### 6. Un seul calcul, trois chemins

`AllergenAlertsService.pourAliments(userId, aliments)`. Trois appelants :

| Chemin | Route | Avant |
|---|---|---|
| Ajout d'un aliment à un repas | `POST /meals/:mealId/items` | **aucune vérification** |
| Lecture d'une fiche | `GET /food/items/:id` | aucune |
| Détections d'une analyse | `POST /meals/:mealId/analyses` | rapprochement par nom |

Écrire le calcul trois fois garantirait qu'un jour l'un des trois diverge — et
une divergence sur une alerte d'allergie se paie en consultation aux urgences,
pas en ticket de bug.

**Les deux origines se cumulent et ne se remplacent pas.** La composition ne
dit rien d'une allergie à la fraise ; le nom ne dit rien du lait dans la crème
fraîche. Quand les deux visent la **même déclaration**, la composition
l'emporte : le doublon est écarté, pas additionné — deux lignes pour un même
risque feraient croire à deux risques.

L'ordre des alertes n'est pas cosmétique : composition avant nom, `contains`
avant `may_contain`, puis alphabétique. Un client qui n'affiche qu'une alerte
doit montrer la plus certaine — afficher « peut contenir du gluten » en
masquant « contient du lait » serait un défaut d'affichage aux conséquences
réelles. Trois tests tiennent cet ordre.

### 7. La source des données : Open Food Facts, et ce qu'elle vaut

Validée par le propriétaire du projet. CIQUAL et USDA, prévus pour le
remplacement des valeurs inventées, ne portent **pas** les allergènes de façon
fiable ; Open Food Facts les porte (`allergens_tags`, licence ODbL).

5 fiches réelles importées, dont la crème fraîche — le cas emblématique :

| Fiche | Composition déclarée par Open Food Facts |
|---|---|
| Elle & Vire crème fraîche épaisse légère | `milk:contains` |
| Nutella | `milk:contains`, `nuts:contains`, `soybeans:contains` |
| Thon blanc au naturel Connétable | `fish:contains` |
| Lentilles vertes Golden Sun | `gluten:may_contain` |
| Baguette Rustique Carrefour | 12 allergènes en `contains` |

**Trois choses apprises en récupérant ces données, et elles comptent :**

1. **L'endpoint de recherche est limité** : six requêtes de suite donnent des
   `503`. L'endpoint produit, lui, répond. Des codes-barres écrits de mémoire
   donnaient des `404` — les produits sont donc **cherchés**, jamais devinés.
2. **Open Food Facts manque souvent la fibre.** Deux crèmes fraîches ont été
   écartées pour `fiber_100g` absent. Mettre 0 aurait été inventer une valeur ;
   l'import refuse une fiche incomplète.
3. **La base est collaborative, donc parfois fausse.** La baguette déclare
   douze allergènes en `contains`, dont le poisson — vraisemblablement une
   liste de traces mal étiquetée à la source. La donnée est **conservée telle
   quelle** : c'est elle qui est traçable par son code produit, et c'est
   exactement pourquoi `source` est stockée par ligne de composition, et
   pourquoi l'application **alerte** sans jamais rassurer.

### 8. L'import remplace la composition, il ne la complète pas

Les lignes existantes sont supprimées avant d'écrire les nouvelles. C'est la
seule façon de refléter un **retrait** : si une source corrige une fiche en
retirant « fruits à coque », compléter laisserait l'alerte se déclencher pour
toujours.

Un code d'allergène inconnu **arrête l'import** au lieu d'être ignoré. Un
fichier écrivant `lactose` au lieu de `milk` passerait sinon sans bruit, et la
fiche serait marquée « vérifiée » avec un allergène en moins : le pire des deux
mondes — une affirmation de vérification, sans l'alerte.

Et `allergensReviewed` doit être **explicite** dans le fichier : une liste vide
sans ce drapeau ne touche pas la composition. Affirmer « aucun allergène » est
une affirmation forte, elle n'est écrite que si la source la porte.

### 9. Ce que la correction a imposé de toucher

| Fichier validé | Changement | Pourquoi |
|---|---|---|
| `test/ai.e2e-spec.ts:809` | **le test a changé de sens** | Il documentait la limite ; il vérifie maintenant que le silence est **qualifié** (`compositionStatus: 'unknown'`). La preuve de la correction vit dans `test/allergenes.e2e-spec.ts`. |
| `schema.e2e-spec.ts`, `entities.spec.ts`, 4 suites e2e | comptes 21 → 23 tables, 3 → 4 migrations, 22 → 25 clés étrangères, 17 → 18 types énumérés | Ces tests existent pour qu'un ajout de table soit une décision visible. Ils ont fait leur travail. |
| `food.e2e-spec.ts` | `toEqual` → `toMatchObject` sur la fiche | La fiche porte deux champs de plus que la page de recherche. |
| `MealItemDto`, `DetectedFoodDto`, `FoodItemDto`, `AllergyDto` | champs **ajoutés**, aucun retiré | Un client écrit avant la correction continue de fonctionner. |

### 10. `migration:generate` reste silencieuse, sauf sur un objet connu

Après alignement des entités (index unique déclaré en métadonnées, CHECK
déclaré, défaut de tableau aligné), `migration:generate` ne propose plus que
les objets **inexprimables** en métadonnées TypeORM — la discipline D-013. La
correction en ajoute exactement un à la liste : l'index GIN
`idx_allergens_synonyms`, protégé par son nom dans `schema.e2e-spec.ts`.

### Ce que cette correction ne livre pas

| Manque | Pourquoi, et ce qu'il faudrait |
|---|---|
| **Un catalogue complet** | 5 fiches réelles. Un import massif d'Open Food Facts demande de décider du périmètre (marché français ? produits bruts ?) et du rythme de rafraîchissement. Les 6 fiches d'exemple aux valeurs **inventées** sont toujours là, et doivent être retirées — c'est la priorité 4. |
| **La fibre des fiches sans fibre** | L'import refuse une fiche incomplète plutôt que d'inventer un 0. Accepter ces fiches demanderait de rendre `fiber_per_100g` nullable, donc une migration, et de décider ce qu'affiche le client. |
| **Une alerte à la CONFIRMATION d'un repas** | Les alertes arrivent à l'ajout d'un aliment et à la lecture. Confirmer un repas ne les répète pas : il faudrait décider si une confirmation doit pouvoir être **bloquée**, ce qui est une décision produit. |
| **Le niveau `anaphylactic` ne change rien au traitement** | Il est renvoyé dans chaque alerte, et c'est au client de le traiter. Bloquer côté serveur reviendrait à refuser d'enregistrer un repas que l'utilisateur a réellement mangé. |
| **Les synonymes ne sont pas extensibles par l'API** | Ils vivent dans la migration. Ajouter « mozzarella » demande une migration — volontaire : un synonyme modifiable par une route changerait les alertes de tous les utilisateurs. |
| **Rien ne relie une détection d'IA à un allergène autrement que par la fiche** | Une détection non rapprochée répond « composition inconnue ». C'est honnête, et cela ne s'améliore qu'en améliorant le rapprochement au catalogue. |

## D-026 — Catalogue réel : la fibre facultative, et le retrait des valeurs inventées (correction, 2026-12-11)

Deuxième correction de la phase de finalisation, autorisée explicitement le
2026-12-11 : « supprime les 6 fiches inventées et rends la fibre nullable ».

Elle sert deux priorités à la fois. La 4 — remplacer les valeurs inventées par
des données vérifiables — et la 1, puisqu'une alerte d'allergène ne protège que
les aliments présents en base.

### 1. Le problème mesuré : 60 % des produits rejetés pour une seule valeur

L'import Open Food Facts exigeait les cinq valeurs pour 100 g. Mesure sur la
catégorie « fromages » : **72 produits examinés, 29 retenus**. La cause unique
est `fiber_100g`, qu'Open Food Facts porte rarement alors qu'il porte les
quatre autres.

Les deux conduites possibles étaient mauvaises :

| Conduite | Pourquoi elle est inacceptable |
|---|---|
| **Écrire 0** | Inventer une valeur nutritionnelle dans une application de santé. Un fromage affiché à « 0 g de fibres » est **faux**, pas incomplet. |
| **Rejeter la fiche** | Perdre les calories, les protéines, les glucides, les lipides **et les allergènes** d'un produit pour une seule valeur manquante. Et les allergènes sont ce qui protège l'utilisateur. |

`NULL` dit la vérité : « non renseignée ». Après la migration, le même import
retient **71 produits sur 72** — de ~40 % à **98 %**.

### 2. La migration touche deux colonnes, et non une

| Colonne | Raison |
|---|---|
| `food_items.fiber_per_100g` | la source ne la porte pas |
| `meal_items.fiber` | elle est **calculée** depuis la précédente : `round(quantity_g / 100 * fiber_per_100g, 2)` rend `NULL` quand la source est `NULL`, et l'insertion aurait échoué |

Oublier la seconde aurait rendu impossible l'ajout de tout aliment sans fibre,
avec une erreur 500 incompréhensible pour le client. C'est le genre de
conséquence qui ne se voit pas en lisant la demande, et qui se voit en lisant
le code qui calcule.

Les deux `CHECK` existants sont **conservés tels quels** : en SQL, une
contrainte CHECK est satisfaite quand elle s'évalue à `NULL`. Ils continuent
donc de refuser une valeur négative, et acceptent l'absence de valeur.

`DROP NOT NULL` n'écrit rien : aucune ligne existante n'est touchée.

### 3. Le total d'un repas devient `null`, et ce n'était pas dans la demande

**`sum()` ignore les `NULL`.** Un repas mêlant une fibre connue et une inconnue
aurait affiché la somme des connues **comme si c'était le total** — une
sous-estimation silencieuse, indétectable par le client.

La requête rend donc `NULL` dès qu'**un seul** aliment du repas a une fibre
inconnue :

```sql
CASE
  WHEN count(*) FILTER (WHERE mi.fiber IS NULL) > 0 THEN NULL
  ELSE coalesce(sum(mi.fiber), 0)::numeric(12,2)
END AS fiber
```

C'est la même discipline que l'estimation de calories de l'étape 9, qui vaut
`null` quand aucun poids n'est connu : **on ne complète jamais une valeur
manquante par zéro**.

Un repas **vide** garde `0.00`, et non `null` : « aucun aliment » n'est pas
« fibre inconnue ». Zéro gramme y est vrai. Un test tient cette distinction.

### 4. L'annulation de la migration peut échouer, et c'est voulu

`SET NOT NULL` est refusé par PostgreSQL s'il existe une seule ligne à `NULL`.
L'annulation échouera donc dès qu'une fiche sans fibre aura été importée.

L'alternative — remplir les `NULL` avec 0 pour que l'annulation passe toujours —
est écartée : elle inventerait des valeurs nutritionnelles et ferait passer
« non renseignée » pour « zéro gramme », exactement ce que cette migration
existe pour éviter. Annuler suppose donc de décider d'abord quoi faire des
fiches concernées : les compléter à la source, ou les supprimer. C'est une
décision de données, pas de schéma.

### 5. Les valeurs inventées ont été retirées, et `RESTRICT` a parlé

Les 6 fiches de `catalogue-exemple.json` portaient des valeurs **inventées**,
signalées depuis l'étape 6 par un champ `_avertissement` (D-017). Leur retrait
s'est fait en deux temps, parce que la base a refusé le premier :

| Fiche | Lignes de repas | Sort |
|---|---|---|
| Pêche jaune, Crème fraîche épaisse, Riz au lait | 0 | supprimées immédiatement |
| Riz blanc cuit | 12 | protégée par `fk_meal_items_food_item` |
| Poulet rôti | 5 | idem |
| Bœuf haché 5 % | 1 | idem |

`RESTRICT` a fait exactement son travail : **il protège l'historique
nutritionnel**. Supprimer ces trois fiches exigeait d'effacer d'abord 18 lignes
de repas, ce qui est une seconde suppression — donc une seconde autorisation,
demandée et obtenue.

Deux vérifications ont précédé l'effacement :

1. **à qui appartiennent ces lignes** : sept comptes, tous d'essai
   (`@example.test` / `@exemple.test`, suffixes aléatoires produits par les
   suites de tests) ;
2. **quels résumés quotidiens en dépendent** : **aucun**. La requête a renvoyé
   zéro, donc aucune synthèse n'est devenue périmée. Si elle avait renvoyé
   autre chose, il aurait fallu recalculer les journées concernées avant de
   déclarer l'opération propre.

Le fichier `catalogue-exemple.json` est **conservé** : il documente le format
attendu par l'import, et porte son avertissement. Ce sont ses **lignes en base**
qui étaient le problème, parce qu'elles étaient servies.

### 6. Un défaut latent trouvé au passage

`test/meals.e2e-spec.ts` résolvait ses aliments d'essai **par position
alphabétique** :

```ts
idSecondAliment = String(aliments[0]?.id);
idAliment = String(aliments[1]?.id);
```

Ajouter « Aliment sans fibre » au jeu d'essai a inséré un nom qui se range
**avant** « Aliment second » : les deux identifiants s'échangeaient en silence,
et les tests continuaient de passer sur les mauvais aliments. La résolution se
fait désormais par nom. Le défaut ne venait pas de la correction, elle l'a
seulement révélé.

### 7. L'import à grande échelle : l'export de données, et non l'API

Première tentative, l'**API de recherche** : elle limite le débit. Mesure, sur
vingt catégories demandées avec `page_size=24` et des attentes croissantes :

| Méthode | Résultat mesuré |
|---|---|
| API, `page_size=100` | 503 persistant, **zéro fiche** |
| API, `page_size=24`, 3 pages par catégorie | crash sur `socket.timeout` après 6 catégories |
| API, `page_size=24`, 1 page par catégorie | **139 fiches en 20 minutes**, 2 catégories rendant zéro produit (étiquettes devinées, inexistantes) |
| **Export de données, lu en flux HTTP** | coupure réseau après **230 fiches** |
| **Export téléchargé puis lu en local** | **5 000 fiches en 4 secondes**, 120 238 lignes lues |

Open Food Facts demande explicitement de passer par l'export pour le volume, et
les chiffres le confirment : 1 800 fois plus rapide, et sans solliciter leur
service au-delà d'un téléchargement.

**Le flux HTTP direct a été écarté** après mesure : sur 1,46 Go, une coupure
réseau est quasi certaine, et elle coûte tout le travail déjà fait. Le
téléchargement par `curl -C -` est **reprenable** ; la lecture locale ne peut
plus échouer pour une raison de réseau.

**Le fichier n'est jamais lu en entier** : 120 238 lignes sur ~4 millions, soit
3 %. Deux garde-fous — la cible de fiches, et un plafond de lignes lues.

### 8. Ce que le filtrage retient, et ce qu'il refuse

Sur 120 238 lignes lues :

| Sort | Nombre | Raison |
|---|---|---|
| **Retenues** | **5 000** | cible atteinte |
| Rejetées | 111 255 | `countries_en` ne contient pas France |
| Rejetées | 2 824 | aucun groupe PNNS exploitable — sans catégorie, la clé étrangère est impossible |
| Rejetées | 714 | une des quatre valeurs obligatoires manquante ou hors bornes |
| Rejetées | 222 | nom déjà pris — l'unicité en base porte sur `(lower(name), lower(source))` |
| Rejetées | 214 | nom vide |
| Rejetées | 8 | nom de plus de 110 caractères |

**Aucune valeur n'est complétée.** Une fiche sans calories est rejetée ; une
fiche sans fibre est retenue avec `NULL`.

### 9. Les catégories viennent d'un vocabulaire fermé

`pnns_groups_2`, la classification alimentaire d'Open Food Facts : une
quarantaine de groupes stables (`Cheese`, `Bread`, `Sweetened beverages`),
traduits par une table fixe de ce fichier. Un groupe inconnu **garde son
libellé anglais** plutôt que d'être deviné.

L'alternative — `categories_en`, le champ libre — aurait produit des centaines
de catégories redondantes, et un `food_categories` inutilisable comme filtre.

### 10. Le résultat en base, et les trois états visibles sur données réelles

| Mesure | Valeur |
|---|---|
| Fiches | **5 232** |
| Catégories | 46 |
| Liens d'allergène | **6 747** sur 2 818 fiches |
| Composition vérifiée | 4 169 |
| **Composition inconnue** | **1 063** |
| Fibre non renseignée | 1 399 (27 %) |
| Durée de l'import | 12,7 s |

**Mise à jour du 2026-12-11, après un second import à plus grande échelle** —
même export, même service, plafond relevé. Mesuré en base le 2026-12-11 :

| Mesure | Valeur |
|---|---|
| Fiches | **25 222** |
| Catégories | 47 |
| Liens d'allergène | **32 853** sur 11 464 fiches |
| Composition vérifiée | **16 656** |
| **Composition inconnue** | **8 566** (34 %) |
| Fibre non renseignée | 12 201 (48 %) |

Les proportions se dégradent avec le volume, et c'est à retenir : plus l'import
descend dans l'export, plus il rencontre de fiches incomplètes. Un tiers du
catalogue ne peut déclencher **aucune** alerte d'allergène — l'API le dit fiche
par fiche (`allergenCompositionStatus: "unknown"`), mais la protection n'y joue
pas.

Les trois états, lus par l'API sur trois produits réels :

```
Tripes cuisinees a la tomate   | composition unknown  | declare rien  | aucune alerte
Country Crisp - Chocolat noir  | composition reviewed | declare milk  | ALERTE (composition)
Riz Basmati Ben's Original     | composition reviewed | declare rien  | aucune alerte
```

La deuxième ligne est la preuve que le défaut d'origine est corrigé : le nom ne
contient pas « lait », `word_similarity('lait', ...)` vaut 0,000, et l'alerte se
déclenche pour une allergie **anaphylactique**.

La première et la troisième sont la raison d'être de `allergens_reviewed_at` :
sans elle, ces deux produits auraient répondu la même chose — un tableau vide —
alors que l'un n'a jamais été vérifié et que l'autre l'a été.

La répartition est crédible : lait 1 381 « contient » / 159 « traces », gluten
1 366 / 85, soja 1 066 / 147, fruits à coque 379 / 321, arachides 291 / 168. Les
quatorze allergènes sont représentés.

### 11. La recherche tient l'échelle

`EXPLAIN ANALYZE` sur 5 232 fiches : la recherche approchante utilise bien
`Bitmap Index Scan on food_items_name_trgm`, et non un parcours complet. L'index
trigramme de l'étape 6 fait son travail à cette taille.

### Ce que l'import à grande échelle ne livre pas

| Manque | Pourquoi, et ce qu'il faudrait |
|---|---|
| **Le reste du catalogue** | 5 000 fiches sur ~1 million de produits français. Le plafond est un choix : lever la cible et le plafond de lignes donnerait plus, au prix d'une base plus lourde et d'un import plus long. Décision du propriétaire. |
| **Un rafraîchissement** | L'export est daté. Open Food Facts publie des deltas quotidiens ; les exploiter demande de retenir la date du dernier import, donc une colonne ou une table. |
| **Le fichier de catalogue dans le dépôt** | `catalogue-openfoodfacts.json` pèse 2,7 Mo. Il est reproductible par le script, et n'a pas vocation à être versionné : à décider. |
| **Les produits sans groupe PNNS** | 2 824 lignes rejetées faute de catégorie exploitable. Les accepter demanderait une catégorie « non classés », qui serait un fourre-tout. |
| **Les noms en anglais** | Le nom vient d'Open Food Facts tel quel : certains produits importés en France portent un nom anglais (« Cheese & Multiseed Crackers »). Les traduire serait inventer. |

## D-027 — Effacement d'un compte : suppression réelle, stockage d'abord (correction, 2026-12-11)

Troisième correction de la phase de finalisation. Option **A** retenue le
2026-12-11 parmi les trois présentées : suppression réelle, sans migration.

### 1. Deux affirmations fausses, corrigées par la mesure

J'ai écrit cinq fois, de l'étape 9 à l'étape 13, qu'**aucun compte ne pouvait
être supprimé**. C'était faux, et la cause de l'erreur est instructive : le
constat de l'étape 9 avait testé un `DELETE` nu, sans lire le déclencheur.

Le déclencheur « ajout seul » de `user_consents`, posé à l'étape 5, porte une
échappatoire — et son propre `HINT` la documente :

```sql
IF TG_OP = 'DELETE'
   AND current_setting('smartnutri.effacement_compte', true) = 'on' THEN
  RETURN OLD;
END IF;
```

Mesuré dans une transaction annulée : sans le drapeau, `DELETE` est refusé ;
avec le drapeau, il passe et les consentements partent.

Seconde mesure : **les treize clés étrangères vers `users` sont toutes en
`CASCADE`**, et le sous-arbre d'un repas aussi (`meal_items`, `meal_images`,
`ai_analyses`, `detected_foods`). Un seul `DELETE FROM users` vide PostgreSQL.

Le schéma anticipait même l'opération : `user_status` porte `deleted`, et
`refresh_token_revocation_reason` porte `account_erasure`.

**Ce qui manquait n'était donc ni une migration ni une échappatoire : c'était
une route, et le traitement des photos.**

### 2. Le stockage est vidé AVANT la base — exception à la règle de l'étape 7

L'étape 7 a posé l'ordre inverse pour une suppression ordinaire : « ligne
d'abord, objet ensuite », parce qu'un objet orphelin est invisible et
inoffensif alors qu'une ligne sans objet casse l'affichage.

**Pour un effacement, ce raisonnement s'inverse.** Un orphelin est ici une
photo de repas — une donnée personnelle — qui resterait dans le seau sans
qu'aucune ligne ne porte plus sa clé : personne ne pourrait plus la retrouver
pour la supprimer. Une ligne sans objet, à l'inverse, ne gêne qu'un compte en
train de disparaître.

L'ordre est donc : **clés lues, objets supprimés, puis base**. Un échec de
suppression d'objet est journalisé **avec sa clé** et rendu dans la réponse
(`photosOrphaned`), pour qu'une reprise reste possible. C'est la reprise par
journalisation retenue avec le propriétaire du projet, plutôt qu'une table de
reprise — un choix qui évite une 24ᵉ table pour un cas qui ne doit pas se
produire.

### 3. Le mot de passe est exigé, et ce n'est pas du confort

Un jeton d'accès vit quinze minutes et **n'est pas révocable**. S'il suffisait
à détruire un compte, un jeton volé suffirait à détruire le compte, sans que
son propriétaire puisse rien empêcher.

La ré-authentification demande quelque chose que le voleur d'un jeton n'a pas.
Elle coûte un champ, et un test vérifie qu'un mauvais mot de passe **ne détruit
rien**.

Trois refus sont testés : mot de passe faux (403), corps vide (400), champ
inattendu (400) — ce dernier parce que sur une route irréversible, un champ que
le serveur ignorerait en silence est précisément ce qu'il ne faut pas.

### 4. `SET LOCAL`, et non `SET`

Le drapeau meurt avec la transaction. Posé globalement, il désarmerait la
protection pour **toute la connexion**, donc pour les requêtes suivantes du
pool — n'importe quelle requête pourrait alors réécrire un consentement.

Un test le vérifie après un effacement réussi : un `DELETE` sur
`user_consents` depuis une autre connexion est toujours refusé.

### 5. Ce que la suite de tests prouve, et comment

Effacer un compte vide ne prouverait rien. Chaque compte de la suite est donc
**rempli par les vraies routes** : profil, réglages, allergie, consentement
supplémentaire, objectif, relevé de poids, prise d'eau, séance d'activité,
repas confirmé avec un aliment du catalogue, photo réellement déposée dans le
seau, analyse d'IA avec ses détections, recommandation générée.

Un test vérifie **d'abord que le compte était rempli** — sans lui, tous les
suivants pourraient passer sur un compte vide.

Puis, après l'effacement :

| Vérification | Résultat |
|---|---|
| Les 17 tables comptées en une requête | **toutes à zéro** |
| La photo dans le seau S3 | **partie** (`stockage.decrire` rend `null`) |
| Le jeton, cryptographiquement valide | **401** |
| L'adresse e-mail | **réutilisable**, et le nouveau compte est neuf |
| Le compte voisin | **intact**, au compte de lignes près |
| Le catalogue partagé | **intact** — une fiche d'aliment n'appartient à personne |

15 tests, tous verts.

### 6. Ce que l'effacement détruit, et qu'il faut savoir

**Le journal des consentements part avec le compte.** Vous perdez donc la
preuve qu'un consentement avait été donné (article 7.1 du RGPD) en échange d'un
droit à l'effacement sans réserve (article 17). C'est le choix de l'option A,
assumé : il ne reste aucune donnée à justifier.

Si cette preuve devient nécessaire, l'option C — une table d'archives
contenant une empreinte d'identifiant et les dates — reste ouverte, et
n'exigerait qu'une migration par-dessus ce qui existe maintenant.

### Ce que cette correction ne livre pas

| Manque | Pourquoi, et ce qu'il faudrait |
|---|---|
| **Une confirmation différée** | L'effacement est immédiat. Un délai de grâce de 30 jours demanderait de conserver le compte dans un état intermédiaire, donc une colonne `deleted_at` et un balayage périodique — donc un ordonnanceur, absent du projet. |
| **Un export des données avant effacement** | L'article 20 (portabilité) est un autre droit, et une autre fonctionnalité : il faudrait produire un fichier, décider de son format et de son acheminement. |
| **La reprise automatique des orphelines** | Les clés sont journalisées ; personne ne les relit. Une table de reprise et un balayage les traiteraient, et c'est l'option écartée volontairement. |
| **`refresh_token_revocation_reason = 'account_erasure'`** | La valeur existe depuis l'étape 4 et reste **inutilisée** : la cascade supprime les jetons au lieu de les révoquer. Elle servira si un jour les jetons doivent survivre à l'effacement pour une trace d'audit. |
| **Un effacement administratif** | Seul le titulaire peut effacer son compte. Un effacement par un administrateur demanderait une notion de rôle, que `users` n'a pas. |

## D-028 — Vérification des adresses e-mail : le mécanisme entier, l'envoi simulé (correction, 2026-12-11)

Quatrième correction de la phase de finalisation. **Aucune migration, aucune
table, aucune colonne.**

### 1. Ce qui manquait n'était pas le statut

L'inscription posait `status = pending_verification` depuis l'étape 4. Mesuré
avant d'écrire une ligne : **rien ne faisait jamais passer à `active`**, et les
38 comptes de la base de développement y étaient depuis. La connexion ne refuse
que `suspended` et `deleted` : un compte non vérifié avait donc **tous les
droits**, et n'importe qui pouvait s'inscrire avec l'adresse d'un autre.

Il manquait un moyen de vérifier, et un e-mail pour porter le lien.

### 2. L'envoi est SIMULE, et c'est dit trois fois

Le projet n'a aucun fournisseur d'e-mail, et le §9 interdit d'inventer une API
inexistante. Le mécanisme est donc écrit en entier derrière une interface —
même motif qu'à l'étape 8 pour le moteur d'analyse d'images (D-019) — et
l'implémentation livrée, `journal-interne`, **journalise le lien au lieu de
l'envoyer**.

Le §13 exige qu'une simulation soit signalée. Elle l'est trois fois :

1. chaque message journalisé commence par « **AUCUN E-MAIL N'A ETE ENVOYE** » ;
2. `sent` vaut **faux** dans la réponse d'API, toujours ;
3. le nom du fournisseur, `journal-interne`, figure dans cette même réponse.

Un fournisseur qui renverrait `sent: true` serait un mensonge que le client
propagerait — « votre e-mail est parti » affiché à quelqu'un qui ne recevra
jamais rien.

Le jour où un fournisseur réel est choisi, **une classe est écrite et une seule
ligne change** : la liaison de `MAIL_PROVIDER` dans `auth.module.ts`.

**Conséquence à connaître** : un lien journalisé est un lien **exploitable par
quiconque lit les journaux**. Ce fournisseur ne doit jamais tourner en
production.

### 3. Le jeton est un JWT, et il n'y a pas de table

Un jeton de vérification doit expirer et ne servir qu'une fois. Les deux sont
obtenus **sans stockage** :

| Propriété | Comment |
|---|---|
| Expiration | dans le jeton, signée. `EMAIL_VERIFICATION_TTL_SECONDS`, 24 h par défaut |
| Usage unique | la transition ne part que de `pending_verification` : rejouer ne fait rien |

Un lien cliqué deux fois répond donc **200 avec `activated: false`**, et non une
erreur : un double clic sur le lien d'un e-mail arrive constamment, et ce n'est
pas une faute de l'utilisateur.

La transition est conditionnelle **dans la requête** —
`UPDATE ... WHERE id = $1 AND status = 'pending_verification'` — et non après
une lecture : deux clics simultanés ne peuvent pas activer deux fois.

**Ce qu'une table aurait apporté** : la révocation d'un lien, utile si une boîte
aux lettres est compromise. Elle coûte une 24ᵉ table et une migration ; c'est
une décision du propriétaire, signalée et non prise.

### 4. L'audience dédiée est la pièce de sécurité du dispositif

Le secret de signature est le même que celui des jetons d'accès. Sans audience
distincte, **un jeton d'accès vaudrait lien de vérification, et un lien
intercepté dans une boîte aux lettres donnerait accès à l'API**.

L'audience `smartnutri-email-verification` est donc vérifiée à la lecture, et un
test présente un **vrai jeton d'accès** à la route de vérification en exigeant
un refus.

Les refus donnent tous le **même message** — expiré, mal signé, mauvaise
audience : distinguer apprendrait à un attaquant si un jeton forgé a la bonne
forme. Un test compare les messages de deux causes différentes et exige qu'ils
soient identiques.

### 5. Les deux routes sont publiques par nécessité

`POST /auth/verify-email` et `POST /auth/resend-verification` : le lien est
cliqué depuis une boîte aux lettres, sans session. Exiger un jeton d'accès
reviendrait à demander de se connecter pour prouver qu'on peut se connecter.

Les deux portent `@LimiteStricte()` — 10 requêtes par minute, comme les autres
routes d'authentification. Le projet passe à **84 routes, dont 8 publiques**, et
l'invariant Swagger qui les nomme une par une a été mis à jour explicitement.

### 6. La redemande ne révèle pas qui est inscrit

Répondre « cette adresse est inconnue » transformerait la route en **oracle** :
un attaquant y testerait des adresses pour savoir lesquelles ont un compte sur
une application de santé.

Le message est donc identique dans les trois cas — adresse inconnue, compte déjà
vérifié, lien réellement produit —, et un test compare les deux réponses.

Un compte **déjà vérifié** ne reçoit rien : il n'a rien à vérifier, et un jeton
valide traînant dans une boîte aux lettres est un jeton de trop.

### 7. Un compte non vérifié n'est PAS bloqué — et c'est la décision qui reste

Deux raisons :

1. avec l'envoi simulé, **personne ne reçoit de lien** : bloquer rendrait
   l'application inutilisable ;
2. **ce qu'il faut bloquer** est une décision produit — tout ? le dépôt de
   photos seulement ? après un délai de grâce ?

La transition est donc réelle et éprouvée, ce qui est le préalable à tout
blocage, et `emailVerified` est rendu **à l'inscription, à la connexion et au
rafraîchissement** pour que le client relance son utilisateur.

Au rafraîchissement, l'état est **relu en base** et non déduit du jeton : un
compte vérifié entre deux rafraîchissements doit être vu comme vérifié, et le
jeton d'accès ne porte pas cette information.

Un test documente l'état réel — un compte non vérifié accède à ses réglages et
à ses notifications — pour qu'il ne soit **pas pris pour une protection**.

### 8. L'inscription ne peut pas échouer à cause d'un e-mail

Le lien part **après** la transaction, et son échec est journalisé sans faire
échouer l'inscription : le compte existe, et l'utilisateur pourra redemander un
lien. L'inverse perdrait un compte créé pour une panne d'e-mail.

### 9. Vérifié en direct, sur un serveur réel

```
inscription                  -> emailVerified = false
journal du serveur           -> AUCUN E-MAIL N'A ETE ENVOYE — fournisseur « journal-interne »
                             -> http://localhost:8080/verifier-email?token=eyJhbGciOiJIUzI1NiIs...
POST /auth/verify-email      -> {"activated":true}
le meme lien, une 2e fois    -> {"activated":false}
en base                      -> active = 1, pending_verification = 38
```

18 tests de bout en bout, dont les quatre refus et les trois invariants de
confidentialité.

### Ce que cette correction ne livre pas

| Manque | Pourquoi, et ce qu'il faudrait |
|---|---|
| **Un envoi réel** | Aucun fournisseur n'est choisi. C'est une classe, une ligne de liaison, et des identifiants — donc une décision et un contrat. |
| **Le blocage des comptes non vérifiés** | Décision produit, voir §7. Le mécanisme est prêt : il suffira de lire `status` dans le garde, ou dans les routes choisies. |
| **La révocation d'un lien** | Demande une table de jetons, donc une migration. Aujourd'hui un lien reste valide jusqu'à son expiration. |
| **Les 38 comptes déjà créés** | Ils restent `pending_verification`. Deux conduites possibles : leur adresser un lien, ou les marquer `active` par une migration — on ne peut pas prétendre que leur adresse a été vérifiée alors qu'elle ne l'a jamais été. **À décider.** |
| **La date de vérification** | `status = active` porte le fait, pas l'instant. Un `email_verified_at` demanderait une colonne, donc une migration. |
| **Le changement d'adresse** | Modifier son e-mail devrait reconduire une vérification. Il n'existe aucune route pour changer d'adresse — ni avant, ni maintenant. |

## D-029 — Les métacaractères de `LIKE` deviennent littéraux (correction, 2026-12-11)

Cinquième correction de la phase de finalisation. Défaut hérité de l'étape 6,
signalé dès l'étape 9 et resté ouvert. **Aucune migration.**

### 1. Le défaut, et ce qu'il n'était pas

La recherche du catalogue interpolait le terme dans un motif
`ILIKE '%' || sans_accent(:q) || '%'`. Le terme était un **paramètre lié** :
aucune injection SQL n'était possible, et elle ne l'a jamais été. Mais `%` et
`_` sont les **métacaractères de `LIKE`**, et un paramètre lié ne les
neutralise pas.

Mesuré sur le catalogue réel, avant correction :

| Requête | Résultat |
|---|---|
| `q=%%` | **5 232 fiches** — tout le catalogue |
| `q=_a` | toute fiche dont la deuxième lettre est « a » |

Après correction, sur le même catalogue : `q=%%` rend **0**.

### 2. Le second défaut, invisible dans l'énoncé

Le tri en quatre rangs de l'étape 6 repose **aussi** sur `LIKE` : « commence
par » et « contient ». Avec un `%` dans le terme, **toutes les fiches tombaient
au rang 1**, et l'ordre des résultats ne voulait plus rien dire.

Corriger le filtre sans corriger le tri aurait laissé la moitié du défaut en
place — et c'est la moitié qu'aucun test de filtrage n'aurait révélée.

### 3. Deux paramètres pour un seul terme

Ce n'est pas une maladresse, c'est la condition de la correction :

| Paramètre | Forme | Utilisé par | Pourquoi |
|---|---|---|---|
| `:q`, `:qTri` | terme **brut** | `%>`, `word_similarity` | ces opérateurs comparent des **trigrammes** : les barres obliques ajoutées compteraient comme des caractères du mot et changeraient la comparaison |
| `:qMotif`, `:qTriMotif` | terme **échappé** | `ILIKE`, `LIKE` | motif littéral |

### 4. L'ordre d'échappement est la seule chose qui pouvait se tromper

La barre oblique inverse **d'abord** : en échappant `%` avant elle, la barre
ajoutée devant `%` serait elle-même échappée au passage, et le motif porterait
deux barres au lieu d'une. `echapperMotifLike` est une fonction **pure**, dans
`src/common/like.ts`, et six tests unitaires la tiennent au caractère près —
dont celui qui vérifie que `\%` devient `\\\%` et non `\\%`.

La clause `ESCAPE '\'` est écrite explicitement, bien que la barre oblique
soit la valeur par défaut de PostgreSQL : un réglage de serveur ne doit pas
pouvoir changer le sens d'une requête.

### 5. Une deuxième ligne de défense existait déjà, et elle a faussé mes tests

Mes trois premiers tests — `q=%`, `q=_`, `q=\` — **échouaient**, et pas pour la
raison que je croyais : le DTO exige **deux caractères minimum** depuis
l'étape 6, parce qu'un trigramme en fait trois et qu'un terme plus court
dégénérerait en parcours complet de la table. Ces termes répondent donc 400
avant d'atteindre SQL.

Cette validation ne rendait pas l'échappement inutile — `%%` et `_a` font bien
deux caractères, et c'est avec eux que le défaut se manifestait. Les tests ont
été refaits **sur ce que la mesure montre**, et l'un d'eux vérifie désormais
explicitement le refus à un caractère.

### 6. Ce que les tests prouvent

Sept tests de bout en bout, sur un jeu d'essai enrichi de deux fiches dont le
**nom** porte les métacaractères — `Lait entier 3% MG` et
`Barre proteinee_30`. Sans elles, on pourrait vérifier qu'une recherche de
`%%` ne renvoie plus tout, mais pas qu'une recherche de `3%` renvoie **encore
ce qu'elle doit renvoyer**.

### Ce que cette correction ne livre pas

| Manque | Pourquoi |
|---|---|
| **Le même contrôle ailleurs** | Relevé : c'est la **seule** construction `LIKE` du projet qui reçoit du texte d'utilisateur. Les autres `LIKE` portent sur des noms de table dans les tests, ou sur des sources fixes. |
| **Une recherche par préfixe explicite** | Un utilisateur qui voudrait « tout ce qui commence par lait » n'a pas de syntaxe pour le dire. Lui en donner une demanderait un langage de requête, et c'est précisément ce que l'échappement ferme — volontairement. |

---

## D-030 — Suivi et activités : le fuseau de l'utilisateur, le MET de l'activité, le poids figé (correction, 2026-12-11)

Sixième correction de la phase de finalisation. Elle ferme les **trois** limites
que les étapes 9 et 11 avaient nommées sans pouvoir les corriger, parce que
chacune demandait une colonne. **Une migration** — `SuiviEtActivites`,
autorisée le 2026-12-11 : trois colonnes ajoutées, aucune supprimée, aucune
table créée.

| Colonne | Limite fermée | Relevée par |
|---|---|---|
| `user_settings.timezone` | le découpage des journées était en UTC pour tout le monde | D-022, « la limite la plus visible de l'étape 11 » |
| `activities.met` | l'estimation des calories utilisait le MET d'une BANDE, pas celui de l'activité | D-020, « la première source d'imprécision » |
| `activity_sessions.weight_kg_used` | le chiffre n'était pas vérifiable : on ne savait pas avec quel poids il avait été calculé | D-020 |

### 1. Le fuseau : un réglage, et un défaut qu'il a révélé

`user_settings.timezone text NOT NULL DEFAULT 'UTC'`. Les comptes existants
gardent **exactement** le comportement qu'ils avaient : aucun résumé déjà
écrit ne change de sens, aucune journée ne se recalcule toute seule.

Le découpage vivait déjà en un seul endroit — `jour.ts` — précisément pour que
cette correction ne touche qu'une expression. Elle en a touché **deux**, et la
seconde était un vrai défaut :

```
seance a 2026-12-09T23:30:00Z, compte a Europe/Paris
  jour UTC   : 2026-12-09   <- la journee que le code recalculait
  jour local : 2026-12-10   <- la journee ou la seance compte
```

Chaque service déduisait le jour à recalculer en TypeScript, par
`instant.toISOString().slice(0, 10)` — donc en UTC. Tant que l'agrégation
découpait aussi en UTC, les deux étaient d'accord. Avec un fuseau par
utilisateur, on recalculait une journée qui ne contenait pas la saisie, et on
laissait périmée celle qui la contenait. **Aucune lecture ne l'aurait
signalé** : les deux résumés restaient cohérents avec eux-mêmes.

La déduction est donc passée en SQL, par la même expression que l'agrégation
(`joursDesInstants`), et le défaut jumeau sur « aujourd'hui »
(`jourUtcAujourdHui`) a été corrigé de la même façon (`jourCourantDe`) : à
00 h 30 à Paris, le jour UTC est **encore la veille**, et l'utilisateur
recevait le résumé d'hier.

| Où | Avant | Après |
|---|---|---|
| Agrégation des journées | `AT TIME ZONE 'UTC'` | `AT TIME ZONE <fuseau du compte>` |
| Jour à recalculer après une écriture | `toISOString().slice(0,10)` (Node, UTC) | une requête SQL, même expression que l'agrégation |
| Défaut de `from` d'un recalcul | jour UTC courant | jour courant **chez l'utilisateur** |
| Défaut de `to` des statistiques | jour UTC courant | jour courant **chez l'utilisateur** |

**Pourquoi la base ne porte qu'un CHECK de FORME.** Un identifiant IANA valide
est celui que la base de fuseaux connaît — `pg_timezone_names` en compte 487
ici — et cette liste **évolue** avec les décisions politiques des États. Un
CHECK devrait l'interroger, donc ne serait pas immuable, et PostgreSQL le
refuse. Une liste figée rendrait de plus inécrivable un fuseau créé après la
migration. La validation d'existence est donc applicative.

**Et elle n'est pas `Intl.supportedValuesOf`.** Mesure : cette liste ne contient
PAS `UTC`, alias de `Etc/UTC` — or `UTC` est la valeur par défaut de la
colonne, et l'utilisateur n'aurait pas pu renvoyer son propre fuseau. Elle
refuse aussi les alias historiques que PostgreSQL accepte (`Asia/Calcutta`,
`Europe/Kiev`). Le contrôle retenu est le constructeur
`Intl.DateTimeFormat`, qui lève `RangeError` pour un fuseau inconnu — plus la
même expression régulière que le CHECK, parce qu'`Intl` accepte `+01:00` que
la base refuserait.

**Changer de fuseau ne réécrit pas l'historique.** Un résumé est une ligne
stockée ; un `PATCH` de réglages ne va pas recalculer des mois de données. La
route de recalcul le fait, et un test le montre dans les deux sens.

### 2. Le MET : la valeur de l'activité, le représentant de bande à défaut

`activities.met numeric(4,2)` **nullable**, CHECK entre 1 et 25 — les bornes du
Compendium of Physical Activities : le repos complet vaut 1 par définition, les
efforts mesurés les plus intenses plafonnent vers 23.

`coalesce(a.met, CASE a.intensity ... END)` dit la règle en un mot. Une
activité sans MET connu garde **exactement** le comportement de l'étape 9, et
**aucune valeur n'est inventée** pour remplir la colonne. L'import accepte un
champ `met` facultatif, vérifie les bornes en nommant l'activité fautive, et un
fichier qui ne le porte plus remet la colonne à `NULL` — sinon on ne pourrait
corriger un MET faux qu'en en écrivant un autre.

Le catalogue d'activités **livré** (`activites-exemple.json`) reste sans MET :
remplir six valeurs demande une source vérifiable et, pour la marche, de
trancher une contradiction que ce fichier porte déjà (« Marche à allure
normale » est classée `low`, alors que la marche à 4,8 km/h vaut 3,5 MET, donc
`moderate`). C'est une décision de contenu, signalée au propriétaire du projet.

`ActivityDto` renvoie désormais le MET **réellement appliqué** et un champ
`metSource` (`activity` / `intensity-band`) : sans lui, un client présenterait
un représentant de bande comme une valeur propre à l'activité.

### 3. Le poids : le champ retiré à l'étape 9 revient, parce qu'il est stocké

L'étape 9 avait renvoyé un `estimationWeightKg` puis l'avait **retiré** : il
était relu à chaque lecture, et pouvait contredire le chiffre qu'il prétendait
expliquer.

```
seance du 09/12, estimee sur un releve de 70 kg  ->  490,00 kcal
l'utilisateur saisit ensuite un releve de 65 kg, plus proche de la seance
la lecture annoncait : 490,00 kcal « pour 65 kg »   or 7,0 x 65 x 1 h = 455,00
```

`weight_kg_used` est écrit **dans la même instruction** que l'estimation, et
relu tel quel. Il ne peut donc plus la contredire : avec la durée, il rend le
chiffre **reproductible**, et c'est aussi la seule façon de retrouver le MET
appliqué.

**Conséquence sur le marqueur de méthode.** `METHODE_ESTIMATION` passe de
`met-par-bande-acsm/1.0.0` à `met-poids-duree/2.0.0`. La version 1 nommait sa
source de MET parce qu'il n'y en avait qu'une ; une séance ne conserve pas
laquelle des deux a servi, et prétendre la nommer obligerait à relire
`activities.met` à la lecture — une correction du catalogue ferait alors changer
l'explication d'un chiffre ancien sans que le chiffre bouge. Exactement
l'erreur refusée pour le poids.

### 4. Le rattrapage des estimations absentes

L'étape 9 laissait un trou que son propre commentaire décrivait : une séance
enregistrée **avant** le premier relevé de poids gardait `NULL` pour toujours.
C'est le cas le plus courant de tous — on crée son compte, on saisit ses
séances, on se pèse ensuite.

L'écriture d'un relevé déclenche donc un rattrapage, **volontairement étroit** :

- il ne touche **que** les séances dont l'estimation est absente. Une estimation
  déjà calculée n'est jamais réécrite : sinon l'historique de l'utilisateur
  changerait chaque fois qu'il se pèse, et ses résumés d'il y a six mois ne
  seraient plus reproductibles ;
- il applique la même formule, le même choix de poids et le même MET que la
  création d'une séance, **par les mêmes fragments SQL** ;
- il n'a lieu qu'à la **création** d'un relevé. Modifier ou supprimer un relevé
  ne recalcule rien ;
- il recalcule les résumés des journées comblées — les laisser périmés serait
  pire que de ne rien rattraper ;
- son échec est **avalé et journalisé** : quand il s'exécute, le relevé est déjà
  enregistré, et un 500 ferait refaire à l'utilisateur une saisie réussie.

Au-delà de `RECALCUL_JOURS_MAX` journées touchées, les estimations sont écrites
mais les résumés ne sont pas recalculés automatiquement : un avertissement le
dit, et la route de recalcul existe.

### 5. Où le code a dû changer, et pourquoi là

| Fichier | Changement |
|---|---|
| `jour.ts` | `FUSEAU_UTILISATEUR_SQL`, `joursDesInstants`, `jourCourantDe` |
| `calories-estimation.ts` | `expressionMetSql`, marqueur de méthode `2.0.0` |
| `activity-sessions.service.ts` | écrit `weight_kg_used`, lit `a.met`, déduit le jour en SQL |
| `weight-records.service.ts` | le rattrapage ; dépend de `DailySummariesService`, pas l'inverse |
| `activities.service.ts`, `activity.dto.ts` | `met` effectif + `metSource` |
| `settings.dto.ts`, `settings.service.ts` | `timezone` exposé et validé |

Le rattrapage est écrit dans le module Suivi et non dans le module Activités
parce que **Activités dépend déjà de Suivi** (`DailySummariesService`) :
l'inverse fermerait le cercle, et NestJS ne résout pas une dépendance
circulaire sans `forwardRef`. Le module Suivi lit déjà `activity_sessions` en
SQL pour ses résumés ; une écriture de plus sur la même table n'ajoute aucune
dépendance, et la formule reste définie une seule fois.

### 6. Ce que les tests prouvent

| Suite | Tests ajoutés |
|---|---|
| `tracking.e2e-spec.ts` | 7 sur le fuseau, 6 sur le rattrapage, 4 sur `null` |
| `activities.e2e-spec.ts` | 4 sur le MET et le poids figé, 4 sur l'import |
| `users.e2e-spec.ts` | 6 sur le réglage `timezone` |
| unitaires | fuseaux acceptés et refusés, `expressionMetSql` |

Les fuseaux d'essai sont `Pacific/Kiritimati` (UTC+14) et `Pacific/Niue`
(UTC-11), **sans heure d'été** : avec `Europe/Paris`, le même test aurait
changé de résultat entre mars et octobre. Un test donne le même instant à deux
comptes et montre qu'il tombe dans **deux journées différentes** — aucune
donnée ne bouge, c'est le réglage qui décide.

### Ce que cette correction ne livre pas

| Manque | Pourquoi |
|---|---|
| **Des MET pour le catalogue livré** | Décision de contenu : il faut une source vérifiable, et trancher le classement en bandes du fichier d'exemple. Le code est prêt, la colonne est vide. |
| **Un recalcul de l'historique au changement de fuseau** | Réécrire des mois de résumés dans un `PATCH` de réglages. La route de recalcul le fait, explicitement. |
| **Le MET conservé par séance** | Une quatrième colonne. `weight_kg_used` suffit à retrouver le MET appliqué par division. |
| **Le fuseau pour les dates NUES** | `meals.meal_date` est choisi par le client : aucun fuseau n'intervient, et c'est voulu (D-022). |

---

## D-031 — `null` sur un champ de `PATCH` : un 400, jamais un 500 (correction, 2026-12-11)

Septième correction. Défaut **systématique**, présent depuis l'étape 5 et
découvert par un test écrit pour autre chose. **Aucune migration.**

### 1. Ce que `@IsOptional()` veut dire

Pas « facultatif » : **« ignore les validations si la valeur est `undefined` OU
`null` »**. Les deux sont traitées de la même façon. Sur un `PATCH`, elles ne
disent pourtant pas la même chose.

Mesuré, en écrivant un test qui vérifiait qu'un fuseau invalide est refusé :

```
PATCH /api/v1/users/me/settings  { "timezone": null }   ->  500
```

Le DTO laissait passer, et le service écrivait `NULL` dans une colonne
`NOT NULL`. Dix-neuf champs portaient le même défaut, sur huit DTO. Certains ne
touchaient même pas la base : `verifierInstant(null)` échoue dans une fonction
qui attend une chaîne — un 500 encore moins explicable.

### 2. La correction, et son critère

`@SiFourni()` — `src/common/si-fourni.ts` — ne saute la validation que pour
`undefined`. Un `null` est donc soumis aux validateurs du champ, qui le
refusent tous, et le client reçoit un 400 **nommant le champ**.

Le critère de remplacement est vérifiable et a été appliqué champ par champ :

| Garde `@IsOptional()` | Passe à `@SiFourni()` |
|---|---|
| le type déclare `\| null` — `notes?: string \| null` sur une allergie | tous les autres |
| les champs du `PUT` de profil, où `null` signifie « efface ce champ » | |

Partout ailleurs dans les `PATCH` du projet, la convention d'effacement est la
**chaîne vide**, documentée champ par champ — pas `null`.

### 3. Ce que les tests prouvent

Un fichier dédié, `src/common/si-fourni.spec.ts` : 19 champs refusés à `null`,
et — tout aussi important — **7 corps vides toujours acceptés**. Sans ce second
groupe, remplacer `@SiFourni()` par `@IsNotEmpty()` passerait les 19 premiers
tests tout en cassant chaque `PATCH` partiel du projet. Quatre tests de bout en
bout vérifient le 400 au niveau de la route, là où le 500 avait été mesuré.

### Ce que cette correction ne livre pas

| Manque | Pourquoi |
|---|---|
| **Le même contrôle sur les `POST`** | Relevé et vérifié : les créations traitent `null` par `?? null` vers une colonne nullable. Aucun 500 possible, et `null` y signifie « absent », ce qui est raisonnable. |

---

## D-032 — Un consentement retiré a désormais une conséquence (correction, 2026-12-11)

Huitième correction. L'étape 5 enregistrait les consentements et le disait
elle-même : « **aucun n'a encore de conséquence** ». Deux en ont maintenant une.
**Aucune migration.**

### 1. Ce qui est maintenant exigé

| Consentement | Conséquence du retrait |
|---|---|
| `photo_storage` | `POST /meals/:id/images` répond **403** |
| `ai_photo_analysis` | `POST /meals/:id/analyses` répond **403** |
| `push_notifications` | aucun envoi push n'existe ; le réglage `notificationsEnabled` reste la préférence (D-023) |
| `analytics` | ce serveur ne collecte aucune mesure d'usage |
| `health_data_processing` | **rien**, et c'est ouvert |
| `terms_of_service`, `privacy_policy` | **rien**, et c'est ouvert |

Les trois derniers restent sans conséquence pour la même raison : ce qui devrait
se produire — blocage de l'accès, déclenchement de l'effacement, relance de
l'utilisateur — est une décision du propriétaire du projet. La trancher en
silence reviendrait à décider à sa place que son application devient
inutilisable, ou qu'un retrait ne vaut rien.

### 2. « Jamais décidé » n'est pas « accordé »

Un consentement absent du journal rend **faux**. Traiter l'absence comme un
accord reviendrait à consentir à la place de l'utilisateur. L'inscription
n'inscrit que la charte et la politique de confidentialité, parce qu'elle les
exige explicitement ; un compte neuf doit donc accorder `photo_storage` avant
d'envoyer une photo — et c'est le parcours que les suites de tests suivent
désormais, comme un vrai client.

### 3. 403 et non 401

L'utilisateur est authentifié : ce n'est pas son identité qui manque, c'est son
autorisation. Un 401 l'enverrait se reconnecter, ce qui ne changerait rien. Le
message nomme le consentement **et** la route qui permet de l'accorder : un
refus que le client ne sait pas réparer est un cul-de-sac.

### 4. Où le contrôle est posé, et pourquoi pas dans un garde

`JwtAuthGuard` est un garde **global**. Les gardes globaux s'exécutent avant les
gardes de contrôleur, et l'ordre entre deux gardes globaux dépend de l'ordre
d'initialisation des modules : un garde de consentement global risquerait de
lire `request.user` avant que l'authentification ne l'ait posé. Le contrôle est
donc **explicite, en première ligne des deux méthodes de service** — ordre
garanti, et testable.

`ConsentsService` est exporté par `UsersModule`, que les modules Repas et
Intelligence artificielle importent. La table `user_consents` n'est donc
interrogée que par le module qui en est propriétaire, conformément au principe
posé à l'étape 7. Aucun cycle : ni l'un ni l'autre n'est connu de `UsersModule`.

### 5. Un retrait n'efface rien

« Je ne veux plus que vous analysiez mes photos » et « supprimez tout ce que
vous savez de moi » ne sont pas la même demande. La seconde a sa propre route,
explicite et irréversible — `DELETE /api/v1/users/me` (D-027). Deux tests le
montrent : les photos déjà enregistrées restent, les analyses déjà faites
restent lisibles.

### 6. Ce que les tests prouvent

Huit tests de bout en bout : le refus pour un compte qui n'a jamais décidé, le
retrait qui prend effet **sans reconnexion** (donc rien n'est mis en cache), la
réaccordation qui réouvre, l'indépendance des deux consentements, et l'absence
de **toute trace** d'une demande d'analyse refusée — ni ligne dans
`ai_analyses`, ni changement d'état de la photo.

---

## D-033 — Les rappels programmés : l'ordonnanceur que l'étape 12 n'avait pas (correction, 2026-12-11)

Neuvième correction de la phase de finalisation, et **priorité 7**. Trois des
six types de notification n'avaient aucun producteur. **Aucune migration,
aucune table, aucune route, aucune dépendance ajoutée.**

### 1. D-023 avait nommé trois obstacles. Deux ont cédé, le troisième avait disparu

| Obstacle, tel que D-023 l'écrivait | Réponse |
|---|---|
| « il faudrait une dépendance supplémentaire » | aucune : un `setInterval`, comme le limiteur de débit après le retrait de `@nestjs/throttler` |
| « un verrou pour éviter que deux instances n'envoient le même rappel deux fois » | `pg_try_advisory_xact_lock`, plus une idempotence par journée locale |
| « et surtout **le fuseau horaire de l'utilisateur** » | `user_settings.timezone` existe depuis la migration `SuiviEtActivites` (D-030) |

Le troisième était le vrai verrou, et D-023 l'avait dit sans détour : « un
rappel de dîner envoyé à 19 heures UTC tombe à 6 heures du matin à Nouméa. »

**Pourquoi pas `@nestjs/schedule`.** D'abord parce que la leçon de l'étape 13 a
coûté cher : un paquet publié en CommonJS qui importe `@nestjs/common` — ESM
dans NestJS 12 — fait tomber **toutes** les suites de bout en bout d'un coup.
Ensuite parce que ce que ce paquet apporte, une syntaxe cron, ne sert à rien
ici : la passe ne s'exécute pas « à 15 heures », elle balaye régulièrement et
c'est **l'heure locale de chaque compte** qui décide. Un cron unique ne peut
pas servir deux utilisateurs dans deux fuseaux.

### 2. Le déclencheur est une horloge, pas une requête

D-023 avait écarté l'idée d'un rappel déclenché « à la première requête du
jour », et elle avait raison : « l'utilisateur qui ouvre l'application n'a pas
besoin qu'on lui rappelle de l'ouvrir. » La passe est donc déclenchée par le
temps. `passe()` reçoit l'instant plutôt que de lire l'horloge — c'est ce qui la
rend vérifiable.

**Aucune passe au démarrage.** La première a lieu après un intervalle complet :
démarrer par une passe ferait partir une salve de rappels à chaque
redéploiement, et un redéploiement ne concerne pas l'utilisateur.

### 3. La condition de chaque rappel est une observation, jamais une préférence devinée

Le projet n'a pas de table d'horaires par utilisateur, et en inventer une
demanderait une migration — donc votre accord. Chaque rappel repose donc sur
deux choses seulement : **l'heure locale**, et **l'absence de saisie que la base
constate**.

| Rappel | Condition |
|---|---|
| `hydration_reminder` | heure locale ≥ `REMINDER_HYDRATION_HOUR` (15) et AUCUNE prise d'eau dans la journée locale |
| `meal_reminder` | heure locale ≥ `REMINDER_MEAL_HOUR` (20) et AUCUN repas **confirmé** dans la journée locale |
| `activity_reminder` | heure locale ≥ `REMINDER_ACTIVITY_HOUR` (18) et aucune séance depuis `REMINDER_ACTIVITY_INACTIVE_DAYS` (3) jours |

« Confirmé » et non « créé » : un brouillon ne compte dans aucun total
(frontière du §9), donc le rappel doit parler tant qu'il n'y a aucune
confirmation — et son texte dit que les saisies en cours sont conservées, pour
qu'un rappel reçu en pleine saisie ne paraisse pas absurde.

**Un compte qui n'a JAMAIS enregistré de séance n'est jamais rappelé.**
`max(performed_at)` rend `NULL`, la comparaison rend `NULL`, le `WHERE` est
faux. C'est voulu : rappeler tous les trois jours une fonctionnalité que
quelqu'un n'a jamais ouverte serait du harcèlement, et le §5.17 interdit
d'imposer une saisie.

**Les seuils sont dans l'environnement**, pas dans le code. Ce sont les seules
décisions de **produit** du mécanisme, et un réglage imposé par moi ne doit pas
passer pour une règle du domaine.

### 4. Les textes parlent de SAISIE, jamais de santé

Le serveur ne sait pas si l'utilisateur a bu ou mangé : il sait s'il l'a
**noté**. « Pensez à boire » affirmerait un fait que la base ne porte pas, et
donnerait un ordre alimentaire que le §5.3 interdit. Les trois textes disent
donc « rien d'enregistré », ce qui est vérifiable.

Ils passent le contrôle de `wording.ts` — trois familles de termes bannis — par
le même chemin que les recommandations, et un test parcourt
`GABARITS_REPRESENTATIFS` plutôt qu'une liste écrite à côté : un gabarit ajouté
sans être contrôlé est impossible.

Le rappel d'activité annonce l'écart **mesuré** (« il y a 5 jours »), pas le
seuil : annoncer le seuil dirait « 3 jours » à quelqu'un qui n'a rien noté
depuis trois semaines.

### 5. Deux protections contre le doublon, et elles ne se recouvrent pas

| Protection | Contre quoi |
|---|---|
| `pg_try_advisory_xact_lock` | deux passes **simultanées** — deux instances derrière un répartiteur |
| « aucune notification de ce type dans la journée locale » | deux passes **successives** — 96 passes par jour avec l'intervalle par défaut |

Le verrou est **de transaction** et non de session : il est relâché par la fin
de la transaction, même si le processus tombe entre-temps. La version non
transactionnelle survivrait au plantage et bloquerait toutes les passes
suivantes — un interblocage silencieux que seul un redémarrage de la base
lèverait. Et `try` plutôt qu'une attente : une instance qui trouve le verrou
pris n'a rien à faire.

L'idempotence **ne coûte aucune colonne** : `notifications` porte déjà
`notification_type` et `created_at`. Une colonne « dernier rappel » aurait
demandé une migration et aurait pu contredire la table elle-même.

### 6. Un défaut trouvé par la mesure : le lot n'avait pas d'ordre

Les premiers tests échouaient, et pas pour la raison attendue. Mesuré : la base
de test porte **17 462 comptes** accumulés par les suites, dont **17 251**
éligibles à un rappel d'hydratation. Avec un lot de 500 et **aucun `ORDER BY`**,
PostgreSQL servait des comptes arbitraires — et un compte créé à l'instant
n'était pas servi, sans que rien dans le code puisse dire quand il le serait.

Le tri est donc explicite, par identifiant. Ce n'est pas cosmétique : l'UUIDv7
suit la date de création, et surtout le prédicat anti-doublon fait **tourner la
file tout seul** — un compte servi sort du vivier pour le reste de sa journée
locale, donc la passe suivante commence là où celle-ci s'est arrêtée. Avec 96
passes par jour et un lot de 500, 48 000 comptes sont servis quotidiennement
sans qu'aucun ne soit oublié.

Côté tests, la conséquence est assumée et écrite : la section commence par une
passe de **vidange** qui sert l'historique de la base, après quoi chaque passe
n'a plus que les comptes créés par le test à traiter. C'est le chemin de
production, exécuté sur une base qui a de l'historique.

### 7. Les comptes `pending_verification` sont rappelés

Ne garder que les comptes `active` aurait rendu le mécanisme **muet** : la
vérification d'adresse ne bloque rien (D-028) et la quasi-totalité des comptes
existants sont restés `pending_verification`. Le critère exclut donc ce qui doit
l'être — `suspended` et `deleted` — plutôt que de n'inclure qu'un statut, ce qui
aurait désactivé la fonctionnalité en silence.

### 8. Éteint par défaut

`REMINDERS_ENABLED=false`. Un traitement de fond qui **écrit des messages à des
utilisateurs** ne doit pas s'allumer parce qu'on a déployé. L'état éteint est
journalisé au démarrage, pour qu'un propriétaire qui a oublié la variable ne
cherche pas pourquoi rien n'arrive.

Les deux états ont été vérifiés sur un démarrage réel :

```
[RappelsScheduler] Rappels programmes ALLUMES : une passe toutes les 7 minutes.
[RappelsScheduler] Rappels programmes ETEINTS (REMINDERS_ENABLED=false). Aucune passe ne sera executee.
```

### 9. Ce que les tests prouvent

| Niveau | Ce qui est éprouvé |
|---|---|
| **13 tests de bout en bout** | les trois conditions, le silence quand la saisie existe, le silence avant l'heure locale, l'idempotence sur trois passes, le brouillon qui ne suffit pas, l'écart mesuré annoncé, le compte sans séance jamais rappelé, la préférence qui éteint les trois, le verrou tenu par une autre session, `pending_verification` servi et `suspended` non, et l'absence de tout type `goal_progress` ou `system` |
| **8 tests unitaires** | éteint par défaut, muet en test, aucune passe au démarrage, un intervalle = une passe, l'arrêt propre, l'extinction sans démarrage, l'erreur avalée sans désarmer la minuterie, le garde de réentrance |
| **1 démarrage réel** | le câblage et le journal, dans les deux états |

Le test du verrou prend le verrou depuis une **autre session** PostgreSQL, puis
vérifie que la passe ne fait rien — et qu'après libération, la passe suivante
travaille : la concurrence **retarde**, elle ne perd pas.

### Ce que cette correction ne livre pas

| Manque | Pourquoi |
|---|---|
| **L'envoi push** | Une table `device_tokens` et un fournisseur réel (APNs/FCM). Le consentement `push_notifications` en serait alors le verrou, comme D-023 §2 l'avait prévu. Rien n'est simulé à sa place : ces rappels écrivent des lignes que l'utilisateur voit en ouvrant son écran. |
| **`goal_progress`** | Décider qu'un objectif est atteint inscrirait une conclusion sur la santé de quelqu'un, ce que l'étape 10 refuse explicitement (D-021). |
| **`system`** | Aucun événement système n'est aujourd'hui notifiable. |
| **Des horaires choisis par l'utilisateur** | Une table de préférences de rappel, donc une migration, donc votre accord. Les heures sont aujourd'hui les mêmes pour tout le monde — mais appliquées **dans le fuseau de chacun**. |
| **Un ordonnanceur partagé entre instances** | La minuterie vit dans chaque processus ; le verrou garantit qu'une seule passe travaille, mais les autres se réveillent pour rien. Un ordonnanceur externe (cron, file) l'éviterait, au prix d'une infrastructure. Même arbitrage que pour la limitation de débit. |
