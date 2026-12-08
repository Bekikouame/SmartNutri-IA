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

### Effacement d'un compte

Deux voies, à décider à l'étape 5 :

1. **Anonymisation** — `users.status = 'deleted'`, e-mail et profil écrasés,
   `meals` conservés sans rattachement nominatif. Préserve les statistiques
   agrégées.
2. **Suppression réelle** — `DELETE FROM users`, cascade complète, dans la
   transaction portant `SET LOCAL smartnutri.effacement_compte = 'on'` (§1.3).
   Les photos du stockage S3 doivent être supprimées **dans la même opération
   logique** : la base ne peut pas les effacer.

Je recommande la voie 2 : c'est la seule qui réponde pleinement à une demande
d'effacement. La voie 1 laisse des données de santé en base.

---

## 6. Récapitulatif des index

| Table | Index | Finalité |
|---|---|---|
| `users` | `UNIQUE (lower(email))` | Unicité insensible à la casse |
| `user_goals` | `UNIQUE (user_id) WHERE status='active'` | Un seul objectif actif |
| `user_consents` | `(user_id, consent_type, granted_at DESC)` | Lecture de l'état courant |
| `user_allergies` | `UNIQUE (user_id, lower(allergy_name))` | Pas de doublon d'allergène |
| `food_items` | `UNIQUE (lower(name), source)` | Unicité par référentiel |
| `food_items` | `GIN (name gin_trgm_ops)` | Recherche textuelle, étape 6 |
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

Extension PostgreSQL requise : **`pg_trgm`** (recherche d'aliments). Elle sera
activée par la première migration (`CREATE EXTENSION IF NOT EXISTS pg_trgm`).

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
