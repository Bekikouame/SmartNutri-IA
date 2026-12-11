# Audit de sécurité — SmartNutri AI backend

> Établi à l'étape 13, le 2026-12-10, sur le code des étapes 0 à 13.
> **Mis à jour le 2026-12-10** : correction des allergènes (voir §1.11 et §5).
>
> Ce document n'est pas une déclaration de conformité : c'est un relevé. Chaque
> ligne du §9 du cahier des charges y est reprise, avec **ce qui est en place**,
> **où le vérifier**, et **ce qui manque**. Les manques sont nommés, pas
> arrondis.

---

## 1. Les treize exigences du §9, une par une

### 1.1 Hachage sécurisé des mots de passe — **en place**

Argon2id par `@node-rs/argon2`, dans `src/modules/auth/password.service.ts`.
Argon2id et non bcrypt : il résiste aux attaques par matériel dédié (GPU,
ASIC) parce que son coût est en mémoire autant qu'en calcul.

Le service refuse une empreinte illisible plutôt que de la comparer
approximativement, et journalise l'incident en erreur en nommant la colonne à
examiner. Éprouvé par `src/modules/auth/password.service.spec.ts`.

**Vérifié sur l'image de production** : une inscription réelle à travers le
conteneur Linux répond 201, donc le module natif fonctionne dans l'image — ce
qu'une compilation réussie ne prouve pas.

### 1.2 JWT — **en place**

`@nestjs/jwt`, HMAC-SHA-256. L'émetteur et le destinataire sont inscrits dans
le jeton **et vérifiés à la lecture** : un jeton signé pour une autre
application avec le même secret est refusé.

Durée de vie courte par nécessité — 15 minutes par défaut : un jeton d'accès
n'est pas révocable, seule son expiration le neutralise.

Le secret est contrôlé au démarrage (voir 1.10) : longueur minimale de 32
caractères, et en production au moins 12 caractères distincts, ce qui écarte
« aaaa…a ».

### 1.3 Gestion des refresh tokens — **en place**

Table `refresh_tokens` (D-015), la seule table hors des 20 du cahier des
charges. Rotation à chaque usage, et **détection de réutilisation** : présenter
un jeton déjà consommé révoque toute la lignée, pas seulement ce jeton. C'est
la réponse correcte à un vol de jeton — l'attaquant et la victime sont
déconnectés, et la victime s'en aperçoit.

### 1.4 Guards NestJS — **en place**

Le garde JWT est **global** depuis l'étape 4 : toute route est protégée par
défaut, y compris celles ajoutées plus tard. Ouvrir une route exige
`@Public()`.

Relevé au 2026-12-10 : **6 routes publiques sur 80**.

| Route publique | Pourquoi elle doit l'être |
|---|---|
| `GET /health` | sonde de disponibilité de l'orchestrateur |
| `GET /health/live` | sonde de vie |
| `POST /auth/register` | on ne peut pas exiger un jeton pour en obtenir un |
| `POST /auth/login` | idem |
| `POST /auth/refresh` | le jeton d'accès est justement expiré |
| `POST /auth/logout` | déconnecter doit marcher même avec un accès expiré |

Un second garde global est ajouté à l'étape 13 : la limitation de débit
(voir 1.7).

### 1.5 Validation des DTO — **en place**

`ValidationPipe` global, avec `whitelist` et `forbidNonWhitelisted` :

- `whitelist` supprime tout champ absent du DTO — protection directe contre
  l'affectation de masse ;
- `forbidNonWhitelisted` rejette la requête en 400, ce qui révèle les erreurs
  d'intégration du client au lieu de les absorber ;
- `disableErrorMessages` en production : le détail des contraintes renseigne un
  attaquant sur la structure interne.

Chaque module porte un `dto/dto-validation.spec.ts` qui **reproduit ces
options** : sans cela, un test passerait là où la production refuse, ou
l'inverse.

Un défaut réel trouvé ainsi à l'étape 12 : `enableImplicitConversion` transforme
toute chaîne non vide en `true`, si bien que `isRead=false` renvoyait les
notifications **déjà lues**. Voir D-023 §11.

### 1.6 Contrôle des accès par utilisateur — **en place**

Trois règles tenues partout :

1. **Aucune route ne porte `:userId`.** Le propriétaire vient du jeton vérifié,
   et n'est exprimable ni dans l'URL ni dans un paramètre de requête. Un DTO qui
   recevrait `userId` le verrait refusé par `forbidNonWhitelisted`, ce que des
   tests vérifient explicitement.
2. **L'appartenance est dans le `WHERE`**, jamais dans une vérification
   préalable suivie d'une écriture. La ligne d'autrui n'est donc pas modifiée,
   même un instant, même sur deux requêtes simultanées.
3. **404 et non 403** pour la ressource d'autrui : un 403 confirmerait au
   demandeur que l'identifiant existe.

Chaque suite de bout en bout depuis l'étape 5 comporte une section d'accès
croisés, et celle de l'étape 12 relit la ligne de l'autre compte **en base**
après la tentative — l'API d'un autre compte ne pouvant pas la montrer.

### 1.7 Rate limiting — **en place depuis l'étape 13**

`src/common/rate-limit.guard.ts`, garde global, deux limites à compteurs
séparés :

| Groupe | Variable | Défaut | Protège |
|---|---|---|---|
| Routes `@LimiteStricte()` — les 4 routes `/auth/*` | `RATE_LIMIT_AUTH_MAX` | 10 / min | les **comptes**, contre la force brute |
| Toutes les autres | `RATE_LIMIT_MAX` | 120 / min | le serveur et la base |
| Routes `@SansLimiteDeDebit()` — les 2 sondes | — | aucune | l'orchestrateur, qui doit pouvoir insister |

Compteurs séparés pour une raison précise : un attaquant qui épuise la limite
d'authentification ne doit pas priver l'utilisateur de la consultation de ses
données.

Le refus porte un en-tête `Retry-After`. Sans lui, un client mal écrit réessaie
en boucle et la protection devient un amplificateur de charge.

**Ce paquet-là n'a pas pu être utilisé.** `@nestjs/throttler` a été installé,
branché, puis retiré : publié en CommonJS, il importe `@nestjs/common` qui est
en ESM dans NestJS 12, et son seul chargement fait tomber **les treize suites de
bout en bout**. Le limiteur est donc écrit dans le projet, en deux fichiers — un
compteur pur, testé au nombre près, et le garde.

**Trois limites à connaître, mesurées :**

1. **Le compteur vit dans la mémoire du processus.** Deux instances derrière un
   répartiteur comptent chacune de son côté : la limite effective est
   multipliée par leur nombre. Une limite réellement partagée demande Redis,
   donc un service et une dépendance de plus — **décision du propriétaire**.
2. **Les URL inconnues ne sont pas limitées.** Mesuré : une route inexistante
   répond 404 sans consommer de budget, même quand la limite est dépassée, car
   les gardes de NestJS ne s'exécutent que sur une route reconnue. Un balayage
   d'URL n'est donc pas ralenti ici ; il le serait par une limitation en amont.
3. **`TRUST_PROXY_HOPS` doit être réglé.** À 0 derrière un répartiteur, toutes
   les requêtes portent l'adresse du répartiteur et sont comptées ensemble : le
   premier client emballé fait répondre 429 à tous les autres. Trop haut,
   n'importe quel client falsifie son adresse et contourne la limite.

### 1.8 CORS — **en place**

Liste blanche explicite, jamais `*`, avec `credentials: true`. En production,
`CORS_ORIGINS` contenant `*` **empêche le démarrage** — vérifié sur l'image
réelle (voir §3).

### 1.9 Validation des uploads — **en place**

Dans `src/modules/meals/meal-images.service.ts` :

- le type MIME est **déduit des octets**, jamais de ce que le client déclare ;
- taille bornée ;
- liste blanche de formats ;
- la photo part vers un stockage S3 privé, pas sur le disque du serveur.

### 1.10 Gestion sécurisée des secrets — **en place**

| Mesure | Vérification |
|---|---|
| Aucun fichier ne lit `process.env` hors de `src/config` et de `src/database/data-source.ts` (le CLI TypeORM, qui tourne hors de Nest) | relevé par `grep`, et un test de non-régression dans `configuration.spec.ts` |
| `.env` n'est pas suivi par Git | `git ls-files` ne retourne que `.env.example` et `.env.test` |
| `.env.test` est versionné **volontairement** : identifiants d'un conteneur local lié à 127.0.0.1, nécessaires à la CI | commenté dans `.gitignore` |
| Les secrets d'exemple du dépôt sont **refusés** en production | vérifié sur l'image (§3) |
| Le secret n'apparaît nulle part ailleurs que sous `auth.secret`, et la clé de stockage que sous `storage.secretKey` | deux tests sérialisent la configuration privée de ces branches et cherchent la valeur |
| Aucun secret dans les couches de l'image | `docker history --no-trunc` : aucune occurrence |
| Aucun `.env` dans l'image | `find /app -name '.env*'` dans le conteneur : vide |
| En production, la configuration ne vient pas d'un fichier | `ignoreEnvFile` actif quand `NODE_ENV=production` |

### 1.11 Protection des informations personnelles — **en place**

`password_hash` n'apparaît dans aucun DTO de sortie : les réponses sont
construites champ par champ, l'entité `User` n'étant jamais renvoyée telle
quelle. Vérifié de nouveau à l'étape 13 sur une inscription réelle à travers le
conteneur.

Les allergies, le profil, les réglages et les consentements ne sont servis que
sous `/users/me/...`, sans identifiant dans l'URL.

Les détections d'IA non validées n'alimentent aucune statistique : tenu
**structurellement**, un repas non confirmé n'ayant pas de `meal_items`.

**Depuis la correction des allergènes (2026-12-10)**, les alertes reposent sur
la **composition** déclarée des fiches, et non plus seulement sur leur nom. Une
crème fraîche déclenche désormais l'alerte au lait — mesuré :
`word_similarity('lait','creme fraiche epaisse')` vaut 0,000, et l'alerte se
déclenche quand même. Trois chemins sont couverts, dont l'ajout d'un aliment à
un repas, qui ne vérifiait rien auparavant.

Trois états sont désormais distingués, et le troisième est le plus important :
**« composition inconnue »** n'est pas « aucun allergène ». Voir D-025.

### 1.12 Contrôle des accès aux photos — **en place**

Le seau est privé. Une photo n'est jamais servie par l'API : le client reçoit
une **URL pré-signée** de courte durée (300 s par défaut), émise seulement après
vérification de l'appartenance du repas.

Précaution qui compte : les URL pré-signées sont **retirées des messages
d'erreur** avant conservation en base, parce qu'une telle URL donne accès à la
photo sans jeton.

### 1.13 Gestion des consentements — **en place**

`user_consents` est en **ajout seul**, et c'est un déclencheur PostgreSQL qui
le garantit : tout `UPDATE` et tout `DELETE` lève une exception, y compris
lancés à la main en production. Un journal de consentement réécrivable ne
prouve rien.

L'état courant est **calculé** depuis le journal, jamais stocké dans une
colonne qui pourrait le contredire.

**Depuis le 2026-12-11**, le journal d'un compte **part avec ce compte** quand
son titulaire demande l'effacement : le déclencheur cède dans une transaction
portant `smartnutri.effacement_compte`, et seulement là. C'est le droit à
l'effacement qui l'emporte sur la conservation de la preuve. Voir D-027.

**Et deux consentements ont désormais une conséquence réelle** (D-032) :

| Consentement | Ce que son retrait produit |
|---|---|
| `photo_storage` | `POST /meals/:id/images` répond **403** |
| `ai_photo_analysis` | `POST /meals/:id/analyses` répond **403** |

Un consentement **jamais décidé** compte comme refusé : traiter l'absence comme
un accord reviendrait à consentir à la place de l'utilisateur. Le contrôle lit
le journal **à chaque appel** — un retrait prend effet sans reconnexion, et un
test de bout en bout le prouve.

Un retrait n'efface **rien** : les photos et les analyses déjà enregistrées
restent. L'effacement est une demande distincte, avec sa propre route.

---

## 2. Vulnérabilités des dépendances

Relevé du **2026-12-11**, `npm audit` — inchangé depuis le 2026-12-10 :

| Périmètre | Résultat |
|---|---|
| **Dépendances de production** (`--omit=dev`) | **0 vulnérabilité** |
| Toutes dépendances | 19 (1 faible, 18 modérées) |

Les 19 viennent **toutes** de `@nestjs/cli` → `minimatch`
(GHSA-3924-r96c-gp9w). Trois faits à connaître :

1. `@nestjs/cli` est un outil de **développement**. Il compile ; il ne tourne
   pas en production, et il n'est pas dans l'image — vérifié dans le conteneur.
2. Le correctif proposé par npm est une **rétrogradation** de `@nestjs/cli` vers
   12.0.13, annoncée comme cassante. Le §9 du cahier des charges demande de
   choisir les dépendances selon leur compatibilité et de ne pas les mettre à
   jour arbitrairement : la rétrogradation n'a donc pas été appliquée.
3. La CI distingue les deux périmètres : **bloquante** sur les dépendances de
   production dès le niveau « high », informative sur les autres. Bloquer la CI
   sur une alerte sans correctif conduit à désactiver l'audit, donc à ne plus
   rien voir.

À surveiller : une version de `@nestjs/cli` corrigeant `minimatch` sans
rétrogradation.

---

## 3. Ce que l'application refuse de faire en production

Sept configurations dangereuses empêchent le démarrage. **Toutes ont été
vérifiées sur l'image de production réelle**, pas seulement par un test
unitaire :

| Configuration | Code de sortie | Message |
|---|---|---|
| `JWT_SECRET` = valeur d'exemple du dépôt | 1 | « reprend une valeur d'exemple présente dans le dépôt » |
| `JWT_SECRET` à faible entropie | 1 | « ne comporte que 1 caractères distincts, alors que 12 au moins » |
| `DATABASE_SSL=false` | 1 | « doit valoir true lorsque NODE_ENV=production » |
| `STORAGE_ENDPOINT` en `http` | 1 | « n'est pas en https » |
| `CORS_ORIGINS` contenant `*` | 1 | « ne peut pas contenir « * » » |
| `DATABASE_LOGGING=true` | 1 | « doit valoir false … les requêtes peuvent contenir des données personnelles » |
| `DATABASE_NAME` = base de test | 1 | « Refus de démarrer » |

Et sans aucune configuration, le conteneur s'arrête en nommant chaque variable
manquante — `DATABASE_HOST`, `JWT_SECRET`, `STORAGE_BUCKET`… La CI vérifie ce
comportement sur l'image construite, en traitant un démarrage réussi comme un
échec.

**Un réglage dangereux n'est, lui, qu'un avertissement** : `SWAGGER_ENABLED=true`
en production expose la carte complète de l'API. Rien n'y est accessible sans
jeton, et certaines équipes exposent légitimement la documentation derrière un
réseau privé — le démarrage n'est donc pas interrompu, mais un avertissement est
inscrit à chaque démarrage. **À arbitrer** : en faire un refus est une ligne de
code.

---

## 4. Durcissement du conteneur

| Mesure | État |
|---|---|
| Processus non-root | `USER node`, vérifié : `uid=1000(node)` |
| Système de fichiers racine en lecture seule | `read_only: true` dans `compose.prod.yaml` |
| `/tmp` en mémoire, non exécutable | `tmpfs … noexec,nosuid,size=64m` |
| Aucune élévation de privilège possible | `no-new-privileges:true` |
| Toutes les capacités Linux retirées | `cap_drop: [ALL]` |
| Port non privilégié | 3000 |
| Journaux bornés | `max-size: 10m`, `max-file: 5` |
| Mémoire bornée | 512 Mo |
| Signal d'arrêt reçu par Node | forme « exec », PID 1 ; `docker stop` → code de sortie **0** |
| Outils de développement absents | `jest`, `eslint`, `@nestjs/cli` : absents du conteneur |

**Point connu, non corrigé** : `typescript` et `ts-node` sont présents dans
l'image d'exécution. Ils ne sont pas des dépendances de développement oubliées —
`@nestjs/swagger` dépend de `typescript`, et `typeorm` dépend de `ts-node` :
`npm ci --omit=dev` les installe donc à bon droit. Conséquence : un compilateur
est disponible dans le conteneur. Atténué par la lecture seule, l'utilisateur
non privilégié et l'absence de capacités, mais à savoir.

---

## 5. Ce qui reste ouvert — et qui demande votre décision

Par ordre de gravité décroissante.

| Sujet | Risque réel | Ce qu'il faudrait |
|---|---|---|
| ~~**Le catalogue n'a que 5 fiches avec composition**~~ — **TRAITÉ le 2026-12-11** | Mesuré en base le 2026-12-11 : le catalogue compte **25 222 fiches** réelles (Open Food Facts, export de données), dont **16 656 à composition vérifiée**, et **32 853 liens d'allergène** sur 11 464 fiches. Les 6 fiches aux valeurs inventées ont été **supprimées**. | **Ce qui reste** : **8 566 fiches en « composition inconnue »** (34 %), qui ne peuvent déclencher aucune alerte — l'API le dit fiche par fiche, mais la protection n'y joue pas. Et 25 000 fiches sur ~1 million de produits français : un aliment absent du catalogue n'est pas couvert du tout. |
| ~~**Les alertes d'allergènes reposent sur le NOM**~~ — **CORRIGÉ le 2026-12-10** | Les alertes reposent sur la composition déclarée des fiches (tables `allergens` et `food_item_allergens`), sur trois chemins, et une fiche non renseignée répond « composition inconnue » plutôt qu'un silence. Voir D-025. | **Ce qui reste** : 8 566 fiches sur 25 222 sont en « composition inconnue », et un aliment absent du catalogue n'est pas couvert. Vérifié sur données réelles : un muesli dont le nom ne mentionne pas le lait déclenche l'alerte pour une allergie anaphylactique, par sa composition. |
| ~~**Aucun compte ne peut être supprimé**~~ — **CORRIGÉ le 2026-12-11** | `DELETE /api/v1/users/me` efface le compte et les 17 tables qui en dépendent, photos S3 comprises, après ré-authentification. Le déclencheur « ajout seul » avait déjà l'échappatoire nécessaire — mon constat des étapes 9 à 13 était **faux**, il testait un `DELETE` nu. Voir D-027. | **Ce qui reste** : pas de délai de grâce, pas d'export des données avant effacement (article 20), pas d'effacement administratif, et la **preuve du consentement disparaît** avec le compte — l'option C (table d'archives) reste ouverte si cette preuve vous importe. |
| **Le retrait de `privacy_policy`, `terms_of_service` ou `health_data_processing` n'a aucune conséquence** — **PARTIELLEMENT TRAITÉ le 2026-12-11** | `photo_storage` et `ai_photo_analysis` sont désormais **exigés** par les opérations qu'ils nomment (D-032). Les trois autres restent sans effet : le compte continue de fonctionner après le retrait de la politique de confidentialité. | Décider ce que cela doit déclencher : blocage de l'accès, effacement, relance de l'utilisateur. C'est une décision de produit, pas un choix technique — la trancher en silence reviendrait à décider que votre application devient inutilisable, ou qu'un retrait ne vaut rien. |
| **`null` sur un champ de `PATCH` répondait 500** — **CORRIGÉ le 2026-12-11** | Dix-neuf champs sur huit DTO laissaient passer `null`, qui atteignait ensuite une colonne `NOT NULL` ou une fonction attendant une chaîne. Mesuré sur `{ "timezone": null }`. Ce n'était pas exploitable au-delà du bruit — mais un 500 masque un vrai incident dans les journaux. Voir D-031. | — |
| **Les rappels programmés écrivent, et sont éteints par défaut** — **LIVRÉS le 2026-12-11** | Une passe périodique écrit des notifications sans qu'aucune requête d'utilisateur ne le demande. Deux protections contre le doublon : un verrou consultatif PostgreSQL entre instances, et l'idempotence par journée locale. `REMINDERS_ENABLED=false` par défaut. Voir D-033. | **À décider** : allumer ou non, et avec quelles heures. Aucun envoi **push** n'existe — il demanderait une table `device_tokens` et un fournisseur réel, et ferait du consentement `push_notifications` son verrou. |
| **Le moteur d'analyse de photos est une simulation** — **MIS DE CÔTÉ par le propriétaire le 2026-12-11** | `simulation-interne` ne reconnaît rien et le dit dans **chaque** réponse (nom du moteur, avertissement, `modelName` en base). Aucune analyse réelle n'existe, donc aucune détection ne peut être prise pour un fait — ce qui est le comportement sûr. | **Rien à faire côté backend.** Le modèle est en conception dans un projet séparé et sera intégré quand il sera prêt. À ce moment-là : une classe implémentant `FoodAnalysisProvider` et une ligne dans `ai.module.ts`. Le contrat est déjà figé et validé par schéma — URL pré-signée en entrée, détections nommées avec confiance 0–1 en sortie, 50 au maximum. |
| **Limitation de débit non partagée entre instances** | Avec N instances, la limite réelle est N × la limite annoncée. | Redis, ou une limitation en amont au répartiteur. |
| **URL inconnues non limitées** | Un balayage d'URL n'est pas ralenti par l'application. | Limitation en amont. |
| **Pas de vérification d'adresse e-mail** — **MECANISME LIVRE le 2026-12-11, ENVOI SIMULE** | Le mécanisme existe et est éprouvé : `POST /auth/verify-email` fait passer le compte de `pending_verification` à `active`, avec un jeton signé à audience dédiée. **Mais l'envoi est simulé** (`journal-interne` journalise le lien) et **un compte non vérifié n'est pas bloqué**. Un compte peut donc toujours être créé avec l'adresse d'un autre. Voir D-028. | Un fournisseur d'e-mail réel — une classe et une ligne de liaison —, puis la décision de ce qu'un compte non vérifié ne doit plus pouvoir faire. |
| **`SWAGGER_ENABLED=true` en production n'est qu'un avertissement** | La carte de l'API est publique si le réglage est oublié. | Une ligne, si vous voulez un refus. |
| ~~**Échappement de `%` et `_` dans la recherche du catalogue**~~ — **CORRIGÉ le 2026-12-11** | `q=%%` rendait les 5 232 fiches ; il rend 0. Le **tri** était faussé lui aussi, et l'est corrigé. Voir D-029. | — |
| **Image MinIO archivée** | `bitnamilegacy/minio` ne reçoit plus de correctif. Acceptable en développement (lié à 127.0.0.1), **inacceptable en production**. | Un vrai S3, ou un serveur compatible maintenu. `compose.prod.yaml` ne déclare volontairement aucun stockage. |
| **`TRUST_PROXY_HOPS` à régler au déploiement** | Mal réglé, la limitation de débit est soit inefficace, soit collective. | Une valeur, dans la liste de contrôle. |
| **Pas de chiffrement au repos documenté** | Les photos de repas et les allergies sont des données personnelles. | Dépend de l'hébergeur : chiffrement du volume de la base et du seau S3. À inscrire au contrat d'hébergement. |

---

## 6. Ce que cet audit n'est pas

Il n'y a eu **ni test d'intrusion, ni analyse statique de sécurité dédiée, ni
revue par un tiers**. Ce document relève ce que le code fait, mesure ce qui
était mesurable, et nomme ce qui manque. Une application qui traite des données
de santé mérite, avant une mise en production réelle, un regard extérieur —
c'est une décision du propriétaire du projet, et elle n'est pas prise ici.
