# SmartNutri AI — Modèle de données

**Statut : PROPOSITION SOUMISE À VALIDATION.**
Aucune entité TypeORM n'est écrite, aucune migration n'est créée. Conformément
au §12 du cahier des charges et à votre point 5, la génération des migrations
attend votre accord sur ce document.

> **Note sur l'ORM.** Votre validation mentionne Prisma (`String @id @db.Uuid`,
> `@db.Decimal(7,2)`). Les étapes 1 et 2 sont construites sur **TypeORM**, selon
> votre instruction précédente. Ce document est rédigé en TypeORM. La colonne
> « Équivalent Prisma » est donnée lorsque votre précision était spécifique à
> Prisma, pour que la correspondance soit vérifiable.

---

## 1. Réponses à vos quatre précisions techniques

Chaque point a été **vérifié sur la base PostgreSQL 18.7 réelle**, pas déduit
de la documentation. Les commandes et leurs résultats figurent au §8.

### 1.1 UUID v7 — vous aviez raison de prévenir

Vous notiez que `uuid()` ne garantit pas la version 7. C'est exact, et le
problème ne se pose pas : **PostgreSQL 18 fournit `uuidv7()` nativement.**

```
SELECT uuidv7();                      -- 01a25353-2533-72e0-bdba-f603a65dfb45
SELECT uuid_extract_version(uuidv7()); -- 7
SELECT uuid_extract_timestamp(uuidv7());-- 2026-12-08 01:44:47.892+00
```

La croissance chronologique a été vérifiée : deux appels séparés de 10 ms
donnent `a < b`.

**Décision : la clé primaire est générée par la base**, pas par Node.

| | |
|---|---|
| SQL | `id uuid PRIMARY KEY DEFAULT uuidv7()` |
| TypeORM | `@PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })` |
| Équivalent Prisma | `String @id @db.Uuid @default(dbgenerated("uuidv7()"))` |

Pourquoi la base plutôt que Node : une seule source de génération, aucune
dépendance npm supplémentaire, et un `INSERT` émis à la main en SQL obtient le
même format qu'un `INSERT` émis par l'application. Aucune bibliothèque
`uuidv7` n'est donc nécessaire.

### 1.2 Précision décimale — votre remarque sur la limite 99 999,99 est fondée

Vérifié : `numeric(7,2)` plafonne à **99 999,99**, et un dépassement provoque
une **erreur franche** (`numeric field overflow`), jamais une troncature
silencieuse. L'arrondi se fait au centième, sans troncature.

Vérifié aussi, c'est ce qui exclut `float` :

```
(0.1::numeric + 0.2::numeric) = 0.3::numeric  -->  vrai
(0.1::float8  + 0.2::float8)  = 0.3::float8   -->  FAUX
```

Comme vous le suggériez, la précision est donc **définie par catégorie de
champ** et non uniformément :

| Catégorie | Type | Maximum | Contrainte `CHECK` | Justification |
|---|---|---|---|---|
| Valeur nutritionnelle **pour 100 g** | `numeric(6,2)` | 9 999,99 | `0 ≤ v ≤ 1000` | Aucune valeur pour 100 g ne peut dépasser 1000 (lipides purs : 884 kcal) |
| **Quantité** consommée (g) | `numeric(8,2)` | 999 999,99 | `0 < v ≤ 20000` | Une portion ne dépasse pas 20 kg |
| Valeur nutritionnelle **absolue** d'un aliment du repas | `numeric(8,2)` | 999 999,99 | `v ≥ 0` | 20 kg × 1000/100 g = 200 000 : tient |
| **Cumul journalier** | `numeric(9,2)` | 9 999 999,99 | `v ≥ 0` | Marge volontaire : un cumul est une somme non bornée a priori |
| Poids corporel (kg) | `numeric(5,2)` | 999,99 | `20 ≤ v ≤ 500` | Domaine physiologique |
| Score de confiance IA | `numeric(4,3)` | 9,999 | `0 ≤ v ≤ 1` | Probabilité, 3 décimales |
| Taille (cm) | `smallint` | 32 767 | `50 ≤ v ≤ 280` | Entier suffisant |
| Eau (ml), un enregistrement | `integer` | — | `0 < v ≤ 5000` | Entier, le millilitre est l'unité |
| Durée d'activité (min) | `smallint` | — | `0 < v ≤ 1440` | Une journée = 1440 min |

> Les cumuls journaliers passent à `numeric(9,2)` précisément à cause de votre
> remarque : `numeric(7,2)` suffirait aux valeurs réalistes (5 000 kcal,
> 20 000 ml vérifiés), mais une somme n'a pas de borne naturelle et un
> dépassement ferait échouer le recalcul du résumé quotidien.

### 1.3 `user_consents` en append-only — conforme à votre exemple, avec une réserve que vous n'avez pas soulevée

Votre exemple a été reproduit à l'identique sur la base réelle :

| id | type | état | date |
|---|---|---|---|
| 1 | `AI_ANALYSIS` | accordé | 01/12 |
| 2 | `AI_ANALYSIS` | refusé | 05/12 |
| 3 | `AI_ANALYSIS` | accordé | 08/12 |

État courant = dernier enregistrement par `(user_id, consent_type)` → **accordé**.

Les protections que vous demandiez sont en place et vérifiées : `UPDATE` et
`DELETE` sont **refusés par la base** via un déclencheur `BEFORE`, donc la
ligne n'est jamais touchée. L'historique reste intact.

**La réserve : cela entre en conflit avec le droit à l'effacement.** Supprimer
un compte doit supprimer ses consentements ; or le déclencheur bloque aussi les
suppressions **en cascade**. Vérifié : la suppression d'un utilisateur échouait.

La solution retenue, vérifiée elle aussi, est une échappatoire **nommée et
explicite**, utilisable uniquement dans la transaction d'effacement :

```sql
BEGIN;
SET LOCAL smartnutri.effacement_compte = 'on';
DELETE FROM users WHERE id = $1;   -- la cascade est alors autorisée
COMMIT;
```

Hors de cette transaction le drapeau retombe (vérifié), et un `DELETE`
ordinaire reste refusé. La suppression accidentelle est donc impossible, tout
en gardant l'effacement d'un compte réalisable.

### 1.4 `ai_analyses` — votre condition est satisfaite **par la base**, sans déclencheur

Vous conditionniez votre accord à une garantie que `meal_id` et
`meal_image_id` désignent bien le même repas. Elle est obtenue
**déclarativement**, par une clé étrangère **composite** :

```sql
-- meal_images expose une clef candidate (id, meal_id)
ALTER TABLE meal_images
  ADD CONSTRAINT meal_images_id_meal_unique UNIQUE (id, meal_id);

-- ai_analyses référence le COUPLE, pas les deux colonnes séparément
ALTER TABLE ai_analyses
  ADD CONSTRAINT ai_analyses_image_coherente
  FOREIGN KEY (meal_image_id, meal_id)
  REFERENCES meal_images (id, meal_id) ON DELETE CASCADE;
```

Vérifié sur la base réelle :

- analyse dont l'image appartient bien au repas → **acceptée** ;
- analyse dont l'image appartient à un **autre** repas → **refusée** par
  PostgreSQL, avec le détail du couple fautif.

C'est préférable à une validation transactionnelle applicative : la garantie
tient même pour une requête écrite à la main, un script d'import ou une
migration — aucun chemin d'écriture ne peut la contourner.

---

## 2. Conventions appliquées à toutes les tables

| Sujet | Décision | Raison |
|---|---|---|
| Clé primaire | `uuid`, `DEFAULT uuidv7()` | Non énumérable, chronologique, généré par la base |
| Dates | `timestamptz`, **UTC en base** | Un utilisateur peut changer de fuseau ; la conversion est faite à l'affichage |
| Dates sans heure | `date` | `meal_date`, `summary_date`, `birth_date`, `start_date`, `end_date` |
| `created_at` | `timestamptz NOT NULL DEFAULT now()` | |
| `updated_at` | `timestamptz NOT NULL DEFAULT now()` + `@UpdateDateColumn` | Tenu par TypeORM |
| Énumérations | **type `enum` PostgreSQL** | Garantie la plus forte ; `ALTER TYPE … ADD VALUE` permet l'extension |
| Nommage des colonnes | `snake_case`, **déclaré explicitement** (`@Column({ name: 'first_name' })`) | Aucune stratégie de nommage implicite : les noms du cahier des charges sont respectés au caractère près |
| Nommage des entités | `PascalCase` singulier (`UserProfile`), table `snake_case` pluriel | |
| Valeurs numériques | `numeric` + `CHECK`, **jamais `float`** | Voir §1.2 |
| Texte libre | `text` | PostgreSQL ne gagne rien à `varchar(n)` ; les longueurs sont validées par les DTO et par `CHECK` |

### Énumérations déclarées

| Type | Valeurs |
|---|---|
| `user_status` | `pending_verification`, `active`, `suspended`, `deleted` |
| `activity_level` | `sedentary`, `light`, `moderate`, `active`, `very_active` |
| `sex` | `female`, `male`, `other`, `prefer_not_to_say` |
| `goal_type` | `weight_loss`, `weight_gain`, `maintenance`, `muscle_gain`, `general_wellbeing` |
| `goal_status` | `active`, `achieved`, `abandoned`, `expired` |
| `consent_type` | `terms_of_service`, `privacy_policy`, `ai_photo_analysis`, `photo_storage`, `health_data_processing`, `push_notifications`, `analytics` |
| `theme` | `light`, `dark`, `system` |
| `allergy_severity` | `mild`, `moderate`, `severe`, `anaphylactic` |
| `meal_type` | `breakfast`, `lunch`, `dinner`, `snack` |
| `meal_status` | `draft`, `analyzing`, `pending_confirmation`, `confirmed`, `discarded` |
| `image_processing_status` | `uploaded`, `queued`, `processing`, `analyzed`, `failed` |
| `analysis_status` | `pending`, `processing`, `completed`, `failed` |
| `intensity` | `low`, `moderate`, `high` |
| `recommendation_type` | `nutrition`, `hydration`, `activity`, `general` |
| `recommendation_status` | `new`, `seen`, `accepted`, `dismissed` |
| `notification_type` | `meal_reminder`, `hydration_reminder`, `activity_reminder`, `analysis_ready`, `goal_progress`, `system` |

> `meal_status` et `image_processing_status` dépassent les valeurs du cahier
> des charges, qui n'en imposait pas la liste. `draft → analyzing →
> pending_confirmation → confirmed` rend le flux du §7 lisible dans la base :
> un repas `pending_confirmation` contient des détections IA non validées et ne
> doit **jamais** alimenter `daily_summaries`.

---

## 3. Diagramme relationnel

```mermaid
erDiagram
    users ||--|| user_profiles : "1:1"
    users ||--|| user_settings : "1:1"
    users ||--o{ user_goals : "1:N"
    users ||--o{ user_consents : "1:N append-only"
    users ||--o{ user_allergies : "1:N"
    users ||--o{ meals : "1:N"
    users ||--o{ activity_sessions : "1:N"
    users ||--o{ recommendations : "1:N"
    users ||--o{ weight_records : "1:N"
    users ||--o{ water_intake : "1:N"
    users ||--o{ daily_summaries : "1:N"
    users ||--o{ notifications : "1:N"

    food_categories ||--o{ food_items : "1:N"
    food_items      ||--o{ meal_items : "1:N RESTRICT"
    food_items      ||--o{ detected_foods : "0:N facultatif"

    meals ||--o{ meal_items : "1:N"
    meals ||--o{ meal_images : "1:N"
    meals ||--o{ ai_analyses : "1:N"
    meals ||--o{ recommendations : "0:N facultatif"

    meal_images ||--o{ ai_analyses : "1:N + FK COMPOSITE"
    ai_analyses ||--o{ detected_foods : "1:N"

    activities ||--o{ activity_sessions : "1:N RESTRICT"
```

### Flux métier du §7, lu dans le schéma

```
  1. meals            status = draft
  2. meal_images      une ligne par photo, storage_key vers le stockage S3
  3. ai_analyses      status = pending -> processing      meals.status = analyzing
  4. detected_foods   résultats BRUTS du moteur IA, NON confirmés
                                                         meals.status = pending_confirmation
  5. meal_items       aliments CONFIRMÉS par l'utilisateur
  6.                  valeurs nutritionnelles figées dans meal_items (instantané)
                                                         meals.status = confirmed
  7. daily_summaries  recalcul idempotent, à partir des SEULS repas confirmés
  8. recommendations  à partir des données confirmées, en tenant compte
                      de user_allergies
```

**Frontière essentielle : `detected_foods` ≠ `meal_items`.** La première table
contient ce que l'IA croit avoir vu ; la seconde ce que l'utilisateur a
confirmé. Seule la seconde alimente les statistiques. Deux tables distinctes
plutôt qu'un drapeau `is_confirmed` : un drapeau se coche par erreur dans une
requête de masse, alors qu'un transfert entre tables est un acte explicite.

---

## 4. Les 20 tables

Notation : `PK` clé primaire · `FK` clé étrangère · `U` unique · `NN` non nul ·
`IDX` indexé.

### Module A — Utilisateurs et confidentialité

#### 1. `users`
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK, `DEFAULT uuidv7()` | |
| `email` | `text` | NN, **U** (sur `lower(email)`) | Index unique **fonctionnel** : `alice@x.com` et `Alice@X.com` sont le même compte |
| `password_hash` | `text` | NN | Argon2id. **`select: false`** dans l'entité : jamais renvoyé par défaut |
| `status` | `user_status` | NN, `DEFAULT 'pending_verification'` | |
| `created_at` | `timestamptz` | NN | |
| `updated_at` | `timestamptz` | NN | |

`CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')` — garde-fou
de dernier recours ; la validation fine reste dans le DTO.

#### 2. `user_profiles`
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `user_id` | `uuid` | FK → `users` **CASCADE**, NN, **U** | 1:1 garanti par l'unicité |
| `first_name`, `last_name` | `text` | nullable | |
| `birth_date` | `date` | nullable | `CHECK (birth_date > '1900-01-01' AND birth_date < now())` |
| `sex` | `sex` | **nullable** | Renseigné volontairement, §5.2 |
| `height_cm` | `smallint` | nullable | `CHECK (50 ≤ v ≤ 280)` |
| `activity_level` | `activity_level` | nullable | |
| `created_at`, `updated_at` | `timestamptz` | NN | |

#### 3. `user_goals`
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `user_id` | `uuid` | FK → `users` CASCADE, NN, IDX | Plusieurs objectifs historiques |
| `goal_type` | `goal_type` | NN | |
| `target_weight_kg` | `numeric(5,2)` | nullable | `CHECK (20 ≤ v ≤ 500)` |
| `target_calories` | `integer` | nullable | `CHECK (500 ≤ v ≤ 10000)` |
| `start_date` | `date` | NN | |
| `end_date` | `date` | nullable | `CHECK (end_date IS NULL OR end_date ≥ start_date)` |
| `status` | `goal_status` | NN, `DEFAULT 'active'` | |
| `created_at`, `updated_at` | `timestamptz` | NN | |

Index partiel `UNIQUE (user_id) WHERE status = 'active'` : **un seul objectif
actif à la fois**, l'historique restant illimité.

#### 4. `user_consents` — **APPEND-ONLY**
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `user_id` | `uuid` | FK → `users` CASCADE, NN | |
| `consent_type` | `consent_type` | NN | |
| `is_granted` | `boolean` | NN | |
| `granted_at` | `timestamptz` | NN, `DEFAULT now()` | Date de l'acte |
| `updated_at` | `timestamptz` | NN, `DEFAULT now()` | Conservé car exigé par le §5.4 ; **égal à `granted_at`**, puisqu'une ligne n'est jamais modifiée |

- **Aucun `UNIQUE (user_id, consent_type)`** : ce serait contradictoire avec
  l'historique.
- Déclencheur `BEFORE UPDATE OR DELETE` refusant l'opération (§1.3).
- `IDX (user_id, consent_type, granted_at DESC)` : lecture de l'état courant en
  une seule recherche d'index.

#### 5. `user_settings`
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `user_id` | `uuid` | FK → `users` CASCADE, NN, **U** | 1:1 |
| `language` | `text` | NN, `DEFAULT 'fr'` | `CHECK (length = 2)`, code ISO 639-1 |
| `theme` | `theme` | NN, `DEFAULT 'system'` | |
| `notifications_enabled` | `boolean` | NN, `DEFAULT true` | |
| `created_at`, `updated_at` | `timestamptz` | NN | |

#### 6. `user_allergies` — **données de santé, protection renforcée**
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `user_id` | `uuid` | FK → `users` CASCADE, NN, IDX | |
| `allergy_name` | `text` | NN | `CHECK (length between 1 and 100)` |
| `severity` | `allergy_severity` | NN | |
| `notes` | `text` | nullable | |
| `created_at`, `updated_at` | `timestamptz` | NN | |

`UNIQUE (user_id, lower(allergy_name))` : pas de doublon déguisé par la casse —
une allergie en double affaiblirait les alertes.

### Module B — Catalogue alimentaire

#### 7. `food_categories`
| Colonne | Type | Contraintes |
|---|---|---|
| `id` | `uuid` | PK |
| `name` | `text` | NN, **U** |
| `description` | `text` | nullable |
| `created_at` | `timestamptz` | NN |

#### 8. `food_items`
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `category_id` | `uuid` | FK → `food_categories` **RESTRICT**, NN, IDX | Supprimer une catégorie ne doit pas détruire des aliments |
| `name` | `text` | NN | |
| `description` | `text` | nullable | |
| `calories_per_100g` | `numeric(6,2)` | NN | `CHECK (0 ≤ v ≤ 1000)` |
| `proteins_per_100g` | `numeric(6,2)` | NN | `CHECK (0 ≤ v ≤ 100)` |
| `carbohydrates_per_100g` | `numeric(6,2)` | NN | `CHECK (0 ≤ v ≤ 100)` |
| `fats_per_100g` | `numeric(6,2)` | NN | `CHECK (0 ≤ v ≤ 100)` |
| `fiber_per_100g` | `numeric(6,2)` | NN | `CHECK (0 ≤ v ≤ 100)` |
| `source` | `text` | NN | Provenance de la donnée (CIQUAL, USDA, saisie manuelle…) |
| `created_at`, `updated_at` | `timestamptz` | NN | |

- `UNIQUE (lower(name), source)` : le même aliment peut exister dans deux
  référentiels, mais pas deux fois dans le même. **Seul le nom est replié en
  minuscules** : `CIQUAL` et `ciqual` comptent donc pour deux référentiels
  distincts. C'est une conséquence constatée à l'implémentation, documentée par
  un test ; la normalisation des libellés de source sera un choix explicite de
  l'étape 6, au moment où l'import du catalogue sera écrit.
- Index **trigramme** `GIN (name gin_trgm_ops)` pour la recherche de l'étape 6
  (extension `pg_trgm`). Un `LIKE '%poul%'` sans cet index impose un parcours
  complet de la table.
- `CHECK (proteins + carbohydrates + fats ≤ 100)` — **non retenu** : les
  valeurs d'un référentiel ne somment pas toujours à 100 (eau, cendres,
  arrondis). Une contrainte trop stricte rendrait des données officielles
  inintégrables. Cohérent avec le §5.8 : les valeurs d'un catalogue ne sont
  pas universelles.

### Module C — Gestion des repas

#### 9. `meals`
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `user_id` | `uuid` | FK → `users` CASCADE, NN | |
| `meal_type` | `meal_type` | NN | |
| `meal_date` | `date` | NN | Jour de consommation, sans heure |
| `description` | `text` | nullable | |
| `status` | `meal_status` | NN, `DEFAULT 'draft'` | |
| `created_at`, `updated_at` | `timestamptz` | NN | |

Index `(user_id, meal_date DESC)` : c'est la requête de l'écran d'historique.
Index partiel `(user_id, status) WHERE status <> 'confirmed'` : retrouver les
repas en attente de confirmation sans parcourir tout l'historique.

**Pas d'unicité sur `(user_id, meal_type, meal_date)`** : plusieurs collations
par jour sont légitimes.

#### 10. `meal_items` — **instantané historique**
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `meal_id` | `uuid` | FK → `meals` **CASCADE**, NN, IDX | |
| `food_item_id` | `uuid` | FK → `food_items` **RESTRICT**, NN | Supprimer un aliment du catalogue ne doit pas trouer l'historique nutritionnel |
| `quantity_g` | `numeric(8,2)` | NN | `CHECK (0 < v ≤ 20000)` |
| `calories` | `numeric(8,2)` | NN | `CHECK (v ≥ 0)` |
| `proteins` | `numeric(8,2)` | NN | `CHECK (v ≥ 0)` |
| `carbohydrates` | `numeric(8,2)` | NN | `CHECK (v ≥ 0)` |
| `fats` | `numeric(8,2)` | NN | `CHECK (v ≥ 0)` |
| `fiber` | `numeric(8,2)` | NN | `CHECK (v ≥ 0)` |
| `created_at`, `updated_at` | `timestamptz` | NN | |

**Les cinq valeurs nutritionnelles sont dupliquées volontairement.** Elles ne
sont pas recalculées à la lecture depuis `food_items` : si la fiche d'un
aliment est corrigée demain, l'historique de l'utilisateur ne doit pas changer
rétroactivement. C'est l'exigence d'instantané du §5.10, et c'est aussi la
raison du `RESTRICT` sur `food_item_id`.

Calcul appliqué à la confirmation, §7.6 :
`valeur = round(quantity_g / 100 × valeur_pour_100g, 2)`
Vérifié : 180 g de poulet à 239 kcal/100 g → **430,20 kcal**.

#### 11. `meal_images`
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `meal_id` | `uuid` | FK → `meals` CASCADE, NN, IDX | |
| `storage_key` | `text` | NN, **U** | Clé S3. **Aucune image en base**, §5.11 |
| `mime_type` | `text` | NN | `CHECK (mime_type IN ('image/jpeg','image/png','image/webp','image/heic'))` |
| `file_size` | `integer` | NN | `CHECK (0 < v ≤ 15728640)` → 15 Mio |
| `processing_status` | `image_processing_status` | NN, `DEFAULT 'uploaded'` | |
| `uploaded_at` | `timestamptz` | NN, `DEFAULT now()` | |
| **`UNIQUE (id, meal_id)`** | | | **Clé candidate exigée par la FK composite de `ai_analyses`** (§1.4) |

Le `CHECK` sur `mime_type` ne remplace pas la vérification des octets réels du
fichier (étape 7, bibliothèque `file-type`) : un en-tête `Content-Type` est
déclaré par le client, donc falsifiable.

### Module D — Intelligence artificielle

#### 12. `ai_analyses`
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `meal_id` | `uuid` | NN | Référence de confort |
| `meal_image_id` | `uuid` | NN | Référence principale |
| `model_name` | `text` | NN | |
| `model_version` | `text` | NN | Traçabilité : réanalyser avec un autre modèle doit rester comparable |
| `status` | `analysis_status` | NN, `DEFAULT 'pending'` | |
| `confidence_score` | `numeric(4,3)` | nullable | `CHECK (0 ≤ v ≤ 1)`. Nul tant que l'analyse n'est pas terminée |
| `result_summary` | **`jsonb`** | nullable | Réponse structurée du moteur, §5.12 |
| `error_message` | `text` | nullable | |
| `analyzed_at` | `timestamptz` | nullable | Renseigné à la fin |
| `created_at` | `timestamptz` | NN | |

**Contraintes structurantes :**

```sql
-- Cohérence image/repas : garantie par la base, vérifiée (§1.4)
FOREIGN KEY (meal_image_id, meal_id)
  REFERENCES meal_images (id, meal_id) ON DELETE CASCADE

-- Cohérence du cycle de vie : un statut terminal doit être daté ;
-- un échec doit être motivé.
CHECK (
  (status IN ('pending','processing') AND analyzed_at IS NULL)
  OR (status = 'completed' AND analyzed_at IS NOT NULL)
  OR (status = 'failed'    AND analyzed_at IS NOT NULL AND error_message IS NOT NULL)
)

-- Protection contre les traitements en double, §8 du cahier des charges :
-- une seule analyse non terminée par image à la fois.
CREATE UNIQUE INDEX ai_analyses_une_seule_en_cours
  ON ai_analyses (meal_image_id)
  WHERE status IN ('pending','processing');
```

Cet index partiel est le mécanisme qui empêche le double traitement **tout en
permettant la réanalyse** : une fois l'analyse `completed` ou `failed`, une
nouvelle ligne peut être créée pour la même image, et l'historique précédent
est conservé (§5.12).

#### 13. `detected_foods` — **résultats bruts, non confirmés**
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `analysis_id` | `uuid` | FK → `ai_analyses` CASCADE, NN, IDX | |
| `food_item_id` | `uuid` | FK → `food_items` **SET NULL**, **nullable** | Correspondance au catalogue **facultative**, §5.13 |
| `detected_name` | `text` | NN | Ce que le moteur a nommé, même sans correspondance |
| `confidence_score` | `numeric(4,3)` | NN | `CHECK (0 ≤ v ≤ 1)` |
| `estimated_quantity_g` | `numeric(8,2)` | nullable | `CHECK (0 < v ≤ 20000)` |
| `bounding_box` | **`jsonb`** | nullable | `{x, y, width, height}` |
| `created_at` | `timestamptz` | NN | |

`SET NULL` et non `RESTRICT` : contrairement à `meal_items`, une détection non
confirmée n'est pas un fait historique de consommation. Perdre son lien au
catalogue est acceptable.

**Aucune colonne de cette table n'alimente `daily_summaries`.**

### Module E — Activités physiques

#### 14. `activities`
| Colonne | Type | Contraintes |
|---|---|---|
| `id` | `uuid` | PK |
| `name` | `text` | NN, **U** |
| `description` | `text` | nullable |
| `category` | `text` | NN |
| `intensity` | `intensity` | NN |
| `created_at` | `timestamptz` | NN |

#### 15. `activity_sessions`
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `user_id` | `uuid` | FK → `users` CASCADE, NN | |
| `activity_id` | `uuid` | FK → `activities` **RESTRICT**, NN, IDX | Préserve l'historique |
| `duration_minutes` | `smallint` | NN | `CHECK (0 < v ≤ 1440)` |
| `calories_burned_estimated` | `numeric(8,2)` | nullable | `CHECK (v ≥ 0)`. **Le nom porte le mot `estimated`** : c'est une estimation, jamais une mesure (§5.15) |
| `performed_at` | `timestamptz` | NN | |
| `notes` | `text` | nullable | |
| `created_at` | `timestamptz` | NN | |

Index `(user_id, performed_at DESC)`.

### Module F — Recommandations

#### 16. `recommendations`
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `user_id` | `uuid` | FK → `users` CASCADE, NN | |
| `meal_id` | `uuid` | FK → `meals` **SET NULL**, **nullable** | Association facultative, §6 |
| `recommendation_type` | `recommendation_type` | NN | |
| `content` | `text` | NN | Le conseil affiché |
| `reason` | `text` | NN | **Pourquoi** il a été produit. Non facultatif : un conseil non motivé n'est pas vérifiable |
| `status` | `recommendation_status` | NN, `DEFAULT 'new'` | Tient l'historique demandé à l'étape 10 |
| `created_at` | `timestamptz` | NN | |

Index `(user_id, created_at DESC)` et index partiel
`(user_id) WHERE status = 'new'`.

`SET NULL` sur `meal_id` : supprimer un repas ne doit pas effacer un conseil
d'hydratation qui lui était rattaché incidemment.

### Module G — Suivi

#### 17. `weight_records`
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `user_id` | `uuid` | FK → `users` CASCADE, NN | |
| `weight_kg` | `numeric(5,2)` | NN | `CHECK (20 ≤ v ≤ 500)` |
| `recorded_at` | `timestamptz` | NN | |
| `created_at` | `timestamptz` | NN | |

Index `(user_id, recorded_at DESC)`. **Aucune saisie imposée, aucun objectif de
variation automatique** (§5.17) : cette table n'a aucune contrainte de
fréquence et le schéma ne dérive rien de son contenu.

#### 18. `water_intake`
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `user_id` | `uuid` | FK → `users` CASCADE, NN | |
| `quantity_ml` | `integer` | NN | `CHECK (0 < v ≤ 5000)` |
| `consumed_at` | `timestamptz` | NN | |
| `created_at` | `timestamptz` | NN | |

Plusieurs enregistrements par jour, donc **aucune unicité sur la date**.
Index `(user_id, consumed_at DESC)`.

#### 19. `daily_summaries` — **table de synthèse, recalcul idempotent**
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `user_id` | `uuid` | FK → `users` CASCADE, NN | |
| `summary_date` | `date` | NN | |
| `meals_count` | `smallint` | NN, `DEFAULT 0` | `CHECK (v ≥ 0)` |
| `calories_consumed` | `numeric(9,2)` | NN, `DEFAULT 0` | `CHECK (v ≥ 0)` |
| `calories_burned_estimated` | `numeric(9,2)` | NN, `DEFAULT 0` | `CHECK (v ≥ 0)` |
| `proteins` | `numeric(9,2)` | NN, `DEFAULT 0` | `CHECK (v ≥ 0)` |
| `carbohydrates` | `numeric(9,2)` | NN, `DEFAULT 0` | `CHECK (v ≥ 0)` |
| `fats` | `numeric(9,2)` | NN, `DEFAULT 0` | `CHECK (v ≥ 0)` |
| `water_ml` | `integer` | NN, `DEFAULT 0` | `CHECK (v ≥ 0)` |
| `activity_minutes` | `integer` | NN, `DEFAULT 0` | `CHECK (v ≥ 0)` |
| `updated_at` | `timestamptz` | NN | |

**`UNIQUE (user_id, summary_date)` — c'est la clé de l'idempotence.** Le
recalcul s'écrit en un `INSERT … ON CONFLICT (user_id, summary_date) DO UPDATE`
dans une transaction, les valeurs étant **entièrement recalculées** depuis les
sources. Jamais d'incrément : un recalcul lancé deux fois donne exactement le
même résultat (§5.19).

Sources du recalcul, et elles seules :
- `meal_items` des `meals` dont **`status = 'confirmed'`** ;
- `activity_sessions` ;
- `water_intake`.

**`detected_foods` n'est jamais une source.** C'est l'interdit explicite du
§5.19, et il est structurellement respecté puisqu'un repas non confirmé n'a pas
de `meal_items`.

> `created_at` est absent, conformément au cahier des charges, qui ne liste que
> `updated_at` pour cette table. Une ligne de synthèse n'a pas d'histoire
> propre : elle est le reflet d'autres tables. Signalez-le si vous le voulez
> malgré tout.

### Module H — Notifications

#### 20. `notifications`
| Colonne | Type | Contraintes | Note |
|---|---|---|---|
| `id` | `uuid` | PK | |
| `user_id` | `uuid` | FK → `users` CASCADE, NN | |
| `title` | `text` | NN | `CHECK (length between 1 and 150)` |
| `message` | `text` | NN | |
| `notification_type` | `notification_type` | NN | |
| `is_read` | `boolean` | NN, `DEFAULT false` | |
| `created_at` | `timestamptz` | NN | |
| `read_at` | `timestamptz` | nullable | |

`CHECK ((is_read = false AND read_at IS NULL) OR (is_read = true AND read_at IS NOT NULL))`
— les deux colonnes ne peuvent pas se contredire.

Index partiel `(user_id, created_at DESC) WHERE is_read = false` : le compteur
de notifications non lues est la requête la plus fréquente de l'application.

Rien n'empêche l'ajout ultérieur d'un envoi push : aucune colonne de cette
table ne suppose un canal de distribution.

---

## 5. Politique de suppression

| Relation | Action | Raison |
|---|---|---|
| `users` → profil, paramètres, objectifs, consentements, allergies, repas, séances, recommandations, poids, hydratation, résumés, notifications | **CASCADE** | Ces données n'ont aucun sens sans leur compte. Nécessaire au droit à l'effacement |
| `meals` → `meal_items`, `meal_images`, `ai_analyses` | **CASCADE** | Idem |
| `meal_images` → `ai_analyses` | **CASCADE** | Une analyse sans son image n'est pas réanalysable |
| `ai_analyses` → `detected_foods` | **CASCADE** | |
| `food_categories` → `food_items` | **RESTRICT** | Supprimer une catégorie ne doit pas détruire des aliments |
| `food_items` → `meal_items` | **RESTRICT** | **Protège l'historique nutritionnel de l'utilisateur** |
| `activities` → `activity_sessions` | **RESTRICT** | Idem pour l'historique d'activité |
| `food_items` → `detected_foods` | **SET NULL** | Une détection non confirmée n'est pas un fait historique |
| `meals` → `recommendations` | **SET NULL** | Le conseil garde son sens sans le repas |

### Effacement d'un compte — **tranché** (D-014)

Deux voies étaient proposées ici. Le propriétaire du projet a retenu la
**suppression réelle** le 8 décembre 2026.

| Voie | Retenue ? |
|---|---|
| **Anonymisation** — `users.status = 'deleted'`, e-mail et profil écrasés, `meals` conservés sans rattachement nominatif | non : laisse des données de santé en base |
| **Suppression réelle** — `DELETE FROM users`, cascade complète, dans la transaction portant `SET LOCAL smartnutri.effacement_compte = 'on'` (§1.3) | **oui** |

```sql
BEGIN;
  SET LOCAL smartnutri.effacement_compte = 'on';
  DELETE FROM users WHERE id = $1;
COMMIT;
```

La cascade est vérifiée par test pour les quatre tables de l'étape 5 —
`user_profiles`, `user_settings`, `user_allergies`, `user_consents` — ainsi que
pour `refresh_tokens` (étape 4).

**Reste à traiter à l'étape 7 :** les photos du stockage S3 doivent être
supprimées **dans la même opération logique**, la base ne pouvant pas les
effacer. `meal_images.storage_key` est la seule trace permettant de les
retrouver, et elle disparaît avec la cascade : l'ordre est donc contraint —
lire les clés, supprimer les objets, puis supprimer le compte.

**Aucune route n'expose encore l'effacement du compte.** L'étape 5 livre
`DELETE /users/me/profile`, qui efface les seules informations personnelles et
conserve le compte. Voir D-016.

---

## 6. Récapitulatif des index

| Table | Index | Finalité |
|---|---|---|
| `users` | `UNIQUE (lower(email))` | Unicité insensible à la casse |
| `user_goals` | `UNIQUE (user_id) WHERE status='active'` | Un seul objectif actif |
| `user_consents` | `(user_id, consent_type, granted_at DESC)` | Lecture de l'état courant |
| `user_allergies` | `UNIQUE (user_id, lower(allergy_name))` | Pas de doublon d'allergène |
| `food_items` | `UNIQUE (lower(name), lower(source))` | Unicité par référentiel — **modifié à l'étape 6**, voir §12 |
| `food_items` | `GIN (sans_accent(name) gin_trgm_ops)` | Recherche textuelle — **modifié à l'étape 6**, voir §12 |
| `food_items` | `(category_id)` | Navigation par catégorie |
| `meals` | `(user_id, meal_date DESC)` | Écran d'historique |
| `meals` | `(user_id, status) WHERE status <> 'confirmed'` | Repas en attente |
| `meal_items` | `(meal_id)` | Chargement d'un repas |
| `meal_images` | `(meal_id)`, `UNIQUE (storage_key)`, `UNIQUE (id, meal_id)` | Dont la clé candidate de la FK composite |
| `ai_analyses` | `(meal_image_id)`, `(meal_id)` | |
| `ai_analyses` | `UNIQUE (meal_image_id) WHERE status IN ('pending','processing')` | **Anti-double-traitement** |
| `detected_foods` | `(analysis_id)` | |
| `activity_sessions` | `(user_id, performed_at DESC)`, `(activity_id)` | |
| `recommendations` | `(user_id, created_at DESC)`, `(user_id) WHERE status='new'` | |
| `weight_records` | `(user_id, recorded_at DESC)` | |
| `water_intake` | `(user_id, consumed_at DESC)` | |
| `daily_summaries` | **`UNIQUE (user_id, summary_date)`** | **Idempotence du recalcul** |
| `notifications` | `(user_id, created_at DESC) WHERE is_read = false` | Compteur de non-lues |

Extensions PostgreSQL requises : **`pg_trgm`**, activée par la migration
initiale, et **`unaccent`**, activée par la migration de l'étape 6 avec la
fonction `sans_accent()` qui l'enveloppe (§12).

---

## 7. Écarts par rapport au cahier des charges

Aucune table n'a été supprimée, fusionnée ou renommée. Les 20 tables du §5
sont présentes avec leurs noms exacts.

> **Tous les ajouts ci-dessous ont été validés le 2026-12-08**, point 5 inclus
> (un seul objectif actif à la fois). Les ajouts 8 et 9 sont apparus pendant
> l'implémentation, après cette validation : ils sont signalés comme tels.

| # | Ajout | Raison |
|---|---|---|
| 1 | Valeurs d'énumération pour `meal_status` et `image_processing_status` | Le cahier des charges n'en imposait pas la liste. Rend le flux du §7 lisible dans la base, et distingue mécaniquement un repas confirmé d'un repas en attente |
| 2 | `UNIQUE (id, meal_id)` sur `meal_images` | Clé candidate **indispensable** à la FK composite qui satisfait votre condition du point 4 |
| 3 | Déclencheur append-only sur `user_consents` | Votre point 3 : « prévoir les protections nécessaires » |
| 4 | Index partiel anti-double-analyse | §8 : « protection contre les traitements en double » |
| 5 | Index partiel « un seul objectif actif » | Non demandé explicitement. **À confirmer** : acceptez-vous un seul objectif actif à la fois ? |
| 6 | Extension `pg_trgm` | Recherche d'aliments de l'étape 6 |
| 7 | `recommendations.reason` en **NOT NULL** | Le cahier des charges ne le précisait pas. Un conseil sans motif n'est pas vérifiable |
| **8** | Second déclencheur `BEFORE TRUNCATE` sur `user_consents` | **Ajouté pendant l'implémentation.** Un `TRUNCATE` ne déclenche pas les déclencheurs de ligne : il aurait vidé la table en contournant toutes ses protections. C'est un renforcement de l'ajout 3, pas un mécanisme nouveau |
| **9** | Échappatoire d'effacement limitée au `DELETE` | **Resserré pendant l'implémentation.** Le drapeau `smartnutri.effacement_compte` n'autorise plus l'`UPDATE` : l'effacement d'un compte n'a jamais besoin de modifier une ligne de consentement, et une échappatoire plus large serait une faille plus large |

---

## 8. Preuves d'exécution

Tous les mécanismes ci-dessous ont été exécutés sur `smartnutri_test`
(PostgreSQL 18.7) le 2026-12-08, dans un schéma `essai` supprimé ensuite.

| Mécanisme | Vérification | Résultat |
|---|---|---|
| `uuidv7()` natif | version, horodatage, croissance | ✅ version 7, horodatage extractible, `a < b` |
| FK composite | insertion cohérente | ✅ acceptée |
| FK composite | insertion incohérente | ✅ **refusée** par PostgreSQL |
| Append-only | 3 consentements successifs | ✅ acceptés |
| Append-only | `UPDATE` | ✅ **refusé** |
| Append-only | `DELETE` | ✅ **refusé** |
| Append-only | état courant = dernier enregistrement | ✅ conforme à votre exemple |
| Effacement | cascade **sans** drapeau | ✅ **refusée** |
| Effacement | cascade **avec** `SET LOCAL` | ✅ autorisée, 0 ligne restante |
| Effacement | fuite du drapeau hors transaction | ✅ aucune |
| `numeric(7,2)` | maximum | ✅ 99 999,99 |
| `numeric(7,2)` | dépassement | ✅ **erreur franche**, pas de troncature |
| `numeric` vs `float` | `0.1 + 0.2 = 0.3` | ✅ `numeric` vrai, `float` **faux** |
| Calcul nutritionnel | 180 g × 239 kcal/100 g | ✅ 430,20 |

---

## 9. Décisions prises

Les quatre points en suspens ont été tranchés le **2026-12-08** par le
responsable projet.

| # | Question | Décision |
|---|---|---|
| 1 | ORM : Prisma ou TypeORM ? | **TypeORM.** Les étapes 1 et 2 restent valides (D-001) |
| 2 | Les 7 ajouts du §7, dont « un seul objectif actif » | **Validés en bloc** |
| 3 | Effacement d'un compte | **Suppression réelle** (D-014) |
| 4 | `daily_summaries` sans `created_at` | **Confirmé** |

## 10. État d'exécution

Le modèle est désormais **implémenté et vérifié**, et non plus seulement
conçu.

| Livrable | État |
|---|---|
| 20 entités TypeORM | `src/modules/*/entities/*.entity.ts` |
| 16 types enum | `src/modules/*/*.enums.ts` |
| Migration initiale | `src/database/migrations/1796702265124-SchemaInitial.ts` |
| Appliquée sur `smartnutri_dev` | oui |
| Appliquée sur `smartnutri_test` | oui |
| Réversibilité de `down()` | vérifiée : 0 table, 0 type enum, fonction du déclencheur supprimée, puis migration rejouée |
| Tests de structure | `test/schema.e2e-spec.ts` — 56 tests |
| Tests de comportement | `test/contraintes.e2e-spec.ts` — 70 tests |

**Avertissement opérationnel important** — voir D-013 : relancé sur une base
déjà migrée, `typeorm migration:generate` produit une migration qui
**supprime** la clé étrangère composite et trois index sur expression, parce
qu'il ne sait pas les lire dans les entités. Toute migration générée doit être
relue. `test/schema.e2e-spec.ts` échoue si l'un de ces objets disparaît.

---

## 11. Ajout de l'étape 4 : `refresh_tokens`

Le modèle du §5 compte 20 tables. L'étape 4 en ajoute **une 21ᵉ**, sans
toucher aux autres. La justification complète est en **D-015** ; voici sa
place dans le modèle.

### Structure

| Colonne | Type | Contraintes |
|---|---|---|
| `id` | `uuid` | clé primaire, défaut `uuidv7()` |
| `user_id` | `uuid` | `fk_refresh_tokens_user` → `users(id)` **ON DELETE CASCADE** |
| `family_id` | `uuid` | la lignée : une par connexion |
| `token_hash` | `varchar(64)` | **unique**, SHA-256 hexadécimal du jeton |
| `expires_at` | `timestamptz` | |
| `revoked_at` | `timestamptz` | nullable |
| `revoked_reason` | `refresh_token_revocation_reason` | nullable |
| `created_at` | `timestamptz` | défaut `now()` |

**Type enum ajouté** (le 17ᵉ) : `refresh_token_revocation_reason` —
`rotated`, `logout`, `reuse_detected`, `account_erasure`.

### Contraintes `CHECK`

| Nom | Règle | Pourquoi |
|---|---|---|
| `ck_refresh_tokens_revocation_coherente` | `revoked_at` et `revoked_reason` sont tous deux nuls, ou tous deux renseignés | Une révocation sans raison empêcherait de distinguer une rotation normale d'un vol détecté. |
| `ck_refresh_tokens_expiration` | `expires_at > created_at` | Un jeton expirant avant sa création n'a aucun sens, et serait invisible à la lecture. |

### Index

| Index | Portée |
|---|---|
| `idx_refresh_tokens_token_hash` | unique — la recherche à chaque rotation |
| `idx_refresh_tokens_user_id` | les jetons d'un compte |
| `idx_refresh_tokens_family_id` | fermeture d'une lignée entière |
| `idx_refresh_tokens_actifs` | **partiel**, `WHERE revoked_at IS NULL` — le 6ᵉ index partiel du schéma |

### Conséquences sur les totaux du modèle

| Compte | Étape 3 | Étape 4 |
|---|---|---|
| Tables | 20 | **21** |
| Types enum | 16 | **17** |
| Clés étrangères | 21 | **22** |
| Index partiels | 5 | **6** |

Ces quatre nombres sont vérifiés par `test/schema.e2e-spec.ts`. Les
assertions de l'étape 3 n'ont pas été affaiblies : la liste attendue a été
étendue explicitement, dans une constante `TABLES_TECHNIQUES` distincte des 20
officielles, de sorte qu'une 22ᵉ table non déclarée ferait toujours échouer le
test.

### Ce qui n'est délibérément pas stocké

Ni adresse IP, ni agent utilisateur. Voir D-015 : ce sont des données
personnelles que le cahier des charges ne demande pas d'exploiter, et le §9
impose de protéger les informations personnelles — ne pas les collecter est
plus sûr que les protéger.

---

## 12. Modifications de l'étape 6 : les index de recherche du catalogue

L'étape 6 **ne crée aucune table**. Elle modifie deux index de `food_items`,
ajoute une extension et une fonction. Migration
`1796720487110-CatalogueRecherche.ts`. La justification complète est en
**D-017** ; voici l'état du modèle après son application.

### Extension et fonction ajoutées

| Objet | Rôle |
|---|---|
| `CREATE EXTENSION unaccent` | Replie les diacritiques, les ligatures (`œ` → `oe`) et l'apostrophe typographique (`’` → `'`) |
| `FUNCTION sans_accent(text) RETURNS text` | Enveloppe `IMMUTABLE STRICT PARALLEL SAFE` de `unaccent` |

L'enveloppe est **indispensable** : `unaccent(text)` est déclarée `STABLE`,
donc inutilisable dans une expression d'index. Son corps doit nommer le
dictionnaire **et le qualifier par son schéma**, parce que PostgreSQL restreint
le `search_path` quand il planifie une expression d'index :

```sql
SELECT public.unaccent('public.unaccent'::regdictionary, texte)
```

### Index modifiés

| Index | Avant (étape 3) | Après (étape 6) |
|---|---|---|
| `food_items_name_trgm` | `GIN (name gin_trgm_ops)` | `GIN (sans_accent(name) gin_trgm_ops)` |
| `food_items_name_source_unique` | `UNIQUE (lower(name), source)` | `UNIQUE (lower(name), lower(source))` |

Le premier rend la recherche insensible aux accents **dans les deux sens** :
« creme » trouve « Crème », et « Crème » trouve « Crème ». La condition de la
requête doit employer **exactement** l'expression de l'index — `sans_accent(name)`
— sinon l'index est ignoré et la requête dégénère en parcours complet.

Le second corrige un défaut : la **source** restait sensible à la casse, donc
« CIQUAL » et « ciqual » créaient deux fiches du même aliment.

### Ce que l'index sert, et comment c'est prouvé

Le même index `gin_trgm_ops` sert les deux chemins de recherche :

| Chemin | Opérateur | Activé |
|---|---|---|
| fragment | `ILIKE '%…%'` | toujours |
| approchant | `%>` (`word_similarity`) | à partir de 4 caractères |

Sur un catalogue d'essai de neuf lignes, PostgreSQL choisira **toujours** le
parcours séquentiel : il est moins coûteux. Un `EXPLAIN` nu ne prouverait donc
rien. Les deux tests correspondants posent `SET LOCAL enable_seqscan = off`
dans une transaction — ce qui ne force pas l'index mais le rend préférable
**s'il est utilisable** — et vérifient que le plan nomme
`food_items_name_trgm`. Si l'expression du filtre cessait de correspondre à
celle de l'index, le plan resterait un parcours séquentiel et le test
échouerait.

### Écriture du catalogue

Aucune route d'écriture. `food_categories` et `food_items` n'ont pas de
`user_id` : une route protégée par le seul garde global serait ouverte à tout
compte authentifié, et `users` n'a pas de colonne de rôle (D-017, point 1).
L'alimentation se fait par `npm run catalogue:import -- <fichier.json>`, en une
transaction, avec `ON CONFLICT (lower(name), lower(source)) DO UPDATE` — donc
rejouable sans créer de doublon.

`name` et `source` ne sont **pas** réécrits par la clause `DO UPDATE` : un
import en majuscules ne doit pas défigurer un libellé affiché à l'utilisateur.

## 13. L'étape 7 et le stockage : ce que `meal_images` contient, et ce qui vit ailleurs

Aucune migration n'a été ajoutée à l'étape 7 : les trois tables `meals`,
`meal_items` et `meal_images` existent depuis l'étape 3, telles que le §5 les
décrit. Cette section documente le **lien** entre une ligne et l'objet stocké,
qui n'apparaît dans aucun schéma SQL.

### `meal_images` ne contient pas d'image

| Colonne | Rôle |
|---|---|
| `storage_key` | la clé de l'objet dans le seau — **pas** les octets |
| `mime_type` | le type **déduit des octets**, jamais celui annoncé par le client |
| `file_size` | la taille réelle, bornée par `ck_meal_images_file_size` |
| `processing_status` | `uploaded` à l'envoi ; l'étape 8 fera évoluer cette valeur |

Le §9 l'impose : « Les images ne doivent pas être stockées directement dans
PostgreSQL. » Les octets vivent dans un seau compatible S3 (MinIO en
développement), et la base ne garde qu'un pointeur.

### La forme de la clé, et ce qu'elle n'apprend pas

```
meals/<meal_id>/<16 octets d'aléa en hexadécimal>.<extension>
```

L'identifiant de l'**utilisateur** n'y figure pas : une clé qui fuite ne doit
rien apprendre sur qui que ce soit. L'aléa n'a pas besoin d'être secret —
l'accès passe par une URL signée — mais il coûte une ligne et ferme une classe
d'erreurs : deux envois simultanés sur le même repas ne peuvent pas produire la
même clé, donc aucun n'écrase l'autre dans le seau. L'index unique sur
`storage_key` le garantirait en base, mais l'objet, lui, aurait déjà été
remplacé.

### `ON DELETE CASCADE` ne sait rien du seau

C'est le point à retenir de cette étape. La chaîne
`users → meals → meal_images` efface les **lignes**, et laisse les **objets**
intacts. L'application relève donc les `storage_key` **avant** le `DELETE`, puis
retire les objets.

Deux conséquences, vérifiées par des tests :

- un repas supprimé fait réellement disparaître ses objets du seau ;
- un objet que le seau refuse n'empêche **pas** la suppression du repas. Il est
  journalisé comme orphelin. L'utilisateur doit pouvoir effacer ses données
  malgré un incident de stockage.

L'effacement d'un **compte** passe par la même chaîne. Le balayage des objets
correspondants n'est pas encore branché sur cette route (étape 5) : c'est un
écart connu, inscrit dans D-018.

### La cohérence des bornes entre le code et la base

`MEAL_IMAGE_MAX_FILE_SIZE` (15 728 640 octets) apparaît en trois endroits : la
limite de `multer` sur la route, une garde dans le service, et le CHECK
`ck_meal_images_file_size` en base. Si ces valeurs divergeaient, la base
refuserait un fichier que l'API a accepté, et l'utilisateur recevrait une 500.

Un test lit `pg_get_constraintdef` et vérifie que la définition du CHECK
contient bien la constante du code. Il échoue si l'une des deux change sans
l'autre.

### Le calcul nutritionnel est figé, et c'est voulu

`meal_items` recopie les valeurs calculées au moment de l'ajout, plutôt que de
les recalculer depuis `food_items` à chaque lecture. Le catalogue est mutable :
si une fiche est corrigée, un repas déjà enregistré doit garder ce qui a été
mangé. Le détail du raisonnement est dans D-018, point 6.

## 14. L'étape 8 : ce que les deux tables de l'IA portent, et ce qu'elles ne portent pas

Aucune migration non plus à l'étape 8 : `ai_analyses` et `detected_foods`
existent depuis l'étape 3, avec leurs contraintes. Cette section documente
comment l'étape 8 les **utilise**, et deux garanties qui ne se lisent pas dans
un schéma.

### `ai_analyses` : une ligne par **tentative**

| Colonne | Rôle à l'étape 8 |
|---|---|
| `model_name`, `model_version` | lus **sur le fournisseur**, jamais fournis par le client |
| `status` | traverse réellement `pending` → `processing` → `completed`/`failed` |
| `confidence_score` | confiance globale, nulle si le moteur n'en produit pas |
| `result_summary` | la réponse **brute** du moteur, en `jsonb` |
| `error_message` | renseigné si et seulement si `failed`, **sans aucune URL** |
| `analyzed_at` | date de fin, succès ou échec |

Une réanalyse **crée une ligne** et laisse la précédente intacte. C'est ce que
le §8 demande, et c'est pourquoi aucune route ne modifie ni ne supprime une
analyse.

`result_summary` n'est **pas** une source de statistiques : seules les lignes de
`meal_items`, confirmées, le sont. Elle sert à rejouer une interprétation sans
redemander l'analyse, et à voir un écart entre ce que le moteur a renvoyé et ce
que l'application en a tiré.

### Les deux garanties qui viennent de la base, et non du code

**La cohérence image / repas**, par une clé étrangère composite :

```sql
FOREIGN KEY (meal_image_id, meal_id)
  REFERENCES meal_images (id, meal_id) ON DELETE CASCADE
```

Sans elle, `meal_image_id` et `meal_id` pourraient désigner deux repas
différents. C'est plus solide qu'une vérification applicative : la garantie
tient aussi pour une requête écrite à la main, un script d'import ou une
migration future.

**La protection contre le double traitement**, par un index unique **partiel** :

```sql
CREATE UNIQUE INDEX ai_analyses_une_seule_en_cours
  ON ai_analyses (meal_image_id)
  WHERE status IN ('pending', 'processing');
```

Une seule analyse *en cours* par image. Une fois `completed` ou `failed`, la
ligne quitte l'index et une nouvelle devient possible : **la réanalyse reste
permise, seul le traitement simultané est bloqué.** Un « lire puis écrire »
applicatif laisserait une fenêtre où deux requêtes passeraient toutes les deux ;
vérifié par un test qui envoie cinq requêtes en parallèle — une seule analyse est
créée.

### `detected_foods` : un résultat brut, jamais une statistique

`food_item_id` est **nullable**, et le reste dans deux cas différents :

1. aucune fiche du catalogue ne correspond à l'étiquette du moteur ;
2. **plusieurs** fiches correspondent aussi bien, donc aucune n'est retenue.

Le second cas est le plus important, et il est documenté en détail dans D-019,
point 6 : « riz » désigne aussi bien « Riz blanc cuit » que « Riz au lait ».

`ON DELETE SET NULL` et non `RESTRICT` : contrairement à une ligne de repas
confirmée, une détection n'est pas un fait historique de consommation. Perdre
son lien au catalogue est acceptable ; bloquer le nettoyage du catalogue à cause
d'une détection jamais validée ne le serait pas.

Aucune colonne de cette table n'alimente `daily_summaries`, et c'est structurel :
le recalcul du résumé quotidien lira `meal_items`. Les détections survivent
intactes à la confirmation, y compris celles que l'utilisateur a rejetées.

### Le cycle de vie du repas, enfin complet

```
draft ──analyse lancée──> analyzing ──succès──> pending_confirmation
  ^                           │                        │
  └────── échec ──────────────┘                 confirmation
                                                       │
                                                       v
                                                   confirmed
```

Deux détails qui ont demandé une décision :

- un **échec** ramène le repas au statut qu'il avait **avant** l'analyse, et non
  à `draft` d'office : s'il était déjà en attente de confirmation grâce à une
  analyse précédente réussie, le ramener à `draft` effacerait ce fait et
  laisserait des détections exploitables dans un repas qui prétend n'avoir rien ;
- `analyzing` et `pending_confirmation` ne sont **jamais** demandables par le
  client (étape 7, D-018 point 7). Les transitions internes passent par une
  méthode distincte, conditionnelle au statut courant.

### Les allergies : une jointure, et une limite mesurée

Les alertes sont calculées **à la lecture**, par une jointure entre
`detected_foods` et `user_allergies`, avec la même mécanique que la recherche du
catalogue (`sans_accent` + `%>`). Rien n'est stocké : une allergie déclarée après
coup s'applique donc aux analyses passées.

La limite est inscrite dans D-019, point 9, et elle est chiffrée :
`word_similarity('lait', 'creme fraiche epaisse')` vaut **0,000**. Le
rapprochement par le nom ne trouve l'allergène que si le nom le porte. Lever
cette limite demanderait une table de composition en allergènes, que
`food_items` n'a pas.

---

## 15. L'étape 9 : les deux tables d'activité, sans une ligne de migration

### Rien n'a changé dans le schéma

| Vérification | Résultat |
|---|---|
| Tables | **21**, inchangé |
| Migrations | **aucune nouvelle** |
| Colonnes ajoutées | aucune |
| Index ajoutés | aucun |

Les deux tables avaient été préparées à l'étape 3 avec le calcul de l'étape 9 en
vue. Trois choix faits alors se sont révélés être exactement ce qu'il fallait :

| Choix de l'étape 3 | Ce qu'il a permis à l'étape 9 |
|---|---|
| `calories_burned_estimated` et non `calories_burned` | Le nom porte l'avertissement du §5.15. Un développeur qui lit `calories_burned` suppose une mesure ; personne ne le suppose en lisant ce nom-là. |
| La colonne est **nullable** | Sans relevé de poids, l'estimation est absente. Une colonne `NOT NULL` aurait forcé à inventer une valeur par défaut. |
| `performed_at` en `timestamptz` et non `date` | Les bornes de l'historique sont des instants non ambigus. Avec un `date`, le serveur aurait dû choisir un fuseau pour tout le monde. |
| `ON DELETE RESTRICT` vers `activities` | Supprimer une activité du catalogue ne peut pas trouer l'historique d'un utilisateur. Vérifié par un test. |

### Les colonnes effectivement utilisées

`activities` — `name` (unique, **sensible à la casse**), `description`,
`category` (texte libre, pas d'énumération), `intensity` (enum `intensity`),
`created_at`. Aucun `user_id` : donnée de référence partagée, comme
`food_categories`.

`activity_sessions` — `user_id`, `activity_id`, `duration_minutes` (`smallint`,
CHECK 1–1440), `calories_burned_estimated` (`numeric(8,2)`, nullable, CHECK ≥ 0),
`performed_at` (`timestamptz`), `notes`, `created_at`.

### Le calcul, et la vérification de capacité

    calories_burned_estimated = round(MET × poids_kg × (durée_minutes / 60), 2)

Le pire cas autorisé par les deux CHECK — 24 heures d'activité intense à 500 kg,
les deux bornes extrêmes — a été mesuré en base :

    SELECT (7.0 * 500.00 * (1440::numeric / 60))::numeric(8,2);  -- 84000.00

Le plafond de `numeric(8,2)` est 999999.99. La colonne ne peut donc pas déborder
sur une saisie que le schéma accepte.

### Une table lue sans être déclarée : `weight_records`

L'estimation lit `weight_records` par une sous-requête SQL, sans dépôt TypeORM.
L'entité n'est **pas** déclarée dans `ActivitiesModule.forFeature` : aucun dépôt
n'est injecté, et la déclarer suggérerait que ce module écrit dans cette table.
Elle appartient au module des utilisateurs, et ses routes d'écriture arrivent à
l'étape 11.

Le relevé retenu est **le plus proche dans le temps de la séance**, dans les deux
sens — voir D-020 §4 pour les trois règles envisagées et la raison du choix.

### Ambiguïté de type rencontrée, et mesurée

L'insertion utilise la durée **deux fois** : comme valeur de la colonne
`duration_minutes` (un `smallint`) et comme opérande du calcul (un `numeric`).
PostgreSQL déduit le type d'un paramètre une seule fois pour toute l'instruction
et refusait la requête :

    error: inconsistent types deduced for parameter $3

Les deux usages portent donc leur cast explicite : `$3::smallint` pour la
colonne, `$3::numeric` dans la formule. Même correction dans la modification.

### Un constat sur la suppression d'un compte

Le `fk_activity_sessions_user` est bien en `CASCADE` — vérifié dans
`pg_constraint`, `confdeltype = 'c'`. Mais ce comportement **n'est pas
exerçable** : supprimer un compte entraîne la suppression de ses lignes de
`user_consents`, et le déclencheur « ajout seul » de l'étape 5 la refuse. Or
l'inscription exige les deux consentements, donc tout compte en possède.

Mesuré en base :

    DELETE FROM users WHERE id = <un compte quelconque>;
    -- ERROR: La table user_consents est en ajout seul : DELETE refusé

**Aucun compte ne peut aujourd'hui être supprimé, ni par l'API — qui n'a pas de
route d'effacement — ni en SQL.** C'est la rencontre de deux décisions prises
séparément (le journal de consentement en ajout seul, D-016 ; l'effacement réel
annoncé en D-014) et qui ne sont pas compatibles en l'état. Un test de l'étape 9
fige ce constat pour qu'il ne se perde pas.

## 16. L'étape 10 : deux tables déjà en place, et ce qu'on y lit vraiment

Aucune migration. `user_goals` et `recommendations` sont créées par la
migration initiale de l'étape 3 ; l'étape 10 ne fait que s'en servir. Le compte
reste à **21 tables** et **3 migrations**, vérifié par un test.

### Ce que les contraintes de `user_goals` font réellement

| Contrainte | Ce qu'elle refuse | Éprouvée par |
|---|---|---|
| `user_goals_un_seul_actif` | Un second objectif `active` pour le même utilisateur. Index unique **partiel** : plusieurs objectifs clôturés coexistent sans problème. | Insertion SQL directe, hors API |
| `ck_user_goals_target_calories` | Une cible hors 500–10 000 kcal | Insertion SQL directe |
| `ck_user_goals_periode` | `end_date` antérieure à `start_date` | Insertion SQL directe |

L'index partiel est le point à retenir : c'est lui qui permet au §5.3 d'être
tenu — « prévoir plusieurs objectifs historiques par utilisateur » — tout en
bornant à un ce qui est actif. Un index unique ordinaire sur `(user_id)`
interdirait l'historique.

### Les dates sont rendues en texte, et c'est une correction

`start_date` et `end_date` sont de type `date`. Le pilote `pg` en fait un objet
`Date` JavaScript, que la sérialisation JSON ramène ensuite à un instant UTC —
et le jour peut glisser d'un cran selon le fuseau du serveur.

La sélection commune du service lit donc `g.start_date::text` et
`g.end_date::text`. Un test envoie `2026-12-01` et vérifie que l'API rend
exactement `2026-12-01`.

### Les sept tables que le moteur lit, et les deux qu'il ignore

La requête d'observations lit : `meals` et `meal_items` (seulement les repas
**confirmés**), `activity_sessions`, `water_intake`, `user_goals`,
`user_allergies`, `ai_analyses`, et `users` pour l'âge du compte.

Elle ne lit **jamais** `food_items.name`. C'est la garantie structurelle
décrite en D-021 §9 : le moteur ne connaît aucun nom d'aliment, donc il ne peut
en suggérer aucun. `recommendations.module.ts` ne déclare que l'entité
`Recommendation` dans `forFeature`, parce que tout le reste passe par du SQL
écrit à la main — un `Repository` par table lue donnerait l'illusion d'un accès
objet là où il n'y en a pas.

### `water_intake` est lue avant d'avoir une route

La table existe depuis l'étape 3, mais aucune route n'y écrit : c'est l'étape
11. La règle R3 la lit donc, et se tait toujours en production tant que la
table reste vide. Les tests y insèrent en SQL, faute d'autre moyen de fabriquer
un historique d'hydratation.

Même situation, pour la même raison, que `weight_records` à l'étape 9.

### `recommendations.meal_id` : une colonne renseignable que rien ne renseigne

Le `ON DELETE SET NULL` est éprouvé par un test : supprimer un repas met
`meal_id` à `null` et **laisse le conseil intact**, texte et motif compris. Un
conseil garde son sens sans le repas, parce qu'il porte ses propres chiffres
dans `reason`.

Aucune des cinq règles ne remplit cette colonne aujourd'hui : elles portent
toutes sur des agrégats de période. La colonne attend une règle qui porterait
sur un repas précis.

## 17. L'étape 11 : trois tables déjà en place, et la question du fuseau tranchée

Aucune migration. `weight_records`, `water_intake` et `daily_summaries` sont
créées par la migration initiale de l'étape 3. Le compte reste à **21 tables**
et **3 migrations**, vérifié par deux tests dans les deux bases.

### Ce que les contraintes font réellement

| Contrainte | Ce qu'elle refuse | Éprouvée par |
|---|---|---|
| `ck_weight_records_weight_kg` | Un poids hors 20–500 kg | Insertion SQL directe |
| `ck_water_intake_quantity_ml` | Une prise hors 1–5 000 ml | Insertion SQL directe |
| `daily_summaries_user_date_unique` | Un second résumé pour la même journée | Insertion SQL directe |
| `ck_daily_summaries_*` (huit) | Un cumul négatif | Insertion SQL directe, colonne par colonne |

L'index unique est le point à retenir : c'est lui qui rend l'idempotence
possible, en permettant d'écrire le recalcul en une seule instruction
`INSERT ... ON CONFLICT DO UPDATE`. Sans lui, il faudrait supprimer puis
réinsérer, et il existerait un instant où la ligne du jour serait absente.

Les bornes de poids et de quantité sont **dupliquées dans les DTO**, comme
partout dans le projet : la base refuserait de toute façon, mais par une erreur
500 là où un 400 explicite est la bonne réponse. La contrainte reste le dernier
rempart, pas le premier.

### Ce qu'aucune contrainte n'empêche, délibérément

**Aucune unicité sur la date**, ni pour `weight_records`, ni pour
`water_intake`. Le §5.18 autorise explicitement plusieurs enregistrements
d'hydratation par jour, et le §5.17 interdit d'imposer une fréquence de pesée.
Deux prises identiques à la même seconde sont donc deux lignes : le serveur ne
peut pas distinguer un double clic d'un second verre, et se tromper signifierait
perdre une saisie.

### Les trois sources d'un résumé, et les deux tables qui n'en sont pas

La requête d'agrégation lit `meals` (statut `confirmed` uniquement),
`meal_items`, `activity_sessions` et `water_intake`.

Elle ne lit **jamais** `detected_foods` — l'interdit du §9 sur les détections
non validées, tenu structurellement : un repas non confirmé n'a pas de
`meal_items`, donc il n'y a pas de filtre à oublier.

Elle ne lit **jamais** `weight_records` non plus. Le §5.19 ne met pas le poids
dans les colonnes de `daily_summaries`, et un relevé seul ne crée donc aucune
journée suivie. Les statistiques le lisent séparément.

### Le découpage journalier : trois types de temps, une seule décision

| Source | Type | Comment la journée est obtenue |
|---|---|---|
| `meals.meal_date` | `date` | Telle quelle. Le client a choisi le jour ; aucun fuseau n'intervient |
| `activity_sessions.performed_at` | `timestamptz` | Intervalle `[minuit UTC, minuit UTC + 1 jour[` |
| `water_intake.consumed_at` | `timestamptz` | Idem |

Le choix d'UTC est documenté en D-022 §1, avec sa limite : un verre bu à 00 h 30
à Paris est compté la veille. L'expression vit à un seul endroit,
`modules/tracking/jour.ts`, pour qu'un fuseau par utilisateur ne demande qu'une
seule modification — et une colonne sur `user_settings`, donc une migration.

L'intervalle est **fermé à gauche et ouvert à droite**. Avec deux bornes
fermées, un instant à minuit pile compterait deux fois, une dans chaque journée.
Deux tests le vérifient, à 00 h 00 00 s et à 23 h 59 59 s.

### `summary_date` est rendue en texte

Comme `start_date` et `end_date` des objectifs à l'étape 10, et pour la même
raison : le pilote `pg` fait d'une colonne `date` un objet `Date` JavaScript,
que la sérialisation JSON ramène à un instant UTC — et le jour peut glisser d'un
cran selon le fuseau du serveur. La sélection lit donc
`d.summary_date::text`.

### `daily_summaries` n'a pas de `created_at`

Conforme au §5.19, qui ne liste que `updated_at`, et validé explicitement le
2026-12-08. Une ligne de synthèse n'a pas d'histoire propre : elle est le reflet
d'autres tables à un instant donné, et la date qui compte est celle du dernier
recalcul. Un test vérifie à la fois l'absence du champ dans la réponse et
l'absence de la colonne dans `information_schema`.

### Les trois clés étrangères sont en CASCADE, et ce n'est pas exerçable

`fk_weight_records_user`, `fk_water_intake_user` et `fk_daily_summaries_user`
portent `confdeltype = 'c'` — vérifié dans `pg_constraint` par un test.
Supprimer un compte emporterait donc ses trois tables de suivi.

Mais **aucun compte ne peut aujourd'hui être supprimé** : le déclencheur
« ajout seul » de `user_consents`, posé à l'étape 5, refuse le DELETE, et
l'inscription exige les deux consentements. Constat mesuré et figé par un test à
l'étape 9 ; il reste ouvert.

## 18. L'étape 12 : une table déjà en place, et deux CHECK qui empêchent l'incohérence

Aucune migration. `notifications` est créée par la migration initiale de
l'étape 3. Le compte reste à **21 tables** et **3 migrations**, vérifié par deux
tests dans les deux bases.

### Ce que les contraintes font réellement

| Contrainte | Ce qu'elle refuse | Éprouvée par |
|---|---|---|
| `ck_notifications_title` | Un titre vide, ou de plus de 150 caractères | Insertion SQL directe |
| `ck_notifications_lecture_coherente` | `is_read = true` sans `read_at`, et `read_at` sans `is_read` | Insertion SQL directe, les deux sens |
| `fk_notifications_user` | Une notification sans destinataire | Schéma, `confdeltype = 'c'` |

Le second CHECK est le plus utile des deux. Sans lui, une notification pourrait
être marquée lue sans date de lecture, ou porter une date de lecture tout en
étant non lue : les deux cas rendraient le compteur de non-lues et l'historique
de lecture incohérents, et **le défaut ne se verrait qu'à l'usage**, longtemps
après l'écriture fautive.

La borne de 150 caractères est la limite au-delà de laquelle un titre est tronqué
par les systèmes de notification. Elle est redite dans le code, en constante,
pour que le service puisse refuser un titre hors bornes **avant** l'insertion et
rendre un motif lisible plutôt qu'une violation de contrainte en 500.

### L'index partiel, et pourquoi il est partiel

```sql
CREATE INDEX idx_notifications_non_lues
    ON notifications (user_id, created_at)
 WHERE is_read = false;
```

Le compteur de non-lues est la requête la plus fréquente de l'application : elle
est posée à chaque ouverture d'écran. L'index ne contient que les lignes non
lues — une poignée par utilisateur — alors que la table grossit indéfiniment. Il
reste donc petit et tient en cache, quelle que soit la taille de l'historique.

Un test lit `pg_indexes` et vérifie la présence de la condition
`WHERE (is_read = false)` : un index devenu total aurait le même nom, les mêmes
colonnes, et ne tiendrait plus la promesse.

### `created_at` n'est jamais choisi par le client

Aucune route ne permet de fixer la date de création : la colonne porte son
`DEFAULT now()`, et la création est de toute façon interne. C'est la différence
avec `water_intake.consumed_at` ou `weight_records.recorded_at`, que
l'utilisateur renseigne parce qu'il décrit un événement **vécu** ; une
notification, elle, est produite au moment où elle est produite.

Le test de la fenêtre de dates antidate donc ses lignes par un `UPDATE` SQL
direct — ce que l'API ne permet pas, et c'est voulu.

### Les deux tables que l'étape lit, et celle qu'elle n'écrit pas

`NotificationsService` écrit dans `notifications` et lit
`user_settings.notifications_enabled`, par une requête SQL — sans déclarer
l'entité d'un autre module, même décision qu'aux étapes 9, 10 et 11.

Il ne lit **jamais** `user_consents`. Le consentement `push_notifications` ne
conditionne pas l'écriture d'une notification interne : c'est le revirement
documenté en D-023 §2, par rapport à ce que le commentaire de l'entité annonçait
à l'étape 3 — commentaire corrigé en conséquence.

### Le découpage journalier de l'historique est en UTC

Les bornes `from` et `to` de `GET /notifications` portent sur le **jour UTC** de
`created_at`, par la même fonction `fenetreDeJours` que les historiques de
l'étape 11. Même décision, même endroit, même limite — et elle se corrigerait au
même endroit.

### La clé étrangère est en CASCADE, et ce n'est toujours pas exerçable

`fk_notifications_user` porte `confdeltype = 'c'` — vérifié dans `pg_constraint`
par un test. Supprimer un compte emporterait donc ses notifications.

Mais **aucun compte ne peut aujourd'hui être supprimé** : le déclencheur
« ajout seul » de `user_consents`, posé à l'étape 5, refuse le DELETE, et
l'inscription exige les deux consentements. Quatrième étape de suite à constater
la même chose ; elle reste ouverte.

## 19. La correction des allergènes : deux tables, et la fin d'une ambiguïté

**Une migration**, `Allergenes1796908432574`, autorisée le 2026-12-10. Le projet
passe de 21 à **23 tables**, de 3 à **4 migrations**, de 17 à **18 types
énumérés**, et de 22 à **25 clés étrangères**. Aucune suppression, aucun
renommage, aucune colonne retirée.

### Pourquoi deux tables, et pas une colonne

L'idée simple — une colonne `allergenes text[]` sur `food_items` — aurait
échoué sur trois points :

1. aucune contrainte n'empêcherait d'écrire `Lait`, `lait` et `lactose` comme
   trois allergènes distincts ;
2. rien ne pourrait relier ce texte à ce que l'utilisateur a déclaré ;
3. le **niveau** de présence — contient / peut contenir — n'aurait nulle part
   où vivre.

### Ce que les contraintes font réellement

| Contrainte | Ce qu'elle refuse | Éprouvée par |
|---|---|---|
| `allergens_code_unique` | Deux références du même allergène | Index unique, vérifié au schéma |
| `ck_allergens_code` | Un code hors `^[a-z0-9-]{2,60}$` — donc `Milk` à côté de `milk` | CHECK |
| `food_item_allergens_unique` | La même fiche déclarant deux fois le même allergène, avec deux niveaux contradictoires | Insertion SQL directe |
| `ck_food_item_allergens_source` | Une source vide : une alerte doit être traçable | CHECK |
| `fk_food_item_allergens_item` (CASCADE) | Une composition orpheline, rattachable par erreur à un futur aliment | Suppression réelle d'une fiche |
| `fk_food_item_allergens_allergen` (RESTRICT) | La suppression d'un allergène encore déclaré par des fiches | `DELETE` réel, refusé |
| `fk_user_allergies_allergen` (RESTRICT) | La suppression d'un allergène encore déclaré par un utilisateur | idem |
| `allergen_presence` | Un niveau inventé, `absent` compris | Insertion SQL directe |

Le type énuméré n'a **que deux valeurs**, et c'est le point de conception le
plus important de la table : il n'existe pas de valeur « absent ». L'absence de
ligne ne veut pas dire « ne contient pas », elle veut dire « rien n'est
déclaré ». Une valeur « absent » finirait par être lue comme une garantie
d'innocuité, ce que le §9 interdit.

### La colonne qui porte le troisième état

```sql
ALTER TABLE food_items ADD COLUMN allergens_reviewed_at timestamptz;
```

| Lignes de composition | `allergens_reviewed_at` | Réponse de l'API |
|---|---|---|
| aucune | `NULL` | **composition inconnue** |
| aucune | renseignée | aucun allergène déclaré dans cette fiche |
| une ou plusieurs | renseignée | la liste et les niveaux |

`NULL` par défaut : toutes les fiches importées avant la migration sont donc
déclarées inconnues, ce qui est la vérité.

### `user_allergies` garde son texte libre

```sql
ALTER TABLE user_allergies ADD COLUMN allergen_id uuid;  -- nullable, RESTRICT
```

Le champ libre `allergy_name` est **conservé et jamais réécrit** : c'est la
déclaration de l'utilisateur, avec ses nuances. La colonne nouvelle porte le
lien vers la référence **quand le texte y correspond**, et reste `NULL` pour
une allergie hors des 14 réglementaires — « fraise », « kiwi » restent
déclarables.

La migration résout aussi les lignes existantes, par comparaison **exacte** sur
le texte replié : `lower(sans_accent(allergy_name))` contre le code et contre
les synonymes. `sans_accent` vient de la migration de l'étape 6, et ne replie
pas la casse — d'où le `lower()` explicite, constat de l'étape 9.

### Les synonymes : un tableau, et un index GIN

```sql
synonyms text[] NOT NULL DEFAULT '{}'
CREATE INDEX idx_allergens_synonyms ON allergens USING gin (synonyms);
```

Une table dédiée serait plus orthodoxe, mais elle ajouterait une troisième
table pour quatorze lignes de référence que personne n'interroge seules. Le
tableau se lit en une passe avec `= ANY(synonyms)`.

L'index est le **sixième objet inexprimable** en métadonnées TypeORM — une
classe d'opérateurs ne se déclare pas. Il rejoint la liste de D-013 et est
protégé par son nom dans `schema.e2e-spec.ts` : une régénération appliquée sans
relecture le supprimerait, et la résolution d'un texte libre ferait un parcours
complet à chaque écriture d'allergie.

### Les 100 synonymes semés

Répartis sur les 14 allergènes, du plus fourni au plus simple : `nuts` en porte
13, `milk` 12, `molluscs` 12, `gluten` 11, et `lupin` ou `mustard` 3. Ils sont
écrits **repliés** dans la migration — minuscules, sans accent — parce que
c'est sous cette forme que la résolution compare.

## 20. La fibre devient facultative, et le total d'un repas peut valoir « inconnu »

**Une migration**, `FibreFacultative1796980327436`, autorisée le 2026-12-11.
Cinquième migration du projet. Aucune table, aucune colonne ajoutée : deux
colonnes perdent leur `NOT NULL`.

```sql
ALTER TABLE food_items ALTER COLUMN fiber_per_100g DROP NOT NULL;
ALTER TABLE meal_items ALTER COLUMN fiber          DROP NOT NULL;
```

### Pourquoi deux colonnes

| Colonne | Raison |
|---|---|
| `food_items.fiber_per_100g` | Open Food Facts ne la porte pas pour ~60 % des produits |
| `meal_items.fiber` | elle est **calculée** depuis la précédente : `round(quantity_g / 100 * fiber_per_100g, 2)` rend `NULL` quand la source est `NULL` |

Ne migrer que la première aurait rendu impossible l'ajout de tout aliment sans
fibre, avec une violation de `NOT NULL` à l'insertion — donc une 500.

### Les deux CHECK sont conservés, et continuent de protéger

`ck_food_items_fiber` et `ck_meal_items_fiber` ne sont pas touchés. En SQL,
**une contrainte CHECK est satisfaite quand elle s'évalue à `NULL`** : elles
refusent toujours une valeur négative, et acceptent l'absence de valeur. Deux
tests le vérifient dans la suite des contraintes.

### `DROP NOT NULL` n'écrit aucune donnée

Les lignes existantes gardent leur valeur. Seules les écritures futures peuvent
omettre la fibre.

### L'annulation est conditionnelle, et c'est documenté dans la migration

`SET NOT NULL` est refusé par PostgreSQL s'il existe une seule ligne à `NULL`.
L'annulation échoue donc dès qu'une fiche sans fibre a été importée, et ce n'est
pas un défaut : la rendre toujours possible aurait demandé de remplir les `NULL`
avec 0, c'est-à-dire d'inventer des valeurs nutritionnelles.

### Ce que le total d'un repas devient

`sum()` ignore les `NULL`. La requête des repas rend donc `NULL` dès qu'**un
seul** aliment a une fibre inconnue :

```sql
CASE
  WHEN count(*) FILTER (WHERE mi.fiber IS NULL) > 0 THEN NULL
  ELSE coalesce(sum(mi.fiber), 0)::numeric(12,2)
END AS fiber
```

Sans cela, un repas aurait affiché la somme des fibres connues **comme si
c'était son total** — une sous-estimation qu'aucun client ne pouvait détecter.

Un repas **vide** garde `0.00` : « aucun aliment » n'est pas « fibre
inconnue ».

---

## 21. Les trois colonnes de la correction « suivi et activités »

Migration `SuiviEtActivites`, autorisée le 2026-12-11. **Trois colonnes
ajoutées, aucune supprimée, aucune table créée** — le modèle reste à 23 tables.
Chacune ferme une limite que l'étape qui l'a laissée avait nommée. Voir D-030
pour le raisonnement complet.

| Colonne | Type | Nullable | Défaut | CHECK |
|---|---|---|---|---|
| `user_settings.timezone` | `text` | non | `'UTC'` | `ck_user_settings_timezone` : `~ '^[A-Za-z][A-Za-z0-9_+/-]{1,63}$'` |
| `activities.met` | `numeric(4,2)` | **oui** | — | `ck_activities_met` : `IS NULL OR BETWEEN 1 AND 25` |
| `activity_sessions.weight_kg_used` | `numeric(5,2)` | **oui** | — | `ck_activity_sessions_weight_used` : `IS NULL OR BETWEEN 20 AND 500` |

### `user_settings.timezone` : pourquoi `NOT NULL DEFAULT 'UTC'`

Les comptes existants gardent **exactement** le comportement qu'ils avaient :
le découpage des journées était en UTC pour tout le monde, et il le reste
jusqu'à ce que l'utilisateur change son réglage. Aucun résumé déjà écrit ne
change de sens.

`NOT NULL` n'est pas une précaution de style. L'expression de découpage est
`colonne AT TIME ZONE <fuseau>` : avec `NULL`, elle rend `NULL`, **tous** les
prédicats deviennent faux, et l'utilisateur ne voit plus aucune donnée — en
silence. La colonne, son défaut et le refus de `null` par le DTO (D-031)
ferment les trois portes.

**Le CHECK ne vérifie que la FORME.** Un identifiant IANA valide est celui que
la base de fuseaux connaît, et cette liste évolue : un CHECK devrait interroger
`pg_timezone_names`, donc ne serait pas immuable, et PostgreSQL le refuse. Le
CHECK écarte ce qui est manifestement faux — vide, avec espaces, démesuré, un
décalage numérique — et l'existence réelle est vérifiée dans le DTO.

`Mars/Olympus` passe donc le CHECK et est refusé par l'API. C'est l'inverse de
l'habitude du projet — la base dernière barrière — et c'est assumé : ici la
base **ne peut pas** être la barrière.

### `activities.met` : nullable, et c'est tout le point

Une activité sans MET propre garde le représentant de sa bande d'intensité. La
colonne **améliore** sans rien casser, et une valeur absente n'est jamais
inventée. Les bornes 1–25 sont celles du Compendium of Physical Activities : le
repos complet vaut 1 par définition, les efforts mesurés les plus intenses
plafonnent vers 23 (course à 22 km/h).

Le catalogue livré (`activites-exemple.json`) ne porte aucun MET : le remplir
demande une source vérifiable et une décision de contenu.

### `activity_sessions.weight_kg_used` : `NULL` exactement quand l'estimation est `NULL`

Les deux colonnes décrivent le **même** calcul, et sont écrites dans la **même**
instruction. Un relevé de poids absent rend les deux `NULL` ; un relevé présent
les remplit toutes les deux. Un test de bout en bout vérifie cette équivalence
dans les deux sens.

Les bornes 20–500 reprennent celles de `weight_records.weight_kg` : la colonne
ne peut pas porter un poids que la table source refuserait.

### Ce que la migration peut annuler, et ce qu'elle ne peut pas

`down()` supprime les trois colonnes et leurs CHECK. L'annulation est donc
complète — mais elle **perd** les fuseaux choisis par les utilisateurs, les MET
du catalogue et les poids figés des séances. Les estimations déjà calculées,
elles, restent : elles vivent dans `calories_burned_estimated`, que cette
migration ne touche pas.
