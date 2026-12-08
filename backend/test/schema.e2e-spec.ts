import { Test, type TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module.js';

/**
 * Tests de STRUCTURE du schema — etape 3.
 *
 * Ils interrogent le catalogue systeme de PostgreSQL (`pg_constraint`,
 * `pg_indexes`, `pg_trigger`...) pour verifier que la migration initiale a bien
 * cree ce que le modele de donnees annonce. Ils ne verifient pas de
 * comportement : c'est l'objet de `contraintes.e2e-spec.ts`.
 *
 *   Prerequis :  npm run db:up && npm run migration:run:test
 *
 * POURQUOI CE FICHIER EXISTE
 *
 * Cinq mecanismes du schema ne sont pas exprimables dans les metadonnees d'une
 * entite TypeORM : les index sur expression, la classe d'operateurs
 * `gin_trgm_ops`, la cle etrangere composite et les declencheurs. Ils vivent
 * donc dans la migration seule.
 *
 * Consequence verifiee a l'etape 3 : `typeorm migration:generate` ne les voit
 * pas dans les entites, les considere comme des objets a supprimer, et genere
 * donc une migration qui les DETRUIT. Ces tests sont le garde-fou : si
 * quelqu'un applique une telle migration, ils echouent immediatement en
 * nommant l'objet disparu, au lieu de laisser le schema perdre silencieusement
 * ses protections les plus importantes.
 */
describe('Structure du schema (integration) — etape 3', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    await moduleRef.init();
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  /** Les 20 tables du §5 du cahier des charges, aux noms exacts. */
  const TABLES_OFFICIELLES = [
    'users',
    'user_profiles',
    'user_goals',
    'user_consents',
    'user_settings',
    'user_allergies',
    'food_categories',
    'food_items',
    'meals',
    'meal_items',
    'meal_images',
    'ai_analyses',
    'detected_foods',
    'activities',
    'activity_sessions',
    'recommendations',
    'weight_records',
    'water_intake',
    'daily_summaries',
    'notifications',
  ] as const;

  const TYPES_ENUM = [
    'user_status',
    'activity_level',
    'sex',
    'goal_type',
    'goal_status',
    'consent_type',
    'theme',
    'allergy_severity',
    'meal_type',
    'meal_status',
    'image_processing_status',
    'analysis_status',
    'intensity',
    'recommendation_type',
    'recommendation_status',
    'notification_type',
  ] as const;

  describe('Migration', () => {
    it('la migration initiale est enregistree comme appliquee', async () => {
      const rows = await dataSource.query<{ name: string }[]>(
        `SELECT name FROM typeorm_migrations ORDER BY timestamp`,
      );

      expect(rows.map((r) => r.name)).toContain('SchemaInitial1796702265124');
    });

    it("aucune migration n'est en attente", async () => {
      // `showMigrations()` renvoie true s'il reste des migrations a appliquer.
      // Un test qui passerait avec des migrations en attente validerait un
      // schema incomplet.
      await expect(dataSource.showMigrations()).resolves.toBe(false);
    });
  });

  describe('Les 20 tables officielles', () => {
    it.each(TABLES_OFFICIELLES)('la table %s existe', async (table) => {
      const rows = await dataSource.query<{ n: string }[]>(
        `SELECT count(*)::text AS n FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name = $1`,
        [table],
      );

      expect(rows[0]?.n).toBe('1');
    });

    it('il y a exactement 20 tables metier, ni plus ni moins', async () => {
      // Le cahier des charges interdit de supprimer, fusionner ou renommer une
      // table sans accord. Compter protege aussi contre l'ajout silencieux
      // d'une table de travail oubliee en production.
      const rows = await dataSource.query<{ table_name: string }[]>(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
            AND table_name <> 'typeorm_migrations'
          ORDER BY table_name`,
      );

      expect(rows.map((r) => r.table_name).sort()).toEqual([...TABLES_OFFICIELLES].sort());
    });
  });

  describe('Types enum PostgreSQL', () => {
    it.each(TYPES_ENUM)('le type %s existe', async (type) => {
      const rows = await dataSource.query<{ n: string }[]>(
        `SELECT count(*)::text AS n FROM pg_type t
            JOIN pg_namespace n ON n.oid = t.typnamespace
          WHERE n.nspname = 'public' AND t.typtype = 'e' AND t.typname = $1`,
        [type],
      );

      expect(rows[0]?.n).toBe('1');
    });

    it('les valeurs de meal_status decrivent le flux metier du §7', async () => {
      const rows = await dataSource.query<{ valeur: string }[]>(
        `SELECT e.enumlabel AS valeur FROM pg_enum e
            JOIN pg_type t ON t.oid = e.enumtypid
          WHERE t.typname = 'meal_status' ORDER BY e.enumsortorder`,
      );

      expect(rows.map((r) => r.valeur)).toEqual([
        'draft',
        'analyzing',
        'pending_confirmation',
        'confirmed',
        'discarded',
      ]);
    });
  });

  describe('OBJETS PRESENTS DANS LA MIGRATION SEULE', () => {
    // Ces huit tests sont le garde-fou decrit en tete de fichier.

    it.each([
      ['users_email_lower_unique', 'lower(email)'],
      ['user_allergies_nom_unique', 'lower(allergy_name)'],
      ['food_items_name_source_unique', 'lower(name)'],
    ])("l'index unique sur expression %s existe et porte %s", async (nom, expression) => {
      const rows = await dataSource.query<{ indexdef: string }[]>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1`,
        [nom],
      );

      expect(rows).toHaveLength(1);
      expect(rows[0]?.indexdef).toContain('UNIQUE');
      expect(rows[0]?.indexdef).toContain(expression);
    });

    it("l'index trigramme de recherche utilise bien GIN et gin_trgm_ops", async () => {
      const rows = await dataSource.query<{ indexdef: string }[]>(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = 'public' AND indexname = 'food_items_name_trgm'`,
      );

      expect(rows[0]?.indexdef).toContain('USING gin');
      expect(rows[0]?.indexdef).toContain('gin_trgm_ops');
    });

    it("l'extension pg_trgm est installee", async () => {
      const rows = await dataSource.query<{ extname: string }[]>(
        `SELECT extname FROM pg_extension WHERE extname = 'pg_trgm'`,
      );

      expect(rows).toHaveLength(1);
    });

    it('la cle etrangere composite de ai_analyses existe et cascade', async () => {
      const rows = await dataSource.query<{ definition: string }[]>(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
          WHERE conname = 'ai_analyses_image_coherente'`,
      );

      expect(rows).toHaveLength(1);
      // La definition relue depuis PostgreSQL, et non celle qu'on a ecrite :
      // c'est la seule preuve que la base a bien compris les DEUX colonnes.
      expect(rows[0]?.definition).toBe(
        'FOREIGN KEY (meal_image_id, meal_id) REFERENCES meal_images(id, meal_id) ON DELETE CASCADE',
      );
    });

    it('la cle candidate qui rend cette FK possible existe', async () => {
      const rows = await dataSource.query<{ definition: string }[]>(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
          WHERE conname = 'meal_images_id_meal_unique'`,
      );

      expect(rows[0]?.definition).toBe('UNIQUE (id, meal_id)');
    });

    it.each([
      ['user_consents_ajout_seul_ligne', 'user_consents'],
      ['user_consents_ajout_seul_truncate', 'user_consents'],
    ])('le declencheur %s est pose sur %s', async (declencheur, table) => {
      const rows = await dataSource.query<{ n: string }[]>(
        `SELECT count(*)::text AS n FROM pg_trigger t
            JOIN pg_class c ON c.oid = t.tgrelid
          WHERE NOT t.tgisinternal AND t.tgname = $1 AND c.relname = $2`,
        [declencheur, table],
      );

      expect(rows[0]?.n).toBe('1');
    });
  });

  describe('Index partiels', () => {
    it('les cinq index partiels attendus sont presents, et eux seuls', async () => {
      const rows = await dataSource.query<{ indexname: string }[]>(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = 'public' AND indexdef LIKE '%WHERE%'
          ORDER BY indexname`,
      );

      expect(rows.map((r) => r.indexname)).toEqual([
        'ai_analyses_une_seule_en_cours',
        'idx_meals_en_attente',
        'idx_notifications_non_lues',
        'idx_recommendations_nouvelles',
        'user_goals_un_seul_actif',
      ]);
    });
  });

  describe('Conventions appliquees aux 20 tables', () => {
    it('toutes les cles primaires sont des uuid par defaut uuidv7()', async () => {
      const rows = await dataSource.query<{ table_name: string; column_default: string }[]>(
        `SELECT c.table_name, c.column_default
           FROM information_schema.columns c
          WHERE c.table_schema = 'public' AND c.column_name = 'id'
            AND c.table_name <> 'typeorm_migrations'
          ORDER BY c.table_name`,
      );

      expect(rows).toHaveLength(20);
      for (const ligne of rows) {
        expect(ligne.column_default).toBe('uuidv7()');
      }
    });

    it("aucune colonne de date-heure n'est sans fuseau", async () => {
      // `timestamp without time zone` est le piege classique : la valeur lue
      // depend alors du fuseau de la session, et deux serveurs mal configures
      // ne liraient pas la meme heure.
      const rows = await dataSource.query<{ table_name: string; column_name: string }[]>(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND data_type = 'timestamp without time zone'`,
      );

      expect(rows).toEqual([]);
    });

    it("aucune valeur nutritionnelle n'est stockee en flottant", async () => {
      // Verifie a l'etape 3 : (0.1 + 0.2 = 0.3) est VRAI en numeric et FAUX en
      // float8. Un seul `real` ou `double precision` suffirait a fausser des
      // cumuls.
      const rows = await dataSource.query<{ table_name: string; column_name: string }[]>(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND data_type IN ('real', 'double precision')`,
      );

      expect(rows).toEqual([]);
    });

    it("aucune image n'est stockee en base", async () => {
      // Interdit explicite du §9. Une colonne `bytea` serait le moyen le plus
      // direct de l'enfreindre.
      const rows = await dataSource.query<{ table_name: string; column_name: string }[]>(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND data_type = 'bytea'`,
      );

      expect(rows).toEqual([]);
    });

    it('les 21 cles etrangeres attendues sont declarees', async () => {
      const rows = await dataSource.query<{ n: string }[]>(
        `SELECT count(*)::text AS n FROM pg_constraint c
            JOIN pg_namespace n ON n.oid = c.connamespace
          WHERE n.nspname = 'public' AND c.contype = 'f'`,
      );

      // 20 cles simples + la cle composite de `ai_analyses`.
      expect(rows[0]?.n).toBe('21');
    });

    it('la politique de suppression de chaque cle etrangere est celle du modele', async () => {
      const rows = await dataSource.query<{ contrainte: string; action: string }[]>(
        `SELECT c.conname AS contrainte,
                CASE c.confdeltype WHEN 'c' THEN 'CASCADE' WHEN 'r' THEN 'RESTRICT'
                                   WHEN 'n' THEN 'SET NULL' WHEN 'a' THEN 'NO ACTION'
                                   ELSE c.confdeltype::text END AS action
           FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
          WHERE n.nspname = 'public' AND c.contype = 'f'
          ORDER BY c.conname`,
      );

      const politique = Object.fromEntries(rows.map((r) => [r.contrainte, r.action]));

      // RESTRICT : protege l'historique de l'utilisateur. Ce sont les trois
      // seules cles qui doivent EMPECHER une suppression.
      expect(politique['fk_meal_items_food_item']).toBe('RESTRICT');
      expect(politique['fk_activity_sessions_activity']).toBe('RESTRICT');
      expect(politique['fk_food_items_category']).toBe('RESTRICT');

      // SET NULL : la ligne garde son sens sans sa reference.
      expect(politique['fk_detected_foods_food_item']).toBe('SET NULL');
      expect(politique['fk_recommendations_meal']).toBe('SET NULL');

      // CASCADE : tout ce qui est rattache a un compte, pour rendre le droit a
      // l'effacement realisable.
      for (const contrainte of [
        'fk_user_profiles_user',
        'fk_user_settings_user',
        'fk_user_goals_user',
        'fk_user_consents_user',
        'fk_user_allergies_user',
        'fk_meals_user',
        'fk_activity_sessions_user',
        'fk_recommendations_user',
        'fk_weight_records_user',
        'fk_water_intake_user',
        'fk_daily_summaries_user',
        'fk_notifications_user',
        'fk_meal_items_meal',
        'fk_meal_images_meal',
        'fk_detected_foods_analysis',
        'ai_analyses_image_coherente',
      ]) {
        expect(politique[contrainte]).toBe('CASCADE');
      }
    });
  });
});
