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
import { MET_PAR_INTENSITE } from '../src/modules/activities/calories-estimation.js';
import {
  CatalogueImportService,
  type CatalogueAImporter,
} from '../src/modules/food/catalogue-import.service.js';
import { MealStatus, MealType } from '../src/modules/meals/meals.enums.js';
import { PERIODE_JOURS_MAX, RECALCUL_JOURS_MAX } from '../src/modules/tracking/jour.js';
import { PERIODE_DEFAUT_JOURS } from '../src/modules/tracking/statistics.service.js';
import { API_ROOT, createTestApp } from './create-test-app.js';

/**
 * Suivi : mesures, hydratation, resumes quotidiens, statistiques — etape 11.
 *
 * ## RIEN N'EST SIMULE
 *
 * Vrais comptes, vrai catalogue importe par le vrai service d'import, vrais
 * repas confirmes par les routes de l'etape 7, vraies seances par celles de
 * l'etape 9, vraies prises d'eau et vrais releves par celles de cette etape.
 * Les resumes sont calcules par la vraie requete SQL.
 *
 * ## LES VALEURS ATTENDUES SONT CALCULEES A LA MAIN
 *
 * L'aliment d'essai vaut 100 kcal pour 100 g : un gramme vaut une kilocalorie,
 * donc 1 400 g donnent 1 400 kcal et l'attendu se lit sans calcul. Pour les
 * seances, le seul chiffre importe du code est le MET de la bande d'intensite ;
 * la formule - MET x poids x heures - est reecrite dans le test. Reutiliser le
 * calcul du code ne prouverait que sa coherence avec lui-meme.
 *
 * ## LE DECOUPAGE JOURNALIER SUIT LE FUSEAU DU COMPTE
 *
 * Par defaut `UTC`, donc les instants sont construits en UTC et plusieurs tests
 * portent precisement sur les bornes : 00 h 00, 23 h 59, et la meme seconde
 * ecrite avec un decalage plutot qu'en `Z`.
 *
 * Une section entiere verifie ce que change un fuseau non UTC. Elle utilise
 * `Pacific/Kiritimati` (UTC+14) et `Pacific/Niue` (UTC-11) et non
 * `Europe/Paris` : ces deux fuseaux n'ont PAS d'heure d'ete, donc l'attendu du
 * test ne depend pas de la date a laquelle il est execute. Avec Paris, le meme
 * test aurait change de resultat entre mars et octobre.
 */
describe('Suivi (bout en bout) — etape 11', () => {
  let app: INestApplication;
  let moduleRef: TestingModule;
  let dataSource: DataSource;

  const MARQUE = randomUUID().slice(0, 8);
  const SOURCE = `essai-e2e-etape11-${MARQUE}`;
  const CATEGORIE = `Categorie etape 11 ${MARQUE}`;
  const ALIMENT = `Zorglubine ${MARQUE}`;
  const ACTIVITE = `Zorglubage ${MARQUE}`;

  /** 100 kcal pour 100 g : un gramme vaut une kilocalorie. Les autres valeurs
   *  sont differentes entre elles, pour qu'une formule visant la mauvaise
   *  colonne ne passe pas inapercue. */
  const CATALOGUE: CatalogueAImporter = {
    categories: [{ name: CATEGORIE, description: 'Jeu d’essai de l’etape 11.' }],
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

  const CATALOGUE_ACTIVITES: CatalogueActivitesAImporter = {
    activities: [
      {
        name: ACTIVITE,
        category: CATEGORIE,
        intensity: Intensity.Moderate,
        description: 'Jeu d’essai de l’etape 11.',
      },
    ],
  };

  let alimentId: string;
  let activiteId: string;

  interface Compte {
    readonly id: string;
    readonly entetes: { Authorization: string };
  }

  interface ReponseResume {
    readonly id: string;
    readonly summaryDate: string;
    readonly mealsCount: number;
    readonly caloriesConsumed: string;
    readonly caloriesBurnedEstimated: string;
    readonly proteins: string;
    readonly carbohydrates: string;
    readonly fats: string;
    readonly waterMl: number;
    readonly activityMinutes: number;
    readonly updatedAt: string;
  }

  interface ReponseRecalcul {
    readonly from: string;
    readonly to: string;
    readonly daysProcessed: number;
    readonly daysWithData: number;
    readonly daysCleared: number;
    readonly summaries: readonly ReponseResume[];
  }

  interface ReponseStatistiques {
    readonly from: string;
    readonly to: string;
    readonly daysInPeriod: number;
    readonly daysTracked: number;
    readonly mealsTotal: number;
    readonly caloriesConsumedTotal: string;
    readonly caloriesBurnedEstimatedTotal: string;
    readonly proteinsTotal: string;
    readonly waterMlTotal: number;
    readonly activityMinutesTotal: number;
    readonly caloriesConsumedPerTrackedDay: string | null;
    readonly waterMlPerTrackedDay: string | null;
    readonly activityMinutesPerTrackedDay: string | null;
    readonly weightRecordsCount: number;
    readonly weightFirst: string | null;
    readonly weightLast: string | null;
    readonly weightDifference: string | null;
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

  /** Jour UTC decale de `jours` par rapport a aujourd'hui, en AAAA-MM-JJ. */
  const jour = (jours: number): string =>
    new Date(Date.now() + jours * 86_400_000).toISOString().slice(0, 10);

  /**
   * Un instant d'un jour passe, a une heure choisie.
   *
   * Les instants doivent etre dans le passe : le serveur refuse le futur, et il
   * a raison. Coder une heure en dur sur AUJOURD'HUI echouerait selon l'heure
   * d'execution des tests - piege rencontre pendant les essais manuels.
   */
  const instant = (joursPasses: number, heure = '12:00:00'): string =>
    `${jour(-Math.abs(joursPasses))}T${heure}Z`;

  /** Regle le fuseau du compte, comme le ferait l'application. */
  async function reglerFuseau(compte: Compte, timezone: string): Promise<void> {
    await request(serveur())
      .patch(`${API_ROOT}/users/me/settings`)
      .set(compte.entetes)
      .send({ timezone })
      .expect(200);
  }

  /** Le jour courant TEL QUE LE VOIT un fuseau donne, en AAAA-MM-JJ. */
  const jourLocal = (timezone: string, decalageJours = 0): string =>
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone, dateStyle: 'short' }).format(
      new Date(Date.now() + decalageJours * 86_400_000),
    );

  async function boire(compte: Compte, quandIso: string, ml: number): Promise<string> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/water-intake`)
      .set(compte.entetes)
      .send({ quantityMl: ml, consumedAt: quandIso })
      .expect(201);

    return (reponse.body as { id: string }).id;
  }

  async function sePeser(compte: Compte, quandIso: string, kg: number): Promise<string> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/weight-records`)
      .set(compte.entetes)
      .send({ weightKg: kg, recordedAt: quandIso })
      .expect(201);

    return (reponse.body as { id: string }).id;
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

  async function seance(compte: Compte, quandIso: string, minutes: number): Promise<string> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/activity-sessions`)
      .set(compte.entetes)
      .send({ activityId: activiteId, durationMinutes: minutes, performedAt: quandIso })
      .expect(201);

    return (reponse.body as { id: string }).id;
  }

  async function lireResume(compte: Compte, date: string): Promise<ReponseResume> {
    const reponse = await request(serveur())
      .get(`${API_ROOT}/daily-summaries/${date}`)
      .set(compte.entetes)
      .expect(200);

    return reponse.body as ReponseResume;
  }

  async function recalculer(
    compte: Compte,
    corps: Record<string, unknown> = {},
  ): Promise<ReponseRecalcul> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/daily-summaries/recalculate`)
      .set(compte.entetes)
      .send(corps)
      .expect(201);

    return reponse.body as ReponseRecalcul;
  }

  async function statistiques(
    compte: Compte,
    requete: Record<string, string> = {},
  ): Promise<ReponseStatistiques> {
    const reponse = await request(serveur())
      .get(`${API_ROOT}/statistics`)
      .query(requete)
      .set(compte.entetes)
      .expect(200);

    return reponse.body as ReponseStatistiques;
  }

  beforeAll(async () => {
    const demarree = await createTestApp();
    app = demarree.app;
    moduleRef = demarree.moduleRef;
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());

    await moduleRef.get(CatalogueImportService).importer(CATALOGUE);
    await moduleRef.get(ActivitiesImportService).importer(CATALOGUE_ACTIVITES);

    const aliments = await dataSource.query<{ id: string }[]>(
      `SELECT id FROM food_items WHERE lower(name) = lower($1) AND lower(source) = lower($2)`,
      [ALIMENT, SOURCE],
    );
    const aliment = aliments[0]?.id;
    if (aliment === undefined) {
      throw new Error("L'aliment d'essai n'a pas ete importe.");
    }
    alimentId = aliment;

    const activites = await dataSource.query<{ id: string }[]>(
      `SELECT id FROM activities WHERE name = $1`,
      [ACTIVITE],
    );
    const activite = activites[0]?.id;
    if (activite === undefined) {
      throw new Error("L'activite d'essai n'a pas ete importee.");
    }
    activiteId = activite;
  });

  afterAll(async () => {
    // Dans cet ordre : `fk_meal_items_food_item` est en RESTRICT, donc un
    // aliment encore reference par une ligne de repas ne peut pas partir.
    await dataSource.query(
      `DELETE FROM meal_items WHERE food_item_id IN
         (SELECT id FROM food_items WHERE lower(source) = lower($1))`,
      [SOURCE],
    );
    await dataSource.query(`DELETE FROM food_items WHERE lower(source) = lower($1)`, [SOURCE]);
    await dataSource.query(
      `DELETE FROM activity_sessions WHERE activity_id IN
         (SELECT id FROM activities WHERE name = $1)`,
      [ACTIVITE],
    );
    await dataSource.query(`DELETE FROM activities WHERE name = $1`, [ACTIVITE]);
    await dataSource.query(`DELETE FROM food_categories WHERE name = $1`, [CATEGORIE]);
    await app.close();
  });

  // ==========================================================================
  describe("CONTROLE D'ACCES — aucune route n'est accessible sans jeton", () => {
    const ID = randomUUID();
    const ROUTES: readonly (readonly [string, string])[] = [
      ['post', 'weight-records'],
      ['get', 'weight-records'],
      ['get', `weight-records/${ID}`],
      ['patch', `weight-records/${ID}`],
      ['delete', `weight-records/${ID}`],
      ['post', 'water-intake'],
      ['get', 'water-intake'],
      ['get', `water-intake/${ID}`],
      ['patch', `water-intake/${ID}`],
      ['delete', `water-intake/${ID}`],
      ['post', 'daily-summaries/recalculate'],
      ['get', 'daily-summaries'],
      ['get', 'daily-summaries/2026-12-10'],
      ['get', 'statistics'],
    ];

    it.each(ROUTES)('%s /%s repond 401', async (methode, chemin) => {
      // Le garde global de l'etape 4 protege tout ce qui n'est pas marque
      // `@Public()`. Ce test verifie qu'aucune route du suivi ne l'est : le
      // poids et l'hydratation sont des donnees de sante.
      const agent = request(serveur()) as unknown as Record<string, (url: string) => request.Test>;
      const envoyer = agent[methode];
      if (envoyer === undefined) {
        throw new Error(`Methode ${methode} inconnue de supertest.`);
      }
      await envoyer.call(request(serveur()), `${API_ROOT}/${chemin}`).expect(401);
    });

    it('les 14 routes du suivi sont couvertes par ce test', () => {
      // Garde-fou contre l'oubli : une route ajoutee sans ligne ici passerait
      // inapercue.
      expect(ROUTES).toHaveLength(14);
    });
  });

  // ==========================================================================
  describe('Releves de poids', () => {
    let compte: Compte;

    beforeEach(async () => {
      compte = await creerCompte('poids');
    });

    it('enregistre un releve et rend le poids en CHAINE', async () => {
      const reponse = await request(serveur())
        .post(`${API_ROOT}/weight-records`)
        .set(compte.entetes)
        .send({ weightKg: 72.4, recordedAt: instant(1, '07:15:00') })
        .expect(201);

      const corps = reponse.body as { weightKg: unknown; recordedAt: string };
      // D-012 : toutes les valeurs `numeric` traversent en chaine. Un flottant
      // JavaScript ne represente pas exactement 72,40.
      expect(corps.weightKg).toBe('72.40');
      expect(typeof corps.weightKg).toBe('string');
    });

    it('distingue l’instant du RELEVE de celui de la SAISIE', async () => {
      // On peut noter le soir un poids mesure le matin.
      const quand = instant(1, '07:15:00');
      const reponse = await request(serveur())
        .post(`${API_ROOT}/weight-records`)
        .set(compte.entetes)
        .send({ weightKg: 70, recordedAt: quand })
        .expect(201);

      const corps = reponse.body as { recordedAt: string; createdAt: string };
      expect(corps.recordedAt).toBe(new Date(quand).toISOString());
      expect(new Date(corps.createdAt).getTime()).toBeGreaterThan(new Date(quand).getTime());
    });

    it('ACCEPTE plusieurs releves le meme jour', async () => {
      // §5.17 : aucune frequence n'est attendue, et aucune unicite sur la date
      // ne l'empeche. Se peser matin et soir est un usage normal.
      await sePeser(compte, instant(1, '07:00:00'), 70.5);
      await sePeser(compte, instant(1, '20:00:00'), 71.2);

      const page = await request(serveur())
        .get(`${API_ROOT}/weight-records`)
        .set(compte.entetes)
        .expect(200);

      expect((page.body as { total: number }).total).toBe(2);
    });

    it('ACCEPTE deux releves identiques — un doublon est une donnee', async () => {
      // Le serveur ne peut pas distinguer un double envoi d'une seconde pesee
      // au meme instant, et se tromper signifierait PERDRE une saisie.
      const quand = instant(1, '07:00:00');
      const premier = await sePeser(compte, quand, 70);
      const second = await sePeser(compte, quand, 70);

      expect(premier).not.toBe(second);

      const page = await request(serveur())
        .get(`${API_ROOT}/weight-records`)
        .set(compte.entetes)
        .expect(200);
      expect((page.body as { total: number }).total).toBe(2);
    });

    it('trie du plus recent au plus ancien, par instant de RELEVE', async () => {
      await sePeser(compte, instant(5, '08:00:00'), 73);
      await sePeser(compte, instant(1, '08:00:00'), 71);
      await sePeser(compte, instant(3, '08:00:00'), 72);

      const page = await request(serveur())
        .get(`${API_ROOT}/weight-records`)
        .set(compte.entetes)
        .expect(200);

      expect((page.body as { items: { weightKg: string }[] }).items.map((r) => r.weightKg)).toEqual(
        ['71.00', '72.00', '73.00'],
      );
    });

    it('filtre par fenetre de jours UTC', async () => {
      await sePeser(compte, instant(10, '08:00:00'), 75);
      await sePeser(compte, instant(2, '08:00:00'), 72);

      const fenetre = await request(serveur())
        .get(`${API_ROOT}/weight-records`)
        .query({ from: jour(-3), to: jour(0) })
        .set(compte.entetes)
        .expect(200);

      expect((fenetre.body as { total: number }).total).toBe(1);
    });

    it('corrige un releve, et conserve le champ absent du PATCH', async () => {
      const id = await sePeser(compte, instant(1, '08:00:00'), 70);

      const modifie = await request(serveur())
        .patch(`${API_ROOT}/weight-records/${id}`)
        .set(compte.entetes)
        .send({ weightKg: 69.5 })
        .expect(200);

      const corps = modifie.body as { weightKg: string; recordedAt: string };
      expect(corps.weightKg).toBe('69.50');
      expect(corps.recordedAt).toBe(new Date(instant(1, '08:00:00')).toISOString());
    });

    it('refuse un PATCH vide', async () => {
      const id = await sePeser(compte, instant(1, '08:00:00'), 70);

      await request(serveur())
        .patch(`${API_ROOT}/weight-records/${id}`)
        .set(compte.entetes)
        .send({})
        .expect(400);
    });

    it.each(['weightKg', 'recordedAt'])(
      'refuse « %s » fourni a null, par un 400',
      async (champ) => {
        // Mesure avant la correction : 500. `@IsOptional()` sautait la
        // validation pour `null` autant que pour `undefined`, et le service
        // donnait `null` a `verifierInstant`, qui attend une chaine. Un champ
        // absent reste accepte - c'est l'objet du test precedent.
        const id = await sePeser(compte, instant(1, '08:00:00'), 70);

        await request(serveur())
          .patch(`${API_ROOT}/weight-records/${id}`)
          .set(compte.entetes)
          .send({ [champ]: null })
          .expect(400);
      },
    );

    it.each([
      ['bornes inversees', { from: '2026-12-10', to: '2026-12-01' }],
      ['jour inexistant dans from', { from: '2026-02-30' }],
      ['jour inexistant dans to', { to: '2026-04-31' }],
    ])('refuse %s dans l’historique', async (_cas, requete) => {
      await request(serveur())
        .get(`${API_ROOT}/weight-records`)
        .query(requete)
        .set(compte.entetes)
        .expect(400);
    });

    it('corrige l’INSTANT d’un releve, et garde le poids', async () => {
      const id = await sePeser(compte, instant(2, '08:00:00'), 70);

      const modifie = await request(serveur())
        .patch(`${API_ROOT}/weight-records/${id}`)
        .set(compte.entetes)
        .send({ recordedAt: instant(1, '08:00:00') })
        .expect(200);

      const corps = modifie.body as { weightKg: string; recordedAt: string };
      expect(corps.weightKg).toBe('70.00');
      expect(corps.recordedAt).toBe(new Date(instant(1, '08:00:00')).toISOString());
    });

    it('refuse un instant futur dans un PATCH', async () => {
      const id = await sePeser(compte, instant(1, '08:00:00'), 70);
      const futur = new Date(Date.now() + 86_400_000).toISOString();

      await request(serveur())
        .patch(`${API_ROOT}/weight-records/${id}`)
        .set(compte.entetes)
        .send({ recordedAt: futur })
        .expect(400);
    });

    it('pagine l’historique', async () => {
      for (let n = 1; n <= 3; n += 1) {
        await sePeser(compte, instant(n, '08:00:00'), 70 + n);
      }

      const page = await request(serveur())
        .get(`${API_ROOT}/weight-records`)
        .query({ limit: 2, offset: 1 })
        .set(compte.entetes)
        .expect(200);

      const corps = page.body as { items: { weightKg: string }[]; total: number };
      expect(corps.total).toBe(3);
      expect(corps.items.map((r) => r.weightKg)).toEqual(['72.00', '73.00']);
    });

    it('renvoie 404 sur un releve inexistant, 400 sur un identifiant mal forme', async () => {
      await request(serveur())
        .get(`${API_ROOT}/weight-records/${randomUUID()}`)
        .set(compte.entetes)
        .expect(404);
      await request(serveur())
        .get(`${API_ROOT}/weight-records/pas-un-uuid`)
        .set(compte.entetes)
        .expect(400);
    });

    it('supprime REELLEMENT un releve', async () => {
      const id = await sePeser(compte, instant(1, '08:00:00'), 70);

      await request(serveur())
        .delete(`${API_ROOT}/weight-records/${id}`)
        .set(compte.entetes)
        .expect(204);

      const restants = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM weight_records WHERE id = $1`,
        [id],
      );
      expect(restants).toHaveLength(0);
    });

    it('refuse un instant dans le futur, en disant pourquoi', async () => {
      const futur = new Date(Date.now() + 86_400_000).toISOString();

      const refus = await request(serveur())
        .post(`${API_ROOT}/weight-records`)
        .set(compte.entetes)
        .send({ weightKg: 70, recordedAt: futur })
        .expect(400);

      expect(JSON.stringify(refus.body)).toContain('ne le planifie pas');
    });

    it.each(['2026-02-30T07:00:00Z', '2026-02-29T07:00:00Z'])(
      'refuse le jour inexistant %s, que new Date REPORTE en silence',
      async (recordedAt) => {
        const refus = await request(serveur())
          .post(`${API_ROOT}/weight-records`)
          .set(compte.entetes)
          .send({ weightKg: 70, recordedAt })
          .expect(400);

        expect(JSON.stringify(refus.body)).toContain("n'existe pas");
      },
    );

    it('la base refuse un poids hors bornes, meme en contournant l’API', async () => {
      for (const poids of [19, 501] as const) {
        await expect(
          dataSource.query(
            `INSERT INTO weight_records (user_id, weight_kg, recorded_at)
                  VALUES ($1, $2, now())`,
            [compte.id, poids],
          ),
        ).rejects.toThrow(/ck_weight_records_weight_kg/);
      }
    });

    it('N’ALIMENTE AUCUN resume : le §5.19 ne met pas le poids dans les totaux', async () => {
      // Un releve seul ne cree pas de journee suivie. C'est voulu : les
      // resumes portent les trois sources enumerees par le cahier des
      // charges, et le poids n'en fait pas partie.
      await sePeser(compte, instant(1, '08:00:00'), 70);

      await request(serveur())
        .get(`${API_ROOT}/daily-summaries/${jour(-1)}`)
        .set(compte.entetes)
        .expect(404);
    });

    it('NE TOUCHE AUCUN objectif, meme en atteignant exactement la cible', async () => {
      // §5.17 : « Ne pas generer [...] d'objectifs de variation automatique. »
      // Le serveur ne sait pas si un objectif est atteint ; le deviner
      // inscrirait une conclusion sur la sante de quelqu'un.
      const objectif = await request(serveur())
        .post(`${API_ROOT}/users/me/goals`)
        .set(compte.entetes)
        .send({ goalType: 'weight_loss', targetWeightKg: 68, startDate: jour(-10) })
        .expect(201);
      const objectifId = (objectif.body as { id: string }).id;

      await sePeser(compte, instant(1, '08:00:00'), 68);

      const relu = await request(serveur())
        .get(`${API_ROOT}/users/me/goals/${objectifId}`)
        .set(compte.entetes)
        .expect(200);
      expect((relu.body as { status: string }).status).toBe('active');
    });

    it('ne rend AUCUNE phrase : que des nombres et des dates', async () => {
      // §5.17 interdit les messages culpabilisants. La facon la plus simple de
      // le tenir est de n'ecrire aucun texte du tout.
      const reponse = await request(serveur())
        .post(`${API_ROOT}/weight-records`)
        .set(compte.entetes)
        .send({ weightKg: 70, recordedAt: instant(1, '08:00:00') })
        .expect(201);

      const corps = reponse.body as Record<string, unknown>;
      expect(Object.keys(corps).sort()).toEqual(['createdAt', 'id', 'recordedAt', 'weightKg']);
    });
  });

  // ==========================================================================
  describe('Hydratation', () => {
    let compte: Compte;

    beforeEach(async () => {
      compte = await creerCompte('eau');
    });

    it('enregistre une prise et recalcule la journee AUTOMATIQUEMENT', async () => {
      await boire(compte, instant(1, '10:00:00'), 500);

      // Aucun appel au recalcul : le resume doit deja exister.
      expect((await lireResume(compte, jour(-1))).waterMl).toBe(500);
    });

    it('CUMULE plusieurs prises de la journee', async () => {
      await boire(compte, instant(1, '08:00:00'), 500);
      await boire(compte, instant(1, '12:00:00'), 500);
      await boire(compte, instant(1, '18:00:00'), 250);

      expect((await lireResume(compte, jour(-1))).waterMl).toBe(1250);
    });

    it('CONSERVE deux prises identiques a la MEME seconde, et compte les deux', async () => {
      // §5.18 : « Un utilisateur peut avoir plusieurs enregistrements par
      // jour. » Deux verres bus coup sur coup sont un usage normal. Un futur
      // « garde-fou anti-doublon » serait une REGRESSION : ce test est la pour
      // qu'il ne passe pas.
      const quand = instant(1, '10:00:00');
      const premier = await boire(compte, quand, 300);
      const second = await boire(compte, quand, 300);

      expect(premier).not.toBe(second);
      expect((await lireResume(compte, jour(-1))).waterMl).toBe(600);

      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM water_intake WHERE user_id = $1`,
        [compte.id],
      );
      expect(Number(lignes[0]?.n)).toBe(2);
    });

    it('la correction d’une quantite recalcule la journee', async () => {
      const id = await boire(compte, instant(1, '10:00:00'), 500);

      await request(serveur())
        .patch(`${API_ROOT}/water-intake/${id}`)
        .set(compte.entetes)
        .send({ quantityMl: 750 })
        .expect(200);

      expect((await lireResume(compte, jour(-1))).waterMl).toBe(750);
    });

    it('un deplacement d’instant recalcule LES DEUX journees', async () => {
      // Ne recalculer que la nouvelle laisserait un cumul perime derriere soi,
      // et c'est le genre d'erreur qu'aucune lecture ne signale.
      await boire(compte, instant(2, '10:00:00'), 300);
      const id = await boire(compte, instant(2, '14:00:00'), 300);

      await request(serveur())
        .patch(`${API_ROOT}/water-intake/${id}`)
        .set(compte.entetes)
        .send({ consumedAt: instant(1, '10:00:00') })
        .expect(200);

      expect((await lireResume(compte, jour(-2))).waterMl).toBe(300);
      expect((await lireResume(compte, jour(-1))).waterMl).toBe(300);
    });

    it('la suppression recalcule la journee', async () => {
      const id = await boire(compte, instant(1, '10:00:00'), 500);
      await boire(compte, instant(1, '12:00:00'), 250);

      await request(serveur())
        .delete(`${API_ROOT}/water-intake/${id}`)
        .set(compte.entetes)
        .expect(204);

      expect((await lireResume(compte, jour(-1))).waterMl).toBe(250);
    });

    it('la suppression de la DERNIERE prise fait disparaitre la ligne de resume', async () => {
      const id = await boire(compte, instant(1, '10:00:00'), 500);
      expect((await lireResume(compte, jour(-1))).waterMl).toBe(500);

      await request(serveur())
        .delete(`${API_ROOT}/water-intake/${id}`)
        .set(compte.entetes)
        .expect(204);

      // Une ligne a zero affirmerait « 0 ml bu », ce qui est faux :
      // l'utilisateur a bu, il n'a rien enregistre.
      await request(serveur())
        .get(`${API_ROOT}/daily-summaries/${jour(-1)}`)
        .set(compte.entetes)
        .expect(404);
    });

    it('refuse un PATCH vide', async () => {
      const id = await boire(compte, instant(1, '10:00:00'), 500);

      await request(serveur())
        .patch(`${API_ROOT}/water-intake/${id}`)
        .set(compte.entetes)
        .send({})
        .expect(400);
    });

    it.each(['quantityMl', 'consumedAt'])(
      'refuse « %s » fourni a null, par un 400',
      async (champ) => {
        const id = await boire(compte, instant(1, '10:00:00'), 500);

        await request(serveur())
          .patch(`${API_ROOT}/water-intake/${id}`)
          .set(compte.entetes)
          .send({ [champ]: null })
          .expect(400);
      },
    );

    it('filtre l’historique par fenetre de jours UTC', async () => {
      await boire(compte, instant(10, '10:00:00'), 100);
      await boire(compte, instant(2, '10:00:00'), 200);
      await boire(compte, instant(1, '10:00:00'), 300);

      const depuis = await request(serveur())
        .get(`${API_ROOT}/water-intake`)
        .query({ from: jour(-2) })
        .set(compte.entetes)
        .expect(200);
      expect((depuis.body as { total: number }).total).toBe(2);

      const jusqua = await request(serveur())
        .get(`${API_ROOT}/water-intake`)
        .query({ to: jour(-2) })
        .set(compte.entetes)
        .expect(200);
      expect((jusqua.body as { total: number }).total).toBe(2);

      const entre = await request(serveur())
        .get(`${API_ROOT}/water-intake`)
        .query({ from: jour(-2), to: jour(-1) })
        .set(compte.entetes)
        .expect(200);
      expect((entre.body as { total: number }).total).toBe(2);
    });

    it('la fenetre INCLUT ses deux bornes', async () => {
      // Une fenetre qui exclurait sa borne haute ferait disparaitre la journee
      // du jour des lectures du jour.
      await boire(compte, instant(1, '23:59:59'), 10);

      const page = await request(serveur())
        .get(`${API_ROOT}/water-intake`)
        .query({ from: jour(-1), to: jour(-1) })
        .set(compte.entetes)
        .expect(200);

      expect((page.body as { total: number }).total).toBe(1);
    });

    it('pagine l’historique', async () => {
      for (let n = 1; n <= 3; n += 1) {
        await boire(compte, instant(n, '10:00:00'), n * 100);
      }

      const page = await request(serveur())
        .get(`${API_ROOT}/water-intake`)
        .query({ limit: 2, offset: 1 })
        .set(compte.entetes)
        .expect(200);

      const corps = page.body as { items: { quantityMl: number }[]; total: number };
      expect(corps.total).toBe(3);
      expect(corps.items.map((i) => i.quantityMl)).toEqual([200, 300]);
    });

    it.each([
      ['bornes inversees', { from: '2026-12-10', to: '2026-12-01' }],
      ['jour inexistant dans from', { from: '2026-02-30' }],
      ['jour inexistant dans to', { to: '2026-04-31' }],
      ['format non ISO', { from: '10/12/2026' }],
    ])('refuse %s dans l’historique', async (_cas, requete) => {
      // Chaque borne est verifiee SEPAREMENT, et pas seulement quand les deux
      // sont fournies.
      await request(serveur())
        .get(`${API_ROOT}/water-intake`)
        .query(requete)
        .set(compte.entetes)
        .expect(400);
    });

    it('la base refuse une quantite hors bornes, meme en contournant l’API', async () => {
      for (const ml of [0, 5001] as const) {
        await expect(
          dataSource.query(
            `INSERT INTO water_intake (user_id, quantity_ml, consumed_at)
                  VALUES ($1, $2, now())`,
            [compte.id, ml],
          ),
        ).rejects.toThrow(/ck_water_intake_quantity_ml/);
      }
    });
  });

  // ==========================================================================
  describe('Le decoupage journalier, fuseau par defaut (UTC)', () => {
    let compte: Compte;

    beforeEach(async () => {
      compte = await creerCompte('fuseau');
    });

    it('23 h 30 UTC appartient a ce jour, 00 h 30 UTC au suivant', async () => {
      await boire(compte, instant(2, '23:30:00'), 111);
      await boire(compte, instant(1, '00:30:00'), 222);

      expect((await lireResume(compte, jour(-2))).waterMl).toBe(111);
      expect((await lireResume(compte, jour(-1))).waterMl).toBe(222);
    });

    it('00 h 00 et 23 h 59 59 s tombent dans la MEME journee', async () => {
      // L'intervalle est ferme a gauche et ouvert a droite. Avec deux bornes
      // fermees, minuit pile compterait DEUX fois.
      await boire(compte, instant(1, '00:00:00'), 1);
      await boire(compte, instant(1, '23:59:59'), 2);

      expect((await lireResume(compte, jour(-1))).waterMl).toBe(3);
    });

    it('un instant ecrit avec un DECALAGE est ramene au bon jour UTC', async () => {
      // `01:30:00+01:00` est le meme instant que `00:30:00Z` : meme journee.
      // Mais `00:30:00+01:00` est `23:30:00Z` la VEILLE : journee precedente.
      // C'est la consequence assumee du decoupage en UTC, et elle doit etre
      // visible dans un test plutot que decouverte en production.
      await request(serveur())
        .post(`${API_ROOT}/water-intake`)
        .set(compte.entetes)
        .send({ quantityMl: 10, consumedAt: `${jour(-1)}T01:30:00+01:00` })
        .expect(201);

      await request(serveur())
        .post(`${API_ROOT}/water-intake`)
        .set(compte.entetes)
        .send({ quantityMl: 20, consumedAt: `${jour(-1)}T00:30:00+01:00` })
        .expect(201);

      expect((await lireResume(compte, jour(-1))).waterMl).toBe(10);
      expect((await lireResume(compte, jour(-2))).waterMl).toBe(20);
    });

    it('le resultat ne depend pas du fuseau de la SESSION PostgreSQL', async () => {
      // Mesure a l'origine de `borneDuJourSql` : `$2::date::timestamptz`
      // utilise le fuseau de la session, et le 9 decembre vaut 00:00+14 sous
      // Kiritimati contre 00:00-11 sous Niue - deux instants distants de 25
      // heures. La forme retenue donne le meme instant sous les deux.
      const lignes = await dataSource.query<{ egaux: boolean }[]>(
        `SELECT (
           (SELECT ('2026-12-09'::date)::timestamp AT TIME ZONE 'UTC')
           = '2026-12-09T00:00:00Z'::timestamptz
         ) AS egaux`,
      );
      expect(lignes[0]?.egaux).toBe(true);
    });
  });

  // ==========================================================================
  describe('Le decoupage journalier suit le fuseau du compte', () => {
    /** UTC+14, sans heure d'ete : l'attendu ne depend pas de la saison. */
    const KIRITIMATI = 'Pacific/Kiritimati';
    /** UTC-11, sans heure d'ete non plus. 25 heures separent les deux. */
    const NIUE = 'Pacific/Niue';

    it('23 h 30 UTC appartient au LENDEMAIN pour un compte en UTC+14', async () => {
      const compte = await creerCompte('fuseau.kiritimati');
      await reglerFuseau(compte, KIRITIMATI);

      // 23 h 30 UTC le jour J, c'est 13 h 30 le jour J+1 a Kiritimati.
      await boire(compte, instant(2, '23:30:00'), 111);

      expect((await lireResume(compte, jour(-1))).waterMl).toBe(111);

      // Et la journee UTC de la saisie n'a RIEN : c'est la preuve que le
      // decoupage a change, et pas seulement qu'une ligne existe quelque part.
      await request(serveur())
        .get(`${API_ROOT}/daily-summaries/${jour(-2)}`)
        .set(compte.entetes)
        .expect(404);
    });

    it('01 h 00 UTC appartient a la VEILLE pour un compte en UTC-11', async () => {
      const compte = await creerCompte('fuseau.niue');
      await reglerFuseau(compte, NIUE);

      // 01 h 00 UTC le jour J, c'est 14 h 00 le jour J-1 a Niue.
      await boire(compte, instant(1, '01:00:00'), 222);

      expect((await lireResume(compte, jour(-2))).waterMl).toBe(222);
      await request(serveur())
        .get(`${API_ROOT}/daily-summaries/${jour(-1)}`)
        .set(compte.entetes)
        .expect(404);
    });

    it('le MEME instant tombe dans DEUX journees differentes selon le compte', async () => {
      // Le test le plus direct du mecanisme : une seule et meme seconde, deux
      // comptes, deux journees. Aucune donnee ne bouge - c'est le reglage qui
      // decide.
      const est = await creerCompte('fuseau.est');
      const ouest = await creerCompte('fuseau.ouest');
      await reglerFuseau(est, KIRITIMATI);
      await reglerFuseau(ouest, NIUE);

      const quand = instant(2, '12:00:00');
      await boire(est, quand, 50);
      await boire(ouest, quand, 50);

      // 12 h 00 UTC : jour J+1 a Kiritimati (02 h 00), jour J a Niue (01 h 00).
      expect((await lireResume(est, jour(-1))).waterMl).toBe(50);
      expect((await lireResume(ouest, jour(-2))).waterMl).toBe(50);
    });

    it('changer de fuseau ne reecrit pas les resumes deja calcules, le recalcul le fait', async () => {
      // Comportement assume, et il faut le savoir : un resume est une ligne
      // stockee. Changer de fuseau ne declenche aucun recalcul de l'historique
      // - ce serait reecrire des mois de donnees dans une requete de reglages.
      const compte = await creerCompte('fuseau.migration');
      await boire(compte, instant(2, '23:30:00'), 333);

      // Compte en UTC : la saisie est rangee dans la journee UTC.
      expect((await lireResume(compte, jour(-2))).waterMl).toBe(333);

      await reglerFuseau(compte, KIRITIMATI);

      // Le resume n'a pas bouge, et c'est maintenant une incoherence visible.
      expect((await lireResume(compte, jour(-2))).waterMl).toBe(333);

      // Le recalcul, lui, applique le nouveau fuseau : la journee UTC se vide
      // et la journee locale se remplit.
      await recalculer(compte, { from: jour(-3), to: jour(0) });

      await request(serveur())
        .get(`${API_ROOT}/daily-summaries/${jour(-2)}`)
        .set(compte.entetes)
        .expect(404);
      expect((await lireResume(compte, jour(-1))).waterMl).toBe(333);
    });

    it('« aujourd hui » par defaut est la journee du COMPTE, pas la journee UTC', async () => {
      // `POST /daily-summaries/recalculate` sans corps recalcule « aujourd'hui ».
      // Avec UTC+14, la date locale est en avance sur la date UTC pendant une
      // bonne partie de la journee : repondre la date UTC donnerait a
      // l'utilisateur le resume d'une journee qui n'est pas la sienne.
      const compte = await creerCompte('fuseau.aujourdhui');
      await reglerFuseau(compte, KIRITIMATI);

      const resultat = await recalculer(compte);

      expect(resultat.from).toBe(jourLocal(KIRITIMATI));
      expect(resultat.to).toBe(jourLocal(KIRITIMATI));
    });

    it('les statistiques par defaut se terminent a la journee du COMPTE', async () => {
      const compte = await creerCompte('fuseau.stats');
      await reglerFuseau(compte, NIUE);

      const stats = await statistiques(compte);

      expect(stats.to).toBe(jourLocal(NIUE));
    });

    it('un fuseau inconnu est refuse, donc le decoupage ne peut pas devenir NULL', async () => {
      // Le garde-fou qui compte : `AT TIME ZONE NULL` rendrait NULL, tous les
      // predicats seraient faux, et l'utilisateur ne verrait plus AUCUNE
      // donnee - en silence. La colonne est NOT NULL et le DTO refuse ce qui
      // n'existe pas ; les deux ferment la porte.
      const compte = await creerCompte('fuseau.refus');

      await request(serveur())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(compte.entetes)
        .send({ timezone: 'Mars/Olympus' })
        .expect(400);

      await request(serveur())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(compte.entetes)
        .send({ timezone: null })
        .expect(400);
    });
  });

  // ==========================================================================
  describe('Rattrapage des estimations de calories', () => {
    /** Lit une seance par l'API. */
    async function lireSeance(
      compte: Compte,
      id: string,
    ): Promise<{ caloriesBurnedEstimated: string | null; weightKgUsed: string | null }> {
      const reponse = await request(serveur())
        .get(`${API_ROOT}/activity-sessions/${id}`)
        .set(compte.entetes)
        .expect(200);

      return reponse.body as {
        caloriesBurnedEstimated: string | null;
        weightKgUsed: string | null;
      };
    }

    it('le PREMIER releve comble les seances restees sans estimation', async () => {
      // Le cas le plus courant de tous : on cree son compte, on saisit ses
      // seances, on se pese ensuite. L'etape 9 laissait ces seances sans
      // estimation POUR TOUJOURS.
      const compte = await creerCompte('rattrapage.premier');
      const id = await seance(compte, instant(2, '10:00:00'), 60);

      const avant = await lireSeance(compte, id);
      expect(avant.caloriesBurnedEstimated).toBeNull();
      expect(avant.weightKgUsed).toBeNull();

      await sePeser(compte, instant(1, '08:00:00'), 70);

      const apres = await lireSeance(compte, id);
      expect(apres.weightKgUsed).toBe('70.00');
      expect(apres.caloriesBurnedEstimated).toBe(
        (MET_PAR_INTENSITE[Intensity.Moderate] * 70).toFixed(2),
      );
    });

    it('le resume de la journee est recalcule, pas seulement la seance', async () => {
      // Sans ce recalcul, la seance porterait un chiffre que le resume de sa
      // journee ignorerait - et c'est le resume que l'utilisateur regarde.
      const compte = await creerCompte('rattrapage.resume');
      await seance(compte, instant(2, '10:00:00'), 60);

      expect((await lireResume(compte, jour(-2))).caloriesBurnedEstimated).toBe('0.00');

      await sePeser(compte, instant(1, '08:00:00'), 70);

      expect((await lireResume(compte, jour(-2))).caloriesBurnedEstimated).toBe(
        (MET_PAR_INTENSITE[Intensity.Moderate] * 70).toFixed(2),
      );
    });

    it('comble PLUSIEURS journees en un seul releve', async () => {
      const compte = await creerCompte('rattrapage.plusieurs');
      await seance(compte, instant(3, '10:00:00'), 60);
      await seance(compte, instant(2, '10:00:00'), 30);

      await sePeser(compte, instant(1, '08:00:00'), 80);

      const attendu60 = (MET_PAR_INTENSITE[Intensity.Moderate] * 80).toFixed(2);
      const attendu30 = (MET_PAR_INTENSITE[Intensity.Moderate] * 80 * 0.5).toFixed(2);
      expect((await lireResume(compte, jour(-3))).caloriesBurnedEstimated).toBe(attendu60);
      expect((await lireResume(compte, jour(-2))).caloriesBurnedEstimated).toBe(attendu30);
    });

    it('ne REECRIT JAMAIS une estimation deja calculee', async () => {
      // La regle qui protege l'historique : une estimation est la photographie
      // de son calcul. Si un nouveau releve la reecrivait, l'historique de
      // l'utilisateur changerait chaque fois qu'il se pese - et ses resumes
      // d'il y a six mois ne seraient plus reproductibles.
      const compte = await creerCompte('rattrapage.fige');
      await sePeser(compte, instant(5, '08:00:00'), 70);
      const id = await seance(compte, instant(4, '10:00:00'), 60);

      const initiale = await lireSeance(compte, id);
      expect(initiale.caloriesBurnedEstimated).toBe(
        (MET_PAR_INTENSITE[Intensity.Moderate] * 70).toFixed(2),
      );

      // Un releve PLUS PROCHE de la seance, et tres different : il serait
      // retenu si l'estimation etait recalculee.
      await sePeser(compte, instant(4, '10:00:00'), 50);

      const relue = await lireSeance(compte, id);
      expect(relue.caloriesBurnedEstimated).toBe(initiale.caloriesBurnedEstimated);
      expect(relue.weightKgUsed).toBe('70.00');
    });

    it('ne touche pas aux seances d un AUTRE compte', async () => {
      const mien = await creerCompte('rattrapage.mien');
      const autre = await creerCompte('rattrapage.autre');
      const idAutre = await seance(autre, instant(2, '10:00:00'), 60);

      await sePeser(mien, instant(1, '08:00:00'), 70);

      // Le rattrapage porte `user_id = $1` comme toute requete du projet.
      const sienne = await lireSeance(autre, idAutre);
      expect(sienne.caloriesBurnedEstimated).toBeNull();
      expect(sienne.weightKgUsed).toBeNull();
    });

    it('un releve SUPPRIME ne retire aucune estimation deja ecrite', async () => {
      // Symetrique du test precedent : l'estimation reste une photographie,
      // meme si le releve qui l'a produite disparait. `weightKgUsed` continue
      // de dire avec quel poids le chiffre a ete obtenu, ce que la table des
      // releves ne peut plus dire.
      const compte = await creerCompte('rattrapage.suppression');
      const id = await seance(compte, instant(2, '10:00:00'), 60);
      const releve = await sePeser(compte, instant(1, '08:00:00'), 70);

      const comblee = await lireSeance(compte, id);
      expect(comblee.caloriesBurnedEstimated).not.toBeNull();

      await request(serveur())
        .delete(`${API_ROOT}/weight-records/${releve}`)
        .set(compte.entetes)
        .expect(204);

      const apres = await lireSeance(compte, id);
      expect(apres.caloriesBurnedEstimated).toBe(comblee.caloriesBurnedEstimated);
      expect(apres.weightKgUsed).toBe('70.00');
    });
  });

  // ==========================================================================
  describe('Resumes quotidiens — les calculs', () => {
    let compte: Compte;

    beforeEach(async () => {
      compte = await creerCompte('resumes');
    });

    it('somme les aliments d’un repas confirme — 1 400 g = 1 400 kcal', async () => {
      await repasConfirme(compte, jour(-1), 1400);
      const resume = await lireResume(compte, jour(-1));

      expect(resume.mealsCount).toBe(1);
      expect(resume.caloriesConsumed).toBe('1400.00');
      // 10 g de proteines pour 100 g : 1 400 g en donnent 140.
      expect(resume.proteins).toBe('140.00');
      expect(resume.carbohydrates).toBe('280.00');
      expect(resume.fats).toBe('70.00');
    });

    it('additionne PLUSIEURS repas de la journee', async () => {
      await repasConfirme(compte, jour(-1), 700);
      await repasConfirme(compte, jour(-1), 700);

      const resume = await lireResume(compte, jour(-1));
      expect(resume.mealsCount).toBe(2);
      expect(resume.caloriesConsumed).toBe('1400.00');
    });

    it('N’UTILISE PAS un repas non confirme (§9)', async () => {
      // « Ne pas utiliser les detections IA non validees pour alimenter les
      // statistiques definitives. » Un brouillon peut encore changer de
      // contenu : conclure dessus serait conclure sur du provisoire.
      const cree = await request(serveur())
        .post(`${API_ROOT}/meals`)
        .set(compte.entetes)
        .send({ mealType: MealType.Lunch, mealDate: jour(-1) })
        .expect(201);
      const mealId = (cree.body as { id: string }).id;
      await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/items`)
        .set(compte.entetes)
        .send({ foodItemId: alimentId, quantityG: 1400 })
        .expect(201);

      await request(serveur())
        .get(`${API_ROOT}/daily-summaries/${jour(-1)}`)
        .set(compte.entetes)
        .expect(404);

      // La confirmation, et elle seule, fait entrer le repas dans la journee.
      await request(serveur())
        .patch(`${API_ROOT}/meals/${mealId}/status`)
        .set(compte.entetes)
        .send({ status: MealStatus.Confirmed })
        .expect(200);

      expect((await lireResume(compte, jour(-1))).caloriesConsumed).toBe('1400.00');
    });

    it('un repas ECARTE n’entre pas dans la journee', async () => {
      const cree = await request(serveur())
        .post(`${API_ROOT}/meals`)
        .set(compte.entetes)
        .send({ mealType: MealType.Dinner, mealDate: jour(-1) })
        .expect(201);
      const mealId = (cree.body as { id: string }).id;
      await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/items`)
        .set(compte.entetes)
        .send({ foodItemId: alimentId, quantityG: 900 })
        .expect(201);
      await request(serveur())
        .patch(`${API_ROOT}/meals/${mealId}/status`)
        .set(compte.entetes)
        .send({ status: MealStatus.Discarded })
        .expect(200);

      await request(serveur())
        .get(`${API_ROOT}/daily-summaries/${jour(-1)}`)
        .set(compte.entetes)
        .expect(404);
    });

    it('un repas confirme SANS aliment compte pour UN repas, et zero kcal', async () => {
      // `count(DISTINCT m.id)` avec un `LEFT JOIN` : sans la jointure externe,
      // ce repas ne compterait pas du tout.
      const cree = await request(serveur())
        .post(`${API_ROOT}/meals`)
        .set(compte.entetes)
        .send({ mealType: MealType.Breakfast, mealDate: jour(-1) })
        .expect(201);
      await request(serveur())
        .patch(`${API_ROOT}/meals/${(cree.body as { id: string }).id}/status`)
        .set(compte.entetes)
        .send({ status: MealStatus.Confirmed })
        .expect(200);

      const resume = await lireResume(compte, jour(-1));
      expect(resume.mealsCount).toBe(1);
      expect(resume.caloriesConsumed).toBe('0.00');
    });

    it('la suppression d’un repas confirme retire ses calories', async () => {
      const mealId = await repasConfirme(compte, jour(-1), 1400);
      await repasConfirme(compte, jour(-1), 600);

      await request(serveur())
        .delete(`${API_ROOT}/meals/${mealId}`)
        .set(compte.entetes)
        .expect(204);

      const resume = await lireResume(compte, jour(-1));
      expect(resume.mealsCount).toBe(1);
      expect(resume.caloriesConsumed).toBe('600.00');
    });

    it('somme les seances, estimation comprise — formule recalculee a la main', async () => {
      // L'estimation de l'etape 9 a besoin d'un poids : la route existe
      // desormais, donc elle devient utilisable pour un utilisateur reel.
      await sePeser(compte, instant(2, '07:00:00'), 70);
      await seance(compte, instant(1, '18:00:00'), 60);
      await seance(compte, instant(1, '19:00:00'), 30);

      // MET x poids x heures, avec le MET de la bande « moderee ».
      const met = MET_PAR_INTENSITE[Intensity.Moderate];
      const attendu = (met * 70 * (60 / 60) + met * 70 * (30 / 60)).toFixed(2);

      const resume = await lireResume(compte, jour(-1));
      expect(resume.caloriesBurnedEstimated).toBe(attendu);
      expect(resume.activityMinutes).toBe(90);
    });

    it('une seance SANS poids connu compte ses minutes et zero calorie', async () => {
      // L'estimation est `null` quand aucun releve n'existe : rien n'est
      // invente. Le `coalesce` de l'agregation en fait un 0 dans le cumul, et
      // la journee a bien des donnees grace au compteur de seances.
      await seance(compte, instant(1, '18:00:00'), 45);

      const resume = await lireResume(compte, jour(-1));
      expect(resume.activityMinutes).toBe(45);
      expect(resume.caloriesBurnedEstimated).toBe('0.00');
    });

    it('le deplacement d’une seance recalcule LES DEUX journees', async () => {
      await sePeser(compte, instant(3, '07:00:00'), 70);
      const id = await seance(compte, instant(2, '18:00:00'), 60);

      await request(serveur())
        .patch(`${API_ROOT}/activity-sessions/${id}`)
        .set(compte.entetes)
        .send({ performedAt: instant(1, '18:00:00') })
        .expect(200);

      await request(serveur())
        .get(`${API_ROOT}/daily-summaries/${jour(-2)}`)
        .set(compte.entetes)
        .expect(404);
      expect((await lireResume(compte, jour(-1))).activityMinutes).toBe(60);
    });

    it('la suppression d’une seance retire ses minutes', async () => {
      const id = await seance(compte, instant(1, '18:00:00'), 60);
      await seance(compte, instant(1, '19:00:00'), 15);

      await request(serveur())
        .delete(`${API_ROOT}/activity-sessions/${id}`)
        .set(compte.entetes)
        .expect(204);

      expect((await lireResume(compte, jour(-1))).activityMinutes).toBe(15);
    });

    it('agrege LES TROIS sources dans la meme journee', async () => {
      await sePeser(compte, instant(2, '07:00:00'), 70);
      await repasConfirme(compte, jour(-1), 1400);
      await seance(compte, instant(1, '18:00:00'), 60);
      await boire(compte, instant(1, '10:00:00'), 500);
      await boire(compte, instant(1, '16:00:00'), 750);

      const resume = await lireResume(compte, jour(-1));
      expect(resume.mealsCount).toBe(1);
      expect(resume.caloriesConsumed).toBe('1400.00');
      expect(resume.caloriesBurnedEstimated).toBe(
        (MET_PAR_INTENSITE[Intensity.Moderate] * 70).toFixed(2),
      );
      expect(resume.waterMl).toBe(1250);
      expect(resume.activityMinutes).toBe(60);
    });

    it('n’agrege QUE la journee demandee', async () => {
      await boire(compte, instant(3, '10:00:00'), 1000);
      await boire(compte, instant(1, '10:00:00'), 250);

      expect((await lireResume(compte, jour(-1))).waterMl).toBe(250);
      expect((await lireResume(compte, jour(-3))).waterMl).toBe(1000);
    });

    it('rend la date en TEXTE, sans glissement de fuseau', async () => {
      // Sans le cast `::text`, le pilote rend un objet Date pour une colonne
      // `date`, et le fuseau du serveur peut decaler le jour d'un cran.
      await boire(compte, instant(1, '10:00:00'), 500);

      expect((await lireResume(compte, jour(-1))).summaryDate).toBe(jour(-1));
    });
  });

  // ==========================================================================
  describe('Resumes quotidiens — le recalcul idempotent (§5.19)', () => {
    let compte: Compte;

    beforeEach(async () => {
      compte = await creerCompte('recalcul');
      await boire(compte, instant(1, '10:00:00'), 500);
      await repasConfirme(compte, jour(-1), 800);
    });

    it('CINQ recalculs de suite laissent les memes valeurs et le MEME identifiant', async () => {
      // L'exigence ecrite du §5.19. Les valeurs sont entierement recalculees
      // depuis les sources, jamais incrementees : un
      // `SET calories_consumed = calories_consumed + $1` serait faux des le
      // second passage.
      const premier = await lireResume(compte, jour(-1));

      for (let n = 0; n < 5; n += 1) {
        const resultat = await recalculer(compte, { from: jour(-1) });
        const resume = resultat.summaries[0];

        expect(resume?.id).toBe(premier.id);
        expect(resume?.caloriesConsumed).toBe('800.00');
        expect(resume?.waterMl).toBe(500);
        expect(resume?.mealsCount).toBe(1);
      }

      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM daily_summaries WHERE user_id = $1`,
        [compte.id],
      );
      expect(Number(lignes[0]?.n)).toBe(1);
    });

    it('seul updatedAt avance d’un recalcul a l’autre', async () => {
      const avant = await lireResume(compte, jour(-1));
      await recalculer(compte, { from: jour(-1) });
      const apres = await lireResume(compte, jour(-1));

      expect(new Date(apres.updatedAt).getTime()).toBeGreaterThanOrEqual(
        new Date(avant.updatedAt).getTime(),
      );
      expect(apres.caloriesConsumed).toBe(avant.caloriesConsumed);
    });

    it('sans bornes, recalcule la journee UTC EN COURS', async () => {
      const resultat = await recalculer(compte);

      expect(resultat.from).toBe(jour(0));
      expect(resultat.to).toBe(jour(0));
      expect(resultat.daysProcessed).toBe(1);
    });

    it('avec `from` seul, recalcule cette seule journee', async () => {
      const resultat = await recalculer(compte, { from: jour(-1) });

      expect(resultat.to).toBe(jour(-1));
      expect(resultat.daysProcessed).toBe(1);
      expect(resultat.daysWithData).toBe(1);
    });

    it('recalcule une PLAGE, et ne compte que les journees avec donnees', async () => {
      await boire(compte, instant(5, '10:00:00'), 300);

      const resultat = await recalculer(compte, { from: jour(-7), to: jour(0) });

      expect(resultat.daysProcessed).toBe(8);
      // Deux journees portent des donnees : J-1 et J-5.
      expect(resultat.daysWithData).toBe(2);
      expect(resultat.summaries.map((r) => r.summaryDate)).toEqual([jour(-5), jour(-1)]);
    });

    it('SUPPRIME une ligne dont la journee s’est videe, et le DIT', async () => {
      // Une ligne devenue vide serait une affirmation fausse conservee dans un
      // dossier de sante. Les lignes supprimees sont DERIVEES : un nouveau
      // recalcul les reconstruirait a l'identique si les sources revenaient.
      expect((await lireResume(compte, jour(-1))).waterMl).toBe(500);

      await dataSource.query(`DELETE FROM water_intake WHERE user_id = $1`, [compte.id]);
      await dataSource.query(
        `DELETE FROM meal_items WHERE meal_id IN (SELECT id FROM meals WHERE user_id = $1)`,
        [compte.id],
      );
      await dataSource.query(`DELETE FROM meals WHERE user_id = $1`, [compte.id]);

      const resultat = await recalculer(compte, { from: jour(-1) });

      expect(resultat.daysWithData).toBe(0);
      expect(resultat.daysCleared).toBe(1);

      await request(serveur())
        .get(`${API_ROOT}/daily-summaries/${jour(-1)}`)
        .set(compte.entetes)
        .expect(404);
    });

    it('un recalcul sur une journee vide ne cree RIEN et ne se plaint pas', async () => {
      const resultat = await recalculer(compte, { from: jour(-30) });

      expect(resultat.daysWithData).toBe(0);
      expect(resultat.daysCleared).toBe(0);
      expect(resultat.summaries).toHaveLength(0);
    });

    it('CINQ recalculs SIMULTANES ne laissent qu’une ligne par journee', async () => {
      // L'index unique `daily_summaries_user_date_unique` et le
      // `ON CONFLICT DO UPDATE` rendent l'operation atomique : il n'existe
      // aucun instant ou la ligne du jour serait absente parce qu'elle vient
      // d'etre supprimee pour etre recreee.
      await Promise.all(
        Array.from({ length: 5 }, async () => recalculer(compte, { from: jour(-1) })),
      );

      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM daily_summaries WHERE user_id = $1 AND summary_date = $2::date`,
        [compte.id, jour(-1)],
      );
      expect(Number(lignes[0]?.n)).toBe(1);
    });

    it('la base refuse DEUX resumes pour la meme journee, meme en contournant l’API', async () => {
      // Le dernier rempart de l'idempotence. Le `ON CONFLICT` du service est
      // le premier ; les deux doivent tenir.
      await expect(
        dataSource.query(
          `INSERT INTO daily_summaries (user_id, summary_date, water_ml)
                VALUES ($1, $2::date, 999)`,
          [compte.id, jour(-1)],
        ),
      ).rejects.toThrow(/daily_summaries_user_date_unique/);
    });

    it('refuse une plage trop large', async () => {
      const refus = await request(serveur())
        .post(`${API_ROOT}/daily-summaries/recalculate`)
        .set(compte.entetes)
        .send({ from: jour(-400), to: jour(0) })
        .expect(400);

      expect(JSON.stringify(refus.body)).toContain(String(RECALCUL_JOURS_MAX));
    });

    it('accepte exactement la plage maximale', async () => {
      const resultat = await recalculer(compte, {
        from: jour(-(RECALCUL_JOURS_MAX - 1)),
        to: jour(0),
      });

      expect(resultat.daysProcessed).toBe(RECALCUL_JOURS_MAX);
    });

    it.each([
      ['bornes inversees', { from: '2026-12-10', to: '2026-12-01' }],
      ['jour inexistant', { from: '2026-02-30' }],
      ['mois inexistant', { from: '2026-13-01' }],
      ['date anterieure a 1900', { from: '1899-12-31' }],
      ['format non ISO', { from: '10/12/2026' }],
    ])('refuse %s', async (_cas, corps) => {
      await request(serveur())
        .post(`${API_ROOT}/daily-summaries/recalculate`)
        .set(compte.entetes)
        .send(corps)
        .expect(400);
    });

    it('REFUSE une valeur dans le corps du recalcul', async () => {
      // Le recalcul reconstruit depuis les sources ; il n'accepte aucun
      // chiffre. Un client qui pourrait ecrire `caloriesConsumed` inscrirait
      // dans son dossier de sante une valeur que rien ne justifie.
      await request(serveur())
        .post(`${API_ROOT}/daily-summaries/recalculate`)
        .set(compte.entetes)
        .send({ from: jour(-1), caloriesConsumed: '99999.00' })
        .expect(400);
    });
  });

  // ==========================================================================
  describe('Resumes quotidiens — lecture', () => {
    let compte: Compte;

    beforeEach(async () => {
      compte = await creerCompte('lecture.resumes');
    });

    it('liste les resumes du plus recent au plus ancien', async () => {
      await boire(compte, instant(1, '10:00:00'), 100);
      await boire(compte, instant(3, '10:00:00'), 300);
      await boire(compte, instant(2, '10:00:00'), 200);

      const page = await request(serveur())
        .get(`${API_ROOT}/daily-summaries`)
        .set(compte.entetes)
        .expect(200);

      const corps = page.body as { items: ReponseResume[]; total: number };
      expect(corps.total).toBe(3);
      expect(corps.items.map((r) => r.summaryDate)).toEqual([jour(-1), jour(-2), jour(-3)]);
    });

    it('filtre par fenetre de dates', async () => {
      await boire(compte, instant(1, '10:00:00'), 100);
      await boire(compte, instant(10, '10:00:00'), 500);

      const page = await request(serveur())
        .get(`${API_ROOT}/daily-summaries`)
        .query({ from: jour(-3), to: jour(0) })
        .set(compte.entetes)
        .expect(200);

      expect((page.body as { total: number }).total).toBe(1);
    });

    it('distingue « journee sans donnee » de « jamais recalculee » dans son 404', async () => {
      // Sans cette distinction, le client ne peut pas savoir s'il doit lancer
      // un recalcul ou accepter l'absence de donnees.
      const refus = await request(serveur())
        .get(`${API_ROOT}/daily-summaries/${jour(-1)}`)
        .set(compte.entetes)
        .expect(404);

      const message = JSON.stringify(refus.body);
      expect(message).toContain('aucune donnee enregistree');
      expect(message).toContain('recalculate');
    });

    it('refuse une date mal formee', async () => {
      await request(serveur())
        .get(`${API_ROOT}/daily-summaries/pas-une-date`)
        .set(compte.entetes)
        .expect(400);
    });

    it.each([
      ['bornes inversees', { from: '2026-12-10', to: '2026-12-01' }],
      ['jour inexistant dans from', { from: '2026-02-30' }],
      ['jour inexistant dans to', { to: '2026-04-31' }],
    ])('refuse %s dans la liste', async (_cas, requete) => {
      await request(serveur())
        .get(`${API_ROOT}/daily-summaries`)
        .query(requete)
        .set(compte.entetes)
        .expect(400);
    });

    it('pagine la liste', async () => {
      for (let n = 1; n <= 3; n += 1) {
        await boire(compte, instant(n, '10:00:00'), n * 100);
      }

      const page = await request(serveur())
        .get(`${API_ROOT}/daily-summaries`)
        .query({ limit: 2, offset: 1 })
        .set(compte.entetes)
        .expect(200);

      const corps = page.body as { items: ReponseResume[]; total: number };
      expect(corps.total).toBe(3);
      expect(corps.items.map((r) => r.summaryDate)).toEqual([jour(-2), jour(-3)]);
    });

    it('sert « recalculate » sans le prendre pour une date', async () => {
      // La route POST est declaree AVANT `:date`. Ce test fige l'ordre.
      await request(serveur())
        .post(`${API_ROOT}/daily-summaries/recalculate`)
        .set(compte.entetes)
        .send({})
        .expect(201);
    });

    it('N’EXPOSE aucune route d’ecriture directe', async () => {
      // Ni creation, ni modification, ni suppression : la table est derivee.
      await boire(compte, instant(1, '10:00:00'), 500);

      await request(serveur())
        .post(`${API_ROOT}/daily-summaries`)
        .set(compte.entetes)
        .send({ summaryDate: jour(-1), caloriesConsumed: '9999.00' })
        .expect(404);

      await request(serveur())
        .patch(`${API_ROOT}/daily-summaries/${jour(-1)}`)
        .set(compte.entetes)
        .send({ caloriesConsumed: '9999.00' })
        .expect(404);

      await request(serveur())
        .delete(`${API_ROOT}/daily-summaries/${jour(-1)}`)
        .set(compte.entetes)
        .expect(404);

      // La valeur n'a pas bouge.
      expect((await lireResume(compte, jour(-1))).waterMl).toBe(500);
    });

    it('n’a PAS de created_at : une synthese n’a pas d’histoire propre', async () => {
      // Decision validee le 2026-12-08, conforme au §5.19 qui ne liste que
      // `updated_at`. La date qui compte est celle du dernier recalcul.
      await boire(compte, instant(1, '10:00:00'), 500);
      const resume = await lireResume(compte, jour(-1));

      expect(resume).not.toHaveProperty('createdAt');
      expect(resume.updatedAt).toBeDefined();

      const colonnes = await dataSource.query<{ column_name: string }[]>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'daily_summaries' AND column_name = 'created_at'`,
      );
      expect(colonnes).toHaveLength(0);
    });
  });

  // ==========================================================================
  describe('Statistiques', () => {
    let compte: Compte;

    beforeEach(async () => {
      compte = await creerCompte('stats');
    });

    it('sur un compte vide, rend des NULL et non des zeros', async () => {
      // Affirmer 0 kcal par jour serait affirmer que l'utilisateur n'a rien
      // mange. Le `nullif` du diviseur est ce qui l'evite.
      const stats = await statistiques(compte);

      expect(stats.daysTracked).toBe(0);
      expect(stats.caloriesConsumedPerTrackedDay).toBeNull();
      expect(stats.waterMlPerTrackedDay).toBeNull();
      expect(stats.weightFirst).toBeNull();
      expect(stats.weightDifference).toBeNull();
      // Les TOTAUX, eux, valent bien zero : une somme vide vaut zero.
      expect(stats.caloriesConsumedTotal).toBe('0.00');
      expect(stats.waterMlTotal).toBe(0);
    });

    it('la periode par defaut couvre les trente derniers jours', async () => {
      const stats = await statistiques(compte);

      expect(stats.to).toBe(jour(0));
      expect(stats.from).toBe(jour(-(PERIODE_DEFAUT_JOURS - 1)));
      expect(stats.daysInPeriod).toBe(PERIODE_DEFAUT_JOURS);
    });

    it('MOYENNE PAR JOUR SUIVI, et non par jour de la periode', async () => {
      // La decision centrale, heritee de l'etape 10. Deux journees a 1 000 ml
      // donnent 1 000 ml par jour suivi - et non 66,67, qui serait le resultat
      // d'une division par les trente jours de la periode.
      await boire(compte, instant(1, '10:00:00'), 1000);
      await boire(compte, instant(2, '10:00:00'), 1000);

      const stats = await statistiques(compte);

      expect(stats.daysInPeriod).toBe(PERIODE_DEFAUT_JOURS);
      expect(stats.daysTracked).toBe(2);
      expect(stats.waterMlTotal).toBe(2000);
      expect(stats.waterMlPerTrackedDay).toBe('1000.00');
    });

    it('additionne les trois sources sur la periode, chiffres a la main', async () => {
      await sePeser(compte, instant(5, '07:00:00'), 70);
      await repasConfirme(compte, jour(-1), 1400);
      await repasConfirme(compte, jour(-2), 600);
      await seance(compte, instant(1, '18:00:00'), 60);
      await boire(compte, instant(1, '10:00:00'), 500);
      await boire(compte, instant(2, '10:00:00'), 250);

      const stats = await statistiques(compte, { from: jour(-7), to: jour(0) });

      expect(stats.daysTracked).toBe(2);
      expect(stats.mealsTotal).toBe(2);
      expect(stats.caloriesConsumedTotal).toBe('2000.00');
      expect(stats.proteinsTotal).toBe('200.00');
      expect(stats.waterMlTotal).toBe(750);
      expect(stats.activityMinutesTotal).toBe(60);
      expect(stats.caloriesBurnedEstimatedTotal).toBe(
        (MET_PAR_INTENSITE[Intensity.Moderate] * 70).toFixed(2),
      );
      // 2 000 kcal sur deux journees suivies.
      expect(stats.caloriesConsumedPerTrackedDay).toBe('1000.00');
      // 60 minutes sur deux journees suivies : la moyenne porte sur les
      // journees SUIVIES, pas sur les journees avec seance.
      expect(stats.activityMinutesPerTrackedDay).toBe('30.00');
    });

    it('rend le premier et le dernier poids de la periode, et leur difference', async () => {
      await sePeser(compte, instant(10, '07:00:00'), 74.2);
      await sePeser(compte, instant(5, '07:00:00'), 73);
      await sePeser(compte, instant(1, '07:00:00'), 72.4);

      const stats = await statistiques(compte, { from: jour(-14), to: jour(0) });

      expect(stats.weightRecordsCount).toBe(3);
      expect(stats.weightFirst).toBe('74.20');
      expect(stats.weightLast).toBe('72.40');
      // Une soustraction entre deux valeurs declarees, sans adjectif ni
      // tendance (§5.17).
      expect(stats.weightDifference).toBe('-1.80');
    });

    it('ordonne les poids par instant de RELEVE, pas de saisie', async () => {
      // Le releve le plus ancien est saisi EN DERNIER : si l'ordre suivait
      // `created_at`, le premier et le dernier seraient inverses.
      await sePeser(compte, instant(1, '07:00:00'), 72);
      await sePeser(compte, instant(9, '07:00:00'), 75);

      const stats = await statistiques(compte, { from: jour(-14), to: jour(0) });

      expect(stats.weightFirst).toBe('75.00');
      expect(stats.weightLast).toBe('72.00');
    });

    it('un seul releve donne une difference NULLE, non pas null', async () => {
      await sePeser(compte, instant(1, '07:00:00'), 70);

      const stats = await statistiques(compte);
      expect(stats.weightFirst).toBe('70.00');
      expect(stats.weightLast).toBe('70.00');
      expect(stats.weightDifference).toBe('0.00');
    });

    it('n’inclut pas un releve hors de la periode', async () => {
      await sePeser(compte, instant(40, '07:00:00'), 80);

      const stats = await statistiques(compte, { from: jour(-7), to: jour(0) });
      expect(stats.weightRecordsCount).toBe(0);
      expect(stats.weightFirst).toBeNull();
    });

    it('NE CONTIENT AUCUNE PHRASE : ni score, ni tendance, ni qualificatif', async () => {
      // §5.16 et §5.17. Qualifier une moyenne d'« elevee » serait un jugement.
      // Les seuls textes de l'application sont les conseils de l'etape 10, qui
      // passent par un controle de vocabulaire.
      await repasConfirme(compte, jour(-1), 4000);
      await sePeser(compte, instant(1, '07:00:00'), 95);

      const stats = (await statistiques(compte)) as unknown as Record<string, unknown>;

      for (const [cle, valeur] of Object.entries(stats)) {
        if (typeof valeur !== 'string' || valeur === null) {
          continue;
        }
        // Les seules chaines admises sont des dates et des nombres.
        expect(valeur).toMatch(/^-?[\d.]+$|^\d{4}-\d{2}-\d{2}$/);
        expect(cle).not.toMatch(/message|advice|conseil|score|verdict/i);
      }
    });

    it('refuse une periode trop large', async () => {
      const refus = await request(serveur())
        .get(`${API_ROOT}/statistics`)
        .query({ from: jour(-400), to: jour(0) })
        .set(compte.entetes)
        .expect(400);

      expect(JSON.stringify(refus.body)).toContain(String(PERIODE_JOURS_MAX));
    });

    it.each([
      ['bornes inversees', { from: '2026-12-10', to: '2026-12-01' }],
      ['jour inexistant', { from: '2026-02-30' }],
      ['format non ISO', { from: '10/12/2026' }],
    ])('refuse %s', async (_cas, requete) => {
      await request(serveur())
        .get(`${API_ROOT}/statistics`)
        .query(requete)
        .set(compte.entetes)
        .expect(400);
    });

    it('refuse un critere inconnu', async () => {
      await request(serveur())
        .get(`${API_ROOT}/statistics`)
        .query({ couleur: 'bleu' })
        .set(compte.entetes)
        .expect(400);
    });
  });

  // ==========================================================================
  describe('Cloisonnement entre comptes (§9)', () => {
    let alice: Compte;
    let bob: Compte;
    let priseDAlice: string;
    let releveDAlice: string;

    beforeEach(async () => {
      alice = await creerCompte('alice.suivi');
      bob = await creerCompte('bob.suivi');
      priseDAlice = await boire(alice, instant(1, '10:00:00'), 500);
      releveDAlice = await sePeser(alice, instant(1, '07:00:00'), 70);
      await repasConfirme(alice, jour(-1), 1400);
    });

    it('renvoie 404 — et non 403 — a Bob sur les ressources d’Alice', async () => {
      await request(serveur())
        .get(`${API_ROOT}/water-intake/${priseDAlice}`)
        .set(bob.entetes)
        .expect(404);
      await request(serveur())
        .get(`${API_ROOT}/weight-records/${releveDAlice}`)
        .set(bob.entetes)
        .expect(404);
      await request(serveur())
        .get(`${API_ROOT}/daily-summaries/${jour(-1)}`)
        .set(bob.entetes)
        .expect(404);
    });

    it('interdit a Bob de modifier ou supprimer les saisies d’Alice', async () => {
      await request(serveur())
        .patch(`${API_ROOT}/water-intake/${priseDAlice}`)
        .set(bob.entetes)
        .send({ quantityMl: 9 })
        .expect(404);
      await request(serveur())
        .delete(`${API_ROOT}/water-intake/${priseDAlice}`)
        .set(bob.entetes)
        .expect(404);
      await request(serveur())
        .patch(`${API_ROOT}/weight-records/${releveDAlice}`)
        .set(bob.entetes)
        .send({ weightKg: 200 })
        .expect(404);
      await request(serveur())
        .delete(`${API_ROOT}/weight-records/${releveDAlice}`)
        .set(bob.entetes)
        .expect(404);

      // Rien n'a bouge chez Alice.
      expect((await lireResume(alice, jour(-1))).waterMl).toBe(500);
      const relu = await request(serveur())
        .get(`${API_ROOT}/weight-records/${releveDAlice}`)
        .set(alice.entetes)
        .expect(200);
      expect((relu.body as { weightKg: string }).weightKg).toBe('70.00');
    });

    it('les historiques de Bob sont vides', async () => {
      for (const chemin of ['water-intake', 'weight-records', 'daily-summaries']) {
        const page = await request(serveur())
          .get(`${API_ROOT}/${chemin}`)
          .set(bob.entetes)
          .expect(200);
        expect((page.body as { total: number }).total).toBe(0);
      }
    });

    it('le recalcul de Bob ne lit AUCUNE donnee d’Alice', async () => {
      // Le §9 vaut aussi pour une donnee qui ne sert qu'a un calcul : un total
      // derive des saisies d'autrui serait une fuite indirecte, qu'aucun
      // controle d'acces sur les routes n'attraperait.
      const resultat = await recalculer(bob, { from: jour(-7), to: jour(0) });

      expect(resultat.daysWithData).toBe(0);
      expect(resultat.summaries).toHaveLength(0);
    });

    it('les statistiques de Bob ne portent rien d’Alice', async () => {
      const stats = await statistiques(bob, { from: jour(-7), to: jour(0) });

      expect(stats.daysTracked).toBe(0);
      expect(stats.caloriesConsumedTotal).toBe('0.00');
      expect(stats.weightRecordsCount).toBe(0);
    });

    it('un recalcul de Bob n’efface pas le resume d’Alice', async () => {
      // Le `DELETE` des journees vides porte `d.user_id = $1`. Sans cette
      // clause, un compte neuf effacerait les resumes de tout le monde - et
      // aucune lecture ne le signalerait avant longtemps.
      await recalculer(bob, { from: jour(-7), to: jour(0) });

      expect((await lireResume(alice, jour(-1))).waterMl).toBe(500);
    });

    it('ne laisse pas Bob filtrer par identifiant d’utilisateur', async () => {
      await request(serveur())
        .get(`${API_ROOT}/water-intake`)
        .query({ userId: alice.id })
        .set(bob.entetes)
        .expect(400);
    });
  });

  // ==========================================================================
  describe('Integrite du schema', () => {
    it('n’a cree AUCUNE table : les trois existent depuis l’etape 3', async () => {
      // Le compte est passe de 21 a 23 et les migrations de 3 a 4 avec la
      // correction des allergenes (2026-12-10) : ces tests continuent de dire
      // que CETTE etape-la n'a rien ajoute, en comparant au nouveau total.
      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name NOT LIKE 'typeorm%'`,
      );
      expect(Number(lignes[0]?.n)).toBe(23);
    });

    it('n’a ajoute aucune migration', async () => {
      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM typeorm_migrations`,
      );
      // 5 depuis la correction des allergenes et la fibre facultative : ce test dit que
      // l'etape 11 n'en a ajoute aucune, pas que le projet en compte trois.
      expect(Number(lignes[0]?.n)).toBe(6);
    });

    it('les huit cumuls d’un resume refusent une valeur negative', async () => {
      const compte = await creerCompte('contraintes.resume');

      for (const colonne of [
        'meals_count',
        'calories_consumed',
        'calories_burned_estimated',
        'proteins',
        'carbohydrates',
        'fats',
        'water_ml',
        'activity_minutes',
      ]) {
        await expect(
          dataSource.query(
            `INSERT INTO daily_summaries (user_id, summary_date, ${colonne})
                  VALUES ($1, $2::date, -1)`,
            [compte.id, jour(-1)],
          ),
        ).rejects.toThrow(/ck_daily_summaries/);
      }
    });

    it('la suppression d’un compte emporterait ses trois tables de suivi', async () => {
      // Les trois cles etrangeres sont en CASCADE. Le comportement n'est
      // pourtant pas exercable : supprimer un compte est aujourd'hui
      // IMPOSSIBLE, le declencheur « ajout seul » de `user_consents` refusant
      // le DELETE. Constat mesure et fige a l'etape 9, toujours ouvert.
      const lignes = await dataSource.query<{ conname: string; confdeltype: string }[]>(
        `SELECT conname, confdeltype FROM pg_constraint
          WHERE conname IN ('fk_weight_records_user', 'fk_water_intake_user',
                            'fk_daily_summaries_user')
          ORDER BY conname`,
      );

      expect(lignes).toHaveLength(3);
      for (const ligne of lignes) {
        expect(ligne.confdeltype).toBe('c');
      }
    });
  });
});
