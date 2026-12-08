import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Migration initiale : les 20 tables du cahier des charges.
 *
 * ROLE DE CETTE CLASSE
 * Creer le schema complet valide a l'etape 3 : 16 types enum, 20 tables, leurs
 * contraintes de cle, d'unicite et de validation, leurs index, et les cinq
 * mecanismes que TypeORM ne sait pas decrire dans des metadonnees d'entite.
 *
 * STRUCTURE DE `up()`
 *
 *   1. extension `pg_trgm`             - requise par l'index de recherche
 *   2. types enum, tables, index       - partie generee depuis les 20 entites
 *   3. cles etrangeres simples         - idem
 *   4. index sur expression            - AJOUT : inexprimable en TypeORM
 *   5. cle etrangere composite         - AJOUT : inexprimable en TypeORM
 *   6. declencheur d'ajout seul        - AJOUT : inexprimable en TypeORM
 *
 * POURQUOI LA PARTIE 2-3 EST GENEREE ET NON ECRITE A LA MAIN
 * Elle a ete produite par `typeorm migration:generate` depuis les entites, puis
 * relue. Ecrire ce SQL a la main ferait courir le risque d'un ecart silencieux
 * entre les entites et le schema - une colonne `numeric(8,2)` dans l'entite et
 * `numeric(7,2)` en base, par exemple, ne se verrait qu'au premier
 * depassement. La generation garantit que les deux decrivent la meme chose.
 *
 * Les parties 4 a 6, elles, ne peuvent pas etre generees : TypeORM ne sait
 * exprimer ni un index sur une expression, ni une classe d'operateurs, ni une
 * cle etrangere composite, ni un declencheur. Elles vivent donc ici seules, et
 * `test/schema.e2e-spec.ts` verifie leur presence en base pour qu'une
 * disparition ne passe pas inapercue.
 *
 * REVERSIBILITE
 * `down()` defait l'integralite de `up()`, dans l'ordre inverse. L'extension
 * `pg_trgm` est la seule exception : elle n'est pas supprimee, parce qu'elle
 * peut avoir ete installee avant cette migration ou etre utilisee ailleurs
 * dans la base. Supprimer un objet partage qu'on n'a pas forcement cree serait
 * un effet de bord hors du perimetre de cette migration.
 */
export class SchemaInitial1796702265124 implements MigrationInterface {
  public name = 'SchemaInitial1796702265124';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // --- 1. Extension requise ---------------------------------------------
    // Installee avant toute table : l'index trigramme de `food_items` en
    // depend. `IF NOT EXISTS` rend la migration rejouable sur une base ou
    // l'extension serait deja presente.
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);

    // --- 2 et 3. Types enum, tables, index et cles etrangeres simples -----
    // Partie generee depuis les 20 entites, puis relue.
    await queryRunner.query(
      `CREATE TYPE "public"."user_status" AS ENUM('pending_verification', 'active', 'suspended', 'deleted')`,
    );
    await queryRunner.query(
      `CREATE TABLE "users" ("id" uuid NOT NULL DEFAULT uuidv7(), "email" text NOT NULL, "password_hash" text NOT NULL, "status" "public"."user_status" NOT NULL DEFAULT 'pending_verification', "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "ck_users_email_format" CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$'), CONSTRAINT "PK_a3ffb1c0c8416b9fc6f907b7433" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(`CREATE TYPE "public"."intensity" AS ENUM('low', 'moderate', 'high')`);
    await queryRunner.query(
      `CREATE TABLE "activities" ("id" uuid NOT NULL DEFAULT uuidv7(), "name" text NOT NULL, "description" text, "category" text NOT NULL, "intensity" "public"."intensity" NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "activities_name_unique" UNIQUE ("name"), CONSTRAINT "PK_7f4004429f731ffb9c88eb486a8" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "activity_sessions" ("id" uuid NOT NULL DEFAULT uuidv7(), "user_id" uuid NOT NULL, "activity_id" uuid NOT NULL, "duration_minutes" smallint NOT NULL, "calories_burned_estimated" numeric(8,2), "performed_at" TIMESTAMP WITH TIME ZONE NOT NULL, "notes" text, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "ck_activity_sessions_calories" CHECK (calories_burned_estimated IS NULL OR calories_burned_estimated >= 0), CONSTRAINT "ck_activity_sessions_duration" CHECK (duration_minutes > 0 AND duration_minutes <= 1440), CONSTRAINT "PK_5ef2bc4b70134d1cf3e5b093fae" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_activity_sessions_activity" ON "activity_sessions"  ("activity_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_activity_sessions_user_date" ON "activity_sessions"  ("user_id", "performed_at") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."meal_type" AS ENUM('breakfast', 'lunch', 'dinner', 'snack')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."meal_status" AS ENUM('draft', 'analyzing', 'pending_confirmation', 'confirmed', 'discarded')`,
    );
    await queryRunner.query(
      `CREATE TABLE "meals" ("id" uuid NOT NULL DEFAULT uuidv7(), "user_id" uuid NOT NULL, "meal_type" "public"."meal_type" NOT NULL, "meal_date" date NOT NULL, "description" text, "status" "public"."meal_status" NOT NULL DEFAULT 'draft', "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_e6f830ac9b463433b58ad6f1a59" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_meals_en_attente" ON "meals"  ("user_id", "status") WHERE status <> 'confirmed'`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_meals_user_date" ON "meals"  ("user_id", "meal_date") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."image_processing_status" AS ENUM('uploaded', 'queued', 'processing', 'analyzed', 'failed')`,
    );
    await queryRunner.query(
      `CREATE TABLE "meal_images" ("id" uuid NOT NULL DEFAULT uuidv7(), "meal_id" uuid NOT NULL, "storage_key" text NOT NULL, "mime_type" text NOT NULL, "file_size" integer NOT NULL, "processing_status" "public"."image_processing_status" NOT NULL DEFAULT 'uploaded', "uploaded_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "meal_images_storage_key_unique" UNIQUE ("storage_key"), CONSTRAINT "meal_images_id_meal_unique" UNIQUE ("id", "meal_id"), CONSTRAINT "ck_meal_images_file_size" CHECK (file_size > 0 AND file_size <= 15728640), CONSTRAINT "ck_meal_images_mime_type" CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/heic')), CONSTRAINT "PK_eb74546b5c5aaf5a5d62ba70275" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(`CREATE INDEX "idx_meal_images_meal" ON "meal_images"  ("meal_id") `);
    await queryRunner.query(
      `CREATE TYPE "public"."analysis_status" AS ENUM('pending', 'processing', 'completed', 'failed')`,
    );
    await queryRunner.query(`CREATE TABLE "ai_analyses" ("id" uuid NOT NULL DEFAULT uuidv7(), "meal_id" uuid NOT NULL, "meal_image_id" uuid NOT NULL, "model_name" text NOT NULL, "model_version" text NOT NULL, "status" "public"."analysis_status" NOT NULL DEFAULT 'pending', "confidence_score" numeric(4,3), "result_summary" jsonb, "error_message" text, "analyzed_at" TIMESTAMP WITH TIME ZONE, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "ck_ai_analyses_confidence_score" CHECK (confidence_score IS NULL OR (confidence_score >= 0 AND confidence_score <= 1)), CONSTRAINT "ck_ai_analyses_cycle_de_vie" CHECK ((status IN ('pending', 'processing') AND analyzed_at IS NULL)
   OR (status = 'completed' AND analyzed_at IS NOT NULL)
   OR (status = 'failed' AND analyzed_at IS NOT NULL AND error_message IS NOT NULL)), CONSTRAINT "PK_f668f96ca6b8cd3dd8ebbd5c576" PRIMARY KEY ("id"))`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "ai_analyses_une_seule_en_cours" ON "ai_analyses"  ("meal_image_id") WHERE status IN ('pending', 'processing')`,
    );
    await queryRunner.query(`CREATE INDEX "idx_ai_analyses_meal" ON "ai_analyses"  ("meal_id") `);
    await queryRunner.query(
      `CREATE INDEX "idx_ai_analyses_meal_image" ON "ai_analyses"  ("meal_image_id") `,
    );
    await queryRunner.query(
      `CREATE TABLE "food_categories" ("id" uuid NOT NULL DEFAULT uuidv7(), "name" text NOT NULL, "description" text, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "food_categories_name_unique" UNIQUE ("name"), CONSTRAINT "PK_b7818b6140a91907d79e0aba514" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "food_items" ("id" uuid NOT NULL DEFAULT uuidv7(), "category_id" uuid NOT NULL, "name" text NOT NULL, "description" text, "calories_per_100g" numeric(6,2) NOT NULL, "proteins_per_100g" numeric(6,2) NOT NULL, "carbohydrates_per_100g" numeric(6,2) NOT NULL, "fats_per_100g" numeric(6,2) NOT NULL, "fiber_per_100g" numeric(6,2) NOT NULL, "source" text NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "ck_food_items_fiber" CHECK (fiber_per_100g >= 0 AND fiber_per_100g <= 100), CONSTRAINT "ck_food_items_fats" CHECK (fats_per_100g >= 0 AND fats_per_100g <= 100), CONSTRAINT "ck_food_items_carbohydrates" CHECK (carbohydrates_per_100g >= 0 AND carbohydrates_per_100g <= 100), CONSTRAINT "ck_food_items_proteins" CHECK (proteins_per_100g >= 0 AND proteins_per_100g <= 100), CONSTRAINT "ck_food_items_calories" CHECK (calories_per_100g >= 0 AND calories_per_100g <= 1000), CONSTRAINT "PK_6b37e62b21c674c714a581c59a6" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_food_items_category" ON "food_items"  ("category_id") `,
    );
    await queryRunner.query(
      `CREATE TABLE "detected_foods" ("id" uuid NOT NULL DEFAULT uuidv7(), "analysis_id" uuid NOT NULL, "food_item_id" uuid, "detected_name" text NOT NULL, "confidence_score" numeric(4,3) NOT NULL, "estimated_quantity_g" numeric(8,2), "bounding_box" jsonb, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "ck_detected_foods_estimated_quantity_g" CHECK (estimated_quantity_g IS NULL OR (estimated_quantity_g > 0 AND estimated_quantity_g <= 20000)), CONSTRAINT "ck_detected_foods_confidence_score" CHECK (confidence_score >= 0 AND confidence_score <= 1), CONSTRAINT "PK_54cd634a61d60b58c5faee8db92" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_detected_foods_analysis" ON "detected_foods"  ("analysis_id") `,
    );
    await queryRunner.query(
      `CREATE TABLE "meal_items" ("id" uuid NOT NULL DEFAULT uuidv7(), "meal_id" uuid NOT NULL, "food_item_id" uuid NOT NULL, "quantity_g" numeric(8,2) NOT NULL, "calories" numeric(8,2) NOT NULL, "proteins" numeric(8,2) NOT NULL, "carbohydrates" numeric(8,2) NOT NULL, "fats" numeric(8,2) NOT NULL, "fiber" numeric(8,2) NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "ck_meal_items_fiber" CHECK (fiber >= 0), CONSTRAINT "ck_meal_items_fats" CHECK (fats >= 0), CONSTRAINT "ck_meal_items_carbohydrates" CHECK (carbohydrates >= 0), CONSTRAINT "ck_meal_items_proteins" CHECK (proteins >= 0), CONSTRAINT "ck_meal_items_calories" CHECK (calories >= 0), CONSTRAINT "ck_meal_items_quantity_g" CHECK (quantity_g > 0 AND quantity_g <= 20000), CONSTRAINT "PK_1e2d1209132a6ae53837e349a60" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(`CREATE INDEX "idx_meal_items_meal" ON "meal_items"  ("meal_id") `);
    await queryRunner.query(
      `CREATE TYPE "public"."notification_type" AS ENUM('meal_reminder', 'hydration_reminder', 'activity_reminder', 'analysis_ready', 'goal_progress', 'system')`,
    );
    await queryRunner.query(
      `CREATE TABLE "notifications" ("id" uuid NOT NULL DEFAULT uuidv7(), "user_id" uuid NOT NULL, "title" text NOT NULL, "message" text NOT NULL, "notification_type" "public"."notification_type" NOT NULL, "is_read" boolean NOT NULL DEFAULT false, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "read_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "ck_notifications_lecture_coherente" CHECK ((is_read = false AND read_at IS NULL) OR (is_read = true AND read_at IS NOT NULL)), CONSTRAINT "ck_notifications_title" CHECK (length(title) BETWEEN 1 AND 150), CONSTRAINT "PK_6a72c3c0f683f6462415e653c3a" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_notifications_non_lues" ON "notifications"  ("user_id", "created_at") WHERE is_read = false`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."recommendation_type" AS ENUM('nutrition', 'hydration', 'activity', 'general')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."recommendation_status" AS ENUM('new', 'seen', 'accepted', 'dismissed')`,
    );
    await queryRunner.query(
      `CREATE TABLE "recommendations" ("id" uuid NOT NULL DEFAULT uuidv7(), "user_id" uuid NOT NULL, "meal_id" uuid, "recommendation_type" "public"."recommendation_type" NOT NULL, "content" text NOT NULL, "reason" text NOT NULL, "status" "public"."recommendation_status" NOT NULL DEFAULT 'new', "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_23a8d2db26db8cabb6ae9d6cd87" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_recommendations_nouvelles" ON "recommendations"  ("user_id") WHERE status = 'new'`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_recommendations_user_date" ON "recommendations"  ("user_id", "created_at") `,
    );
    await queryRunner.query(
      `CREATE TABLE "daily_summaries" ("id" uuid NOT NULL DEFAULT uuidv7(), "user_id" uuid NOT NULL, "summary_date" date NOT NULL, "meals_count" smallint NOT NULL DEFAULT '0', "calories_consumed" numeric(9,2) NOT NULL DEFAULT '0', "calories_burned_estimated" numeric(9,2) NOT NULL DEFAULT '0', "proteins" numeric(9,2) NOT NULL DEFAULT '0', "carbohydrates" numeric(9,2) NOT NULL DEFAULT '0', "fats" numeric(9,2) NOT NULL DEFAULT '0', "water_ml" integer NOT NULL DEFAULT '0', "activity_minutes" integer NOT NULL DEFAULT '0', "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "daily_summaries_user_date_unique" UNIQUE ("user_id", "summary_date"), CONSTRAINT "ck_daily_summaries_activity_minutes" CHECK (activity_minutes >= 0), CONSTRAINT "ck_daily_summaries_water_ml" CHECK (water_ml >= 0), CONSTRAINT "ck_daily_summaries_fats" CHECK (fats >= 0), CONSTRAINT "ck_daily_summaries_carbohydrates" CHECK (carbohydrates >= 0), CONSTRAINT "ck_daily_summaries_proteins" CHECK (proteins >= 0), CONSTRAINT "ck_daily_summaries_calories_burned" CHECK (calories_burned_estimated >= 0), CONSTRAINT "ck_daily_summaries_calories_consumed" CHECK (calories_consumed >= 0), CONSTRAINT "ck_daily_summaries_meals_count" CHECK (meals_count >= 0), CONSTRAINT "PK_2d7ed4d1fd3c764c045b6945c4a" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "water_intake" ("id" uuid NOT NULL DEFAULT uuidv7(), "user_id" uuid NOT NULL, "quantity_ml" integer NOT NULL, "consumed_at" TIMESTAMP WITH TIME ZONE NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "ck_water_intake_quantity_ml" CHECK (quantity_ml > 0 AND quantity_ml <= 5000), CONSTRAINT "PK_36219bfb716c2976e272c0ab907" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_water_intake_user_date" ON "water_intake"  ("user_id", "consumed_at") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."allergy_severity" AS ENUM('mild', 'moderate', 'severe', 'anaphylactic')`,
    );
    await queryRunner.query(
      `CREATE TABLE "user_allergies" ("id" uuid NOT NULL DEFAULT uuidv7(), "user_id" uuid NOT NULL, "allergy_name" text NOT NULL, "severity" "public"."allergy_severity" NOT NULL, "notes" text, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "ck_user_allergies_nom" CHECK (length(allergy_name) BETWEEN 1 AND 100), CONSTRAINT "PK_fa4bf33813e5dbaf2dea144d3ed" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_user_allergies_user" ON "user_allergies"  ("user_id") `,
    );
    await queryRunner.query(
      `CREATE TABLE "weight_records" ("id" uuid NOT NULL DEFAULT uuidv7(), "user_id" uuid NOT NULL, "weight_kg" numeric(5,2) NOT NULL, "recorded_at" TIMESTAMP WITH TIME ZONE NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "ck_weight_records_weight_kg" CHECK (weight_kg >= 20 AND weight_kg <= 500), CONSTRAINT "PK_542ae7246e106abae23226b2a6a" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_weight_records_user_date" ON "weight_records"  ("user_id", "recorded_at") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."consent_type" AS ENUM('terms_of_service', 'privacy_policy', 'ai_photo_analysis', 'photo_storage', 'health_data_processing', 'push_notifications', 'analytics')`,
    );
    await queryRunner.query(
      `CREATE TABLE "user_consents" ("id" uuid NOT NULL DEFAULT uuidv7(), "user_id" uuid NOT NULL, "consent_type" "public"."consent_type" NOT NULL, "is_granted" boolean NOT NULL, "granted_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_65e4c6d6204ad8719abf4b30326" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_user_consents_etat_courant" ON "user_consents"  ("user_id", "consent_type", "granted_at") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."goal_type" AS ENUM('weight_loss', 'weight_gain', 'maintenance', 'muscle_gain', 'general_wellbeing')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."goal_status" AS ENUM('active', 'achieved', 'abandoned', 'expired')`,
    );
    await queryRunner.query(
      `CREATE TABLE "user_goals" ("id" uuid NOT NULL DEFAULT uuidv7(), "user_id" uuid NOT NULL, "goal_type" "public"."goal_type" NOT NULL, "target_weight_kg" numeric(5,2), "target_calories" integer, "start_date" date NOT NULL, "end_date" date, "status" "public"."goal_status" NOT NULL DEFAULT 'active', "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "ck_user_goals_periode" CHECK (end_date IS NULL OR end_date >= start_date), CONSTRAINT "ck_user_goals_target_calories" CHECK (target_calories IS NULL OR (target_calories >= 500 AND target_calories <= 10000)), CONSTRAINT "ck_user_goals_target_weight_kg" CHECK (target_weight_kg IS NULL OR (target_weight_kg >= 20 AND target_weight_kg <= 500)), CONSTRAINT "PK_1cf8a9384f9f60fef678fd8f363" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "user_goals_un_seul_actif" ON "user_goals"  ("user_id") WHERE status = 'active'`,
    );
    await queryRunner.query(`CREATE INDEX "idx_user_goals_user" ON "user_goals"  ("user_id") `);
    await queryRunner.query(
      `CREATE TYPE "public"."sex" AS ENUM('female', 'male', 'other', 'prefer_not_to_say')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."activity_level" AS ENUM('sedentary', 'light', 'moderate', 'active', 'very_active')`,
    );
    await queryRunner.query(
      `CREATE TABLE "user_profiles" ("id" uuid NOT NULL DEFAULT uuidv7(), "user_id" uuid NOT NULL, "first_name" text, "last_name" text, "birth_date" date, "sex" "public"."sex", "height_cm" smallint, "activity_level" "public"."activity_level", "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "REL_6ca9503d77ae39b4b5a6cc3ba8" UNIQUE ("user_id"), CONSTRAINT "ck_user_profiles_height_cm" CHECK (height_cm IS NULL OR (height_cm >= 50 AND height_cm <= 280)), CONSTRAINT "ck_user_profiles_birth_date" CHECK (birth_date IS NULL OR (birth_date > DATE '1900-01-01' AND birth_date < now())), CONSTRAINT "PK_1ec6662219f4605723f1e41b6cb" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(`CREATE TYPE "public"."theme" AS ENUM('light', 'dark', 'system')`);
    await queryRunner.query(
      `CREATE TABLE "user_settings" ("id" uuid NOT NULL DEFAULT uuidv7(), "user_id" uuid NOT NULL, "language" text NOT NULL DEFAULT 'fr', "theme" "public"."theme" NOT NULL DEFAULT 'system', "notifications_enabled" boolean NOT NULL DEFAULT true, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "REL_4ed056b9344e6f7d8d46ec4b30" UNIQUE ("user_id"), CONSTRAINT "ck_user_settings_language" CHECK (language ~ '^[a-z]{2}$'), CONSTRAINT "PK_00f004f5922a0744d174530d639" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_sessions" ADD CONSTRAINT "fk_activity_sessions_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_sessions" ADD CONSTRAINT "fk_activity_sessions_activity" FOREIGN KEY ("activity_id") REFERENCES "activities"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "meals" ADD CONSTRAINT "fk_meals_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "meal_images" ADD CONSTRAINT "fk_meal_images_meal" FOREIGN KEY ("meal_id") REFERENCES "meals"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "food_items" ADD CONSTRAINT "fk_food_items_category" FOREIGN KEY ("category_id") REFERENCES "food_categories"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "detected_foods" ADD CONSTRAINT "fk_detected_foods_analysis" FOREIGN KEY ("analysis_id") REFERENCES "ai_analyses"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "detected_foods" ADD CONSTRAINT "fk_detected_foods_food_item" FOREIGN KEY ("food_item_id") REFERENCES "food_items"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "meal_items" ADD CONSTRAINT "fk_meal_items_meal" FOREIGN KEY ("meal_id") REFERENCES "meals"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "meal_items" ADD CONSTRAINT "fk_meal_items_food_item" FOREIGN KEY ("food_item_id") REFERENCES "food_items"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" ADD CONSTRAINT "fk_notifications_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "recommendations" ADD CONSTRAINT "fk_recommendations_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "recommendations" ADD CONSTRAINT "fk_recommendations_meal" FOREIGN KEY ("meal_id") REFERENCES "meals"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "daily_summaries" ADD CONSTRAINT "fk_daily_summaries_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "water_intake" ADD CONSTRAINT "fk_water_intake_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_allergies" ADD CONSTRAINT "fk_user_allergies_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "weight_records" ADD CONSTRAINT "fk_weight_records_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_consents" ADD CONSTRAINT "fk_user_consents_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_goals" ADD CONSTRAINT "fk_user_goals_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_profiles" ADD CONSTRAINT "fk_user_profiles_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_settings" ADD CONSTRAINT "fk_user_settings_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    // --- 4. Index sur expression (inexprimables en TypeORM) ---------------
    // Unicite de l'e-mail INSENSIBLE A LA CASSE. Un simple `unique: true` sur
    // la colonne laisserait creer alice@example.com et Alice@Example.com comme
    // deux comptes distincts, alors que c'est la meme adresse.
    await queryRunner.query(`CREATE UNIQUE INDEX users_email_lower_unique ON users (lower(email))`);

    // Pas de doublon d'allergene deguise par la casse. Ce n'est pas de la
    // cosmetique : une allergie presente en deux exemplaires, dont un seul
    // serait corrige ou supprime, affaiblirait les alertes de l'etape 10.
    await queryRunner.query(
      `CREATE UNIQUE INDEX user_allergies_nom_unique ON user_allergies (user_id, lower(allergy_name))`,
    );

    // Le meme aliment peut exister dans deux referentiels - CIQUAL et USDA ne
    // donnent pas les memes valeurs - mais pas deux fois dans le meme.
    await queryRunner.query(
      `CREATE UNIQUE INDEX food_items_name_source_unique ON food_items (lower(name), source)`,
    );

    // Recherche par fragment de l'etape 6. Sans cet index, un
    // `name ILIKE '%poul%'` impose un parcours complet de la table : la classe
    // d'operateurs gin_trgm_ops permet au contraire d'utiliser l'index.
    await queryRunner.query(
      `CREATE INDEX food_items_name_trgm ON food_items USING gin (name gin_trgm_ops)`,
    );

    // --- 5. Cle etrangere composite (inexprimable en TypeORM) -------------
    // COHERENCE IMAGE / REPAS, garantie par la base.
    //
    // `ai_analyses` porte deux references : `meal_image_id`, la reference
    // principale, et `meal_id`, une reference de confort qui evite une jointure
    // a chaque lecture. Rien n'empeche a priori qu'elles designent deux repas
    // differents - une analyse serait alors rattachee au mauvais repas, et le
    // defaut ne se verrait qu'a l'usage.
    //
    // Cette cle etrangere COMPOSITE l'interdit. Elle s'appuie sur la contrainte
    // `meal_images_id_meal_unique`, qui existe uniquement pour lui servir de
    // cle candidate - PostgreSQL exigeant qu'une cle etrangere reference un
    // ensemble de colonnes couvert par une contrainte d'unicite.
    //
    // Verifie a l'etape 3 : une insertion coherente est acceptee, une insertion
    // incoherente est refusee par PostgreSQL, avec le couple fautif en detail.
    //
    // C'est plus solide qu'une validation faite dans une transaction
    // applicative : la garantie tient aussi pour une requete ecrite a la main,
    // un script d'import ou une migration future.
    await queryRunner.query(
      `ALTER TABLE ai_analyses ADD CONSTRAINT ai_analyses_image_coherente FOREIGN KEY (meal_image_id, meal_id) REFERENCES meal_images (id, meal_id) ON DELETE CASCADE`,
    );

    // --- 6. Declencheur d'ajout seul (inexprimable en TypeORM) ------------
    // TABLE EN AJOUT SEUL : protection exigee par le cahier des charges
    // (« prevoir les protections necessaires pour empecher les modifications ou
    // suppressions accidentelles »).
    //
    // La protection est posee dans la BASE et non dans le code applicatif : un
    // UPDATE ou un DELETE lance a la main en production est refuse de la meme
    // facon qu'un appel passe par l'ORM. La ligne n'est jamais atteinte, le
    // declencheur etant BEFORE.
    //
    // Retirer un consentement se fait donc en INSERANT une nouvelle ligne avec
    // `is_granted = false` : l'historique complet reste lisible, et l'etat
    // courant est la ligne la plus recente du couple (utilisateur, type).
    //
    // ECHAPPATOIRE POUR LE DROIT A L'EFFACEMENT
    //
    // Sans elle, ce declencheur rendrait la suppression d'un compte impossible,
    // la cascade depuis `users` etant elle aussi un DELETE. Elle est nommee et
    // explicite :
    //
    //     BEGIN;
    //       SET LOCAL smartnutri.effacement_compte = 'on';
    //       DELETE FROM users WHERE id = $1;
    //     COMMIT;
    //
    // `SET LOCAL` garantit que le drapeau retombe a la fin de la transaction :
    // il ne peut pas rester actif pour les requetes suivantes de la meme
    // connexion du pool. Verifie a l'etape 3.
    await queryRunner.query(`CREATE OR REPLACE FUNCTION user_consents_ajout_seul()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- Seule echappatoire : l'effacement d'un compte, et uniquement pour un
  -- DELETE. Un UPDATE reste refuse meme avec le drapeau pose : l'effacement
  -- n'a jamais besoin de modifier une ligne de consentement.
  IF TG_OP = 'DELETE'
     AND current_setting('smartnutri.effacement_compte', true) = 'on' THEN
    RETURN OLD;
  END IF;

  -- Un TRUNCATE ne declenche pas les declencheurs de ligne : il est traite
  -- par un declencheur d'instruction distinct, et OLD n'existe pas ici.
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'La table user_consents est en ajout seul : TRUNCATE refuse.'
      USING ERRCODE = 'restrict_violation';
  END IF;

  RAISE EXCEPTION 'La table user_consents est en ajout seul : % refuse sur la ligne %.',
      TG_OP, OLD.id
    USING ERRCODE = 'restrict_violation',
          HINT = 'Pour retirer un consentement, inserez une nouvelle ligne avec is_granted = false. Pour effacer un compte, posez SET LOCAL smartnutri.effacement_compte = ''on'' dans la transaction.';
END;
$$`);

    await queryRunner.query(
      `CREATE TRIGGER user_consents_ajout_seul_ligne BEFORE UPDATE OR DELETE ON user_consents FOR EACH ROW EXECUTE FUNCTION user_consents_ajout_seul()`,
    );

    // Un TRUNCATE contournerait le declencheur de ligne et viderait la table
    // sans qu'aucune de ses protections ne s'applique.
    await queryRunner.query(
      `CREATE TRIGGER user_consents_ajout_seul_truncate BEFORE TRUNCATE ON user_consents FOR EACH STATEMENT EXECUTE FUNCTION user_consents_ajout_seul()`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Les ajouts des parties 4 a 6 d'abord, dans l'ordre inverse.
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS user_consents_ajout_seul_truncate ON user_consents`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS user_consents_ajout_seul_ligne ON user_consents`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS user_consents_ajout_seul()`);
    await queryRunner.query(`ALTER TABLE ai_analyses DROP CONSTRAINT ai_analyses_image_coherente`);
    await queryRunner.query(`DROP INDEX food_items_name_trgm`);
    await queryRunner.query(`DROP INDEX food_items_name_source_unique`);
    await queryRunner.query(`DROP INDEX user_allergies_nom_unique`);
    await queryRunner.query(`DROP INDEX users_email_lower_unique`);

    // Puis la partie generee.
    await queryRunner.query(`ALTER TABLE "user_settings" DROP CONSTRAINT "fk_user_settings_user"`);
    await queryRunner.query(`ALTER TABLE "user_profiles" DROP CONSTRAINT "fk_user_profiles_user"`);
    await queryRunner.query(`ALTER TABLE "user_goals" DROP CONSTRAINT "fk_user_goals_user"`);
    await queryRunner.query(`ALTER TABLE "user_consents" DROP CONSTRAINT "fk_user_consents_user"`);
    await queryRunner.query(
      `ALTER TABLE "weight_records" DROP CONSTRAINT "fk_weight_records_user"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_allergies" DROP CONSTRAINT "fk_user_allergies_user"`,
    );
    await queryRunner.query(`ALTER TABLE "water_intake" DROP CONSTRAINT "fk_water_intake_user"`);
    await queryRunner.query(
      `ALTER TABLE "daily_summaries" DROP CONSTRAINT "fk_daily_summaries_user"`,
    );
    await queryRunner.query(
      `ALTER TABLE "recommendations" DROP CONSTRAINT "fk_recommendations_meal"`,
    );
    await queryRunner.query(
      `ALTER TABLE "recommendations" DROP CONSTRAINT "fk_recommendations_user"`,
    );
    await queryRunner.query(`ALTER TABLE "notifications" DROP CONSTRAINT "fk_notifications_user"`);
    await queryRunner.query(`ALTER TABLE "meal_items" DROP CONSTRAINT "fk_meal_items_food_item"`);
    await queryRunner.query(`ALTER TABLE "meal_items" DROP CONSTRAINT "fk_meal_items_meal"`);
    await queryRunner.query(
      `ALTER TABLE "detected_foods" DROP CONSTRAINT "fk_detected_foods_food_item"`,
    );
    await queryRunner.query(
      `ALTER TABLE "detected_foods" DROP CONSTRAINT "fk_detected_foods_analysis"`,
    );
    await queryRunner.query(`ALTER TABLE "food_items" DROP CONSTRAINT "fk_food_items_category"`);
    await queryRunner.query(`ALTER TABLE "meal_images" DROP CONSTRAINT "fk_meal_images_meal"`);
    await queryRunner.query(`ALTER TABLE "meals" DROP CONSTRAINT "fk_meals_user"`);
    await queryRunner.query(
      `ALTER TABLE "activity_sessions" DROP CONSTRAINT "fk_activity_sessions_activity"`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_sessions" DROP CONSTRAINT "fk_activity_sessions_user"`,
    );
    await queryRunner.query(`DROP TABLE "user_settings"`);
    await queryRunner.query(`DROP TYPE "public"."theme"`);
    await queryRunner.query(`DROP TABLE "user_profiles"`);
    await queryRunner.query(`DROP TYPE "public"."activity_level"`);
    await queryRunner.query(`DROP TYPE "public"."sex"`);
    await queryRunner.query(`DROP INDEX "public"."idx_user_goals_user"`);
    await queryRunner.query(`DROP INDEX "public"."user_goals_un_seul_actif"`);
    await queryRunner.query(`DROP TABLE "user_goals"`);
    await queryRunner.query(`DROP TYPE "public"."goal_status"`);
    await queryRunner.query(`DROP TYPE "public"."goal_type"`);
    await queryRunner.query(`DROP INDEX "public"."idx_user_consents_etat_courant"`);
    await queryRunner.query(`DROP TABLE "user_consents"`);
    await queryRunner.query(`DROP TYPE "public"."consent_type"`);
    await queryRunner.query(`DROP INDEX "public"."idx_weight_records_user_date"`);
    await queryRunner.query(`DROP TABLE "weight_records"`);
    await queryRunner.query(`DROP INDEX "public"."idx_user_allergies_user"`);
    await queryRunner.query(`DROP TABLE "user_allergies"`);
    await queryRunner.query(`DROP TYPE "public"."allergy_severity"`);
    await queryRunner.query(`DROP INDEX "public"."idx_water_intake_user_date"`);
    await queryRunner.query(`DROP TABLE "water_intake"`);
    await queryRunner.query(`DROP TABLE "daily_summaries"`);
    await queryRunner.query(`DROP INDEX "public"."idx_recommendations_user_date"`);
    await queryRunner.query(`DROP INDEX "public"."idx_recommendations_nouvelles"`);
    await queryRunner.query(`DROP TABLE "recommendations"`);
    await queryRunner.query(`DROP TYPE "public"."recommendation_status"`);
    await queryRunner.query(`DROP TYPE "public"."recommendation_type"`);
    await queryRunner.query(`DROP INDEX "public"."idx_notifications_non_lues"`);
    await queryRunner.query(`DROP TABLE "notifications"`);
    await queryRunner.query(`DROP TYPE "public"."notification_type"`);
    await queryRunner.query(`DROP INDEX "public"."idx_meal_items_meal"`);
    await queryRunner.query(`DROP TABLE "meal_items"`);
    await queryRunner.query(`DROP INDEX "public"."idx_detected_foods_analysis"`);
    await queryRunner.query(`DROP TABLE "detected_foods"`);
    await queryRunner.query(`DROP INDEX "public"."idx_food_items_category"`);
    await queryRunner.query(`DROP TABLE "food_items"`);
    await queryRunner.query(`DROP TABLE "food_categories"`);
    await queryRunner.query(`DROP INDEX "public"."idx_ai_analyses_meal_image"`);
    await queryRunner.query(`DROP INDEX "public"."idx_ai_analyses_meal"`);
    await queryRunner.query(`DROP INDEX "public"."ai_analyses_une_seule_en_cours"`);
    await queryRunner.query(`DROP TABLE "ai_analyses"`);
    await queryRunner.query(`DROP TYPE "public"."analysis_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_meal_images_meal"`);
    await queryRunner.query(`DROP TABLE "meal_images"`);
    await queryRunner.query(`DROP TYPE "public"."image_processing_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_meals_user_date"`);
    await queryRunner.query(`DROP INDEX "public"."idx_meals_en_attente"`);
    await queryRunner.query(`DROP TABLE "meals"`);
    await queryRunner.query(`DROP TYPE "public"."meal_status"`);
    await queryRunner.query(`DROP TYPE "public"."meal_type"`);
    await queryRunner.query(`DROP INDEX "public"."idx_activity_sessions_user_date"`);
    await queryRunner.query(`DROP INDEX "public"."idx_activity_sessions_activity"`);
    await queryRunner.query(`DROP TABLE "activity_sessions"`);
    await queryRunner.query(`DROP TABLE "activities"`);
    await queryRunner.query(`DROP TYPE "public"."intensity"`);
    await queryRunner.query(`DROP TABLE "users"`);
    await queryRunner.query(`DROP TYPE "public"."user_status"`);
  }
}
