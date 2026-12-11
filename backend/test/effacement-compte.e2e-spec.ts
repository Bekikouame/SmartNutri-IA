import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { DataSource } from 'typeorm';

import {
  ActivitiesImportService,
  type CatalogueActivitesAImporter,
} from '../src/modules/activities/activities-import.service.js';
import { Intensity } from '../src/modules/activities/activities.enums.js';
import {
  CatalogueImportService,
  type CatalogueAImporter,
} from '../src/modules/food/catalogue-import.service.js';
import { MealType } from '../src/modules/meals/meals.enums.js';
import { StorageService } from '../src/modules/storage/storage.service.js';
import { AllergySeverity, ConsentType, GoalType } from '../src/modules/users/users.enums.js';
import { API_ROOT, createTestApp } from './create-test-app.js';
import { pngReel } from './image-fixtures.js';

/**
 * Effacement d'un compte — droit à l'effacement.
 *
 * ## CE QUE CETTE SUITE PROUVE
 *
 * Qu'après `DELETE /users/me`, il ne reste **rien** : ni ligne dans aucune des
 * treize tables qui dépendent du compte, ni photo dans le seau S3, ni jeton
 * utilisable, ni adresse e-mail occupée.
 *
 * C'est la décision D-014 du 2026-12-08 — suppression réelle, et non
 * anonymisation — et l'option A retenue le 2026-12-11.
 *
 * ## POURQUOI LE COMPTE EST REMPLI AVANT D'ETRE EFFACE
 *
 * Effacer un compte vide ne prouverait rien. Chaque compte de cette suite
 * reçoit donc, par les **vraies** routes : un profil, des réglages modifiés,
 * une allergie déclarée, un consentement supplémentaire, un objectif, un
 * relevé de poids, une prise d'eau, une séance d'activité, un repas confirmé
 * avec un aliment du catalogue, une photo réellement déposée dans le seau, une
 * analyse d'IA avec ses détections, et un résumé quotidien recalculé.
 *
 * Treize tables, remplies par treize chemins réels. Puis on vérifie que les
 * treize sont vides.
 */
describe('Effacement d’un compte (bout en bout)', () => {
  let app: INestApplication;
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let stockage: StorageService;

  const MARQUE = randomUUID().slice(0, 8);
  const SOURCE = `essai-effacement-${MARQUE}`;
  const CATEGORIE = `Categorie effacement ${MARQUE}`;
  const ALIMENT = `Aliment effacement ${MARQUE}`;
  const MDP = 'un cheval bleu mange des etoiles';

  const CATALOGUE: CatalogueAImporter = {
    categories: [{ name: CATEGORIE, description: 'Jeu d’essai de l’effacement.' }],
    items: [
      {
        name: ALIMENT,
        categoryName: CATEGORIE,
        source: SOURCE,
        caloriesPer100g: '100.00',
        proteinsPer100g: '10.00',
        carbohydratesPer100g: '20.00',
        fatsPer100g: '5.00',
        fiberPer100g: '2.50',
        allergens: [{ code: 'milk', presence: 'contains' }],
        allergensReviewed: true,
      },
    ],
  };

  /** Les treize tables qui portent `user_id`, et celles du sous-arbre d'un repas. */
  const TABLES_DU_COMPTE = [
    'user_profiles',
    'user_settings',
    'user_allergies',
    'user_consents',
    'user_goals',
    'refresh_tokens',
    'weight_records',
    'water_intake',
    'daily_summaries',
    'activity_sessions',
    'recommendations',
    'notifications',
    'meals',
  ] as const;

  interface Compte {
    readonly id: string;
    readonly email: string;
    readonly entetes: { Authorization: string };
  }

  /** La suite importe sa propre activité : dépendre du catalogue partagé la
   *  faisait échouer sur une base où personne ne l'avait encore rempli. */
  const CATALOGUE_ACTIVITES: CatalogueActivitesAImporter = {
    activities: [
      {
        name: `Activite effacement ${MARQUE}`,
        category: CATEGORIE,
        intensity: Intensity.Moderate,
        description: 'Jeu d’essai de l’effacement.',
      },
    ],
  };

  let alimentId: string;
  let activiteId: string;

  function serveur(): Server {
    return app.getHttpServer() as Server;
  }

  /**
   * Accorde un consentement, comme le ferait l'application.
   *
   * Depuis la correction des consentements, deux operations les EXIGENT :
   * `photo_storage` pour envoyer une photo, `ai_photo_analysis` pour lancer une
   * analyse. L'inscription n'inscrit que la charte et la politique de
   * confidentialite - un consentement jamais decide n'est pas un consentement
   * accorde - donc les comptes de cette suite accordent explicitement ce dont
   * ils ont besoin. C'est exactement le parcours d'un vrai client.
   */
  async function accorder(
    compte: { entetes: { Authorization: string } },
    types: readonly string[],
  ): Promise<void> {
    for (const consentType of types) {
      await request(serveur())
        .post(`${API_ROOT}/users/me/consents`)
        .set(compte.entetes)
        .send({ consentType, isGranted: true })
        .expect(201);
    }
  }

  async function creerCompte(prefixe: string): Promise<Compte> {
    const email = `${prefixe}.${randomUUID()}@example.test`;
    const reponse = await request(serveur())
      .post(`${API_ROOT}/auth/register`)
      .send({
        email,
        password: MDP,
        acceptTermsOfService: true,
        acceptPrivacyPolicy: true,
      })
      .expect(201);

    const corps = reponse.body as { userId: string; accessToken: string };
    const compte = {
      id: corps.userId,
      email,
      entetes: { Authorization: `Bearer ${corps.accessToken}` },
    };
    await accorder(compte, ['photo_storage']);
    return compte;
  }

  /**
   * Remplit un compte par les VRAIES routes, et renvoie la clé de sa photo.
   *
   * Chaque appel est `expect`é : si l'un échouait, le test d'effacement
   * passerait sur un compte vide et ne prouverait rien.
   */
  async function remplir(compte: Compte): Promise<string> {
    const jour = new Date().toISOString().slice(0, 10);
    const instant = new Date(Date.now() - 3_600_000).toISOString();

    await request(serveur())
      .put(`${API_ROOT}/users/me/profile`)
      .set(compte.entetes)
      .send({ firstName: 'Essai', lastName: 'Effacement', sex: 'female' })
      .expect(200);

    await request(serveur())
      .patch(`${API_ROOT}/users/me/settings`)
      .set(compte.entetes)
      .send({ language: 'fr', notificationsEnabled: true })
      .expect(200);

    await request(serveur())
      .post(`${API_ROOT}/users/me/allergies`)
      .set(compte.entetes)
      .send({ allergyName: 'lait', severity: AllergySeverity.Severe })
      .expect(201);

    await request(serveur())
      .post(`${API_ROOT}/users/me/consents`)
      .set(compte.entetes)
      .send({ consentType: ConsentType.AiPhotoAnalysis, isGranted: true })
      .expect(201);

    await request(serveur())
      .post(`${API_ROOT}/users/me/goals`)
      .set(compte.entetes)
      .send({ goalType: GoalType.Maintenance, startDate: jour, targetCalories: 2000 })
      .expect(201);

    await request(serveur())
      .post(`${API_ROOT}/weight-records`)
      .set(compte.entetes)
      .send({ weightKg: 70.5, recordedAt: instant })
      .expect(201);

    await request(serveur())
      .post(`${API_ROOT}/water-intake`)
      .set(compte.entetes)
      .send({ quantityMl: 500, consumedAt: instant })
      .expect(201);

    await request(serveur())
      .post(`${API_ROOT}/activity-sessions`)
      .set(compte.entetes)
      .send({ activityId: activiteId, durationMinutes: 30, performedAt: instant })
      .expect(201);

    // Un repas, un aliment, une photo, une analyse : le sous-arbre complet.
    const repas = await request(serveur())
      .post(`${API_ROOT}/meals`)
      .set(compte.entetes)
      .send({ mealType: MealType.Lunch, mealDate: jour })
      .expect(201);
    const mealId = (repas.body as { id: string }).id;

    await request(serveur())
      .post(`${API_ROOT}/meals/${mealId}/items`)
      .set(compte.entetes)
      .send({ foodItemId: alimentId, quantityG: 150 })
      .expect(201);

    const photo = await request(serveur())
      .post(`${API_ROOT}/meals/${mealId}/images`)
      .set(compte.entetes)
      .attach('file', pngReel(), { filename: 'repas.bin', contentType: 'application/octet-stream' })
      .expect(201);
    const imageId = (photo.body as { id: string }).id;

    await request(serveur())
      .post(`${API_ROOT}/meals/${mealId}/analyses`)
      .set(compte.entetes)
      .send({ mealImageId: imageId })
      .expect(201);

    await request(serveur())
      .patch(`${API_ROOT}/meals/${mealId}/status`)
      .set(compte.entetes)
      .send({ status: 'confirmed' })
      .expect(200);

    await request(serveur())
      .post(`${API_ROOT}/recommendations/generate`)
      .set(compte.entetes)
      .expect(201);

    // La clé de stockage, lue en base : elle servira à vérifier que l'objet a
    // bien quitté le seau.
    const cles = await dataSource.query<{ storage_key: string }[]>(
      `SELECT storage_key FROM meal_images WHERE id = $1`,
      [imageId],
    );
    const cle = cles[0]?.storage_key;
    if (cle === undefined) {
      throw new Error('La photo déposée n’a pas de clé de stockage.');
    }

    return cle;
  }

  /** Compte les lignes du compte dans chaque table, par une seule requête. */
  async function lignesDuCompte(userId: string): Promise<Record<string, number>> {
    const sousRequetes = TABLES_DU_COMPTE.map(
      (table) => `(SELECT count(*) FROM ${table} WHERE user_id = $1) AS ${table}`,
    ).join(',\n           ');

    const lignes = await dataSource.query<Record<string, string>[]>(
      `SELECT ${sousRequetes},
              (SELECT count(*) FROM meal_items mi JOIN meals m ON m.id = mi.meal_id
                WHERE m.user_id = $1) AS meal_items,
              (SELECT count(*) FROM meal_images mi JOIN meals m ON m.id = mi.meal_id
                WHERE m.user_id = $1) AS meal_images,
              (SELECT count(*) FROM ai_analyses a JOIN meals m ON m.id = a.meal_id
                WHERE m.user_id = $1) AS ai_analyses,
              (SELECT count(*) FROM detected_foods d
                 JOIN ai_analyses a ON a.id = d.analysis_id
                 JOIN meals m ON m.id = a.meal_id
                WHERE m.user_id = $1) AS detected_foods,
              (SELECT count(*) FROM users WHERE id = $1) AS users`,
      [userId],
    );

    const brut = lignes[0] ?? {};
    return Object.fromEntries(Object.entries(brut).map(([cle, valeur]) => [cle, Number(valeur)]));
  }

  beforeAll(async () => {
    const demarree = await createTestApp();
    app = demarree.app;
    moduleRef = demarree.moduleRef;
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    stockage = moduleRef.get(StorageService, { strict: false });

    await stockage.creerLeSeauSiAbsent();
    await moduleRef.get(CatalogueImportService, { strict: false }).importer(CATALOGUE);
    await moduleRef.get(ActivitiesImportService, { strict: false }).importer(CATALOGUE_ACTIVITES);

    const aliments = await dataSource.query<{ id: string }[]>(
      `SELECT id FROM food_items WHERE source = $1`,
      [SOURCE],
    );
    alimentId = String(aliments[0]?.id);

    const activites = await dataSource.query<{ id: string }[]>(
      `SELECT id FROM activities WHERE name = $1`,
      [`Activite effacement ${MARQUE}`],
    );
    const premiere = activites[0]?.id;
    if (premiere === undefined) {
      throw new Error("L'activité d'essai n'a pas été importée.");
    }
    activiteId = premiere;
  });

  afterAll(async () => {
    // L'ordre impose par les contraintes, comme dans la suite des allergenes.
    await dataSource.query(
      `DELETE FROM meal_items WHERE food_item_id IN (SELECT id FROM food_items WHERE source = $1)`,
      [SOURCE],
    );
    await dataSource.query(`DELETE FROM food_items WHERE source = $1`, [SOURCE]);
    // Les seances d'abord : `fk_activity_sessions_activity` est en RESTRICT, et
    // les comptes que cette suite n'a PAS effaces en gardent. La base protege
    // l'historique, et elle a raison - c'est au test de nettoyer dans l'ordre.
    await dataSource.query(
      `DELETE FROM activity_sessions
        WHERE activity_id IN (SELECT id FROM activities WHERE name = $1)`,
      [`Activite effacement ${MARQUE}`],
    );
    await dataSource.query(`DELETE FROM activities WHERE name = $1`, [
      `Activite effacement ${MARQUE}`,
    ]);
    await dataSource.query(`DELETE FROM food_categories WHERE name = $1`, [CATEGORIE]);
    await app.close();
  });

  // ==========================================================================
  describe('IL NE RESTE RIEN', () => {
    let compte: Compte;
    let cle: string;
    let avant: Record<string, number>;

    beforeAll(async () => {
      compte = await creerCompte('effacement.complet');
      cle = await remplir(compte);
      avant = await lignesDuCompte(compte.id);
    });

    it('le compte était bien REMPLI avant l’effacement', () => {
      // Sans cette vérification, tous les tests suivants pourraient passer sur
      // un compte vide et ne rien prouver du tout.
      expect(avant['users']).toBe(1);
      for (const table of TABLES_DU_COMPTE) {
        expect(avant[table]).toBeGreaterThan(0);
      }
      expect(avant['meal_items']).toBeGreaterThan(0);
      expect(avant['meal_images']).toBeGreaterThan(0);
      expect(avant['ai_analyses']).toBeGreaterThan(0);
      expect(avant['detected_foods']).toBeGreaterThan(0);
    });

    it('la photo était bien dans le seau', async () => {
      expect(await stockage.decrire(cle)).not.toBeNull();
    });

    it('l’effacement répond 200 et dit ce qu’il a détruit', async () => {
      const reponse = await request(serveur())
        .delete(`${API_ROOT}/users/me`)
        .set(compte.entetes)
        .send({ password: MDP })
        .expect(200);

      const corps = reponse.body as { photosDeleted: number; photosOrphaned: number };

      expect(corps.photosDeleted).toBe(1);
      // Le cas normal : le stockage répond, donc aucune orpheline.
      expect(corps.photosOrphaned).toBe(0);
    });

    it('AUCUNE ligne ne subsiste, dans aucune des dix-sept tables', async () => {
      const apres = await lignesDuCompte(compte.id);

      expect(apres).toEqual(Object.fromEntries(Object.keys(avant).map((table) => [table, 0])));
    });

    it('la photo a quitté le seau', async () => {
      // Le point que PostgreSQL ne peut pas garantir : les deux systèmes n'ont
      // pas de transaction commune.
      expect(await stockage.decrire(cle)).toBeNull();
    });

    it('le jeton ne vaut plus rien', async () => {
      // Le jeton est cryptographiquement valide et non expiré : c'est le
      // compte qui n'existe plus. Sans ce test, une route pourrait continuer de
      // servir un utilisateur effacé.
      await request(serveur()).get(`${API_ROOT}/users/me/settings`).set(compte.entetes).expect(401);
    });

    it('l’adresse e-mail est redevenue libre', async () => {
      // L'unicité porte sur `lower(email)` : la ligne ayant disparu, la même
      // adresse doit pouvoir se réinscrire. C'est une conséquence du droit à
      // l'effacement, pas un effet de bord.
      const reinscription = await request(serveur())
        .post(`${API_ROOT}/auth/register`)
        .send({
          email: compte.email,
          password: MDP,
          acceptTermsOfService: true,
          acceptPrivacyPolicy: true,
        })
        .expect(201);

      const nouveau = reinscription.body as { userId: string };

      // Un compte NEUF, et non l'ancien ressuscité.
      expect(nouveau.userId).not.toBe(compte.id);
      expect((await lignesDuCompte(nouveau.userId))['meals']).toBe(0);
    });
  });

  // ==========================================================================
  describe('LE MOT DE PASSE EST EXIGE', () => {
    it('refuse un mot de passe faux, et NE DETRUIT RIEN', async () => {
      // Le test qui compte : un jeton d'accès vole quinze minutes. S'il
      // suffisait, un jeton volé suffirait à détruire le compte.
      const compte = await creerCompte('effacement.mauvaismdp');

      await request(serveur())
        .delete(`${API_ROOT}/users/me`)
        .set(compte.entetes)
        .send({ password: 'un autre mot de passe entier' })
        .expect(403);

      expect((await lignesDuCompte(compte.id))['users']).toBe(1);
    });

    it('refuse un corps sans mot de passe', async () => {
      const compte = await creerCompte('effacement.sansmdp');

      await request(serveur())
        .delete(`${API_ROOT}/users/me`)
        .set(compte.entetes)
        .send({})
        .expect(400);

      expect((await lignesDuCompte(compte.id))['users']).toBe(1);
    });

    it('refuse un champ inattendu', async () => {
      // `forbidNonWhitelisted` : sur une route irréversible, un champ que le
      // serveur ignorerait en silence est exactement ce qu'il ne faut pas.
      const compte = await creerCompte('effacement.champinconnu');

      await request(serveur())
        .delete(`${API_ROOT}/users/me`)
        .set(compte.entetes)
        .send({ password: MDP, userId: compte.id })
        .expect(400);

      expect((await lignesDuCompte(compte.id))['users']).toBe(1);
    });

    it('refuse sans jeton', async () => {
      await request(serveur()).delete(`${API_ROOT}/users/me`).send({ password: MDP }).expect(401);
    });
  });

  // ==========================================================================
  describe('LES AUTRES COMPTES NE SONT PAS TOUCHES', () => {
    it('effacer Alice laisse Bob intact', async () => {
      const alice = await creerCompte('effacement.alice');
      const bob = await creerCompte('effacement.bob');
      await remplir(bob);

      const bobAvant = await lignesDuCompte(bob.id);

      await request(serveur())
        .delete(`${API_ROOT}/users/me`)
        .set(alice.entetes)
        .send({ password: MDP })
        .expect(200);

      expect(await lignesDuCompte(bob.id)).toEqual(bobAvant);
      await request(serveur()).get(`${API_ROOT}/users/me/settings`).set(bob.entetes).expect(200);
    });

    it('le catalogue partagé survit à l’effacement', async () => {
      // `fk_meal_items_food_item` est en RESTRICT : si la cascade tentait de
      // remonter vers le catalogue, elle échouerait. Elle ne doit pas le
      // tenter — une fiche d'aliment n'appartient à personne.
      const compte = await creerCompte('effacement.catalogue');
      await remplir(compte);

      await request(serveur())
        .delete(`${API_ROOT}/users/me`)
        .set(compte.entetes)
        .send({ password: MDP })
        .expect(200);

      const fiches = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM food_items WHERE source = $1`,
        [SOURCE],
      );
      expect(Number(fiches[0]?.n)).toBe(1);
    });
  });

  // ==========================================================================
  describe('LE JOURNAL DES CONSENTEMENTS PART AVEC LE COMPTE', () => {
    it('la table en ajout seul cède, et seulement pour un effacement', async () => {
      // `user_consents` refuse tout DELETE, sauf dans une transaction portant
      // le drapeau `smartnutri.effacement_compte`. Sans l'échappatoire, la
      // cascade entière échouerait et aucun compte ne pourrait être effacé.
      const compte = await creerCompte('effacement.consentements');

      const avant = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM user_consents WHERE user_id = $1`,
        [compte.id],
      );
      // Trois actes : la charte et la politique de confidentialite inscrites
      // par l'inscription, plus `photo_storage` accorde par `creerCompte`
      // depuis la correction des consentements.
      expect(Number(avant[0]?.n)).toBe(3);

      await request(serveur())
        .delete(`${API_ROOT}/users/me`)
        .set(compte.entetes)
        .send({ password: MDP })
        .expect(200);

      const apres = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM user_consents WHERE user_id = $1`,
        [compte.id],
      );
      expect(Number(apres[0]?.n)).toBe(0);
    });

    it('le drapeau NE SURVIT PAS à la transaction d’effacement', async () => {
      // `SET LOCAL` : le drapeau meurt avec la transaction. Posé globalement,
      // il désarmerait la protection pour toute la connexion du pool — et
      // n'importe quelle requête suivante pourrait réécrire un consentement.
      const compte = await creerCompte('effacement.drapeau');
      await request(serveur())
        .delete(`${API_ROOT}/users/me`)
        .set(compte.entetes)
        .send({ password: MDP })
        .expect(200);

      const temoin = await creerCompte('effacement.temoin');

      await expect(
        dataSource.query(`DELETE FROM user_consents WHERE user_id = $1`, [temoin.id]),
      ).rejects.toThrow(/ajout seul/);
    });
  });
});
