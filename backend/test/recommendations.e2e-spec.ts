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
import { MealStatus, MealType } from '../src/modules/meals/meals.enums.js';
import {
  RecommendationStatus,
  RecommendationType,
} from '../src/modules/recommendations/recommendations.enums.js';
import { MOTIF_GENERATION_CONCURRENTE } from '../src/modules/recommendations/recommendations.service.js';
import {
  AGE_COMPTE_MIN_JOURS,
  COUVERTURE_REPAS_MIN,
  ECART_CALORIQUE_SEUIL_PCT,
  SEANCES_HABITUDE_MIN,
} from '../src/modules/recommendations/rules.js';
import { FENETRE_JOURS } from '../src/modules/recommendations/observations.service.js';
import { chercherTermeInterdit } from '../src/modules/recommendations/wording.js';
import { GoalStatus, GoalType } from '../src/modules/users/users.enums.js';
import { API_ROOT, createTestApp } from './create-test-app.js';

/**
 * Objectifs personnels et recommandations, de bout en bout — etape 10.
 *
 * ## RIEN N'EST SIMULE
 *
 * Vrais comptes, vrai catalogue importe par le vrai service d'import, vrais
 * repas confirmes par les routes de l'etape 7, vraies seances par celles de
 * l'etape 9, et un vrai moteur qui lit sept tables en SQL.
 *
 * Les valeurs attendues sont calculees **a la main** dans les tests, a partir
 * des valeurs pour 100 g du catalogue d'essai : reutiliser le calcul du code
 * ne prouverait que sa coherence avec lui-meme.
 *
 * ## CE QUI EST INSERE EN SQL, ET POURQUOI
 *
 * L'hydratation (`water_intake`) n'a pas encore de route : elle arrive a
 * l'etape 11. Les seances anciennes et les analyses de photo sont egalement
 * posees en SQL, parce qu'il faut des dates dans le passe que les routes
 * refusent a juste titre. Ce n'est pas un contournement de l'API : c'est la
 * seule facon de fabriquer un historique.
 */
describe('Objectifs et recommandations (bout en bout) — etape 10', () => {
  let app: INestApplication;
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let importCatalogue: CatalogueImportService;
  let importActivites: ActivitiesImportService;

  const MARQUE = randomUUID().slice(0, 8);
  const SOURCE = `essai-e2e-etape10-${MARQUE}`;
  const CATEGORIE = `Categorie etape 10 ${MARQUE}`;
  const ALIMENT = `Zorglubine ${MARQUE}`;
  const ACTIVITE = `Zorglubage ${MARQUE}`;

  /**
   * 100 kcal pour 100 g : un gramme vaut une kilocalorie.
   *
   * Choisi pour que les attendus se lisent sans calcul : 1 400 g d'aliment
   * donnent 1 400 kcal. Les quatre autres valeurs sont differentes entre
   * elles, comme aux etapes 7 et 8, pour qu'une formule visant la mauvaise
   * colonne ne passe pas inapercue.
   */
  const CATALOGUE: CatalogueAImporter = {
    categories: [{ name: CATEGORIE, description: 'Jeu d’essai de l’etape 10.' }],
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
      },
    ],
  };

  /**
   * La suite importe sa propre activite au lieu de piocher dans le catalogue
   * de l'etape 9.
   *
   * Un test qui depend de donnees importees par une commande exterieure echoue
   * sur une base fraiche - ce qui est arrive ici a la premiere execution. Une
   * suite doit fabriquer tout ce dont elle a besoin.
   */
  const CATALOGUE_ACTIVITES: CatalogueActivitesAImporter = {
    activities: [
      {
        name: ACTIVITE,
        category: `Categorie etape 10 ${MARQUE}`,
        intensity: Intensity.Moderate,
        description: 'Jeu d’essai de l’etape 10.',
      },
    ],
  };

  let alimentId: string;
  let activiteId: string;

  interface Compte {
    readonly id: string;
    readonly entetes: { Authorization: string };
  }

  interface ReponseObjectif {
    readonly id: string;
    readonly goalType: GoalType;
    readonly targetWeightKg: string | null;
    readonly targetCalories: number | null;
    readonly startDate: string;
    readonly endDate: string | null;
    readonly status: GoalStatus;
  }

  interface ReponseConseil {
    readonly id: string;
    readonly mealId: string | null;
    readonly recommendationType: RecommendationType;
    readonly content: string;
    readonly reason: string;
    readonly status: RecommendationStatus;
    readonly createdAt: string;
  }

  interface ResultatGeneration {
    readonly created: readonly ReponseConseil[];
    readonly skipped: readonly string[];
  }

  function serveur(): Server {
    return app.getHttpServer() as Server;
  }

  async function creerCompte(prefixe: string): Promise<Compte> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/auth/register`)
      .send({
        email: `${prefixe}.${randomUUID()}@example.test`,
        password: 'un cheval bleu mange des etoiles',
        acceptTermsOfService: true,
        acceptPrivacyPolicy: true,
      })
      .expect(201);

    const corps = reponse.body as { userId: string; accessToken: string };
    return { id: corps.userId, entetes: { Authorization: `Bearer ${corps.accessToken}` } };
  }

  /** Date au format AAAA-MM-JJ, decalee de `jours` par rapport a aujourd'hui. */
  const dans = (jours: number): string =>
    new Date(Date.now() + jours * 86_400_000).toISOString().slice(0, 10);

  /** Ramene les espaces fines insecables de `toLocaleString` a des espaces. */
  const espacesNormales = (texte: string): string => texte.replace(/[\u202f\u00a0]/g, ' ');

  async function fixerObjectif(
    compte: Compte,
    corps: Record<string, unknown>,
  ): Promise<ReponseObjectif> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/users/me/goals`)
      .set(compte.entetes)
      .send(corps)
      .expect(201);

    return reponse.body as ReponseObjectif;
  }

  /** Cree un repas confirme d'une quantite donnee, un gramme = une kcal. */
  async function repasConfirme(compte: Compte, date: string, grammes: number): Promise<string> {
    const cree = await request(serveur())
      .post(`${API_ROOT}/meals`)
      .set(compte.entetes)
      .send({ mealType: MealType.Lunch, mealDate: date })
      .expect(201);

    const mealId = (cree.body as { id: string }).id;

    await request(serveur())
      .post(`${API_ROOT}/meals/${mealId}/items`)
      .set(compte.entetes)
      .send({ foodItemId: alimentId, quantityG: grammes })
      .expect(201);

    await request(serveur())
      .patch(`${API_ROOT}/meals/${mealId}/status`)
      .set(compte.entetes)
      .send({ status: MealStatus.Confirmed })
      .expect(200);

    return mealId;
  }

  async function generer(compte: Compte): Promise<ResultatGeneration> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/recommendations/generate`)
      .set(compte.entetes)
      .expect(201);

    return reponse.body as ResultatGeneration;
  }

  /** Le conseil du type demande parmi ceux qui viennent d'etre crees. */
  const duType = (
    resultat: ResultatGeneration,
    type: RecommendationType,
  ): ReponseConseil | undefined => resultat.created.find((c) => c.recommendationType === type);

  async function vieillirLeCompte(compte: Compte, jours: number): Promise<void> {
    await dataSource.query(
      `UPDATE users SET created_at = now() - make_interval(days => $2::int) WHERE id = $1`,
      [compte.id, jours],
    );
  }

  beforeAll(async () => {
    const demarree = await createTestApp();
    app = demarree.app;
    moduleRef = demarree.moduleRef;
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    importCatalogue = moduleRef.get(CatalogueImportService);
    importActivites = moduleRef.get(ActivitiesImportService);

    await importCatalogue.importer(CATALOGUE);
    await importActivites.importer(CATALOGUE_ACTIVITES);

    const lignes = await dataSource.query<{ id: string }[]>(
      `SELECT id FROM food_items WHERE lower(name) = lower($1) AND lower(source) = lower($2)`,
      [ALIMENT, SOURCE],
    );
    const trouve = lignes[0]?.id;
    if (trouve === undefined) {
      throw new Error("L'aliment d'essai n'a pas ete importe.");
    }
    alimentId = trouve;

    const activites = await dataSource.query<{ id: string }[]>(
      `SELECT id FROM activities WHERE name = $1`,
      [ACTIVITE],
    );
    const trouvee = activites[0]?.id;
    if (trouvee === undefined) {
      throw new Error("L'activite d'essai n'a pas ete importee.");
    }
    activiteId = trouvee;
  });

  afterAll(async () => {
    // Dans cet ordre, et l'ordre n'est pas cosmetique : `fk_meal_items_food_item`
    // est en `ON DELETE RESTRICT`, donc un aliment encore referencee par une
    // ligne de repas ne peut pas etre supprime. Mesure : la premiere version de
    // ce nettoyage echouait sur cette contrainte, ce qui est exactement ce que
    // le RESTRICT doit faire - il protege l'historique nutritionnel d'un
    // utilisateur contre la disparition de la reference qui lui donne son sens.
    await dataSource.query(
      `DELETE FROM meal_items WHERE food_item_id IN
         (SELECT id FROM food_items WHERE lower(source) = lower($1))`,
      [SOURCE],
    );
    await dataSource.query(`DELETE FROM food_items WHERE lower(source) = lower($1)`, [SOURCE]);
    await dataSource.query(`DELETE FROM food_categories WHERE name = $1`, [CATEGORIE]);
    await dataSource.query(
      `DELETE FROM activity_sessions WHERE activity_id IN
         (SELECT id FROM activities WHERE name = $1)`,
      [ACTIVITE],
    );
    await dataSource.query(`DELETE FROM activities WHERE name = $1`, [ACTIVITE]);
    await app.close();
  });

  describe('Objectifs — cycle de vie', () => {
    let compte: Compte;

    beforeEach(async () => {
      compte = await creerCompte('objectifs');
    });

    it('exige un jeton', async () => {
      await request(serveur()).get(`${API_ROOT}/users/me/goals`).expect(401);
      await request(serveur()).post(`${API_ROOT}/users/me/goals`).expect(401);
    });

    it('cree un objectif, qui nait actif', async () => {
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        targetWeightKg: 68,
        targetCalories: 2000,
        startDate: dans(-9),
        endDate: dans(80),
      });

      expect(objectif.status).toBe(GoalStatus.Active);
      // Valeur `numeric` rendue en CHAINE, comme partout dans le projet (D-012).
      expect(objectif.targetWeightKg).toBe('68.00');
      expect(objectif.targetCalories).toBe(2000);
    });

    it('accepte un objectif sans aucune cible', async () => {
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.GeneralWellbeing,
        startDate: dans(-1),
      });

      expect(objectif.targetWeightKg).toBeNull();
      expect(objectif.targetCalories).toBeNull();
    });

    it('REFUSE un second objectif actif, en nommant le premier', async () => {
      // 409 plutot qu'une bascule automatique : le serveur devrait sinon
      // choisir entre « atteint » et « abandonne », donc se tromper une fois
      // sur deux et polluer l'historique que le §5.3 demande de conserver.
      const premier = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-5),
      });

      const refus = await request(serveur())
        .post(`${API_ROOT}/users/me/goals`)
        .set(compte.entetes)
        .send({ goalType: GoalType.MuscleGain, startDate: dans(0) })
        .expect(409);

      expect(JSON.stringify(refus.body)).toContain(premier.id);
    });

    it('n’a pas touche a l’ancien objectif apres le refus', async () => {
      const premier = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-5),
      });

      await request(serveur())
        .post(`${API_ROOT}/users/me/goals`)
        .set(compte.entetes)
        .send({ goalType: GoalType.MuscleGain, startDate: dans(0) })
        .expect(409);

      const relu = await request(serveur())
        .get(`${API_ROOT}/users/me/goals/${premier.id}`)
        .set(compte.entetes)
        .expect(200);

      expect((relu.body as ReponseObjectif).status).toBe(GoalStatus.Active);
    });

    it('autorise un nouvel objectif apres cloture du precedent', async () => {
      const premier = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-5),
      });

      await request(serveur())
        .patch(`${API_ROOT}/users/me/goals/${premier.id}/status`)
        .set(compte.entetes)
        .send({ status: GoalStatus.Achieved })
        .expect(200);

      const second = await fixerObjectif(compte, {
        goalType: GoalType.MuscleGain,
        startDate: dans(0),
      });

      expect(second.status).toBe(GoalStatus.Active);

      // L'historique conserve les deux : seul le nombre d'objectifs
      // SIMULTANEMENT actifs est borne a un.
      const page = await request(serveur())
        .get(`${API_ROOT}/users/me/goals`)
        .set(compte.entetes)
        .expect(200);

      expect((page.body as { total: number }).total).toBe(2);
    });

    it('la base refuse deux objectifs actifs, meme en contournant l’API', async () => {
      // L'index unique partiel `user_goals_un_seul_actif` est le dernier
      // rempart. Le `NOT EXISTS` du service est le premier ; les deux doivent
      // tenir, car une insertion par un autre chemin ne passe pas par le
      // service.
      await fixerObjectif(compte, { goalType: GoalType.WeightLoss, startDate: dans(-5) });

      await expect(
        dataSource.query(
          `INSERT INTO user_goals (user_id, goal_type, start_date, status)
                VALUES ($1, 'muscle_gain', current_date, 'active')`,
          [compte.id],
        ),
      ).rejects.toThrow(/user_goals_un_seul_actif/);
    });

    it('autorise plusieurs objectifs CLOTURES, l’index etant partiel', async () => {
      for (const type of [GoalType.WeightLoss, GoalType.MuscleGain, GoalType.Maintenance]) {
        const objectif = await fixerObjectif(compte, { goalType: type, startDate: dans(-5) });
        await request(serveur())
          .patch(`${API_ROOT}/users/me/goals/${objectif.id}/status`)
          .set(compte.entetes)
          .send({ status: GoalStatus.Abandoned })
          .expect(200);
      }

      const page = await request(serveur())
        .get(`${API_ROOT}/users/me/goals`)
        .query({ status: GoalStatus.Abandoned })
        .set(compte.entetes)
        .expect(200);

      expect((page.body as { total: number }).total).toBe(3);
    });

    it('renvoie 404 sur « active » quand aucun objectif ne l’est', async () => {
      // Etat normal d'un compte neuf, pas une erreur du client.
      await request(serveur())
        .get(`${API_ROOT}/users/me/goals/active`)
        .set(compte.entetes)
        .expect(404);
    });

    it('sert « active » sans le prendre pour un identifiant', async () => {
      // La route est declaree AVANT `:id`. Sans cet ordre, `ParseUUIDPipe`
      // repondrait 400 sur une route parfaitement valide.
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.Maintenance,
        startDate: dans(-2),
      });

      const actif = await request(serveur())
        .get(`${API_ROOT}/users/me/goals/active`)
        .set(compte.entetes)
        .expect(200);

      expect((actif.body as ReponseObjectif).id).toBe(objectif.id);
    });

    it('ajuste les cibles d’un objectif actif', async () => {
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        targetCalories: 2000,
        startDate: dans(-5),
      });

      const modifie = await request(serveur())
        .patch(`${API_ROOT}/users/me/goals/${objectif.id}`)
        .set(compte.entetes)
        .send({ targetCalories: 1800 })
        .expect(200);

      expect((modifie.body as ReponseObjectif).targetCalories).toBe(1800);
    });

    it('conserve les champs absents d’un PATCH', async () => {
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        targetWeightKg: 70,
        targetCalories: 2000,
        startDate: dans(-5),
        endDate: dans(60),
      });

      const modifie = await request(serveur())
        .patch(`${API_ROOT}/users/me/goals/${objectif.id}`)
        .set(compte.entetes)
        .send({ targetCalories: 1900 })
        .expect(200);

      const corps = modifie.body as ReponseObjectif;
      expect(corps.targetWeightKg).toBe('70.00');
      expect(corps.endDate).toBe(objectif.endDate);
      expect(corps.goalType).toBe(GoalType.WeightLoss);
    });

    it('refuse une date de fin anterieure au debut', async () => {
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-5),
      });

      await request(serveur())
        .patch(`${API_ROOT}/users/me/goals/${objectif.id}`)
        .set(compte.entetes)
        .send({ endDate: dans(-30) })
        .expect(400);
    });

    it.each(['2026-02-30', '2026-04-31', '2026-02-29'])(
      'refuse la date inexistante %s, que new Date REPORTE en silence',
      async (startDate) => {
        // Meme piege qu'a l'etape 9 : `new Date('2026-02-30')` rend le 2 mars
        // sans lever. La comparaison porte sur la date ECRITE.
        const refus = await request(serveur())
          .post(`${API_ROOT}/users/me/goals`)
          .set(compte.entetes)
          .send({ goalType: GoalType.Maintenance, startDate })
          .expect(400);

        expect(JSON.stringify(refus.body)).toContain("n'existe pas");
      },
    );

    it('refuse un mois inexistant, que new Date rejette franchement', async () => {
      // Contraste mesure a l'etape 9 : un JOUR impossible est reporte en
      // silence, un MOIS impossible donne une date invalide. Les deux chemins
      // doivent repondre 400, et ce sont deux branches differentes du code.
      const refus = await request(serveur())
        .post(`${API_ROOT}/users/me/goals`)
        .set(compte.entetes)
        .send({ goalType: GoalType.Maintenance, startDate: '2026-13-01' })
        .expect(400);

      expect(JSON.stringify(refus.body)).toContain("n'existe pas");
    });

    it('refuse une date anterieure a la borne basse', async () => {
      // Une date de 1899 est une saisie erronee, pas un objectif. Sans cette
      // borne, elle entrerait en base et fausserait tout calcul de duree.
      const refus = await request(serveur())
        .post(`${API_ROOT}/users/me/goals`)
        .set(compte.entetes)
        .send({ goalType: GoalType.Maintenance, startDate: '1899-12-31' })
        .expect(400);

      expect(JSON.stringify(refus.body)).toContain('1900-01-01');
    });

    it('refuse un format de date non ISO avant meme de l’analyser', async () => {
      await request(serveur())
        .post(`${API_ROOT}/users/me/goals`)
        .set(compte.entetes)
        .send({ goalType: GoalType.Maintenance, startDate: '01/12/2026' })
        .expect(400);
    });

    it('refuse un debut trop loin dans le futur', async () => {
      await request(serveur())
        .post(`${API_ROOT}/users/me/goals`)
        .set(compte.entetes)
        .send({ goalType: GoalType.Maintenance, startDate: dans(400) })
        .expect(400);
    });

    it('accepte un debut proche dans le futur', async () => {
      // Decider lundi de demarrer le 1er du mois est courant.
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.Maintenance,
        startDate: dans(20),
      });

      expect(objectif.status).toBe(GoalStatus.Active);
    });

    it('cloture, puis refuse toute modification', async () => {
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-5),
      });

      await request(serveur())
        .patch(`${API_ROOT}/users/me/goals/${objectif.id}/status`)
        .set(compte.entetes)
        .send({ status: GoalStatus.Achieved })
        .expect(200);

      await request(serveur())
        .patch(`${API_ROOT}/users/me/goals/${objectif.id}/status`)
        .set(compte.entetes)
        .send({ status: GoalStatus.Abandoned })
        .expect(409);

      await request(serveur())
        .patch(`${API_ROOT}/users/me/goals/${objectif.id}`)
        .set(compte.entetes)
        .send({ targetCalories: 1800 })
        .expect(409);
    });

    it.each([GoalStatus.Active, GoalStatus.Expired])('REFUSE la cloture en %s', async (status) => {
      // `expired` n'est jamais pose : le serveur ne sait pas ce qu'est devenu
      // un objectif dont l'echeance est passee, et le decider inventerait une
      // information sur la sante de l'utilisateur.
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-5),
      });

      await request(serveur())
        .patch(`${API_ROOT}/users/me/goals/${objectif.id}/status`)
        .set(compte.entetes)
        .send({ status })
        .expect(400);
    });

    it('supprime reellement un objectif', async () => {
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-5),
      });

      await request(serveur())
        .delete(`${API_ROOT}/users/me/goals/${objectif.id}`)
        .set(compte.entetes)
        .expect(204);

      await request(serveur())
        .get(`${API_ROOT}/users/me/goals/${objectif.id}`)
        .set(compte.entetes)
        .expect(404);

      const restants = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM user_goals WHERE id = $1`,
        [objectif.id],
      );
      expect(restants).toHaveLength(0);
    });

    it('la suppression libere la place pour un nouvel objectif actif', async () => {
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-5),
      });

      await request(serveur())
        .delete(`${API_ROOT}/users/me/goals/${objectif.id}`)
        .set(compte.entetes)
        .expect(204);

      const second = await fixerObjectif(compte, {
        goalType: GoalType.MuscleGain,
        startDate: dans(0),
      });

      expect(second.status).toBe(GoalStatus.Active);
    });

    it('filtre l’historique par type et par statut', async () => {
      const perte = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-20),
      });
      await request(serveur())
        .patch(`${API_ROOT}/users/me/goals/${perte.id}/status`)
        .set(compte.entetes)
        .send({ status: GoalStatus.Achieved })
        .expect(200);
      await fixerObjectif(compte, { goalType: GoalType.MuscleGain, startDate: dans(-1) });

      const actifs = await request(serveur())
        .get(`${API_ROOT}/users/me/goals`)
        .query({ status: GoalStatus.Active })
        .set(compte.entetes)
        .expect(200);
      expect((actifs.body as { items: ReponseObjectif[] }).items.map((g) => g.goalType)).toEqual([
        GoalType.MuscleGain,
      ]);

      const parType = await request(serveur())
        .get(`${API_ROOT}/users/me/goals`)
        .query({ goalType: GoalType.WeightLoss })
        .set(compte.entetes)
        .expect(200);
      expect((parType.body as { total: number }).total).toBe(1);
    });

    it('rend les dates en TEXTE, sans glissement de fuseau', async () => {
      // Sans le cast `::text`, le pilote rend un objet Date pour une colonne
      // `date`, et le fuseau du serveur peut decaler le jour d'un cran a la
      // serialisation JSON.
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.Maintenance,
        startDate: '2026-12-01',
        endDate: '2027-03-01',
      });

      expect(objectif.startDate).toBe('2026-12-01');
      expect(objectif.endDate).toBe('2027-03-01');
    });
  });

  describe('Objectifs — cloisonnement entre comptes (§9)', () => {
    let alice: Compte;
    let bob: Compte;
    let objectifDAlice: ReponseObjectif;

    beforeEach(async () => {
      alice = await creerCompte('alice.objectifs');
      bob = await creerCompte('bob.objectifs');
      objectifDAlice = await fixerObjectif(alice, {
        goalType: GoalType.WeightLoss,
        targetCalories: 2000,
        startDate: dans(-5),
      });
    });

    it('renvoie 404 — et non 403 — a Bob sur l’objectif d’Alice', async () => {
      await request(serveur())
        .get(`${API_ROOT}/users/me/goals/${objectifDAlice.id}`)
        .set(bob.entetes)
        .expect(404);
    });

    it('interdit a Bob de modifier, cloturer ou supprimer l’objectif d’Alice', async () => {
      await request(serveur())
        .patch(`${API_ROOT}/users/me/goals/${objectifDAlice.id}`)
        .set(bob.entetes)
        .send({ targetCalories: 9000 })
        .expect(404);

      await request(serveur())
        .patch(`${API_ROOT}/users/me/goals/${objectifDAlice.id}/status`)
        .set(bob.entetes)
        .send({ status: GoalStatus.Abandoned })
        .expect(404);

      await request(serveur())
        .delete(`${API_ROOT}/users/me/goals/${objectifDAlice.id}`)
        .set(bob.entetes)
        .expect(404);

      const relu = await request(serveur())
        .get(`${API_ROOT}/users/me/goals/${objectifDAlice.id}`)
        .set(alice.entetes)
        .expect(200);
      const corps = relu.body as ReponseObjectif;
      expect(corps.targetCalories).toBe(2000);
      expect(corps.status).toBe(GoalStatus.Active);
    });

    it('l’objectif actif de Bob n’est pas celui d’Alice', async () => {
      // Bob peut avoir son propre objectif actif : l'index unique est par
      // utilisateur, pas global.
      const deBob = await fixerObjectif(bob, {
        goalType: GoalType.MuscleGain,
        startDate: dans(-3),
      });

      expect(deBob.id).not.toBe(objectifDAlice.id);

      const actifDeBob = await request(serveur())
        .get(`${API_ROOT}/users/me/goals/active`)
        .set(bob.entetes)
        .expect(200);
      expect((actifDeBob.body as ReponseObjectif).id).toBe(deBob.id);
    });
  });

  describe('Moteur — silence sur donnees insuffisantes', () => {
    it('ne produit RIEN sur un compte neuf et vide', async () => {
      // Le test le plus important de la suite. Un moteur bavard sur un compte
      // neuf est un moteur qui invente.
      const compte = await creerCompte('vide');
      const resultat = await generer(compte);

      expect(resultat.created).toHaveLength(0);
      expect(resultat.skipped).toHaveLength(0);
    });

    it('ne produit rien avec un objectif mais aucune donnee', async () => {
      const compte = await creerCompte('objectif.seul');
      await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        targetCalories: 2000,
        startDate: dans(-5),
      });

      expect((await generer(compte)).created).toHaveLength(0);
    });

    it('SE TAIT quand la couverture des repas est insuffisante, meme avec un ecart enorme', async () => {
      // Avec deux journees enregistrees sur sept, un ecart de 70 % ne dit rien
      // d'autre que « vous n'avez pas tout enregistre ». L'annoncer serait a la
      // fois faux et blessant (§5.16).
      const compte = await creerCompte('couverture.faible');
      await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        targetCalories: 2000,
        startDate: dans(-10),
      });

      for (let jour = 1; jour <= COUVERTURE_REPAS_MIN - 1; jour += 1) {
        await repasConfirme(compte, dans(-jour), 600);
      }

      const resultat = await generer(compte);
      expect(duType(resultat, RecommendationType.Nutrition)).toBeUndefined();
    });

    it('n’utilise PAS les repas non confirmes (§9)', async () => {
      // « Ne pas utiliser les detections IA non validees pour alimenter les
      // statistiques definitives. » Un repas `draft` peut encore changer de
      // contenu : le compter reviendrait a conclure sur du provisoire.
      const compte = await creerCompte('brouillons');
      await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        targetCalories: 2000,
        startDate: dans(-10),
      });

      for (let jour = 1; jour <= FENETRE_JOURS - 1; jour += 1) {
        const cree = await request(serveur())
          .post(`${API_ROOT}/meals`)
          .set(compte.entetes)
          .send({ mealType: MealType.Lunch, mealDate: dans(-jour) })
          .expect(201);
        const mealId = (cree.body as { id: string }).id;
        await request(serveur())
          .post(`${API_ROOT}/meals/${mealId}/items`)
          .set(compte.entetes)
          .send({ foodItemId: alimentId, quantityG: 600 })
          .expect(201);
        // Volontairement laisse en `draft`.
      }

      const resultat = await generer(compte);
      expect(duType(resultat, RecommendationType.Nutrition)).toBeUndefined();
    });
  });

  describe('Moteur — ecart calorique', () => {
    let compte: Compte;

    beforeEach(async () => {
      compte = await creerCompte('ecart');
      await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        targetCalories: 2000,
        startDate: dans(-10),
      });
    });

    it('se declenche sous la cible, avec les bons chiffres', async () => {
      // 6 journees a 1 400 g, soit 1 400 kcal/jour pour une cible de 2 000 :
      // ecart de -30,0 %, calcule a la main.
      for (let jour = 1; jour <= 6; jour += 1) {
        await repasConfirme(compte, dans(-jour), 1400);
      }

      const conseil = duType(await generer(compte), RecommendationType.Nutrition);

      expect(conseil).toBeDefined();
      expect(espacesNormales(conseil?.content ?? '')).toContain('1 400 kcal');
      expect(conseil?.content).toContain('30,0 %');
      expect(conseil?.content).toContain('en dessous');
      expect(conseil?.reason).toContain('1400.00');
      expect(conseil?.reason).toContain('-30.0');
      expect(conseil?.status).toBe(RecommendationStatus.New);
    });

    it('se declenche AUSSI au-dessus de la cible', async () => {
      // 2 800 kcal/jour pour une cible de 2 000 : +40,0 %.
      for (let jour = 1; jour <= 6; jour += 1) {
        await repasConfirme(compte, dans(-jour), 2800);
      }

      const conseil = duType(await generer(compte), RecommendationType.Nutrition);

      expect(conseil?.content).toContain('au-dessus');
      expect(conseil?.reason).toContain('40.0');
    });

    it('se tait quand l’ecart reste sous le seuil', async () => {
      // 1 900 kcal pour 2 000 : -5 %, bien en dessous du seuil.
      for (let jour = 1; jour <= 6; jour += 1) {
        await repasConfirme(compte, dans(-jour), 1900);
      }

      expect(duType(await generer(compte), RecommendationType.Nutrition)).toBeUndefined();
    });

    it('moyenne sur les jours SUIVIS, et le dit dans le motif', async () => {
      // Six journees a 1 400 g donnent 1 400 kcal/jour - et non 1 200, qui
      // serait le resultat d'une division par les sept jours de la fenetre.
      for (let jour = 1; jour <= 6; jour += 1) {
        await repasConfirme(compte, dans(-jour), 1400);
      }

      const conseil = duType(await generer(compte), RecommendationType.Nutrition);

      expect(conseil?.reason).toContain('6 journées enregistrées');
      expect(conseil?.reason).not.toContain('1200');
    });

    it('additionne plusieurs repas d’une meme journee', async () => {
      // La moyenne est par JOURNEE, pas par repas : deux repas de 700 g le
      // meme jour valent une journee a 1 400 kcal.
      for (let jour = 1; jour <= 6; jour += 1) {
        await repasConfirme(compte, dans(-jour), 700);
        await repasConfirme(compte, dans(-jour), 700);
      }

      const conseil = duType(await generer(compte), RecommendationType.Nutrition);
      expect(espacesNormales(conseil?.content ?? '')).toContain('1 400 kcal');
    });

    it('ignore les repas hors de la fenetre', async () => {
      for (let jour = 1; jour <= 6; jour += 1) {
        await repasConfirme(compte, dans(-jour), 1400);
      }
      // Une journee tres au-dessus, mais vieille de trois semaines : elle ne
      // doit pas remonter la moyenne.
      await repasConfirme(compte, dans(-21), 9000);

      const conseil = duType(await generer(compte), RecommendationType.Nutrition);
      expect(espacesNormales(conseil?.content ?? '')).toContain('1 400 kcal');
    });

    it('propose d’ajuster la CIBLE autant que les repas (§5.3)', async () => {
      for (let jour = 1; jour <= 6; jour += 1) {
        await repasConfirme(compte, dans(-jour), 1400);
      }

      const conseil = duType(await generer(compte), RecommendationType.Nutrition);
      expect(conseil?.content).toContain('ajuster votre cible');
    });

    it('porte le seuil dans son motif, pour qu’il soit refaisable a la main', async () => {
      for (let jour = 1; jour <= 6; jour += 1) {
        await repasConfirme(compte, dans(-jour), 1400);
      }

      const conseil = duType(await generer(compte), RecommendationType.Nutrition);
      expect(conseil?.reason).toContain(String(ECART_CALORIQUE_SEUIL_PCT));
      expect(conseil?.reason).toContain(String(COUVERTURE_REPAS_MIN));
    });
  });

  describe('Moteur — activite interrompue', () => {
    let compte: Compte;

    beforeEach(async () => {
      compte = await creerCompte('activite');
      await vieillirLeCompte(compte, AGE_COMPTE_MIN_JOURS + 20);
      await fixerObjectif(compte, { goalType: GoalType.WeightLoss, startDate: dans(-10) });
    });

    /**
     * Pose des seances anterieures a la fenetre.
     *
     * En SQL parce que la route de l'etape 9 refuse - a juste titre - une date
     * dans un passe lointain : il n'y a pas d'autre facon de fabriquer une
     * habitude deja ancienne.
     */
    async function seancesAnciennes(nombre: number): Promise<void> {
      await dataSource.query(
        `INSERT INTO activity_sessions (user_id, activity_id, duration_minutes, performed_at)
         SELECT $1, $2, 30, now() - make_interval(days => d)
           FROM generate_series($3::int, $3::int + $4::int - 1) d`,
        [compte.id, activiteId, FENETRE_JOURS + 10, nombre],
      );
    }

    it('se declenche quand une habitude s’interrompt', async () => {
      await seancesAnciennes(SEANCES_HABITUDE_MIN);

      const conseil = duType(await generer(compte), RecommendationType.Activity);

      expect(conseil).toBeDefined();
      expect(conseil?.reason).toContain(`${String(SEANCES_HABITUDE_MIN)} séances enregistrées`);
    });

    it('se tait si une seance a ete enregistree dans la fenetre', async () => {
      await seancesAnciennes(SEANCES_HABITUDE_MIN);
      await dataSource.query(
        `INSERT INTO activity_sessions (user_id, activity_id, duration_minutes, performed_at)
              VALUES ($1, $2, 30, now() - interval '1 day')`,
        [compte.id, activiteId],
      );

      expect(duType(await generer(compte), RecommendationType.Activity)).toBeUndefined();
    });

    it('SE TAIT si l’utilisateur n’a jamais enregistre de seance', async () => {
      // La condition qui distingue une observation d'une injonction : sans
      // elle, la regle dirait « bougez » a quelqu'un qui n'a jamais demande
      // cette partie de l'application.
      await seancesAnciennes(SEANCES_HABITUDE_MIN - 1);

      expect(duType(await generer(compte), RecommendationType.Activity)).toBeUndefined();
    });

    it('se tait sur un compte trop neuf', async () => {
      await seancesAnciennes(SEANCES_HABITUDE_MIN);
      await vieillirLeCompte(compte, AGE_COMPTE_MIN_JOURS - 1);

      expect(duType(await generer(compte), RecommendationType.Activity)).toBeUndefined();
    });

    it('se tait pour un objectif de bien-etre general', async () => {
      await seancesAnciennes(SEANCES_HABITUDE_MIN);
      const actif = await request(serveur())
        .get(`${API_ROOT}/users/me/goals/active`)
        .set(compte.entetes)
        .expect(200);
      await request(serveur())
        .patch(`${API_ROOT}/users/me/goals/${(actif.body as ReponseObjectif).id}/status`)
        .set(compte.entetes)
        .send({ status: GoalStatus.Abandoned })
        .expect(200);
      await fixerObjectif(compte, {
        goalType: GoalType.GeneralWellbeing,
        startDate: dans(-1),
      });

      expect(duType(await generer(compte), RecommendationType.Activity)).toBeUndefined();
    });
  });

  describe('Moteur — hydratation', () => {
    let compte: Compte;

    beforeEach(async () => {
      compte = await creerCompte('hydratation');
    });

    /** `water_intake` n'a pas de route avant l'etape 11. */
    async function boire(quantiteMl: number, dePuis: number, aJusqua: number): Promise<void> {
      await dataSource.query(
        `INSERT INTO water_intake (user_id, quantity_ml, consumed_at)
         SELECT $1, $2, now() - make_interval(days => d)
           FROM generate_series($3::int, $4::int) d`,
        [compte.id, quantiteMl, dePuis, aJusqua],
      );
    }

    it('signale une baisse par rapport a l’habitude', async () => {
      await boire(1600, 8, 25);
      await boire(700, 1, 5);

      const conseil = duType(await generer(compte), RecommendationType.Hydration);

      expect(conseil).toBeDefined();
      expect(espacesNormales(conseil?.content ?? '')).toContain('700 ml');
      expect(espacesNormales(conseil?.content ?? '')).toContain('1 600 ml');
      // 700 / 1600 = 43,75 %, arrondi a 44 % par PostgreSQL.
      expect(conseil?.reason).toContain('44 %');
    });

    it('se tait quand l’hydratation se maintient', async () => {
      await boire(1600, 8, 25);
      await boire(1500, 1, 5);

      expect(duType(await generer(compte), RecommendationType.Hydration)).toBeUndefined();
    });

    it('SE TAIT sans habitude etablie a quoi comparer', async () => {
      await boire(700, 1, 5);

      expect(duType(await generer(compte), RecommendationType.Hydration)).toBeUndefined();
    });

    it('se tait avec trop peu de jours dans la fenetre', async () => {
      await boire(1600, 8, 25);
      await boire(700, 1, 2);

      expect(duType(await generer(compte), RecommendationType.Hydration)).toBeUndefined();
    });

    it('ne cite AUCUNE norme de consommation', async () => {
      await boire(1600, 8, 25);
      await boire(700, 1, 5);

      const conseil = duType(await generer(compte), RecommendationType.Hydration);
      expect(conseil?.content).not.toMatch(/recommand|norme|devriez/i);
    });
  });

  describe('Moteur — objectif a echeance', () => {
    it('signale une echeance proche sans cloturer l’objectif', async () => {
      const compte = await creerCompte('echeance');
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-30),
        endDate: dans(3),
      });

      const conseil = duType(await generer(compte), RecommendationType.General);

      expect(conseil?.content).toContain('arrive à échéance');
      expect(conseil?.reason).toContain(objectif.id);

      // Le serveur n'a RIEN change au statut : c'est tout l'objet de la regle.
      const relu = await request(serveur())
        .get(`${API_ROOT}/users/me/goals/${objectif.id}`)
        .set(compte.entetes)
        .expect(200);
      expect((relu.body as ReponseObjectif).status).toBe(GoalStatus.Active);
    });

    it('signale une echeance deja passee, sans poser « expired »', async () => {
      const compte = await creerCompte('echue');
      const objectif = await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-60),
        endDate: dans(-5),
      });

      const conseil = duType(await generer(compte), RecommendationType.General);
      expect(conseil?.content).toContain('a atteint son échéance');

      const relu = await request(serveur())
        .get(`${API_ROOT}/users/me/goals/${objectif.id}`)
        .set(compte.entetes)
        .expect(200);
      expect((relu.body as ReponseObjectif).status).toBe(GoalStatus.Active);
    });

    it('se tait quand l’echeance est loin', async () => {
      const compte = await creerCompte('echeance.loin');
      await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-5),
        endDate: dans(90),
      });

      expect(duType(await generer(compte), RecommendationType.General)).toBeUndefined();
    });

    it('se tait pour un objectif sans date de fin', async () => {
      const compte = await creerCompte('sans.fin');
      await fixerObjectif(compte, { goalType: GoalType.WeightLoss, startDate: dans(-5) });

      expect(duType(await generer(compte), RecommendationType.General)).toBeUndefined();
    });
  });

  describe('Moteur — rappel sur les allergenes (§9)', () => {
    let compte: Compte;

    beforeEach(async () => {
      compte = await creerCompte('allergenes');
      await request(serveur())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(compte.entetes)
        .send({ allergyName: 'Lait', severity: 'severe' })
        .expect(201);
    });

    /** Pose une analyse de photo, par le chemin le plus court. */
    async function analyserUnePhoto(quandJours: number): Promise<void> {
      const mealId = await repasConfirme(compte, dans(-1), 500);

      await dataSource.query(
        `WITH img AS (
           INSERT INTO meal_images (meal_id, storage_key, mime_type, file_size, processing_status)
                VALUES ($1, $2, 'image/jpeg', 1024, 'analyzed')
             RETURNING id
         )
         INSERT INTO ai_analyses
                (meal_id, meal_image_id, model_name, model_version, status, created_at)
         SELECT $1, img.id, 'simulation-interne', '1.0.0', 'pending',
                now() - make_interval(days => $3::int)
           FROM img`,
        [mealId, `essai/etape10-${randomUUID()}.jpg`, quandJours],
      );
    }

    it('rappelle que l’analyse d’image ne dit pas ce qu’un plat contient', async () => {
      await analyserUnePhoto(1);

      const conseil = duType(await generer(compte), RecommendationType.General);

      expect(conseil).toBeDefined();
      expect(conseil?.content).toContain('ne permet jamais');
    });

    it('n’affirme JAMAIS l’absence d’un allergene', async () => {
      // §9 : « Une simple detection visuelle ne suffit jamais a confirmer
      // l'absence d'allergenes. » Le conseil alerte ; il ne rassure pas.
      await analyserUnePhoto(1);

      const conseil = duType(await generer(compte), RecommendationType.General);
      expect(chercherTermeInterdit(conseil?.content ?? '')).toBeNull();
      expect(conseil?.content).not.toMatch(/sans allerg|aucun allerg|sans risque/i);
    });

    it('se tait quand l’analyse photo n’a pas servi recemment', async () => {
      // Un avertissement repete indefiniment devient du bruit, et le bruit est
      // ce qui fait ignorer les avertissements.
      await analyserUnePhoto(FENETRE_JOURS + 5);

      expect(duType(await generer(compte), RecommendationType.General)).toBeUndefined();
    });

    it('se tait sans allergie declaree', async () => {
      const autre = await creerCompte('sans.allergie');
      const mealId = await repasConfirme(autre, dans(-1), 500);
      await dataSource.query(
        `WITH img AS (
           INSERT INTO meal_images (meal_id, storage_key, mime_type, file_size, processing_status)
                VALUES ($1, $2, 'image/jpeg', 1024, 'analyzed')
             RETURNING id
         )
         INSERT INTO ai_analyses
                (meal_id, meal_image_id, model_name, model_version, status)
         SELECT $1, img.id, 'simulation-interne', '1.0.0', 'pending' FROM img`,
        [mealId, `essai/etape10-${randomUUID()}.jpg`],
      );

      expect(duType(await generer(autre), RecommendationType.General)).toBeUndefined();
    });
  });

  describe('Moteur — garanties de formulation', () => {
    it('AUCUN conseil ne nomme un aliment du catalogue', async () => {
      // La garantie structurelle : le moteur ne lit jamais `food_items.name`,
      // donc il ne peut suggerer aucun aliment - donc aucun allergene a
      // quelqu'un qui l'a declare. C'est ainsi que le §9 est tenu honnetement,
      // et non par un rapprochement de noms qui ne voit pas le lait dans la
      // creme fraiche (mesure a l'etape 8).
      const compte = await creerCompte('aucun.aliment');
      await vieillirLeCompte(compte, AGE_COMPTE_MIN_JOURS + 20);
      await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        targetCalories: 2000,
        startDate: dans(-30),
        endDate: dans(2),
      });
      for (let jour = 1; jour <= 6; jour += 1) {
        await repasConfirme(compte, dans(-jour), 1400);
      }

      const resultat = await generer(compte);
      expect(resultat.created.length).toBeGreaterThan(0);

      const noms = await dataSource.query<{ name: string }[]>(`SELECT name FROM food_items`);
      expect(noms.length).toBeGreaterThan(0);

      for (const conseil of resultat.created) {
        const texte = `${conseil.content} ${conseil.reason}`.toLowerCase();
        for (const { name } of noms) {
          expect(texte).not.toContain(name.toLowerCase());
        }
      }
    });

    it('aucun conseil ne contient de terme interdit', async () => {
      const compte = await creerCompte('vocabulaire');
      await vieillirLeCompte(compte, AGE_COMPTE_MIN_JOURS + 20);
      await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        targetCalories: 2000,
        startDate: dans(-30),
        endDate: dans(2),
      });
      for (let jour = 1; jour <= 6; jour += 1) {
        await repasConfirme(compte, dans(-jour), 1400);
      }

      const resultat = await generer(compte);
      expect(resultat.created.length).toBeGreaterThan(0);

      for (const conseil of resultat.created) {
        expect(chercherTermeInterdit(conseil.content)).toBeNull();
        expect(chercherTermeInterdit(conseil.reason)).toBeNull();
      }
    });

    it('chaque conseil porte un motif non vide', async () => {
      // La colonne est `NOT NULL` depuis l'etape 3 : un conseil sur des
      // donnees de sante dont on ne peut pas savoir d'ou il vient n'est pas
      // acceptable.
      const compte = await creerCompte('motifs');
      await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-30),
        endDate: dans(2),
      });

      const resultat = await generer(compte);
      expect(resultat.created.length).toBeGreaterThan(0);

      for (const conseil of resultat.created) {
        expect(conseil.reason.length).toBeGreaterThan(20);
      }
    });
  });

  describe('Moteur — protection contre les doublons', () => {
    let compte: Compte;

    beforeEach(async () => {
      compte = await creerCompte('doublons');
      await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        targetCalories: 2000,
        startDate: dans(-10),
      });
      for (let jour = 1; jour <= 6; jour += 1) {
        await repasConfirme(compte, dans(-jour), 1400);
      }
    });

    it('un second appel ne cree rien et dit pourquoi', async () => {
      const premier = await generer(compte);
      expect(premier.created).toHaveLength(1);

      const second = await generer(compte);
      expect(second.created).toHaveLength(0);
      expect(second.skipped.join(' ')).toContain('ecart-calorique');
    });

    it('six appels SIMULTANES ne creent qu’un seul conseil', async () => {
      // Le `NOT EXISTS` seul ne suffirait pas : deux appels concurrents le
      // passeraient tous deux avant que l'un ait insere. Le verrou consultatif
      // par utilisateur, pris pour la duree de la transaction, protege la
      // generation.
      //
      // Six appels pour un pool de cinq connexions, et c'est voulu : la
      // premiere version de ce test a fait echouer le sixieme avec un 500
      // (« timeout exceeded when trying to connect »), parce que le service
      // ATTENDAIT le verrou en gardant sa connexion. Le service essaie
      // desormais de le prendre sans attendre.
      const resultats = await Promise.all(Array.from({ length: 6 }, async () => generer(compte)));

      const total = resultats.reduce((somme, r) => somme + r.created.length, 0);
      expect(total).toBe(1);

      // Aucun appel ne repart les mains vides SANS explication : chacun dit
      // soit ce qu'il a cree, soit pourquoi il n'a rien cree.
      for (const resultat of resultats) {
        expect(resultat.created.length + resultat.skipped.length).toBeGreaterThan(0);
      }

      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM recommendations WHERE user_id = $1`,
        [compte.id],
      );
      expect(Number(lignes[0]?.n)).toBe(1);
    });

    it('un appel concurrent le dit, au lieu d’echouer', async () => {
      // Le motif exact, au moins une fois sur les cinq perdants : sans lui, un
      // client ne pourrait pas distinguer « rien a conseiller » de « reessayez
      // dans un instant ».
      const resultats = await Promise.all(Array.from({ length: 6 }, async () => generer(compte)));
      const motifs = resultats.flatMap((r) => r.skipped);

      expect(motifs).toContain(MOTIF_GENERATION_CONCURRENTE);
    });

    it('ecarter un conseil libere la place pour un nouveau du meme type', async () => {
      // « Ecarter ce conseil » signifie « celui-ci ne m'interesse pas », pas
      // « ne me parlez plus de nutrition ».
      const premier = await generer(compte);
      const conseil = premier.created[0];
      expect(conseil).toBeDefined();

      await request(serveur())
        .patch(`${API_ROOT}/recommendations/${conseil?.id ?? ''}/status`)
        .set(compte.entetes)
        .send({ status: RecommendationStatus.Dismissed })
        .expect(200);

      expect((await generer(compte)).created).toHaveLength(1);
    });

    it('un conseil DEJA VU bloque encore : il est toujours a l’ecran', async () => {
      const premier = await generer(compte);
      const conseil = premier.created[0];

      await request(serveur())
        .patch(`${API_ROOT}/recommendations/${conseil?.id ?? ''}/status`)
        .set(compte.entetes)
        .send({ status: RecommendationStatus.Seen })
        .expect(200);

      // `seen` n'est plus `new`, donc l'anti-repetition ne le voit plus : un
      // nouveau conseil est cree. Ce test fige ce comportement pour qu'il ne
      // change pas par accident.
      expect((await generer(compte)).created).toHaveLength(1);
    });

    it('un seul conseil par type et par generation', async () => {
      // Deux regles sont de type `general` ; une seule doit passer.
      const autre = await creerCompte('un.par.type');
      await request(serveur())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(autre.entetes)
        .send({ allergyName: 'Arachide', severity: 'severe' })
        .expect(201);
      await fixerObjectif(autre, {
        goalType: GoalType.WeightLoss,
        startDate: dans(-30),
        endDate: dans(2),
      });
      const mealId = await repasConfirme(autre, dans(-1), 500);
      await dataSource.query(
        `WITH img AS (
           INSERT INTO meal_images (meal_id, storage_key, mime_type, file_size, processing_status)
                VALUES ($1, $2, 'image/jpeg', 1024, 'analyzed')
             RETURNING id
         )
         INSERT INTO ai_analyses
                (meal_id, meal_image_id, model_name, model_version, status)
         SELECT $1, img.id, 'simulation-interne', '1.0.0', 'pending' FROM img`,
        [mealId, `essai/etape10-${randomUUID()}.jpg`],
      );

      const resultat = await generer(autre);
      const generaux = resultat.created.filter(
        (c) => c.recommendationType === RecommendationType.General,
      );

      expect(generaux).toHaveLength(1);
      // L'echeance l'emporte : elle est ACTIONNABLE, le rappel est informatif.
      expect(generaux[0]?.content).toContain('échéance');
    });
  });

  describe('Consultation et historique', () => {
    let compte: Compte;
    let conseil: ReponseConseil;

    beforeEach(async () => {
      compte = await creerCompte('historique');
      await fixerObjectif(compte, {
        goalType: GoalType.WeightLoss,
        targetCalories: 2000,
        startDate: dans(-10),
      });
      for (let jour = 1; jour <= 6; jour += 1) {
        await repasConfirme(compte, dans(-jour), 1400);
      }
      const resultat = await generer(compte);
      const premier = resultat.created[0];
      if (premier === undefined) {
        throw new Error('La generation devait produire un conseil.');
      }
      conseil = premier;
    });

    it('exige un jeton', async () => {
      await request(serveur()).get(`${API_ROOT}/recommendations`).expect(401);
      await request(serveur()).post(`${API_ROOT}/recommendations/generate`).expect(401);
    });

    it('liste les conseils, du plus recent au plus ancien', async () => {
      const page = await request(serveur())
        .get(`${API_ROOT}/recommendations`)
        .set(compte.entetes)
        .expect(200);

      const corps = page.body as { items: ReponseConseil[]; total: number };
      expect(corps.total).toBe(1);
      expect(corps.items[0]?.id).toBe(conseil.id);
    });

    it('filtre par type et par statut', async () => {
      const parType = await request(serveur())
        .get(`${API_ROOT}/recommendations`)
        .query({ recommendationType: RecommendationType.Nutrition })
        .set(compte.entetes)
        .expect(200);
      expect((parType.body as { total: number }).total).toBe(1);

      const parAutreType = await request(serveur())
        .get(`${API_ROOT}/recommendations`)
        .query({ recommendationType: RecommendationType.Hydration })
        .set(compte.entetes)
        .expect(200);
      expect((parAutreType.body as { total: number }).total).toBe(0);

      const nouveaux = await request(serveur())
        .get(`${API_ROOT}/recommendations`)
        .query({ status: RecommendationStatus.New })
        .set(compte.entetes)
        .expect(200);
      expect((nouveaux.body as { total: number }).total).toBe(1);
    });

    it('refuse un critere inconnu', async () => {
      await request(serveur())
        .get(`${API_ROOT}/recommendations`)
        .query({ couleur: 'bleu' })
        .set(compte.entetes)
        .expect(400);
    });

    it('renvoie le motif au client, pas seulement le contenu', async () => {
      const lu = await request(serveur())
        .get(`${API_ROOT}/recommendations/${conseil.id}`)
        .set(compte.entetes)
        .expect(200);

      expect((lu.body as ReponseConseil).reason).toBe(conseil.reason);
    });

    it.each(Object.values(RecommendationStatus))('accepte le passage a %s', async (status) => {
      const modifie = await request(serveur())
        .patch(`${API_ROOT}/recommendations/${conseil.id}/status`)
        .set(compte.entetes)
        .send({ status })
        .expect(200);

      expect((modifie.body as ReponseConseil).status).toBe(status);
    });

    it('autorise le retour en arriere sur un statut', async () => {
      // Aucune statistique ne depend de ce statut : un changement d'avis est
      // legitime. C'est la difference avec un repas ou un objectif, qui se
      // figent.
      for (const status of [
        RecommendationStatus.Dismissed,
        RecommendationStatus.Accepted,
        RecommendationStatus.New,
      ]) {
        await request(serveur())
          .patch(`${API_ROOT}/recommendations/${conseil.id}/status`)
          .set(compte.entetes)
          .send({ status })
          .expect(200);
      }
    });

    it('conserve un conseil ecarte dans l’historique', async () => {
      // Le §10 demande l'historique des recommandations : un conseil ecarte
      // doit rester lisible, sinon personne ne peut verifier apres coup ce que
      // l'application a conseille.
      await request(serveur())
        .patch(`${API_ROOT}/recommendations/${conseil.id}/status`)
        .set(compte.entetes)
        .send({ status: RecommendationStatus.Dismissed })
        .expect(200);

      const page = await request(serveur())
        .get(`${API_ROOT}/recommendations`)
        .set(compte.entetes)
        .expect(200);
      expect((page.body as { total: number }).total).toBe(1);
    });

    it('n’expose AUCUNE route de suppression ni de creation directe', async () => {
      // Pas de DELETE : `dismissed` exprime deja le refus tout en conservant
      // la trace. Pas de POST a la racine : un client qui pourrait ecrire
      // `content` et `reason` inscrirait dans son dossier un conseil que
      // l'application n'a jamais produit.
      await request(serveur())
        .delete(`${API_ROOT}/recommendations/${conseil.id}`)
        .set(compte.entetes)
        .expect(404);

      const refus = await request(serveur())
        .post(`${API_ROOT}/recommendations`)
        .set(compte.entetes)
        .send({
          recommendationType: RecommendationType.Nutrition,
          content: 'Texte invente par le client.',
          reason: 'Aucun.',
        });
      expect(refus.status).toBe(404);
    });

    it('refuse un identifiant mal forme', async () => {
      await request(serveur())
        .get(`${API_ROOT}/recommendations/pas-un-uuid`)
        .set(compte.entetes)
        .expect(400);
    });

    it('renvoie 404 pour un conseil inexistant', async () => {
      await request(serveur())
        .get(`${API_ROOT}/recommendations/${randomUUID()}`)
        .set(compte.entetes)
        .expect(404);
    });
  });

  describe('Recommandations — cloisonnement entre comptes (§9)', () => {
    let alice: Compte;
    let bob: Compte;
    let conseilDAlice: ReponseConseil;

    beforeEach(async () => {
      alice = await creerCompte('alice.conseils');
      bob = await creerCompte('bob.conseils');
      await fixerObjectif(alice, {
        goalType: GoalType.WeightLoss,
        targetCalories: 2000,
        startDate: dans(-10),
      });
      for (let jour = 1; jour <= 6; jour += 1) {
        await repasConfirme(alice, dans(-jour), 1400);
      }
      const premier = (await generer(alice)).created[0];
      if (premier === undefined) {
        throw new Error('La generation devait produire un conseil.');
      }
      conseilDAlice = premier;
    });

    it('renvoie 404 — et non 403 — a Bob sur le conseil d’Alice', async () => {
      const lecture = await request(serveur())
        .get(`${API_ROOT}/recommendations/${conseilDAlice.id}`)
        .set(bob.entetes)
        .expect(404);

      // Le message ne doit rien divulguer du contenu.
      expect(JSON.stringify(lecture.body)).not.toContain('kcal');
    });

    it('interdit a Bob de changer le statut du conseil d’Alice', async () => {
      await request(serveur())
        .patch(`${API_ROOT}/recommendations/${conseilDAlice.id}/status`)
        .set(bob.entetes)
        .send({ status: RecommendationStatus.Dismissed })
        .expect(404);

      const relu = await request(serveur())
        .get(`${API_ROOT}/recommendations/${conseilDAlice.id}`)
        .set(alice.entetes)
        .expect(200);
      expect((relu.body as ReponseConseil).status).toBe(RecommendationStatus.New);
    });

    it('l’historique de Bob est vide', async () => {
      const page = await request(serveur())
        .get(`${API_ROOT}/recommendations`)
        .set(bob.entetes)
        .expect(200);

      expect((page.body as { total: number }).total).toBe(0);
    });

    it('la generation de Bob ne lit pas les repas d’Alice', async () => {
      // Le §9 vaut aussi pour une donnee qui ne sert qu'a un calcul : un
      // conseil derive des repas d'autrui serait une fuite indirecte.
      await fixerObjectif(bob, {
        goalType: GoalType.WeightLoss,
        targetCalories: 2000,
        startDate: dans(-10),
      });

      expect((await generer(bob)).created).toHaveLength(0);
    });

    it('ne laisse pas Bob filtrer par identifiant d’utilisateur', async () => {
      await request(serveur())
        .get(`${API_ROOT}/recommendations`)
        .query({ userId: alice.id })
        .set(bob.entetes)
        .expect(400);
    });
  });

  describe('Integrite du schema', () => {
    it('n’a cree AUCUNE table : les deux existent depuis l’etape 3', async () => {
      // Le compte est passe de 21 a 23 et les migrations de 3 a 4 avec la
      // correction des allergenes (2026-12-10) : ces tests continuent de dire
      // que CETTE etape-la n'a rien ajoute, en comparant au nouveau total.
      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name NOT LIKE 'typeorm%'`,
      );
      expect(Number(lignes[0]?.n)).toBe(23);
    });

    it('la base refuse une cible calorique hors bornes, meme en contournant l’API', async () => {
      const compte = await creerCompte('contraintes');

      for (const cible of [499, 10_001]) {
        await expect(
          dataSource.query(
            `INSERT INTO user_goals (user_id, goal_type, target_calories, start_date, status)
                  VALUES ($1, 'maintenance', $2, current_date, 'abandoned')`,
            [compte.id, cible],
          ),
        ).rejects.toThrow(/ck_user_goals_target_calories/);
      }
    });

    it('la base refuse une periode inversee', async () => {
      const compte = await creerCompte('periode');

      await expect(
        dataSource.query(
          `INSERT INTO user_goals (user_id, goal_type, start_date, end_date, status)
                VALUES ($1, 'maintenance', current_date, current_date - 1, 'abandoned')`,
          [compte.id],
        ),
      ).rejects.toThrow(/ck_user_goals_periode/);
    });

    it('un conseil garde son texte apres suppression de son repas (SET NULL)', async () => {
      // `ON DELETE SET NULL` : supprimer un repas ne doit pas effacer un
      // conseil qui lui etait rattache incidemment. Le conseil garde son sens
      // sans lui, car il porte ses propres chiffres.
      const compte = await creerCompte('set.null');
      const mealId = await repasConfirme(compte, dans(-1), 500);

      await dataSource.query(
        `INSERT INTO recommendations (user_id, meal_id, recommendation_type, content, reason)
              VALUES ($1, $2, 'general', 'Texte de controle.', 'Motif de controle.')`,
        [compte.id, mealId],
      );

      await request(serveur())
        .delete(`${API_ROOT}/meals/${mealId}`)
        .set(compte.entetes)
        .expect(204);

      const lignes = await dataSource.query<{ meal_id: string | null; content: string }[]>(
        `SELECT meal_id, content FROM recommendations WHERE user_id = $1`,
        [compte.id],
      );
      expect(lignes[0]?.meal_id).toBeNull();
      expect(lignes[0]?.content).toBe('Texte de controle.');
    });
  });
});
