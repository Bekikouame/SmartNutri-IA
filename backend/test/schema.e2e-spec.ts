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

  /**
   * Tables ajoutees par le backend, hors §5.
   *
   * Elles sont listees A PART, et non ajoutees a TABLES_OFFICIELLES, parce que
   * les deux listes n'ont pas le meme statut : le §9 interdit de toucher aux
   * tables du cahier des charges, alors que celles-ci sont nos choix de mise en
   * oeuvre. Les melanger ferait perdre cette frontiere.
   *
   * - refresh_tokens (etape 4) : voir D-015.
   * - allergens, food_item_allergens (correction des allergenes, 2026-12-10) :
   *   la reference des 14 allergenes du reglement (UE) 1169/2011 et la
   *   composition des fiches. Elles corrigent un defaut de conception - le
   *   nom d'un plat ne nomme pas ses ingredients - et ont ete autorisees
   *   explicitement par le proprietaire du projet. Voir D-025.
   */
  const TABLES_TECHNIQUES = ['refresh_tokens', 'allergens', 'food_item_allergens'] as const;

  const TOUTES_LES_TABLES = [...TABLES_OFFICIELLES, ...TABLES_TECHNIQUES];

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
    // Etape 4, avec la table refresh_tokens.
    'refresh_token_revocation_reason',
    // Correction des allergenes : « contient » et « peut contenir ». Il n'y a
    // volontairement PAS de valeur « absent » - elle finirait par etre lue
    // comme une garantie d'innocuite, ce que le §9 interdit.
    'allergen_presence',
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

    it.each(TABLES_TECHNIQUES)('la table technique %s existe', async (table) => {
      const rows = await dataSource.query<{ n: string }[]>(
        `SELECT count(*)::text AS n FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name = $1`,
        [table],
      );

      expect(rows[0]?.n).toBe('1');
    });

    it('il y a exactement 23 tables, ni plus ni moins', async () => {
      // Le cahier des charges interdit de supprimer, fusionner ou renommer une
      // table sans accord. Compter protege aussi contre l'ajout silencieux
      // d'une table de travail oubliee en production.
      const rows = await dataSource.query<{ table_name: string }[]>(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
            AND table_name <> 'typeorm_migrations'
          ORDER BY table_name`,
      );

      // Ecrit avec 20 tables a l'etape 3. La 21e est arrivee a l'etape 4 : le
      // test n'a pas ete affaibli, la liste attendue a ete etendue
      // explicitement, de sorte qu'une 22e table non declaree le ferait
      // echouer a son tour.
      expect(rows.map((r) => r.table_name).sort()).toEqual([...TOUTES_LES_TABLES].sort());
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
    // Ce garde-fou est decrit en tete de fichier. Il a ete etendu a l'etape 6,
    // qui ajoute une extension, une fonction et deux expressions d'index -
    // toutes aussi invisibles pour `migration:generate` que les precedentes.

    it.each([
      ['users_email_lower_unique', 'lower(email)'],
      ['user_allergies_nom_unique', 'lower(allergy_name)'],
      ['food_items_name_source_unique', 'lower(name)'],
      // Etape 6 : la source etait restee sensible a la casse, ce qui laissait
      // le meme aliment exister deux fois dans le meme referentiel.
      ['food_items_name_source_unique', 'lower(source)'],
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
      // Etape 6 : l'index porte le nom SANS ACCENT, et non le nom brut. Sans
      // cela, « creme » ne trouverait pas « Creme fraiche » - ce qui rend une
      // recherche inutilisable dans un catalogue alimentaire francais.
      expect(rows[0]?.indexdef).toContain('sans_accent(name)');
    });

    it("l'index GIN des synonymes d'allergene existe", async () => {
      // Ajoute par la migration « Allergenes », et invisible pour
      // `migration:generate` comme les autres : une classe d'operateurs ne
      // s'exprime pas en metadonnees TypeORM. Verifie par son nom, sinon une
      // regeneration appliquee sans relecture le supprimerait - et la
      // resolution d'un texte libre vers la reference ferait un parcours
      // complet a chaque ecriture d'allergie.
      const rows = await dataSource.query<{ indexdef: string }[]>(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = 'public' AND indexname = 'idx_allergens_synonyms'`,
      );

      expect(rows).toHaveLength(1);
      expect(rows[0]?.indexdef).toContain('USING gin');
      expect(rows[0]?.indexdef).toContain('synonyms');
    });

    it.each(['pg_trgm', 'unaccent'])("l'extension %s est installee", async (extension) => {
      const rows = await dataSource.query<{ extname: string }[]>(
        `SELECT extname FROM pg_extension WHERE extname = $1`,
        [extension],
      );

      expect(rows).toHaveLength(1);
    });

    it('la fonction sans_accent existe et est declaree IMMUTABLE', async () => {
      // IMMUTABLE est indispensable : PostgreSQL refuse une expression d'index
      // qui ne l'est pas. `unaccent` elle-meme est seulement STABLE, d'ou cette
      // enveloppe. Si quelqu'un la recreait en STABLE, l'index deviendrait
      // impossible a reconstruire - d'ou ce test.
      const rows = await dataSource.query<{ volatilite: string }[]>(
        `SELECT p.provolatile::text AS volatilite
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname = 'sans_accent'`,
      );

      expect(rows).toHaveLength(1);
      // 'i' = immutable, 's' = stable, 'v' = volatile.
      expect(rows[0]?.volatilite).toBe('i');
    });

    it('sans_accent retire les accents, la ligature oe ET normalise l apostrophe', async () => {
      const rows = await dataSource.query<{ resultat: string }[]>(
        `SELECT sans_accent($1) AS resultat`,
        ['Crème brûlée au bœuf, pêche à l’eau'],
      );

      // L'apostrophe typographique « ’ » devient une apostrophe droite « ' » :
      // decouvert en executant ce test, le dictionnaire `unaccent` normalisant
      // plus que les seuls accents. C'est un gain reel pour la recherche -
      // personne ne tape « ’ » dans un champ de recherche, alors qu'un
      // referentiel officiel l'utilise. L'assertion le fixe explicitement pour
      // qu'une mise a jour du dictionnaire qui changerait ce comportement soit
      // reperee.
      expect(rows[0]?.resultat).toBe("Creme brulee au boeuf, peche a l'eau");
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
    it('les six index partiels attendus sont presents, et eux seuls', async () => {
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
        // Etape 4 : les jetons revoques ou consommes restent en base comme
        // trace, mais l'index ne porte que sur les jetons encore actifs.
        'idx_refresh_tokens_actifs',
        'user_goals_un_seul_actif',
      ]);
    });
  });

  describe('Conventions appliquees a toutes les tables', () => {
    it('toutes les cles primaires sont des uuid par defaut uuidv7()', async () => {
      const rows = await dataSource.query<{ table_name: string; column_default: string }[]>(
        `SELECT c.table_name, c.column_default
           FROM information_schema.columns c
          WHERE c.table_schema = 'public' AND c.column_name = 'id'
            AND c.table_name <> 'typeorm_migrations'
          ORDER BY c.table_name`,
      );

      // La convention vaut pour TOUTES les tables, celles du cahier des
      // charges comme celles que nous ajoutons : un identifiant qui ne serait
      // pas ordonnable dans le temps casserait la pagination par curseur.
      expect(rows).toHaveLength(TOUTES_LES_TABLES.length);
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

    it('les 25 cles etrangeres attendues sont declarees', async () => {
      const rows = await dataSource.query<{ n: string }[]>(
        `SELECT count(*)::text AS n FROM pg_constraint c
            JOIN pg_namespace n ON n.oid = c.connamespace
          WHERE n.nspname = 'public' AND c.contype = 'f'`,
      );

      // 20 cles simples + la cle composite de `ai_analyses` + celle de
      // `refresh_tokens` ajoutee a l'etape 4 + les trois de la correction des
      // allergenes : les deux de `food_item_allergens` et celle que
      // `user_allergies` porte desormais vers la reference.
      expect(rows[0]?.n).toBe('25');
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
        // Etape 4 : sans cette cascade, des empreintes de jetons
        // survivraient a l'effacement de leur proprietaire.
        'fk_refresh_tokens_user',
      ]) {
        expect(politique[contrainte]).toBe('CASCADE');
      }
    });
  });
});
