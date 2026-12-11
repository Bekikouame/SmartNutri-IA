import { Test, type TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import type { DataSource, QueryRunner } from 'typeorm';

import { AppModule } from '../src/app.module.js';
import { User } from '../src/modules/users/entities/user.entity.js';

/**
 * Tests de COMPORTEMENT du schema — etape 3.
 *
 * Ils verifient ce que la base accepte et ce qu'elle refuse : relations,
 * politiques de suppression, contraintes de validation, unicites, declencheurs,
 * et le calcul nutritionnel du §7.6.
 *
 *   Prerequis :  npm run db:up && npm run migration:run:test
 *
 * ISOLATION
 *
 * Chaque test s'execute dans une TRANSACTION annulee a la fin. Aucune ligne
 * n'est donc jamais validee : les tests ne se polluent pas entre eux et la base
 * de test reste vide, quel que soit l'ordre d'execution ou un echec en cours de
 * route.
 *
 * Pour les cas qui attendent un REFUS, l'aide `refuse()` pose un point de
 * reprise (`SAVEPOINT`) avant la requete. Sans lui, la premiere erreur SQL
 * avorterait la transaction entiere et tous les tests suivants du meme bloc
 * echoueraient en cascade, pour une raison sans rapport avec ce qu'ils
 * verifient.
 */
describe('Contraintes et relations (integration) — etape 3', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let runner: QueryRunner;

  /** Compteur garantissant l'unicite des valeurs generees entre tests. */
  let compteur = 0;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    await moduleRef.init();
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  beforeEach(async () => {
    compteur += 1;
    runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
  });

  afterEach(async () => {
    if (runner.isTransactionActive) {
      await runner.rollbackTransaction();
    }
    await runner.release();
  });

  /** Erreur SQL telle que PostgreSQL l'a renvoyee, reduite a ce qui est utile
   *  pour une assertion : le code SQLSTATE et le nom de la contrainte. */
  interface ErreurSql {
    code: string | undefined;
    contrainte: string | undefined;
    message: string;
  }

  /**
   * Execute une requete qui doit ECHOUER et renvoie l'erreur de PostgreSQL.
   *
   * @throws si la requete reussit — un refus attendu qui n'arrive pas est un
   *   defaut du schema, pas un test a ignorer.
   */
  async function refuse(sql: string, parametres: unknown[] = []): Promise<ErreurSql> {
    await runner.query('SAVEPOINT essai');
    try {
      await runner.query(sql, parametres);
    } catch (erreur: unknown) {
      await runner.query('ROLLBACK TO SAVEPOINT essai');
      const details = (erreur as { driverError?: { code?: string; constraint?: string } })
        .driverError;
      return {
        code: details?.code,
        contrainte: details?.constraint,
        message: erreur instanceof Error ? erreur.message : String(erreur),
      };
    }
    await runner.query('ROLLBACK TO SAVEPOINT essai');
    throw new Error(`La requete aurait du etre refusee par PostgreSQL : ${sql}`);
  }

  /**
   * Execute une requete de lecture et renvoie ses lignes typees.
   *
   * `QueryRunner.query` n'est pas generique dans TypeORM 1.x - contrairement a
   * `DataSource.query` - et renvoie `QueryResult<any>`. Cette aide concentre la
   * conversion en un seul endroit plutot que de la repandre dans chaque test.
   */
  async function lignes<T>(sql: string, parametres: unknown[] = []): Promise<T[]> {
    return (await runner.query(sql, parametres)) as T[];
  }

  /** Renvoie l'unique colonne de l'unique ligne attendue. */
  async function valeur<T>(sql: string, parametres: unknown[] = []): Promise<T> {
    const resultat = await lignes<Record<string, T>>(sql, parametres);
    const premiere = resultat[0];
    if (premiere === undefined) {
      throw new Error(`Aucune ligne renvoyee par : ${sql}`);
    }
    return Object.values(premiere)[0];
  }

  async function nombre(sql: string, parametres: unknown[] = []): Promise<number> {
    return Number(await valeur<string>(sql, parametres));
  }

  // --- Fixtures -------------------------------------------------------------

  async function creerUtilisateur(): Promise<string> {
    return valeur<string>(`INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id`, [
      `essai${compteur}.${Math.random().toString(36).slice(2)}@example.com`,
      'argon2id$factice',
    ]);
  }

  async function creerCategorie(): Promise<string> {
    return valeur<string>(`INSERT INTO food_categories (name) VALUES ($1) RETURNING id`, [
      `categorie-${compteur}-${Math.random().toString(36).slice(2)}`,
    ]);
  }

  async function creerAliment(
    categoryId: string,
    options: { nom?: string; source?: string; calories?: number } = {},
  ): Promise<string> {
    return valeur<string>(
      `INSERT INTO food_items (category_id, name, source, calories_per_100g,
                               proteins_per_100g, carbohydrates_per_100g,
                               fats_per_100g, fiber_per_100g)
       VALUES ($1, $2, $3, $4, 27.30, 0, 3.57, 0) RETURNING id`,
      [
        categoryId,
        options.nom ?? `aliment-${compteur}-${Math.random().toString(36).slice(2)}`,
        options.source ?? 'CIQUAL',
        options.calories ?? 239,
      ],
    );
  }

  async function creerRepas(userId: string, statut = 'draft'): Promise<string> {
    return valeur<string>(
      `INSERT INTO meals (user_id, meal_type, meal_date, status)
       VALUES ($1, 'lunch', CURRENT_DATE, $2::meal_status) RETURNING id`,
      [userId, statut],
    );
  }

  async function creerImage(mealId: string): Promise<string> {
    return valeur<string>(
      `INSERT INTO meal_images (meal_id, storage_key, mime_type, file_size)
       VALUES ($1, $2, 'image/jpeg', 204800) RETURNING id`,
      [mealId, `repas/${compteur}/${Math.random().toString(36).slice(2)}.jpg`],
    );
  }

  async function creerAnalyse(
    mealId: string,
    mealImageId: string,
    statut = 'pending',
  ): Promise<string> {
    const terminal = statut === 'completed' || statut === 'failed';
    return valeur<string>(
      `INSERT INTO ai_analyses (meal_id, meal_image_id, model_name, model_version,
                                status, analyzed_at, error_message)
       VALUES ($1, $2, 'fournisseur-simule', '0.1.0', $3::analysis_status,
               CASE WHEN $4 THEN now() ELSE NULL END,
               CASE WHEN $3 = 'failed' THEN 'echec simule' ELSE NULL END)
       RETURNING id`,
      [mealId, mealImageId, statut, terminal],
    );
  }

  async function creerActivite(): Promise<string> {
    return valeur<string>(
      `INSERT INTO activities (name, category, intensity)
       VALUES ($1, 'cardio', 'moderate') RETURNING id`,
      [`activite-${compteur}-${Math.random().toString(36).slice(2)}`],
    );
  }

  // ==========================================================================
  describe('Calcul nutritionnel du §7.6', () => {
    it('180 g a 239 kcal/100 g donnent exactement 430,20 kcal', async () => {
      const categorie = await creerCategorie();
      const aliment = await creerAliment(categorie, { calories: 239 });
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);

      // Le calcul est fait par PostgreSQL, dans la requete d'insertion, et non
      // en TypeScript : voir `src/database/numeric.ts`.
      const calories = await valeur<string>(
        `INSERT INTO meal_items (meal_id, food_item_id, quantity_g, calories,
                                 proteins, carbohydrates, fats, fiber)
         SELECT $1, f.id, 180,
                round(180 / 100.0 * f.calories_per_100g, 2),
                round(180 / 100.0 * f.proteins_per_100g, 2),
                round(180 / 100.0 * f.carbohydrates_per_100g, 2),
                round(180 / 100.0 * f.fats_per_100g, 2),
                round(180 / 100.0 * f.fiber_per_100g, 2)
           FROM food_items f WHERE f.id = $2
         RETURNING calories`,
        [repas, aliment],
      );

      expect(calories).toBe('430.20');
    });

    it('numeric additionne exactement la ou float8 se trompe', async () => {
      const exactEnNumeric = await valeur<boolean>(`SELECT (0.1 + 0.2 = 0.3) AS resultat`);
      const fauxEnFlottant = await valeur<boolean>(
        `SELECT (0.1::float8 + 0.2::float8 = 0.3) AS resultat`,
      );

      expect(exactEnNumeric).toBe(true);
      expect(fauxEnFlottant).toBe(false);
    });

    it('un cumul journalier reste exact sur un grand nombre de lignes', async () => {
      // 300 lignes de 3,33 g : un flottant accumulerait une derive visible,
      // numeric donne exactement 999,00.
      const total = await valeur<string>(
        `SELECT sum(valeur)::numeric(9,2)::text AS total
           FROM (SELECT 3.33::numeric(9,2) AS valeur FROM generate_series(1, 300)) s`,
      );

      expect(total).toBe('999.00');
    });
  });

  // ==========================================================================
  describe("DROIT A L'EFFACEMENT : suppression en cascade d'un compte", () => {
    /** Cree un compte dote d'une ligne dans chacune des 12 tables rattachees. */
    async function creerCompteComplet(): Promise<string> {
      const utilisateur = await creerUtilisateur();
      const categorie = await creerCategorie();
      const aliment = await creerAliment(categorie);
      const activite = await creerActivite();
      const repas = await creerRepas(utilisateur, 'confirmed');
      const image = await creerImage(repas);
      const analyse = await creerAnalyse(repas, image, 'completed');

      await runner.query(`INSERT INTO user_profiles (user_id, first_name) VALUES ($1, 'Alice')`, [
        utilisateur,
      ]);
      await runner.query(`INSERT INTO user_settings (user_id) VALUES ($1)`, [utilisateur]);
      await runner.query(
        `INSERT INTO user_goals (user_id, goal_type, start_date)
         VALUES ($1, 'weight_loss', CURRENT_DATE)`,
        [utilisateur],
      );
      await runner.query(
        `INSERT INTO user_consents (user_id, consent_type, is_granted)
         VALUES ($1, 'privacy_policy', true)`,
        [utilisateur],
      );
      await runner.query(
        `INSERT INTO user_allergies (user_id, allergy_name, severity)
         VALUES ($1, 'arachide', 'severe')`,
        [utilisateur],
      );
      await runner.query(
        `INSERT INTO meal_items (meal_id, food_item_id, quantity_g, calories, proteins,
                                 carbohydrates, fats, fiber)
         VALUES ($1, $2, 180, 430.20, 49.14, 0, 6.43, 0)`,
        [repas, aliment],
      );
      await runner.query(
        `INSERT INTO detected_foods (analysis_id, food_item_id, detected_name, confidence_score)
         VALUES ($1, $2, 'poulet', 0.820)`,
        [analyse, aliment],
      );
      await runner.query(
        `INSERT INTO activity_sessions (user_id, activity_id, duration_minutes, performed_at)
         VALUES ($1, $2, 45, now())`,
        [utilisateur, activite],
      );
      await runner.query(
        `INSERT INTO recommendations (user_id, meal_id, recommendation_type, content, reason)
         VALUES ($1, $2, 'nutrition', 'Augmentez les fibres', 'Fibres sous l objectif')`,
        [utilisateur, repas],
      );
      await runner.query(
        `INSERT INTO weight_records (user_id, weight_kg, recorded_at) VALUES ($1, 72.40, now())`,
        [utilisateur],
      );
      await runner.query(
        `INSERT INTO water_intake (user_id, quantity_ml, consumed_at) VALUES ($1, 250, now())`,
        [utilisateur],
      );
      await runner.query(
        `INSERT INTO daily_summaries (user_id, summary_date, calories_consumed)
         VALUES ($1, CURRENT_DATE, 430.20)`,
        [utilisateur],
      );
      await runner.query(
        `INSERT INTO notifications (user_id, title, message, notification_type)
         VALUES ($1, 'Analyse prete', 'Votre repas est analyse', 'analysis_ready')`,
        [utilisateur],
      );

      return utilisateur;
    }

    const TABLES_RATTACHEES = [
      'user_profiles',
      'user_settings',
      'user_goals',
      'user_consents',
      'user_allergies',
      'meals',
      'activity_sessions',
      'recommendations',
      'weight_records',
      'water_intake',
      'daily_summaries',
      'notifications',
    ] as const;

    it('la suppression SANS le drapeau est refusee par le declencheur', async () => {
      const utilisateur = await creerCompteComplet();

      const erreur = await refuse(`DELETE FROM users WHERE id = $1`, [utilisateur]);

      // Le declencheur d'ajout seul de `user_consents` bloque la cascade. Ce
      // n'est pas un defaut : c'est la preuve que la protection ne se contourne
      // pas par un chemin detourne.
      expect(erreur.message).toContain('user_consents est en ajout seul');
      expect(await nombre(`SELECT count(*) FROM users WHERE id = $1`, [utilisateur])).toBe(1);
    });

    it('la suppression AVEC le drapeau efface le compte et tout ce qui en depend', async () => {
      const utilisateur = await creerCompteComplet();

      await runner.query(`SET LOCAL smartnutri.effacement_compte = 'on'`);
      await runner.query(`DELETE FROM users WHERE id = $1`, [utilisateur]);

      expect(await nombre(`SELECT count(*) FROM users WHERE id = $1`, [utilisateur])).toBe(0);
      for (const table of TABLES_RATTACHEES) {
        expect(
          await nombre(`SELECT count(*) FROM ${table} WHERE user_id = $1`, [utilisateur]),
        ).toBe(0);
      }
    });

    it('la cascade atteint aussi les tables petites-filles du repas', async () => {
      const utilisateur = await creerCompteComplet();

      // Les identifiants sont releves AVANT la suppression : apres, plus rien
      // ne permettrait de retrouver ces lignes, puisque le repas qui y menait
      // aura disparu.
      const identifiants = async (requete: string): Promise<string[]> => {
        const resultat = await lignes<{ id: string }>(requete, [utilisateur]);
        return resultat.map((ligne) => ligne.id);
      };

      const avant = {
        items: await identifiants(
          `SELECT mi.id FROM meal_items mi
             JOIN meals m ON m.id = mi.meal_id
            WHERE m.user_id = $1`,
        ),
        images: await identifiants(
          `SELECT img.id FROM meal_images img
             JOIN meals m ON m.id = img.meal_id
            WHERE m.user_id = $1`,
        ),
        analyses: await identifiants(
          `SELECT a.id FROM ai_analyses a
             JOIN meals m ON m.id = a.meal_id
            WHERE m.user_id = $1`,
        ),
        detections: await identifiants(
          `SELECT df.id FROM detected_foods df
             JOIN ai_analyses a ON a.id = df.analysis_id
             JOIN meals m ON m.id = a.meal_id
            WHERE m.user_id = $1`,
        ),
      };

      await runner.query(`SET LOCAL smartnutri.effacement_compte = 'on'`);
      await runner.query(`DELETE FROM users WHERE id = $1`, [utilisateur]);

      // Ces quatre tables n'ont pas de `user_id` : elles ne sont atteintes que
      // par la chaine users -> meals -> meal_images -> ai_analyses ->
      // detected_foods. Un maillon manquant laisserait des donnees orphelines.
      //
      // ASSERTION REECRITE A L'ETAPE 7, EN DEUX TEMPS
      //
      // Elle comptait la TOTALITE de chaque table, ce qui fonctionnait tant
      // qu'aucune autre suite ne creait de repas. La suite de l'etape 7 en
      // cree, et ce test est devenu rouge sur 44 lignes qui ne le concernaient
      // pas.
      //
      // Le remplacer par un comptage filtre sur le compte efface - la premiere
      // idee, et une REGRESSION - est le piege a eviter ici : apres la
      // suppression, le repas n'existe plus, donc toute jointure qui passe par
      // lui rend zero MEME SI les lignes filles sont restees. Le comptage
      // global, lui, les aurait vues.
      //
      // Deux assertions sont donc posees, et chacune couvre ce que l'autre ne
      // voit pas :
      //
      //  1. les lignes relevees AVANT la suppression ont disparu, interrogees
      //     par leur propre identifiant - sans passer par le repas ;
      //  2. aucune ligne ORPHELINE n'existe dans ces tables, quel que soit le
      //     compte qui l'a creee. C'est ce que le comptage global cherchait a
      //     dire, exprime d'une facon qui ne depend plus de ce que les autres
      //     suites laissent en base.
      expect(avant.items.length).toBeGreaterThan(0);
      expect(avant.images.length).toBeGreaterThan(0);
      expect(avant.analyses.length).toBeGreaterThan(0);
      expect(avant.detections.length).toBeGreaterThan(0);

      for (const [table, liste] of [
        ['meal_items', avant.items],
        ['meal_images', avant.images],
        ['ai_analyses', avant.analyses],
        ['detected_foods', avant.detections],
      ] as const) {
        expect(
          await nombre(`SELECT count(*) FROM ${table} WHERE id = ANY($1::uuid[])`, [liste]),
        ).toBe(0);
      }

      // Aucun orphelin, dans aucune des quatre tables. Si une cle etrangere
      // venait a manquer, la suppression du parent laisserait ici une ligne
      // dont le parent est introuvable - et c'est le seul moyen de le voir.
      for (const [enfant, colonne, parent] of [
        ['meal_items', 'meal_id', 'meals'],
        ['meal_images', 'meal_id', 'meals'],
        ['ai_analyses', 'meal_id', 'meals'],
        ['detected_foods', 'analysis_id', 'ai_analyses'],
      ] as const) {
        expect(
          await nombre(
            `SELECT count(*) FROM ${enfant} e
              WHERE NOT EXISTS (SELECT 1 FROM ${parent} p WHERE p.id = e.${colonne})`,
          ),
        ).toBe(0);
      }

      expect(await nombre(`SELECT count(*) FROM meals WHERE user_id = $1`, [utilisateur])).toBe(0);
    });

    it("le drapeau ne survit pas a la transaction qui l'a pose", async () => {
      await runner.query(`SET LOCAL smartnutri.effacement_compte = 'on'`);
      expect(
        await valeur<string>(`SELECT current_setting('smartnutri.effacement_compte', true)`),
      ).toBe('on');

      // Meme connexion physique, transaction suivante : c'est exactement ce qui
      // se passe avec un pool de connexions. Si le drapeau fuyait, toute
      // requete ulterieure de l'application pourrait supprimer des
      // consentements.
      await runner.rollbackTransaction();
      await runner.startTransaction();

      // La valeur n'est pas NULL mais la chaine VIDE : une fois qu'un parametre
      // personnalise a ete nomme dans une session, PostgreSQL en garde
      // l'emplacement, avec une valeur vide. Constate, et non suppose.
      const apresAnnulation = await valeur<string>(
        `SELECT current_setting('smartnutri.effacement_compte', true)`,
      );
      expect(apresAnnulation).toBe('');
      expect(apresAnnulation).not.toBe('on');

      // Verification par le COMPORTEMENT, qui est la seule qui compte : le
      // declencheur refuse de nouveau la suppression. Comparer la valeur du
      // drapeau ne prouverait rien si le declencheur la testait autrement.
      const utilisateur = await creerUtilisateur();
      await runner.query(
        `INSERT INTO user_consents (user_id, consent_type, is_granted)
         VALUES ($1, 'analytics', true)`,
        [utilisateur],
      );

      const erreur = await refuse(`DELETE FROM user_consents WHERE user_id = $1`, [utilisateur]);

      expect(erreur.message).toContain('ajout seul');
    });
  });

  // ==========================================================================
  describe("RESTRICT : protection de l'historique", () => {
    it('un aliment deja consomme ne peut pas etre supprime du catalogue', async () => {
      const utilisateur = await creerUtilisateur();
      const categorie = await creerCategorie();
      const aliment = await creerAliment(categorie);
      const repas = await creerRepas(utilisateur);
      await runner.query(
        `INSERT INTO meal_items (meal_id, food_item_id, quantity_g, calories, proteins,
                                 carbohydrates, fats, fiber)
         VALUES ($1, $2, 100, 239.00, 27.30, 0, 3.57, 0)`,
        [repas, aliment],
      );

      const erreur = await refuse(`DELETE FROM food_items WHERE id = $1`, [aliment]);

      // 23001 `restrict_violation`, et non 23503 `foreign_key_violation` : les
      // deux codes sont distincts dans PostgreSQL. RESTRICT refuse l'operation
      // immediatement, sans attendre la fin de l'instruction, la ou NO ACTION
      // verifie seulement a la fin. Le code renvoye a ete constate, non
      // suppose.
      expect(erreur.code).toBe('23001');
      expect(erreur.contrainte).toBe('fk_meal_items_food_item');
    });

    it('une categorie encore utilisee ne peut pas etre supprimee', async () => {
      const categorie = await creerCategorie();
      await creerAliment(categorie);

      const erreur = await refuse(`DELETE FROM food_categories WHERE id = $1`, [categorie]);

      expect(erreur.contrainte).toBe('fk_food_items_category');
    });

    it('une activite deja pratiquee ne peut pas etre supprimee', async () => {
      const utilisateur = await creerUtilisateur();
      const activite = await creerActivite();
      await runner.query(
        `INSERT INTO activity_sessions (user_id, activity_id, duration_minutes, performed_at)
         VALUES ($1, $2, 30, now())`,
        [utilisateur, activite],
      );

      const erreur = await refuse(`DELETE FROM activities WHERE id = $1`, [activite]);

      expect(erreur.contrainte).toBe('fk_activity_sessions_activity');
    });
  });

  // ==========================================================================
  describe('SET NULL : la ligne garde son sens sans sa reference', () => {
    it('supprimer un repas conserve la recommandation en la detachant', async () => {
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);
      const recommandation = await valeur<string>(
        `INSERT INTO recommendations (user_id, meal_id, recommendation_type, content, reason)
         VALUES ($1, $2, 'hydration', 'Buvez un verre d eau', 'Hydratation insuffisante')
         RETURNING id`,
        [utilisateur, repas],
      );

      await runner.query(`DELETE FROM meals WHERE id = $1`, [repas]);

      const restante = await lignes<{ meal_id: string | null }>(
        `SELECT meal_id FROM recommendations WHERE id = $1`,
        [recommandation],
      );
      expect(restante).toHaveLength(1);
      expect(restante[0]?.meal_id).toBeNull();
    });

    it('supprimer un aliment detache la detection sans la perdre', async () => {
      const utilisateur = await creerUtilisateur();
      const categorie = await creerCategorie();
      const aliment = await creerAliment(categorie);
      const repas = await creerRepas(utilisateur);
      const image = await creerImage(repas);
      const analyse = await creerAnalyse(repas, image);
      const detection = await valeur<string>(
        `INSERT INTO detected_foods (analysis_id, food_item_id, detected_name, confidence_score)
         VALUES ($1, $2, 'blanc de poulet', 0.910) RETURNING id`,
        [analyse, aliment],
      );

      // Aucune ligne de `meal_items` ne reference cet aliment : le RESTRICT ne
      // s'applique pas, et la detection non confirmee n'empeche pas le
      // nettoyage du catalogue.
      await runner.query(`DELETE FROM food_items WHERE id = $1`, [aliment]);

      const restante = await lignes<{ food_item_id: string | null; detected_name: string }>(
        `SELECT food_item_id, detected_name FROM detected_foods WHERE id = $1`,
        [detection],
      );
      expect(restante[0]?.food_item_id).toBeNull();
      // Le nom detecte survit : c'est ce qui rend la ligne encore exploitable.
      expect(restante[0]?.detected_name).toBe('blanc de poulet');
    });
  });

  // ==========================================================================
  describe("Cascade a l'interieur de l'arbre d'un repas", () => {
    it('supprimer une image supprime ses analyses, via la cle composite', async () => {
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);
      const image = await creerImage(repas);
      await creerAnalyse(repas, image, 'completed');

      await runner.query(`DELETE FROM meal_images WHERE id = $1`, [image]);

      expect(
        await nombre(`SELECT count(*) FROM ai_analyses WHERE meal_image_id = $1`, [image]),
      ).toBe(0);
    });

    it('supprimer une analyse supprime ses detections', async () => {
      const utilisateur = await creerUtilisateur();
      const categorie = await creerCategorie();
      const aliment = await creerAliment(categorie);
      const repas = await creerRepas(utilisateur);
      const image = await creerImage(repas);
      const analyse = await creerAnalyse(repas, image);
      await runner.query(
        `INSERT INTO detected_foods (analysis_id, food_item_id, detected_name, confidence_score)
         VALUES ($1, $2, 'poulet', 0.800)`,
        [analyse, aliment],
      );

      await runner.query(`DELETE FROM ai_analyses WHERE id = $1`, [analyse]);

      expect(
        await nombre(`SELECT count(*) FROM detected_foods WHERE analysis_id = $1`, [analyse]),
      ).toBe(0);
    });
  });

  // ==========================================================================
  describe('COHERENCE IMAGE / REPAS : la cle etrangere composite', () => {
    it('une analyse sur une image du bon repas est acceptee', async () => {
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);
      const image = await creerImage(repas);

      const analyse = await creerAnalyse(repas, image);

      expect(analyse).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("une analyse sur l'image d'un AUTRE repas est refusee par la base", async () => {
      const utilisateur = await creerUtilisateur();
      const repasA = await creerRepas(utilisateur);
      const repasB = await creerRepas(utilisateur);
      const imageDuRepasA = await creerImage(repasA);

      // `meal_image_id` designe une image du repas A, `meal_id` designe le
      // repas B : le couple n'existe pas dans `meal_images`.
      const erreur = await refuse(
        `INSERT INTO ai_analyses (meal_id, meal_image_id, model_name, model_version)
         VALUES ($1, $2, 'fournisseur-simule', '0.1.0')`,
        [repasB, imageDuRepasA],
      );

      expect(erreur.code).toBe('23503');
      expect(erreur.contrainte).toBe('ai_analyses_image_coherente');
    });
  });

  // ==========================================================================
  describe('ANTI-DOUBLE-TRAITEMENT : une seule analyse en cours par image', () => {
    it('deux analyses en attente sur la meme image sont refusees', async () => {
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);
      const image = await creerImage(repas);
      await creerAnalyse(repas, image, 'pending');

      const erreur = await refuse(
        `INSERT INTO ai_analyses (meal_id, meal_image_id, model_name, model_version, status)
         VALUES ($1, $2, 'fournisseur-simule', '0.1.0', 'processing')`,
        [repas, image],
      );

      expect(erreur.code).toBe('23505');
      expect(erreur.contrainte).toBe('ai_analyses_une_seule_en_cours');
    });

    it("la REANALYSE reste possible une fois l'analyse terminee", async () => {
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);
      const image = await creerImage(repas);
      const premiere = await creerAnalyse(repas, image, 'pending');

      await runner.query(
        `UPDATE ai_analyses SET status = 'completed', analyzed_at = now(), confidence_score = 0.870
          WHERE id = $1`,
        [premiere],
      );
      await creerAnalyse(repas, image, 'pending');

      // Les deux lignes coexistent : l'historique des traitements est conserve,
      // comme demande au §5.12.
      expect(
        await nombre(`SELECT count(*) FROM ai_analyses WHERE meal_image_id = $1`, [image]),
      ).toBe(2);
    });

    it('deux analyses terminees sur la meme image sont acceptees', async () => {
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);
      const image = await creerImage(repas);

      await creerAnalyse(repas, image, 'failed');
      await creerAnalyse(repas, image, 'completed');

      expect(
        await nombre(`SELECT count(*) FROM ai_analyses WHERE meal_image_id = $1`, [image]),
      ).toBe(2);
    });
  });

  // ==========================================================================
  describe('UN SEUL OBJECTIF ACTIF a la fois', () => {
    it('un deuxieme objectif actif est refuse', async () => {
      const utilisateur = await creerUtilisateur();
      await runner.query(
        `INSERT INTO user_goals (user_id, goal_type, start_date)
         VALUES ($1, 'weight_loss', CURRENT_DATE)`,
        [utilisateur],
      );

      const erreur = await refuse(
        `INSERT INTO user_goals (user_id, goal_type, start_date)
         VALUES ($1, 'muscle_gain', CURRENT_DATE)`,
        [utilisateur],
      );

      expect(erreur.contrainte).toBe('user_goals_un_seul_actif');
    });

    it("cloturer l'objectif courant libere la place pour le suivant", async () => {
      const utilisateur = await creerUtilisateur();
      const premier = await valeur<string>(
        `INSERT INTO user_goals (user_id, goal_type, start_date)
         VALUES ($1, 'weight_loss', CURRENT_DATE) RETURNING id`,
        [utilisateur],
      );

      await runner.query(`UPDATE user_goals SET status = 'achieved' WHERE id = $1`, [premier]);
      await runner.query(
        `INSERT INTO user_goals (user_id, goal_type, start_date)
         VALUES ($1, 'maintenance', CURRENT_DATE)`,
        [utilisateur],
      );

      // L'historique n'est pas borne : seul le nombre d'objectifs
      // SIMULTANEMENT actifs l'est.
      expect(
        await nombre(`SELECT count(*) FROM user_goals WHERE user_id = $1`, [utilisateur]),
      ).toBe(2);
      expect(
        await nombre(`SELECT count(*) FROM user_goals WHERE user_id = $1 AND status = 'active'`, [
          utilisateur,
        ]),
      ).toBe(1);
    });

    it('deux utilisateurs peuvent avoir chacun un objectif actif', async () => {
      const premier = await creerUtilisateur();
      const second = await creerUtilisateur();

      for (const utilisateur of [premier, second]) {
        await runner.query(
          `INSERT INTO user_goals (user_id, goal_type, start_date)
           VALUES ($1, 'weight_loss', CURRENT_DATE)`,
          [utilisateur],
        );
      }

      expect(
        await nombre(`SELECT count(*) FROM user_goals WHERE user_id IN ($1, $2)`, [
          premier,
          second,
        ]),
      ).toBe(2);
    });
  });

  // ==========================================================================
  describe('Unicites insensibles a la casse', () => {
    it('deux adresses ne differant que par la casse sont le meme compte', async () => {
      await runner.query(`INSERT INTO users (email, password_hash) VALUES ($1, $2)`, [
        `Alice.Martin${compteur}@Example.COM`,
        'argon2id$factice',
      ]);

      const erreur = await refuse(`INSERT INTO users (email, password_hash) VALUES ($1, $2)`, [
        `alice.martin${compteur}@example.com`,
        'argon2id$factice',
      ]);

      expect(erreur.code).toBe('23505');
      expect(erreur.contrainte).toBe('users_email_lower_unique');
    });

    it('une allergie ne peut pas etre declaree deux fois sous une autre casse', async () => {
      const utilisateur = await creerUtilisateur();
      await runner.query(
        `INSERT INTO user_allergies (user_id, allergy_name, severity)
         VALUES ($1, 'Arachide', 'severe')`,
        [utilisateur],
      );

      const erreur = await refuse(
        `INSERT INTO user_allergies (user_id, allergy_name, severity)
         VALUES ($1, 'arachide', 'mild')`,
        [utilisateur],
      );

      expect(erreur.contrainte).toBe('user_allergies_nom_unique');
    });

    it('deux utilisateurs peuvent declarer la meme allergie', async () => {
      const premier = await creerUtilisateur();
      const second = await creerUtilisateur();

      for (const utilisateur of [premier, second]) {
        await runner.query(
          `INSERT INTO user_allergies (user_id, allergy_name, severity)
           VALUES ($1, 'gluten', 'moderate')`,
          [utilisateur],
        );
      }

      expect(
        await nombre(`SELECT count(*) FROM user_allergies WHERE user_id IN ($1, $2)`, [
          premier,
          second,
        ]),
      ).toBe(2);
    });

    it('le meme aliment peut exister dans DEUX referentiels', async () => {
      const categorie = await creerCategorie();
      const nom = `Poulet roti ${compteur}`;

      await creerAliment(categorie, { nom, source: 'CIQUAL' });
      await creerAliment(categorie, { nom, source: 'USDA' });

      expect(
        await nombre(`SELECT count(*) FROM food_items WHERE lower(name) = lower($1)`, [nom]),
      ).toBe(2);
    });

    it('mais pas deux fois dans le MEME referentiel', async () => {
      const categorie = await creerCategorie();
      const nom = `Poulet roti ${compteur}`;
      await creerAliment(categorie, { nom, source: 'CIQUAL' });

      // Nom en majuscules, meme source : l'unicite portant sur `lower(name)`,
      // le doublon est detecte.
      const erreur = await refuse(
        `INSERT INTO food_items (category_id, name, source, calories_per_100g,
                                 proteins_per_100g, carbohydrates_per_100g,
                                 fats_per_100g, fiber_per_100g)
         VALUES ($1, $2, 'CIQUAL', 239, 27.30, 0, 3.57, 0)`,
        [categorie, nom.toUpperCase()],
      );

      expect(erreur.contrainte).toBe('food_items_name_source_unique');
    });

    it('la SOURCE est elle aussi insensible a la casse — DEFAUT CORRIGE A L ETAPE 6', async () => {
      // CE TEST A ETE INVERSE, ET NON SUPPRIME.
      //
      // A l'etape 3, `UNIQUE (lower(name), source)` ne repliait que le nom :
      // « CIQUAL » et « ciqual » comptaient pour deux referentiels distincts,
      // et le meme aliment pouvait donc exister deux fois dans le meme
      // referentiel - exactement ce que la contrainte devait empecher. Ce test
      // DOCUMENTAIT alors le defaut, en affirmant que deux lignes etaient
      // creees.
      //
      // La migration `CatalogueRecherche` refait l'index avec
      // `lower(source)`. L'assertion est donc inversee : la seconde insertion
      // doit maintenant etre REFUSEE.
      const categorie = await creerCategorie();
      const nom = `Poulet roti ${compteur}`;

      await creerAliment(categorie, { nom, source: 'CIQUAL' });
      const erreur = await refuse(
        `INSERT INTO food_items
           (category_id, name, calories_per_100g, proteins_per_100g,
            carbohydrates_per_100g, fats_per_100g, fiber_per_100g, source)
         VALUES ($1, $2, 100, 10, 10, 10, 1, 'ciqual')`,
        [categorie, nom],
      );

      expect(erreur.contrainte).toBe('food_items_name_source_unique');
      expect(
        await nombre(`SELECT count(*) FROM food_items WHERE lower(name) = lower($1)`, [nom]),
      ).toBe(1);
    });
  });

  // ==========================================================================
  describe('TABLE EN AJOUT SEUL : user_consents', () => {
    /** Reproduit l'exemple fourni par le responsable projet : accorde le 01/12,
     *  refuse le 05/12, accorde le 08/12. */
    async function troisConsentements(): Promise<string> {
      const utilisateur = await creerUtilisateur();
      const actes: [string, boolean][] = [
        ['2026-12-01', true],
        ['2026-12-05', false],
        ['2026-12-08', true],
      ];
      for (const [date, accorde] of actes) {
        await runner.query(
          `INSERT INTO user_consents (user_id, consent_type, is_granted, granted_at, updated_at)
           VALUES ($1, 'privacy_policy', $2, $3::timestamptz, $3::timestamptz)`,
          [utilisateur, accorde, date],
        );
      }
      return utilisateur;
    }

    it('les trois actes successifs sont tous conserves', async () => {
      const utilisateur = await troisConsentements();

      expect(
        await nombre(`SELECT count(*) FROM user_consents WHERE user_id = $1`, [utilisateur]),
      ).toBe(3);
    });

    it("l'etat courant est le dernier acte enregistre", async () => {
      const utilisateur = await troisConsentements();

      const courant = await valeur<boolean>(
        `SELECT is_granted FROM user_consents
          WHERE user_id = $1 AND consent_type = 'privacy_policy'
          ORDER BY granted_at DESC LIMIT 1`,
        [utilisateur],
      );

      expect(courant).toBe(true);
    });

    it('un UPDATE est refuse par la base', async () => {
      const utilisateur = await troisConsentements();

      const erreur = await refuse(
        `UPDATE user_consents SET is_granted = false WHERE user_id = $1`,
        [utilisateur],
      );

      expect(erreur.message).toContain('ajout seul');
      expect(erreur.message).toContain('UPDATE');
    });

    it("un UPDATE reste refuse MEME avec le drapeau d'effacement", async () => {
      // L'echappatoire est volontairement limitee au DELETE : l'effacement d'un
      // compte n'a jamais besoin de modifier une ligne de consentement.
      const utilisateur = await troisConsentements();
      await runner.query(`SET LOCAL smartnutri.effacement_compte = 'on'`);

      const erreur = await refuse(
        `UPDATE user_consents SET is_granted = false WHERE user_id = $1`,
        [utilisateur],
      );

      expect(erreur.message).toContain('ajout seul');
    });

    it('un DELETE direct est refuse', async () => {
      const utilisateur = await troisConsentements();

      const erreur = await refuse(`DELETE FROM user_consents WHERE user_id = $1`, [utilisateur]);

      expect(erreur.message).toContain('DELETE');
    });

    it("un TRUNCATE est refuse, alors qu'il contourne les declencheurs de ligne", async () => {
      await troisConsentements();

      const erreur = await refuse(`TRUNCATE user_consents`);

      expect(erreur.message).toContain('TRUNCATE refuse');
    });

    it("le message d'erreur indique la marche a suivre", async () => {
      const utilisateur = await troisConsentements();

      const erreur = await refuse(`DELETE FROM user_consents WHERE user_id = $1`, [utilisateur]);

      // Un refus sans explication condamne le prochain developpeur a lire le
      // code du declencheur pour comprendre quoi faire.
      expect(erreur.message).toContain('ajout seul');
      // Le declencheur leve avec `ERRCODE = 'restrict_violation'`, soit 23001,
      // et non le P0001 par defaut de `RAISE EXCEPTION` : le refus est ainsi
      // classe comme une violation de contrainte, au meme titre que celui d'une
      // cle etrangere RESTRICT, et reste distinguable d'une erreur applicative.
      expect(erreur.code).toBe('23001');
    });

    it('un INSERT reste evidemment autorise', async () => {
      const utilisateur = await troisConsentements();

      await runner.query(
        `INSERT INTO user_consents (user_id, consent_type, is_granted)
         VALUES ($1, 'ai_photo_analysis', false)`,
        [utilisateur],
      );

      expect(
        await nombre(`SELECT count(*) FROM user_consents WHERE user_id = $1`, [utilisateur]),
      ).toBe(4);
    });
  });

  // ==========================================================================
  describe('IDEMPOTENCE du resume quotidien', () => {
    const RECALCUL = `
      INSERT INTO daily_summaries (user_id, summary_date, meals_count, calories_consumed,
                                   proteins, carbohydrates, fats)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (user_id, summary_date) DO UPDATE
        SET meals_count       = EXCLUDED.meals_count,
            calories_consumed = EXCLUDED.calories_consumed,
            proteins          = EXCLUDED.proteins,
            carbohydrates     = EXCLUDED.carbohydrates,
            fats              = EXCLUDED.fats,
            updated_at        = now()`;

    it('deux recalculs identiques donnent exactement le meme resultat', async () => {
      const utilisateur = await creerUtilisateur();
      const valeurs = [utilisateur, '2026-12-08', 2, 1850.5, 92.25, 210.75, 61.4];

      await runner.query(RECALCUL, valeurs);
      const premier = await valeur<string>(
        `SELECT calories_consumed FROM daily_summaries WHERE user_id = $1`,
        [utilisateur],
      );
      await runner.query(RECALCUL, valeurs);
      const second = await valeur<string>(
        `SELECT calories_consumed FROM daily_summaries WHERE user_id = $1`,
        [utilisateur],
      );

      expect(premier).toBe('1850.50');
      expect(second).toBe(premier);
      // Une seule ligne, jamais deux : c'est ce que garantit l'unicite.
      expect(
        await nombre(`SELECT count(*) FROM daily_summaries WHERE user_id = $1`, [utilisateur]),
      ).toBe(1);
    });

    it("un recalcul a la BAISSE remplace la valeur au lieu de l'incrementer", async () => {
      // C'est le defaut que le §5.19 interdit : un `SET x = x + $1` donnerait
      // ici 2650,50 au lieu de 800,00.
      const utilisateur = await creerUtilisateur();

      await runner.query(RECALCUL, [utilisateur, '2026-12-08', 2, 1850.5, 92.25, 210.75, 61.4]);
      await runner.query(RECALCUL, [utilisateur, '2026-12-08', 1, 800, 40, 90, 25]);

      expect(
        await valeur<string>(`SELECT calories_consumed FROM daily_summaries WHERE user_id = $1`, [
          utilisateur,
        ]),
      ).toBe('800.00');
    });

    it('deux lignes pour le meme jour sont impossibles', async () => {
      const utilisateur = await creerUtilisateur();
      await runner.query(
        `INSERT INTO daily_summaries (user_id, summary_date) VALUES ($1, '2026-12-08')`,
        [utilisateur],
      );

      const erreur = await refuse(
        `INSERT INTO daily_summaries (user_id, summary_date) VALUES ($1, '2026-12-08')`,
        [utilisateur],
      );

      expect(erreur.code).toBe('23505');
      expect(erreur.contrainte).toBe('daily_summaries_user_date_unique');
    });

    it('un cumul de 9 999 999,99 est accepte, au-dela il est refuse', async () => {
      // Le passage de numeric(7,2) a numeric(9,2) a ete decide pour cette
      // raison : un depassement ferait ECHOUER le recalcul, pas arrondir.
      const utilisateur = await creerUtilisateur();

      await runner.query(
        `INSERT INTO daily_summaries (user_id, summary_date, calories_consumed)
         VALUES ($1, '2026-12-08', 9999999.99)`,
        [utilisateur],
      );

      const erreur = await refuse(
        `INSERT INTO daily_summaries (user_id, summary_date, calories_consumed)
         VALUES ($1, '2026-12-09', 10000000.00)`,
        [utilisateur],
      );

      expect(erreur.code).toBe('22003');
    });
  });

  // ==========================================================================
  describe('FIBRE FACULTATIVE — ce que les CHECK acceptent, et ce qu’ils refusent', () => {
    // Migration « FibreFacultative » du 2026-12-11. Les deux CHECK existants
    // n'ont PAS ete touches : en SQL, une contrainte CHECK est satisfaite
    // quand elle s'evalue a NULL. Ces tests verifient que c'est bien le cas en
    // pratique - une colonne rendue nullable dont le CHECK refuserait NULL
    // serait inutilisable, et le defaut ne se verrait qu'au premier import.
    //
    // Les requetes passent par les outils de cette suite, et non par
    // `dataSource` : tout s'execute dans UNE transaction a points de reprise,
    // et une ecriture faite en dehors ne verrait pas les lignes creees ici.

    it('accepte une fiche SANS fibre renseignee', async () => {
      const categorie = await creerCategorie();

      const fibre = await valeur<string | null>(
        `INSERT INTO food_items (category_id, name, source, calories_per_100g,
                                 proteins_per_100g, carbohydrates_per_100g,
                                 fats_per_100g, fiber_per_100g)
              VALUES ($1, $2, 'openfoodfacts', 239, 27.30, 0, 3.57, NULL)
           RETURNING fiber_per_100g`,
        [categorie, `sans-fibre-${Math.random().toString(36).slice(2)}`],
      );

      expect(fibre).toBeNull();
    });

    it('refuse toujours une fibre NEGATIVE sur une fiche', async () => {
      // Rendre une colonne facultative ne doit pas la rendre libre.
      const categorie = await creerCategorie();

      const erreur = await refuse(
        `INSERT INTO food_items (category_id, name, source, calories_per_100g,
                                 proteins_per_100g, carbohydrates_per_100g,
                                 fats_per_100g, fiber_per_100g)
              VALUES ($1, $2, 'openfoodfacts', 239, 27.30, 0, 3.57, -1)`,
        [categorie, `fibre-negative-${Math.random().toString(36).slice(2)}`],
      );

      expect(erreur.contrainte).toBe('ck_food_items_fiber');
    });

    it('accepte une ligne de repas SANS fibre', async () => {
      const utilisateur = await creerUtilisateur();
      const categorie = await creerCategorie();
      const aliment = await creerAliment(categorie);
      const repas = await creerRepas(utilisateur);

      const fibre = await valeur<string | null>(
        `INSERT INTO meal_items (meal_id, food_item_id, quantity_g, calories,
                                 proteins, carbohydrates, fats, fiber)
              VALUES ($1, $2, 100, 239, 27.30, 0, 3.57, NULL)
           RETURNING fiber`,
        [repas, aliment],
      );

      expect(fibre).toBeNull();
    });

    it('refuse toujours une fibre NEGATIVE sur une ligne de repas', async () => {
      const utilisateur = await creerUtilisateur();
      const categorie = await creerCategorie();
      const aliment = await creerAliment(categorie);
      const repas = await creerRepas(utilisateur);

      const erreur = await refuse(
        `INSERT INTO meal_items (meal_id, food_item_id, quantity_g, calories,
                                 proteins, carbohydrates, fats, fiber)
              VALUES ($1, $2, 100, 239, 27.30, 0, 3.57, -0.5)`,
        [repas, aliment],
      );

      expect(erreur.contrainte).toBe('ck_meal_items_fiber');
    });
  });

  describe('Contraintes de validation (CHECK)', () => {
    it('une adresse sans arobase est refusee', async () => {
      const erreur = await refuse(`INSERT INTO users (email, password_hash) VALUES ($1, $2)`, [
        'pas-une-adresse',
        'argon2id$factice',
      ]);

      expect(erreur.contrainte).toBe('ck_users_email_format');
    });

    it('une taille de 300 cm est refusee', async () => {
      const utilisateur = await creerUtilisateur();

      const erreur = await refuse(
        `INSERT INTO user_profiles (user_id, height_cm) VALUES ($1, 300)`,
        [utilisateur],
      );

      expect(erreur.contrainte).toBe('ck_user_profiles_height_cm');
    });

    it('une date de naissance dans le futur est refusee', async () => {
      const utilisateur = await creerUtilisateur();

      const erreur = await refuse(
        `INSERT INTO user_profiles (user_id, birth_date) VALUES ($1, '2099-01-01')`,
        [utilisateur],
      );

      expect(erreur.contrainte).toBe('ck_user_profiles_birth_date');
    });

    it('un profil sans aucune information est accepte', async () => {
      // Le §5.2 exige que le profil soit renseigne par CHOIX : un compte sans
      // aucune donnee personnelle doit rester parfaitement valide.
      const utilisateur = await creerUtilisateur();

      await runner.query(`INSERT INTO user_profiles (user_id) VALUES ($1)`, [utilisateur]);

      expect(
        await nombre(`SELECT count(*) FROM user_profiles WHERE user_id = $1`, [utilisateur]),
      ).toBe(1);
    });

    it('un code de langue sur trois lettres est refuse', async () => {
      const utilisateur = await creerUtilisateur();

      const erreur = await refuse(
        `INSERT INTO user_settings (user_id, language) VALUES ($1, 'fra')`,
        [utilisateur],
      );

      expect(erreur.contrainte).toBe('ck_user_settings_language');
    });

    it("une quantite nulle n'est pas un aliment consomme", async () => {
      const utilisateur = await creerUtilisateur();
      const categorie = await creerCategorie();
      const aliment = await creerAliment(categorie);
      const repas = await creerRepas(utilisateur);

      const erreur = await refuse(
        `INSERT INTO meal_items (meal_id, food_item_id, quantity_g, calories, proteins,
                                 carbohydrates, fats, fiber)
         VALUES ($1, $2, 0, 0, 0, 0, 0, 0)`,
        [repas, aliment],
      );

      expect(erreur.contrainte).toBe('ck_meal_items_quantity_g');
    });

    it('un type MIME non supporte est refuse', async () => {
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);

      const erreur = await refuse(
        `INSERT INTO meal_images (meal_id, storage_key, mime_type, file_size)
         VALUES ($1, $2, 'application/pdf', 1024)`,
        [repas, `repas/${compteur}/document.pdf`],
      );

      expect(erreur.contrainte).toBe('ck_meal_images_mime_type');
    });

    it('une photo de plus de 15 Mio est refusee', async () => {
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);

      const erreur = await refuse(
        `INSERT INTO meal_images (meal_id, storage_key, mime_type, file_size)
         VALUES ($1, $2, 'image/jpeg', 15728641)`,
        [repas, `repas/${compteur}/trop-grosse.jpg`],
      );

      expect(erreur.contrainte).toBe('ck_meal_images_file_size');
    });

    it('une analyse terminee sans date est refusee', async () => {
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);
      const image = await creerImage(repas);

      const erreur = await refuse(
        `INSERT INTO ai_analyses (meal_id, meal_image_id, model_name, model_version, status)
         VALUES ($1, $2, 'fournisseur-simule', '0.1.0', 'completed')`,
        [repas, image],
      );

      expect(erreur.contrainte).toBe('ck_ai_analyses_cycle_de_vie');
    });

    it("un echec sans message d'erreur est refuse", async () => {
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);
      const image = await creerImage(repas);

      const erreur = await refuse(
        `INSERT INTO ai_analyses (meal_id, meal_image_id, model_name, model_version,
                                  status, analyzed_at)
         VALUES ($1, $2, 'fournisseur-simule', '0.1.0', 'failed', now())`,
        [repas, image],
      );

      expect(erreur.contrainte).toBe('ck_ai_analyses_cycle_de_vie');
    });

    it('une analyse en attente portant deja une date de fin est refusee', async () => {
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);
      const image = await creerImage(repas);

      const erreur = await refuse(
        `INSERT INTO ai_analyses (meal_id, meal_image_id, model_name, model_version,
                                  status, analyzed_at)
         VALUES ($1, $2, 'fournisseur-simule', '0.1.0', 'pending', now())`,
        [repas, image],
      );

      expect(erreur.contrainte).toBe('ck_ai_analyses_cycle_de_vie');
    });

    it('un score de confiance superieur a 1 est refuse', async () => {
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);
      const image = await creerImage(repas);
      const analyse = await creerAnalyse(repas, image);

      const erreur = await refuse(
        `INSERT INTO detected_foods (analysis_id, detected_name, confidence_score)
         VALUES ($1, 'poulet', 1.500)`,
        [analyse],
      );

      expect(erreur.contrainte).toBe('ck_detected_foods_confidence_score');
    });

    it('une detection sans correspondance au catalogue est acceptee', async () => {
      // §5.13 : la correspondance est FACULTATIVE. Refuser la detection ferait
      // perdre une information que l'utilisateur peut rattacher lui-meme.
      const utilisateur = await creerUtilisateur();
      const repas = await creerRepas(utilisateur);
      const image = await creerImage(repas);
      const analyse = await creerAnalyse(repas, image);

      await runner.query(
        `INSERT INTO detected_foods (analysis_id, detected_name, confidence_score)
         VALUES ($1, 'gratin dauphinois', 0.640)`,
        [analyse],
      );

      expect(
        await nombre(`SELECT count(*) FROM detected_foods WHERE analysis_id = $1`, [analyse]),
      ).toBe(1);
    });

    it('une seance de plus de 24 heures est refusee', async () => {
      const utilisateur = await creerUtilisateur();
      const activite = await creerActivite();

      const erreur = await refuse(
        `INSERT INTO activity_sessions (user_id, activity_id, duration_minutes, performed_at)
         VALUES ($1, $2, 1441, now())`,
        [utilisateur, activite],
      );

      expect(erreur.contrainte).toBe('ck_activity_sessions_duration');
    });

    it('un poids de 10 kg est refuse', async () => {
      const utilisateur = await creerUtilisateur();

      const erreur = await refuse(
        `INSERT INTO weight_records (user_id, weight_kg, recorded_at) VALUES ($1, 10, now())`,
        [utilisateur],
      );

      expect(erreur.contrainte).toBe('ck_weight_records_weight_kg');
    });

    it("une prise d'eau de 6 litres est refusee", async () => {
      const utilisateur = await creerUtilisateur();

      const erreur = await refuse(
        `INSERT INTO water_intake (user_id, quantity_ml, consumed_at) VALUES ($1, 6000, now())`,
        [utilisateur],
      );

      expect(erreur.contrainte).toBe('ck_water_intake_quantity_ml');
    });

    it('une notification lue sans date de lecture est refusee', async () => {
      const utilisateur = await creerUtilisateur();

      const erreur = await refuse(
        `INSERT INTO notifications (user_id, title, message, notification_type, is_read)
         VALUES ($1, 'Titre', 'Message', 'system', true)`,
        [utilisateur],
      );

      expect(erreur.contrainte).toBe('ck_notifications_lecture_coherente');
    });

    it('une notification non lue portant une date de lecture est refusee', async () => {
      const utilisateur = await creerUtilisateur();

      const erreur = await refuse(
        `INSERT INTO notifications (user_id, title, message, notification_type, read_at)
         VALUES ($1, 'Titre', 'Message', 'system', now())`,
        [utilisateur],
      );

      expect(erreur.contrainte).toBe('ck_notifications_lecture_coherente');
    });

    it('un titre de notification vide est refuse', async () => {
      const utilisateur = await creerUtilisateur();

      const erreur = await refuse(
        `INSERT INTO notifications (user_id, title, message, notification_type)
         VALUES ($1, '', 'Message', 'system')`,
        [utilisateur],
      );

      expect(erreur.contrainte).toBe('ck_notifications_title');
    });

    it("une periode d'objectif se terminant avant son debut est refusee", async () => {
      const utilisateur = await creerUtilisateur();

      const erreur = await refuse(
        `INSERT INTO user_goals (user_id, goal_type, start_date, end_date)
         VALUES ($1, 'weight_loss', '2026-12-08', '2026-12-01')`,
        [utilisateur],
      );

      expect(erreur.contrainte).toBe('ck_user_goals_periode');
    });

    it('un objectif sans date de fin est accepte', async () => {
      const utilisateur = await creerUtilisateur();

      await runner.query(
        `INSERT INTO user_goals (user_id, goal_type, start_date)
         VALUES ($1, 'general_wellbeing', CURRENT_DATE)`,
        [utilisateur],
      );

      expect(
        await nombre(`SELECT count(*) FROM user_goals WHERE user_id = $1`, [utilisateur]),
      ).toBe(1);
    });

    it("une valeur d'enumeration inconnue est refusee", async () => {
      const utilisateur = await creerUtilisateur();

      const erreur = await refuse(
        `INSERT INTO meals (user_id, meal_type, meal_date, status)
         VALUES ($1, 'gouter', CURRENT_DATE, 'draft')`,
        [utilisateur],
      );

      // 22P02 : saisie invalide pour le type enum. Un CHECK sur du texte aurait
      // donne 23514 ; le type enum refuse plus tot et plus clairement.
      expect(erreur.code).toBe('22P02');
    });
  });

  // ==========================================================================
  describe('Relations chargees par TypeORM', () => {
    it('une entite User chargee ne porte PAS password_hash', async () => {
      const identifiant = await creerUtilisateur();

      // `runner.manager` participe a la transaction du test : les entites lues
      // sont bien celles qui viennent d'etre inserees.
      const utilisateur = await runner.manager.findOneByOrFail(User, { id: identifiant });

      // `select: false` sur la colonne. C'est la protection structurelle de
      // l'interdit du §9 : « Ne renvoie jamais password_hash dans les reponses
      // API. » La colonne ne peut pas se retrouver par accident dans un DTO.
      expect(utilisateur.email).toContain('@example.com');
      expect(utilisateur.passwordHash).toBeUndefined();

      // NUANCE CONSTATEE, et non supposee : la CLE `passwordHash` existe bien
      // sur l'instance - TypeORM construit l'objet avec toutes les colonnes
      // declarees - mais sa valeur vaut `undefined`.
      expect(Object.keys(utilisateur)).toContain('passwordHash');

      // Ce qui compte est donc la SERIALISATION, puisque c'est elle qui part
      // dans une reponse HTTP : `JSON.stringify` omet les proprietes valant
      // `undefined`. L'interdit du §9 - « Ne renvoie jamais password_hash dans
      // les reponses API » - est tenu, et c'est cette assertion qui le prouve.
      const serialise = JSON.stringify(utilisateur);
      expect(serialise).not.toContain('passwordHash');
      expect(serialise).not.toContain('password_hash');
      expect(serialise).not.toContain('argon2id');
    });

    it("password_hash n'est accessible que sur demande explicite", async () => {
      const identifiant = await creerUtilisateur();

      const utilisateur = await runner.manager
        .createQueryBuilder(User, 'u')
        .addSelect('u.passwordHash')
        .where('u.id = :id', { id: identifiant })
        .getOneOrFail();

      // La verification du mot de passe a l'etape 4 devra passer par ce chemin,
      // ce qui rend chaque acces visible a la relecture du code.
      expect(utilisateur.passwordHash).toBe('argon2id$factice');
    });

    it('la relation 1:1 vers le profil est unique', async () => {
      const utilisateur = await creerUtilisateur();
      await runner.query(`INSERT INTO user_profiles (user_id) VALUES ($1)`, [utilisateur]);

      const erreur = await refuse(`INSERT INTO user_profiles (user_id) VALUES ($1)`, [utilisateur]);

      expect(erreur.code).toBe('23505');
    });

    it('la relation 1:1 vers les parametres est unique', async () => {
      const utilisateur = await creerUtilisateur();
      await runner.query(`INSERT INTO user_settings (user_id) VALUES ($1)`, [utilisateur]);

      const erreur = await refuse(`INSERT INTO user_settings (user_id) VALUES ($1)`, [utilisateur]);

      expect(erreur.code).toBe('23505');
    });

    it('une ligne orpheline est refusee : integrite referentielle', async () => {
      const erreur = await refuse(
        `INSERT INTO meals (user_id, meal_type, meal_date)
         VALUES ('01a25353-2533-72e0-bdba-f603a65dfb45', 'lunch', CURRENT_DATE)`,
      );

      expect(erreur.code).toBe('23503');
      expect(erreur.contrainte).toBe('fk_meals_user');
    });
  });

  // ==========================================================================
  describe('Cles primaires uuidv7', () => {
    it('la cle generee par defaut est bien un UUID de version 7', async () => {
      const identifiant = await creerUtilisateur();

      const version = await nombre(`SELECT uuid_extract_version($1::uuid)`, [identifiant]);

      expect(version).toBe(7);
    });

    it("l'horodatage de creation est relisible depuis la cle", async () => {
      const avant = Date.now();
      const identifiant = await creerUtilisateur();

      const horodatage = await valeur<Date>(`SELECT uuid_extract_timestamp($1::uuid)`, [
        identifiant,
      ]);

      // Tolerance large : on verifie que l'horodatage est celui de la creation,
      // pas la precision de l'horloge.
      expect(new Date(horodatage).getTime()).toBeGreaterThanOrEqual(avant - 5_000);
      expect(new Date(horodatage).getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
    });

    it('les cles successives sont croissantes', async () => {
      // C'est la propriete qui evite la fragmentation d'index propre a
      // l'UUID v4 : les insertions se font en fin d'index.
      const premier = await creerUtilisateur();
      const second = await creerUtilisateur();

      expect(premier < second).toBe(true);
    });
  });
});
