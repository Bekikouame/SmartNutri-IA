import { createHash, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { DataSource, Repository } from 'typeorm';

import { APP_CONFIG, type AppConfiguration } from '../src/config/configuration.js';
import { AiAnalysesService } from '../src/modules/ai/ai-analyses.service.js';
import { AnalysisStatus } from '../src/modules/ai/ai.enums.js';
import { AiAnalysis } from '../src/modules/ai/entities/ai-analysis.entity.js';
import type {
  FoodAnalysisProvider,
  FoodAnalysisResult,
} from '../src/modules/ai/food-analysis.provider.js';
import {
  ETIQUETTES_SIMULEES,
  SIMULATION_CONFIANCE_MAX,
  SIMULATION_CONFIANCE_MIN,
  SIMULATION_DETECTIONS_MAX,
  SimulatedFoodAnalysisProvider,
} from '../src/modules/ai/simulated-food-analysis.provider.js';
import {
  CatalogueImportService,
  type CatalogueAImporter,
} from '../src/modules/food/catalogue-import.service.js';
import { AllergenAlertsService } from '../src/modules/food/allergen-alerts.service.js';
import { FoodItemsService } from '../src/modules/food/food-items.service.js';
import { MealImagesService } from '../src/modules/meals/meal-images.service.js';
import { MealItemsService } from '../src/modules/meals/meal-items.service.js';
import { MealStatus, MealType } from '../src/modules/meals/meals.enums.js';
import { MealsService } from '../src/modules/meals/meals.service.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';
import { StorageService } from '../src/modules/storage/storage.service.js';
import { API_ROOT, createTestApp } from './create-test-app.js';
import { jpegReel, pngReel } from './image-fixtures.js';
import { ConsentsService } from '../src/modules/users/consents.service.js';

/**
 * Flux complet d'analyse d'un repas — etape 8.
 *
 * ## CE QUE CETTE SUITE EXERCE POUR DE VRAI
 *
 * Tout, sauf l'intelligence - qui n'existe pas et ne doit pas pretendre
 * exister. Les images sont de vrais fichiers, deposes dans un vrai MinIO, lus
 * par le fournisseur via une vraie URL pre-signee, et les resultats sont ecrits
 * dans une vraie base.
 *
 * ## POURQUOI DEUX FAMILLES DE TESTS, ET DEUX FAMILLES DE FOURNISSEURS
 *
 * Le fournisseur **simule** est teste pour ce qu'il promet : lire l'image,
 * produire un resultat reproductible, respecter ses bornes, echouer
 * honnetement. Rien n'est stube - pas meme `fetch`.
 *
 * L'**orchestration** (`AiAnalysesService`) est testee avec des fournisseurs
 * ecrits ici, qui emettent une etiquette choisie, levent une erreur precise ou
 * tardent volontairement. Ce n'est pas un contournement : c'est exactement ce
 * a quoi sert l'interface du §8. Le service promet de borner le delai, de
 * valider la reponse et de ne jamais inscrire une URL signee dans un message
 * d'erreur - **pour n'importe quelle implementation**, y compris une qui se
 * comporte mal. Ces garanties ne peuvent se verifier qu'avec une
 * implementation qui se comporte mal.
 */
describe('Analyse par intelligence artificielle (bout en bout) — etape 8', () => {
  let app: INestApplication;
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let stockage: StorageService;
  let configuration: AppConfiguration;

  const MARQUE = randomUUID().slice(0, 8);
  const SOURCE = `essai-e2e-etape8-${MARQUE}`;
  const CATEGORIE = `Categorie etape 8 ${MARQUE}`;

  /**
   * Valeurs pour 100 g, toutes DIFFERENTES.
   *
   * Comme a l'etape 7, et pour la meme raison : si les cinq etaient egales, une
   * formule visant la mauvaise colonne source passerait les tests sans que rien
   * ne le signale.
   */
  const POUR_100G = {
    caloriesPer100g: '200.00',
    proteinsPer100g: '10.00',
    carbohydratesPer100g: '30.00',
    fatsPer100g: '5.00',
    fiberPer100g: '2.50',
  } as const;

  /**
   * Trois fiches, dont deux volontairement AMBIGUES.
   *
   * `zorg` est un mot invente : aucune autre ligne du catalogue de test ne peut
   * le contenir, quel que soit ce que les suites precedentes ont laisse en
   * base. C'est ce qui rend le test de l'ambiguite deterministe - avec un vrai
   * mot, une fiche laissee par une autre execution pourrait changer le compte.
   */
  const ETIQUETTE_UNIQUE = `blurp${MARQUE}`;
  const ETIQUETTE_AMBIGUE = `zorg${MARQUE}`;

  const CATALOGUE: CatalogueAImporter = {
    categories: [{ name: CATEGORIE, description: 'Jeu d’essai de l’etape 8.' }],
    items: [
      { name: ETIQUETTE_UNIQUE, categoryName: CATEGORIE, source: SOURCE, ...POUR_100G },
      { name: `${ETIQUETTE_AMBIGUE} clair`, categoryName: CATEGORIE, source: SOURCE, ...POUR_100G },
      { name: `${ETIQUETTE_AMBIGUE} fonce`, categoryName: CATEGORIE, source: SOURCE, ...POUR_100G },
    ],
  };

  let idUnique: string;
  let alice: { id: string; entetes: { Authorization: string } };
  let bob: { id: string; entetes: { Authorization: string } };

  const AUJOURDHUI = new Date().toISOString().slice(0, 10);

  interface ReponseDetection {
    readonly id: string;
    readonly detectedName: string;
    readonly foodItemId: string | null;
    readonly foodItemName: string | null;
    readonly confidenceScore: string;
    readonly estimatedQuantityG: string | null;
    readonly boundingBox: Record<string, unknown> | null;
    readonly allergyMatches: readonly string[];
  }

  interface ReponseAnalyse {
    readonly id: string;
    readonly mealId: string;
    readonly mealImageId: string;
    readonly modelName: string;
    readonly modelVersion: string;
    readonly status: AnalysisStatus;
    readonly confidenceScore: string | null;
    readonly errorMessage: string | null;
    readonly analyzedAt: string | null;
    readonly createdAt: string;
    readonly detectionCount: number;
    readonly detectedFoods: readonly ReponseDetection[];
    readonly allergyNotice: string;
  }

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

  async function creerCompte(
    prefixe: string,
  ): Promise<{ id: string; entetes: { Authorization: string } }> {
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
    const compte = { id: corps.userId, entetes: { Authorization: `Bearer ${corps.accessToken}` } };
    await accorder(compte, ['photo_storage', 'ai_photo_analysis']);
    return compte;
  }

  /** Cree un repas pour le compte indique. */
  async function creerRepas(
    compte: { entetes: { Authorization: string } } = alice,
  ): Promise<string> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/meals`)
      .set(compte.entetes)
      .send({ mealType: MealType.Lunch, mealDate: AUJOURDHUI })
      .expect(201);

    return (reponse.body as { id: string }).id;
  }

  /** Depose une photo sur un repas et renvoie son identifiant. */
  async function envoyerPhoto(
    mealId: string,
    octets: Buffer = pngReel(),
    compte: { entetes: { Authorization: string } } = alice,
  ): Promise<string> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/meals/${mealId}/images`)
      .set(compte.entetes)
      .attach('file', octets, { filename: 'plat.bin', contentType: 'application/octet-stream' })
      .expect(201);

    return (reponse.body as { id: string }).id;
  }

  /** Repas + photo d'un coup : le point de depart de presque chaque test. */
  async function repasAvecPhoto(
    octets: Buffer = pngReel(),
  ): Promise<{ mealId: string; imageId: string }> {
    const mealId = await creerRepas();
    return { mealId, imageId: await envoyerPhoto(mealId, octets) };
  }

  /** Lance une analyse par l'API et renvoie la reponse. */
  async function analyser(mealId: string, imageId: string, attendu = 201): Promise<ReponseAnalyse> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/meals/${mealId}/analyses`)
      .set(alice.entetes)
      .send({ mealImageId: imageId })
      .expect(attendu);

    return reponse.body as ReponseAnalyse;
  }

  /**
   * Lit le statut d'un repas directement en base.
   *
   * Par SQL et non par l'API : la plupart des tests ci-dessous verifient une
   * transition que l'API ne montre pas toujours - un repas revenu a `draft`
   * apres un echec, par exemple. Lire la colonne elle-meme ne depend d'aucune
   * mise en forme.
   */
  async function statutDuRepas(mealId: string): Promise<MealStatus> {
    const lignes = await dataSource.query<{ status: MealStatus }[]>(
      `SELECT status FROM meals WHERE id = $1`,
      [mealId],
    );

    const statut = lignes[0]?.status;

    if (statut === undefined) {
      throw new Error(`Aucun repas ${mealId} en base : le test ne peut rien conclure.`);
    }

    return statut;
  }

  /** Lit l'etat de traitement d'une photo directement en base. */
  async function statutDeLaPhoto(imageId: string): Promise<string> {
    const lignes = await dataSource.query<{ processing_status: string }[]>(
      `SELECT processing_status FROM meal_images WHERE id = $1`,
      [imageId],
    );
    return String(lignes[0]?.processing_status);
  }

  /**
   * Construit un `AiAnalysesService` branche sur un fournisseur donne.
   *
   * Tout le reste - depots, services, base, stockage - est le vrai. Seul le
   * moteur change, ce qui est precisement la frontiere que le §8 demande de
   * rendre remplacable.
   */
  function serviceAvec(
    moteur: FoodAnalysisProvider,
    delaiMs = configuration.ai.analysisTimeoutMs,
  ): AiAnalysesService {
    return new AiAnalysesService(
      moduleRef.get<Repository<AiAnalysis>>(getRepositoryToken(AiAnalysis), { strict: false }),
      moteur,
      { ...configuration, ai: { ...configuration.ai, analysisTimeoutMs: delaiMs } },
      moduleRef.get(MealsService, { strict: false }),
      moduleRef.get(MealImagesService, { strict: false }),
      moduleRef.get(MealItemsService, { strict: false }),
      moduleRef.get(FoodItemsService, { strict: false }),
      // Ajoute par la correction des allergenes : les alertes sont calculees
      // par ce service, partage avec les repas et le catalogue.
      moduleRef.get(AllergenAlertsService, { strict: false }),
      // Ajoute a l'etape 12 : une analyse terminee produit une notification.
      // Le vrai service, comme tous les autres ici - seul le moteur est
      // remplace.
      moduleRef.get(NotificationsService, { strict: false }),
      // Ajoute par la correction des consentements : lancer une analyse exige
      // `ai_photo_analysis`. Le vrai service, pour que le refus teste ici soit
      // celui de la production.
      moduleRef.get(ConsentsService, { strict: false }),
    );
  }

  /** Fournisseur qui emet les detections qu'on lui donne. */
  function moteurQuiRend(resultat: unknown): FoodAnalysisProvider {
    return {
      modelName: 'moteur-de-test',
      modelVersion: '0.0.1',
      analyzeFoodImage: () => Promise.resolve(resultat as FoodAnalysisResult),
    };
  }

  /** Fournisseur qui echoue avec l'erreur qu'on lui donne. */
  function moteurQuiEchoue(erreur: Error): FoodAnalysisProvider {
    return {
      modelName: 'moteur-de-test',
      modelVersion: '0.0.1',
      analyzeFoodImage: () => Promise.reject(erreur),
    };
  }

  beforeAll(async () => {
    ({ app, moduleRef } = await createTestApp());
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    stockage = moduleRef.get(StorageService, { strict: false });
    configuration = moduleRef.get<AppConfiguration>(APP_CONFIG, { strict: false });

    await stockage.creerLeSeauSiAbsent();

    const importCatalogue = moduleRef.get(CatalogueImportService, { strict: false });
    await importCatalogue.importer(CATALOGUE);

    const lignes = await dataSource.query<{ id: string }[]>(
      `SELECT id FROM food_items WHERE source = $1 AND name = $2`,
      [SOURCE, ETIQUETTE_UNIQUE],
    );
    idUnique = String(lignes[0]?.id);

    alice = await creerCompte('alice8');
    bob = await creerCompte('bob8');
  });

  afterAll(async () => {
    await app.close();
  });

  // ==========================================================================
  // LE FLUX DU §7, DE BOUT EN BOUT
  // ==========================================================================

  describe('Le flux metier complet', () => {
    it('photo -> analyse -> detections -> confirmation -> meal_items', async () => {
      // LE test de l'etape. Il suit les etapes 2 a 6 du §7 dans l'ordre, et
      // verifie a chaque palier l'etat des TROIS tables concernees.
      const { mealId, imageId } = await repasAvecPhoto();

      expect(await statutDuRepas(mealId)).toBe(MealStatus.Draft);
      expect(await statutDeLaPhoto(imageId)).toBe('uploaded');

      const analyse = await analyser(mealId, imageId);

      expect(analyse.status).toBe(AnalysisStatus.Completed);
      expect(analyse.analyzedAt).not.toBeNull();
      expect(analyse.errorMessage).toBeNull();
      expect(analyse.detectionCount).toBeGreaterThan(0);
      expect(analyse.detectedFoods).toHaveLength(analyse.detectionCount);

      // Le repas ATTEND une confirmation : il n'est pas confirme. C'est la
      // frontiere du §9 - rien de ce que le moteur a produit ne compte encore.
      expect(await statutDuRepas(mealId)).toBe(MealStatus.PendingConfirmation);
      expect(await statutDeLaPhoto(imageId)).toBe('analyzed');

      // Et surtout : AUCUNE ligne dans meal_items a ce stade.
      const avant = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM meal_items WHERE meal_id = $1`,
        [mealId],
      );
      expect(avant[0]?.n).toBe('0');

      // Confirmation : l'utilisateur declare 150 g de l'aliment temoin.
      const confirmation = await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses/${analyse.id}/confirm`)
        .set(alice.entetes)
        .send({ items: [{ foodItemId: idUnique, quantityG: '150.00' }] })
        .expect(201);

      expect(confirmation.body).toEqual({ created: 1 });
      expect(await statutDuRepas(mealId)).toBe(MealStatus.Confirmed);

      // Le calcul est fait par PostgreSQL depuis la fiche : 150 / 100 * 200,00.
      const apres = await dataSource.query<
        { quantity_g: string; calories: string; proteins: string; fiber: string }[]
      >(`SELECT quantity_g, calories, proteins, fiber FROM meal_items WHERE meal_id = $1`, [
        mealId,
      ]);
      expect(apres[0]).toEqual({
        quantity_g: '150.00',
        calories: '300.00',
        proteins: '15.00',
        fiber: '3.75',
      });
    });

    it('les detections survivent INTACTES a la confirmation', async () => {
      // Le §9 veut deux faits distincts : ce que le moteur a propose, et ce que
      // l'utilisateur declare avoir mange. Si la confirmation effacait ou
      // modifiait les detections, il deviendrait impossible de mesurer a quelle
      // frequence l'utilisateur corrige le moteur - donc de mesurer sa qualite.
      const { mealId, imageId } = await repasAvecPhoto(jpegReel());
      const analyse = await analyser(mealId, imageId);
      const avant = analyse.detectedFoods.map((d) => d.detectedName).sort();

      await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses/${analyse.id}/confirm`)
        .set(alice.entetes)
        .send({ items: [{ foodItemId: idUnique, quantityG: '10.00' }] })
        .expect(201);

      const relue = await request(serveur())
        .get(`${API_ROOT}/meals/${mealId}/analyses/${analyse.id}`)
        .set(alice.entetes)
        .expect(200);

      const apres = (relue.body as ReponseAnalyse).detectedFoods.map((d) => d.detectedName).sort();
      expect(apres).toEqual(avant);
      expect((relue.body as ReponseAnalyse).detectionCount).toBe(analyse.detectionCount);
    });

    it('une detection ne porte AUCUNE valeur nutritionnelle', async () => {
      // §9 : « Ne pas utiliser les detections IA non validees pour alimenter
      // les statistiques definitives. » Le respecter commence par ne pas les
      // calculer : un client qui recevrait des calories les afficherait, et
      // l'utilisateur les lirait comme un fait.
      const { mealId, imageId } = await repasAvecPhoto();
      const analyse = await analyser(mealId, imageId);

      for (const detection of analyse.detectedFoods) {
        expect(detection).not.toHaveProperty('calories');
        expect(detection).not.toHaveProperty('proteins');
        expect(detection).not.toHaveProperty('carbohydrates');
        expect(detection).not.toHaveProperty('fats');
        expect(detection).not.toHaveProperty('fiber');
      }
    });

    it('le repas garde itemCount a zero tant que rien n’est confirme', async () => {
      const { mealId, imageId } = await repasAvecPhoto();
      await analyser(mealId, imageId);

      const reponse = await request(serveur())
        .get(`${API_ROOT}/meals/${mealId}`)
        .set(alice.entetes)
        .expect(200);

      const repas = reponse.body as { itemCount: number; totals: Record<string, string> };
      expect(repas.itemCount).toBe(0);
      expect(repas.totals.calories).toBe('0.00');
    });
  });

  // ==========================================================================
  // LE FOURNISSEUR SIMULE, TESTE POUR CE QU'IL PROMET
  // ==========================================================================

  describe('Le fournisseur simule', () => {
    it('ne se fait JAMAIS passer pour un moteur reel', async () => {
      // §8 : « N'invente pas un modele YOLO ou une API inexistante. » §13 :
      // « Ne remplace jamais un vrai traitement par une simulation sans le
      // signaler. » Le nom du moteur est le signalement, et il remonte dans
      // chaque reponse de l'API.
      const { mealId, imageId } = await repasAvecPhoto();
      const analyse = await analyser(mealId, imageId);

      expect(analyse.modelName).toBe('simulation-interne');
      expect(analyse.modelVersion).toMatch(/^\d+\.\d+\.\d+$/);
      expect(analyse.modelName).not.toMatch(/yolo|gpt|vision|resnet/i);
    });

    it('rend le MEME resultat pour la meme image, et un autre pour une autre', async () => {
      // La reproductibilite n'est pas un detail d'implementation : sans elle,
      // aucun test de cette suite ne serait stable. Et un resultat constant,
      // lui, ne prouverait pas que l'image est bien parvenue au moteur.
      const octets = pngReel(16);

      const premier = await repasAvecPhoto(octets);
      const second = await repasAvecPhoto(octets);
      const autre = await repasAvecPhoto(jpegReel());

      const a = await analyser(premier.mealId, premier.imageId);
      const b = await analyser(second.mealId, second.imageId);
      const c = await analyser(autre.mealId, autre.imageId);

      const noms = (analyse: ReponseAnalyse): string[] =>
        analyse.detectedFoods.map((d) => d.detectedName);

      expect(noms(a)).toEqual(noms(b));
      expect(a.confidenceScore).toBe(b.confidenceScore);
      expect(noms(c)).not.toEqual(noms(a));
    });

    it('respecte ses propres bornes', async () => {
      const { mealId, imageId } = await repasAvecPhoto();
      const analyse = await analyser(mealId, imageId);

      expect(analyse.detectedFoods.length).toBeGreaterThanOrEqual(1);
      expect(analyse.detectedFoods.length).toBeLessThanOrEqual(SIMULATION_DETECTIONS_MAX);

      for (const detection of analyse.detectedFoods) {
        expect(ETIQUETTES_SIMULEES).toContain(detection.detectedName);

        const confiance = Number(detection.confidenceScore);
        expect(confiance).toBeGreaterThanOrEqual(SIMULATION_CONFIANCE_MIN);
        expect(confiance).toBeLessThanOrEqual(SIMULATION_CONFIANCE_MAX);

        // Jamais 1,00 : une simulation qui annoncerait une certitude parfaite
        // pretendrait a ce qu'aucun moteur reel n'atteint.
        expect(confiance).toBeLessThan(1);
      }
    });

    it('n’emet jamais deux fois la meme etiquette dans une analyse', async () => {
      // Teste sur plusieurs images, parce qu'une seule ne produit pas forcement
      // le cas ou le tirage repete une etiquette.
      for (const cote of [8, 12, 16, 20, 24]) {
        const { mealId, imageId } = await repasAvecPhoto(pngReel(cote));
        const analyse = await analyser(mealId, imageId);
        const noms = analyse.detectedFoods.map((d) => d.detectedName);

        expect(new Set(noms).size).toBe(noms.length);
      }
    });

    it('LIT VRAIMENT l’image dans le seau — verifie par l’empreinte', async () => {
      // Le point que rien d'autre ne prouve. Le fournisseur reel sera un
      // service distant qui recoit une URL : si la simulation n'allait jamais
      // chercher les octets, ce maillon resterait non teste et on decouvrirait
      // en production qu'une URL pre-signee n'est pas joignable.
      //
      // La verification est faite en reproduisant le tirage ici, a partir des
      // octets deposes. Si le fournisseur avait ignore l'URL, les deux ne
      // coincideraient pas.
      const octets = pngReel(10);
      const { mealId, imageId } = await repasAvecPhoto(octets);
      const analyse = await analyser(mealId, imageId);

      const empreinte = createHash('sha256').update(octets).digest();
      const premiereEtiquette = ETIQUETTES_SIMULEES[empreinte[1] % ETIQUETTES_SIMULEES.length];

      expect(analyse.detectedFoods[0]).toBeDefined();
      expect(analyse.detectedFoods.map((d) => d.detectedName)).toContain(premiereEtiquette);
    });

    it('echoue honnetement quand l’objet n’est plus dans le seau', async () => {
      // Une URL signee vers un objet supprime rend un 404. Le fournisseur doit
      // lever, et NON rendre un resultat vide : « rien de reconnu » et « le
      // moteur n'a pas pu lire l'image » ne se soignent pas de la meme facon.
      const cle = stockage.construireCle(randomUUID(), 'png');
      const url = await stockage.urlDeLecture(cle);
      const moteur = new SimulatedFoodAnalysisProvider(configuration);

      await expect(moteur.analyzeFoodImage(url)).rejects.toThrow(/Image illisible|404/);
    });

    it('attend vraiment la latence qu’on lui impose', async () => {
      // La variable `AI_SIMULATED_LATENCY_MS` n'existe que pour rendre le
      // timeout verifiable. Si elle ne faisait rien, le test du timeout, lui,
      // ne prouverait plus rien - il passerait pour une autre raison.
      const cle = stockage.construireCle(randomUUID(), 'png');
      await stockage.deposer(cle, pngReel(), 'image/png');

      try {
        const url = await stockage.urlDeLecture(cle);
        const lent = new SimulatedFoodAnalysisProvider({
          ...configuration,
          ai: { ...configuration.ai, simulatedLatencyMs: 400 },
        });

        const depart = Date.now();
        await lent.analyzeFoodImage(url);
        const ecoule = Date.now() - depart;

        // Marge basse volontaire : `setTimeout` ne garantit pas la precision a
        // la milliseconde, et un test qui exigerait 400 ms exactement serait
        // instable sans rien prouver de plus.
        expect(ecoule).toBeGreaterThanOrEqual(380);
      } finally {
        await stockage.supprimer(cle);
      }
    });

    it('echoue aussi sur un objet vide', async () => {
      // Zero octet depose directement par le service de stockage : l'API
      // refuserait un fichier vide, mais un objet peut arriver dans le seau par
      // un autre chemin - un import, une migration de donnees.
      const cle = stockage.construireCle(randomUUID(), 'png');
      await stockage.deposer(cle, Buffer.alloc(0), 'image/png');

      try {
        const moteur = new SimulatedFoodAnalysisProvider(configuration);
        await expect(moteur.analyzeFoodImage(await stockage.urlDeLecture(cle))).rejects.toThrow(
          /vide/,
        );
      } finally {
        await stockage.supprimer(cle);
      }
    });
  });

  // ==========================================================================
  // LE RAPPROCHEMENT AU CATALOGUE, ET SA REGLE D'AMBIGUITE
  // ==========================================================================

  describe('Rapprochement d’une etiquette au catalogue', () => {
    let catalogue: FoodItemsService;

    beforeAll(() => {
      catalogue = moduleRef.get(FoodItemsService, { strict: false });
    });

    it('rapproche une etiquette qui ne designe QU’UNE fiche', async () => {
      const fiche = await catalogue.rapprocherEtiquette(ETIQUETTE_UNIQUE);

      expect(fiche).not.toBeNull();
      expect(fiche?.id).toBe(idUnique);
    });

    it('NE rapproche RIEN quand deux fiches se valent — le test central', async () => {
      // Mesure faite en SQL : `word_similarity` rend 1,000 des que l'etiquette
      // est un mot entier du nom. Les deux fiches « zorg… clair » et
      // « zorg… fonce » atteignent donc le MEME meilleur score.
      //
      // Prendre la premiere des deux - par ordre alphabetique, ou d'insertion -
      // serait un choix arbitraire que rien ne signalerait au client. Sur le
      // catalogue reel, cela rattacherait une detection de « riz » a « Riz au
      // lait », un entremets, au lieu de « Riz blanc cuit ».
      const fiche = await catalogue.rapprocherEtiquette(ETIQUETTE_AMBIGUE);

      expect(fiche).toBeNull();
    });

    it('rapproche malgre les accents et la casse', async () => {
      // `sans_accent` est la meme enveloppe IMMUTABLE qu'a l'etape 6, et elle
      // traite aussi la ligature : « boeuf » trouve « Bœuf hache ».
      expect((await catalogue.rapprocherEtiquette(ETIQUETTE_UNIQUE.toUpperCase()))?.id).toBe(
        idUnique,
      );
    });

    it('ne rapproche rien pour une etiquette inconnue du catalogue', async () => {
      // §7 : « lorsque cela est possible ». Un moteur peut nommer un plat dont
      // aucune fiche n'existe ; la detection reste exploitable par son nom.
      expect(await catalogue.rapprocherEtiquette(`xyzzy-${MARQUE}-introuvable`)).toBeNull();
    });

    it('ne rapproche rien pour une etiquette vide', async () => {
      expect(await catalogue.rapprocherEtiquette('')).toBeNull();
      expect(await catalogue.rapprocherEtiquette('   ')).toBeNull();
    });

    it('tout lien ecrit en base pointe vers une fiche REELLE', async () => {
      // Invariant verifie sur les detections produites par le vrai fournisseur,
      // quel que soit l'etat du catalogue : `food_item_id` est soit nul, soit un
      // identifiant existant. La cle etrangere le garantit, ce test le constate
      // sur des donnees reellement produites.
      const { mealId, imageId } = await repasAvecPhoto(pngReel(14));
      const analyse = await analyser(mealId, imageId);

      for (const detection of analyse.detectedFoods) {
        if (detection.foodItemId === null) {
          expect(detection.foodItemName).toBeNull();
          continue;
        }

        const lignes = await dataSource.query<{ name: string }[]>(
          `SELECT name FROM food_items WHERE id = $1`,
          [detection.foodItemId],
        );
        expect(lignes).toHaveLength(1);
        expect(detection.foodItemName).toBe(lignes[0]?.name);
      }
    });

    it('ecrit le lien quand l’etiquette du moteur designe une seule fiche', async () => {
      // Le chemin complet detection -> rapprochement -> ecriture, avec une
      // etiquette choisie. Un fournisseur de test est necessaire : le
      // vocabulaire du fournisseur simule est fixe et ne contient pas de mot
      // invente, donc il ne peut pas viser une fiche propre a cette execution.
      const { mealId, imageId } = await repasAvecPhoto();
      const service = serviceAvec(
        moteurQuiRend({
          detectedFoods: [
            { name: ETIQUETTE_UNIQUE, confidence: 0.91, estimatedQuantityGrams: 120 },
            { name: ETIQUETTE_AMBIGUE, confidence: 0.77 },
          ],
          overallConfidence: 0.84,
        }),
      );

      const analyse = await service.start(alice.id, mealId, { mealImageId: imageId });
      const parNom = new Map(analyse.detectedFoods.map((d) => [d.detectedName, d]));

      expect(parNom.get(ETIQUETTE_UNIQUE)?.foodItemId).toBe(idUnique);
      expect(parNom.get(ETIQUETTE_UNIQUE)?.foodItemName).toBe(ETIQUETTE_UNIQUE);
      expect(parNom.get(ETIQUETTE_UNIQUE)?.estimatedQuantityG).toBe('120.00');

      // L'ambigue n'est pas rapprochee, mais son nom est conserve.
      expect(parNom.get(ETIQUETTE_AMBIGUE)?.foodItemId).toBeNull();
      expect(parNom.get(ETIQUETTE_AMBIGUE)?.detectedName).toBe(ETIQUETTE_AMBIGUE);
      expect(parNom.get(ETIQUETTE_AMBIGUE)?.estimatedQuantityG).toBeNull();
    });
  });

  // ==========================================================================
  // ALLERGIES — §9
  // ==========================================================================

  describe('Alertes d’allergie', () => {
    /** Declare une allergie sur un compte neuf, pour ne pas polluer Alice. */
    async function compteAllergique(
      nomAllergie: string,
    ): Promise<{ id: string; entetes: { Authorization: string } }> {
      const compte = await creerCompte('allergique');

      await request(serveur())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(compte.entetes)
        .send({ allergyName: nomAllergie, severity: 'severe' })
        .expect(201);

      return compte;
    }

    it('signale une detection dont le NOM porte l’allergene declare', async () => {
      const compte = await compteAllergique(ETIQUETTE_UNIQUE);
      const mealId = await creerRepas(compte);
      const imageId = await envoyerPhoto(mealId, pngReel(), compte);

      const service = serviceAvec(
        moteurQuiRend({
          detectedFoods: [
            { name: ETIQUETTE_UNIQUE, confidence: 0.9 },
            { name: `inoffensif-${MARQUE}`, confidence: 0.8 },
          ],
        }),
      );

      const analyse = await service.start(compte.id, mealId, { mealImageId: imageId });
      const parNom = new Map(analyse.detectedFoods.map((d) => [d.detectedName, d]));

      expect(parNom.get(ETIQUETTE_UNIQUE)?.allergyMatches).toEqual([ETIQUETTE_UNIQUE]);
      expect(parNom.get(`inoffensif-${MARQUE}`)?.allergyMatches).toEqual([]);
    });

    it('les alertes sont recalculees A LA LECTURE, donc une allergie declaree APRES s’applique', async () => {
      // Figer les alertes au moment de l'analyse serait un defaut grave : un
      // utilisateur qui declare une allergie apres coup ne verrait jamais
      // d'alerte sur ses analyses passees, alors que ce sont justement celles
      // qu'il va relire.
      const compte = await creerCompte('tardif');
      const mealId = await creerRepas(compte);
      const imageId = await envoyerPhoto(mealId, pngReel(), compte);

      const service = serviceAvec(
        moteurQuiRend({ detectedFoods: [{ name: ETIQUETTE_UNIQUE, confidence: 0.9 }] }),
      );
      const analyse = await service.start(compte.id, mealId, { mealImageId: imageId });

      expect(analyse.detectedFoods[0]?.allergyMatches).toEqual([]);

      await request(serveur())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(compte.entetes)
        .send({ allergyName: ETIQUETTE_UNIQUE, severity: 'mild' })
        .expect(201);

      const relue = await service.read(compte.id, mealId, analyse.id);
      expect(relue.detectedFoods[0]?.allergyMatches).toEqual([ETIQUETTE_UNIQUE]);
    });

    it('plusieurs allergies sur UNE detection sortent dans un ordre stable', async () => {
      // Deux allergies declarees qui designent le meme aliment. L'ordre vient
      // d'un `array_agg` SQL, qui ne le garantit pas : sans tri explicite, le
      // client verrait l'ordre changer d'une lecture a l'autre sans qu'aucune
      // donnee n'ait bouge.
      const compte = await creerCompte('doubleallergie');

      for (const nom of [`zeta${MARQUE}`, `alpha${MARQUE}`]) {
        await request(serveur())
          .post(`${API_ROOT}/users/me/allergies`)
          .set(compte.entetes)
          .send({ allergyName: nom, severity: 'moderate' })
          .expect(201);
      }

      const mealId = await creerRepas(compte);
      const imageId = await envoyerPhoto(mealId, pngReel(), compte);

      // Un nom qui contient les deux mots : les deux allergies le rapprochent.
      const service = serviceAvec(
        moteurQuiRend({
          detectedFoods: [{ name: `alpha${MARQUE} et zeta${MARQUE}`, confidence: 0.9 }],
        }),
      );

      const analyse = await service.start(compte.id, mealId, { mealImageId: imageId });

      expect(analyse.detectedFoods[0]?.allergyMatches).toEqual([`alpha${MARQUE}`, `zeta${MARQUE}`]);

      // Et l'ordre ne depend pas de la lecture : il est le meme a la relecture.
      const relue = await service.read(compte.id, mealId, analyse.id);
      expect(relue.detectedFoods[0]?.allergyMatches).toEqual(
        analyse.detectedFoods[0]?.allergyMatches,
      );
    });

    it('les allergies d’un AUTRE compte ne fuient pas', async () => {
      const allergique = await compteAllergique(ETIQUETTE_UNIQUE);
      void allergique;

      const mealId = await creerRepas();
      const imageId = await envoyerPhoto(mealId, pngReel());
      const service = serviceAvec(
        moteurQuiRend({ detectedFoods: [{ name: ETIQUETTE_UNIQUE, confidence: 0.9 }] }),
      );

      // Alice n'a pas declare cette allergie : aucune alerte, meme si un autre
      // compte l'a declaree sur le meme aliment.
      const analyse = await service.start(alice.id, mealId, { mealImageId: imageId });
      expect(analyse.detectedFoods[0]?.allergyMatches).toEqual([]);
    });

    it('l’avertissement est TOUJOURS present, meme sans aucune alerte', async () => {
      // Le coeur du §9 : « Une simple detection visuelle ne suffit jamais a
      // confirmer l'absence d'allergenes. » Un avertissement conditionnel
      // apprendrait au lecteur a l'ignorer - et le silence est justement le cas
      // dangereux.
      const { mealId, imageId } = await repasAvecPhoto();
      const analyse = await analyser(mealId, imageId);

      expect(analyse.detectedFoods.every((d) => d.allergyMatches.length === 0)).toBe(true);
      expect(analyse.allergyNotice).toMatch(/absence d’alerte ne garantit EN AUCUN CAS/);
    });

    it('sans COMPOSITION renseignee, le nom seul ne suffit pas — et le dit', async () => {
      // ## CE TEST A CHANGE DE SENS, ET C'EST LE BUT
      //
      // A l'etape 8, il documentait une limite : une creme fraiche contient du
      // lait, aucune alerte ne se declenchait, et rien ne distinguait ce
      // silence d'une absence d'allergene. Mesure faite alors en SQL :
      //
      //   word_similarity('lait', 'creme fraiche epaisse') = 0,000
      //   word_similarity('lait', 'riz au lait')           = 1,000
      //
      // La correction des allergenes a ajoute la composition des fiches. Ici,
      // le catalogue d'essai de l'etape 8 n'en declare AUCUNE : le silence
      // subsiste donc, mais il est desormais **qualifie** -
      // `allergenCompositionStatus: 'unknown'` dit que personne n'a renseigne
      // la fiche, ce qui n'est pas la meme chose qu'une absence d'allergene.
      //
      // La preuve que le defaut est corrige vit dans
      // `test/allergenes.e2e-spec.ts` : avec une composition declarant `milk`,
      // la meme creme fraiche DECLENCHE l'alerte.
      const compte = await compteAllergique(`lait${MARQUE}`);
      const mealId = await creerRepas(compte);
      const imageId = await envoyerPhoto(mealId, pngReel(), compte);

      const service = serviceAvec(
        moteurQuiRend({ detectedFoods: [{ name: `creme fraiche ${MARQUE}`, confidence: 0.95 }] }),
      );

      const analyse = await service.start(compte.id, mealId, { mealImageId: imageId });

      expect(analyse.detectedFoods[0]?.allergyMatches).toEqual([]);
      expect(analyse.detectedFoods[0]?.allergyAlerts).toEqual([]);
      // Le progres est ici : le silence est qualifie, il n'est plus muet.
      expect(analyse.detectedFoods[0]?.allergenCompositionStatus).toBe('unknown');
      expect(analyse.allergyNotice).toMatch(/invisible sur une photo/);
    });

    it('une detection non rapprochee au catalogue annonce « unknown »', async () => {
      // Une etiquette que rien ne rapproche a une fiche n'a aucune composition
      // a interroger. La reponse honnete est « inconnue », et elle n'a rien de
      // rassurant - c'est voulu.
      const compte = await compteAllergique(`lait${MARQUE}`);
      const mealId = await creerRepas(compte);
      const imageId = await envoyerPhoto(mealId, pngReel(), compte);

      const service = serviceAvec(
        moteurQuiRend({
          detectedFoods: [{ name: `zorglubine inconnue ${MARQUE}`, confidence: 0.9 }],
        }),
      );

      const analyse = await service.start(compte.id, mealId, { mealImageId: imageId });

      expect(analyse.detectedFoods[0]?.foodItemId).toBeNull();
      expect(analyse.detectedFoods[0]?.allergenCompositionStatus).toBe('unknown');
    });
  });

  // ==========================================================================
  // LES SEPT EXIGENCES DU §8
  // ==========================================================================

  describe('§8 — timeout, erreurs, validation, double traitement, historique', () => {
    it('un moteur trop lent produit une analyse `failed` motivee', async () => {
      const { mealId, imageId } = await repasAvecPhoto();

      const lent: FoodAnalysisProvider = {
        modelName: 'moteur-lent',
        modelVersion: '0.0.1',
        analyzeFoodImage: () =>
          new Promise((resoudre) => {
            setTimeout(() => resoudre({ detectedFoods: [] }), 5_000);
          }),
      };

      const service = serviceAvec(lent, 150);
      const analyse = await service.start(alice.id, mealId, { mealImageId: imageId });

      expect(analyse.status).toBe(AnalysisStatus.Failed);
      expect(analyse.errorMessage).toMatch(/delai accorde de 150 ms/);
      expect(analyse.analyzedAt).not.toBeNull();
      expect(analyse.detectedFoods).toHaveLength(0);

      // Le repas ne reste PAS bloque en `analyzing` : sans cela, il deviendrait
      // impossible a modifier et impossible a reanalyser.
      expect(await statutDuRepas(mealId)).toBe(MealStatus.Draft);
      expect(await statutDeLaPhoto(imageId)).toBe('failed');
    });

    it('une reponse de moteur INVALIDE produit un echec, et aucune detection', async () => {
      // La reponse d'un moteur est une entree non fiable. Sans validation, une
      // confiance de 3,2 atteindrait le CHECK de la base et produirait une 500
      // au lieu d'un echec motive.
      const { mealId, imageId } = await repasAvecPhoto();
      const service = serviceAvec(
        moteurQuiRend({ detectedFoods: [{ name: 'poulet', confidence: 3.2 }] }),
      );

      const analyse = await service.start(alice.id, mealId, { mealImageId: imageId });

      expect(analyse.status).toBe(AnalysisStatus.Failed);
      expect(analyse.errorMessage).not.toBeNull();
      expect(analyse.detectionCount).toBe(0);

      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM detected_foods WHERE analysis_id = $1`,
        [analyse.id],
      );
      expect(lignes[0]?.n).toBe('0');
    });

    it('une reponse sans le tableau de detections est refusee', async () => {
      const { mealId, imageId } = await repasAvecPhoto();
      const service = serviceAvec(moteurQuiRend({ overallConfidence: 0.9 }));

      const analyse = await service.start(alice.id, mealId, { mealImageId: imageId });
      expect(analyse.status).toBe(AnalysisStatus.Failed);
    });

    it('un moteur qui rend « rien de reconnu » REUSSIT, et ce n’est pas un echec', async () => {
      // La distinction que le contrat du fournisseur impose. Un plat non
      // reconnu est un resultat ; le confondre avec une panne enverrait
      // l'utilisateur relancer une analyse qui redonnerait la meme chose.
      const { mealId, imageId } = await repasAvecPhoto();
      const service = serviceAvec(moteurQuiRend({ detectedFoods: [] }));

      const analyse = await service.start(alice.id, mealId, { mealImageId: imageId });

      expect(analyse.status).toBe(AnalysisStatus.Completed);
      expect(analyse.detectionCount).toBe(0);
      expect(analyse.errorMessage).toBeNull();
      expect(await statutDuRepas(mealId)).toBe(MealStatus.PendingConfirmation);
    });

    it('une URL PRE-SIGNEE n’est JAMAIS inscrite dans un message d’erreur', async () => {
      // Fuite, et non confort : l'URL donne acces a la photo sans jeton jusqu'a
      // son expiration. La conserver l'ecrirait en base, dans les journaux, et
      // dans la reponse de l'API - ou quiconque la lit pourrait recuperer
      // l'image.
      const { mealId, imageId } = await repasAvecPhoto();
      const signature = 'X-Amz-Signature=abcdef0123456789';
      const service = serviceAvec(
        moteurQuiEchoue(
          new Error(`echec du telechargement de http://127.0.0.1:9000/seau/cle?${signature}`),
        ),
      );

      const analyse = await service.start(alice.id, mealId, { mealImageId: imageId });

      expect(analyse.status).toBe(AnalysisStatus.Failed);
      expect(analyse.errorMessage).toContain('[URL retiree]');
      expect(analyse.errorMessage).not.toContain(signature);
      expect(analyse.errorMessage).not.toContain('http');

      // Et verifie en BASE, pas seulement dans la reponse : c'est la que le
      // message survit.
      const lignes = await dataSource.query<{ error_message: string }[]>(
        `SELECT error_message FROM ai_analyses WHERE id = $1`,
        [analyse.id],
      );
      expect(lignes[0]?.error_message).not.toContain('X-Amz-Signature');
    });

    it('un message d’erreur demesure est tronque', async () => {
      const { mealId, imageId } = await repasAvecPhoto();
      const service = serviceAvec(moteurQuiEchoue(new Error('e'.repeat(5000))));

      const analyse = await service.start(alice.id, mealId, { mealImageId: imageId });
      expect(analyse.errorMessage?.length).toBeLessThanOrEqual(500);
    });

    it('une erreur qui n’est pas une Error est tout de meme conservee', async () => {
      const { mealId, imageId } = await repasAvecPhoto();
      const moteur: FoodAnalysisProvider = {
        modelName: 'moteur-de-test',
        modelVersion: '0.0.1',
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        analyzeFoodImage: () => Promise.reject('un echec sans objet Error'),
      };

      const analyse = await serviceAvec(moteur).start(alice.id, mealId, { mealImageId: imageId });

      expect(analyse.status).toBe(AnalysisStatus.Failed);
      expect(analyse.errorMessage).toMatch(/un echec sans objet Error/);
    });

    it('la VERSION du moteur est conservee avec chaque analyse', async () => {
      // §8. Deux versions ne produisent pas des scores comparables : sans cette
      // colonne, une baisse de qualite serait indistinguable d'un changement de
      // modele.
      const { mealId, imageId } = await repasAvecPhoto();
      const service = serviceAvec({
        modelName: 'moteur-versionne',
        modelVersion: '7.8.9',
        analyzeFoodImage: () => Promise.resolve({ detectedFoods: [] }),
      });

      const analyse = await service.start(alice.id, mealId, { mealImageId: imageId });

      expect(analyse.modelName).toBe('moteur-versionne');
      expect(analyse.modelVersion).toBe('7.8.9');
    });

    it('le client NE PEUT PAS imposer le nom du moteur', async () => {
      // Sinon une simulation s'inscrirait dans l'historique sous le nom d'un
      // moteur reel, et le §9 serait contourne par le client.
      const { mealId, imageId } = await repasAvecPhoto();

      await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses`)
        .set(alice.entetes)
        .send({ mealImageId: imageId, modelName: 'yolo-v11', modelVersion: '9.9.9' })
        .expect(400);
    });

    it('DEUX analyses simultanees de la meme photo : une seule passe', async () => {
      // §8 : « Protection contre les traitements en double. » Elle n'est pas
      // applicative - un « lire puis ecrire » laisserait une fenetre ou deux
      // requetes passeraient toutes les deux. C'est l'index unique PARTIEL
      // `ai_analyses_une_seule_en_cours`, qui ne porte que sur les statuts non
      // terminaux.
      const { mealId, imageId } = await repasAvecPhoto(pngReel(18));

      const resultats = await Promise.all(
        Array.from({ length: 5 }, () =>
          request(serveur())
            .post(`${API_ROOT}/meals/${mealId}/analyses`)
            .set(alice.entetes)
            .send({ mealImageId: imageId }),
        ),
      );

      const codes = resultats.map((r) => r.status).sort((a, b) => a - b);
      expect(codes.filter((c) => c === 201)).toHaveLength(1);
      expect(codes.filter((c) => c === 409)).toHaveLength(4);

      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM ai_analyses WHERE meal_image_id = $1`,
        [imageId],
      );
      expect(lignes[0]?.n).toBe('1');
    });

    it('la reanalyse cree une NOUVELLE ligne et conserve la precedente', async () => {
      // §8 : « Prevois la possibilite de relancer une analyse sans ecraser
      // l'historique precedent. » L'index partiel ne bloque que le traitement
      // simultane : une fois la premiere terminee, elle quitte l'index.
      const { mealId, imageId } = await repasAvecPhoto(pngReel(22));

      const premiere = await analyser(mealId, imageId);
      const seconde = await analyser(mealId, imageId);

      expect(seconde.id).not.toBe(premiere.id);

      const reponse = await request(serveur())
        .get(`${API_ROOT}/meals/${mealId}/analyses`)
        .set(alice.entetes)
        .expect(200);

      const historique = reponse.body as ReponseAnalyse[];
      expect(historique).toHaveLength(2);
      // La plus recente d'abord.
      expect(historique[0]?.id).toBe(seconde.id);
      expect(historique[1]?.id).toBe(premiere.id);
    });

    it('l’historique montre AUSSI les echecs', async () => {
      // Trois echecs suivis d'un succes disent quelque chose qu'une liste
      // expurgee cacherait.
      const { mealId, imageId } = await repasAvecPhoto();

      await serviceAvec(moteurQuiEchoue(new Error('panne simulee'))).start(alice.id, mealId, {
        mealImageId: imageId,
      });
      await analyser(mealId, imageId);

      const reponse = await request(serveur())
        .get(`${API_ROOT}/meals/${mealId}/analyses`)
        .set(alice.entetes)
        .expect(200);

      const statuts = (reponse.body as ReponseAnalyse[]).map((a) => a.status).sort();
      expect(statuts).toEqual([AnalysisStatus.Completed, AnalysisStatus.Failed]);
    });

    it('la reponse BRUTE du moteur est conservee en jsonb', async () => {
      // Elle permet de rejouer une interpretation sans redemander l'analyse, et
      // de voir un ecart entre ce que le moteur a renvoye et ce que
      // l'application en a tire.
      const { mealId, imageId } = await repasAvecPhoto();
      const analyse = await analyser(mealId, imageId);

      const lignes = await dataSource.query<{ result_summary: FoodAnalysisResult }[]>(
        `SELECT result_summary FROM ai_analyses WHERE id = $1`,
        [analyse.id],
      );

      const brut = lignes[0]?.result_summary;
      expect(brut?.detectedFoods).toHaveLength(analyse.detectionCount);

      // Les memes etiquettes, mais PAS forcement dans le meme ordre - et c'est
      // le point. La colonne garde la reponse telle que le moteur l'a emise ;
      // l'API, elle, trie par confiance decroissante pour l'affichage. Une
      // premiere version de ce test comparait les deux listes ordonnees et
      // echouait : c'etait le test qui avait tort.
      expect(brut?.detectedFoods.map((d) => d.name).sort()).toEqual(
        analyse.detectedFoods.map((d) => d.detectedName).sort(),
      );

      // La confiance brute est un NOMBRE dans le jsonb, et une CHAINE dans
      // l'API (regle D-012). Les deux disent la meme valeur.
      for (const detection of brut?.detectedFoods ?? []) {
        const rendue = analyse.detectedFoods.find((d) => d.detectedName === detection.name);
        expect(Number(rendue?.confidenceScore)).toBeCloseTo(detection.confidence, 3);
      }
    });

    it('l’API trie les detections par confiance DECROISSANTE', async () => {
      // La plus sure d'abord : c'est ce qu'un utilisateur doit relire en
      // premier. Teste sur plusieurs images pour tomber sur une analyse qui
      // porte reellement plusieurs detections.
      let vuAvecPlusieurs = false;

      for (const cote of [8, 10, 12, 16, 20, 24, 28]) {
        const { mealId, imageId } = await repasAvecPhoto(pngReel(cote));
        const analyse = await analyser(mealId, imageId);

        if (analyse.detectedFoods.length < 2) {
          continue;
        }
        vuAvecPlusieurs = true;

        const scores = analyse.detectedFoods.map((d) => Number(d.confidenceScore));
        expect(scores).toEqual([...scores].sort((a, b) => b - a));
      }

      // Sans cette garde, le test passerait en n'ayant rien verifie du tout si
      // aucune image ne donnait plus d'une detection.
      expect(vuAvecPlusieurs).toBe(true);
    });
  });

  // ==========================================================================
  // CONFLITS ET CLOISONNEMENT
  // ==========================================================================

  describe('Conflits', () => {
    it('refuse d’analyser un repas CONFIRME', async () => {
      const { mealId, imageId } = await repasAvecPhoto();
      const analyse = await analyser(mealId, imageId);

      await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses/${analyse.id}/confirm`)
        .set(alice.entetes)
        .send({ items: [{ foodItemId: idUnique, quantityG: '10.00' }] })
        .expect(201);

      await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses`)
        .set(alice.entetes)
        .send({ mealImageId: imageId })
        .expect(409);
    });

    it('refuse une SECONDE confirmation du meme repas', async () => {
      // Sans ce refus, les aliments seraient comptes deux fois dans les resumes
      // de l'etape 11.
      const { mealId, imageId } = await repasAvecPhoto();
      const analyse = await analyser(mealId, imageId);
      const corps = { items: [{ foodItemId: idUnique, quantityG: '10.00' }] };

      await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses/${analyse.id}/confirm`)
        .set(alice.entetes)
        .send(corps)
        .expect(201);

      await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses/${analyse.id}/confirm`)
        .set(alice.entetes)
        .send(corps)
        .expect(409);

      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM meal_items WHERE meal_id = $1`,
        [mealId],
      );
      expect(lignes[0]?.n).toBe('1');
    });

    it('DEUX confirmations simultanees : une seule ecrit', async () => {
      // Le risque reel : des aliments comptes deux fois dans les resumes de
      // l'etape 11. La garde n'est pas un « lire puis ecrire » - elle est la
      // transition CONDITIONNELLE dans la transaction, qui n'affecte aucune
      // ligne si le repas a ete fige entre-temps, et annule alors tout.
      const { mealId, imageId } = await repasAvecPhoto(pngReel(26));
      const analyse = await analyser(mealId, imageId);
      const corps = { items: [{ foodItemId: idUnique, quantityG: '25.00' }] };

      const resultats = await Promise.all(
        Array.from({ length: 4 }, () =>
          request(serveur())
            .post(`${API_ROOT}/meals/${mealId}/analyses/${analyse.id}/confirm`)
            .set(alice.entetes)
            .send(corps),
        ),
      );

      const codes = resultats.map((r) => r.status);
      expect(codes.filter((c) => c === 201)).toHaveLength(1);
      expect(codes.filter((c) => c === 409)).toHaveLength(3);

      // Le seul fait qui compte vraiment : UNE ligne, pas quatre.
      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM meal_items WHERE meal_id = $1`,
        [mealId],
      );
      expect(lignes[0]?.n).toBe('1');
      expect(await statutDuRepas(mealId)).toBe(MealStatus.Confirmed);
    });

    it('refuse de confirmer une analyse EN ECHEC', async () => {
      const { mealId, imageId } = await repasAvecPhoto();
      const echouee = await serviceAvec(moteurQuiEchoue(new Error('panne'))).start(
        alice.id,
        mealId,
        { mealImageId: imageId },
      );

      const reponse = await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses/${echouee.id}/confirm`)
        .set(alice.entetes)
        .send({ items: [{ foodItemId: idUnique, quantityG: '10.00' }] })
        .expect(409);

      expect(JSON.stringify(reponse.body)).toMatch(/failed/);
    });

    it('une fiche du catalogue inconnue annule TOUTE la confirmation', async () => {
      // La transaction est le point du test : une ligne valide et une invalide
      // ne doivent pas laisser la premiere ecrite.
      const { mealId, imageId } = await repasAvecPhoto();
      const analyse = await analyser(mealId, imageId);

      await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses/${analyse.id}/confirm`)
        .set(alice.entetes)
        .send({
          items: [
            { foodItemId: idUnique, quantityG: '10.00' },
            { foodItemId: randomUUID(), quantityG: '10.00' },
          ],
        })
        .expect(404);

      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM meal_items WHERE meal_id = $1`,
        [mealId],
      );
      expect(lignes[0]?.n).toBe('0');
      expect(await statutDuRepas(mealId)).toBe(MealStatus.PendingConfirmation);
    });

    it('refuse une photo appartenant a un AUTRE repas', async () => {
      const premier = await repasAvecPhoto();
      const second = await creerRepas();

      await request(serveur())
        .post(`${API_ROOT}/meals/${second}/analyses`)
        .set(alice.entetes)
        .send({ mealImageId: premier.imageId })
        .expect(404);
    });

    it('refuse une analyse appartenant a un AUTRE repas', async () => {
      const premier = await repasAvecPhoto();
      const analyse = await analyser(premier.mealId, premier.imageId);
      const second = await creerRepas();

      await request(serveur())
        .get(`${API_ROOT}/meals/${second}/analyses/${analyse.id}`)
        .set(alice.entetes)
        .expect(404);
    });

    it.each([
      ['POST', 'analyses'],
      ['GET', 'analyses'],
    ])('refuse un identifiant de repas mal forme (%s %s)', async (verbe, chemin) => {
      const requete = request(serveur());
      const appel =
        verbe === 'POST'
          ? requete
              .post(`${API_ROOT}/meals/pas-un-uuid/${chemin}`)
              .send({ mealImageId: randomUUID() })
          : requete.get(`${API_ROOT}/meals/pas-un-uuid/${chemin}`);

      await appel.set(alice.entetes).expect(400);
    });
  });

  describe('Cloisonnement entre comptes', () => {
    it('Bob recoit 404 — et jamais 403 — sur les quatre routes d’Alice', async () => {
      // 404 et non 403 : un 403 confirmerait a Bob que ce repas existe.
      const { mealId, imageId } = await repasAvecPhoto();
      const analyse = await analyser(mealId, imageId);

      await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses`)
        .set(bob.entetes)
        .send({ mealImageId: imageId })
        .expect(404);

      await request(serveur())
        .get(`${API_ROOT}/meals/${mealId}/analyses`)
        .set(bob.entetes)
        .expect(404);

      await request(serveur())
        .get(`${API_ROOT}/meals/${mealId}/analyses/${analyse.id}`)
        .set(bob.entetes)
        .expect(404);

      await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses/${analyse.id}/confirm`)
        .set(bob.entetes)
        .send({ items: [{ foodItemId: idUnique, quantityG: '10.00' }] })
        .expect(404);
    });

    it('les quatre routes exigent un jeton', async () => {
      const { mealId, imageId } = await repasAvecPhoto();
      const analyse = await analyser(mealId, imageId);

      await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses`)
        .send({ mealImageId: imageId })
        .expect(401);
      await request(serveur()).get(`${API_ROOT}/meals/${mealId}/analyses`).expect(401);
      await request(serveur())
        .get(`${API_ROOT}/meals/${mealId}/analyses/${analyse.id}`)
        .expect(401);
      await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses/${analyse.id}/confirm`)
        .send({ items: [{ foodItemId: idUnique, quantityG: '10.00' }] })
        .expect(401);
    });

    it('la suppression du repas emporte ses analyses ET ses detections', async () => {
      const { mealId, imageId } = await repasAvecPhoto();
      const analyse = await analyser(mealId, imageId);

      await request(serveur()).delete(`${API_ROOT}/meals/${mealId}`).set(alice.entetes).expect(204);

      const restes = await dataSource.query<{ analyses: string; detections: string }[]>(
        `SELECT (SELECT count(*) FROM ai_analyses   WHERE id          = $1) AS analyses,
                (SELECT count(*) FROM detected_foods WHERE analysis_id = $1) AS detections`,
        [analyse.id],
      );

      expect(restes[0]).toEqual({ analyses: '0', detections: '0' });
    });
  });
});
