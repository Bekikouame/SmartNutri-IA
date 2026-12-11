import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { DeleteBucketCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { getDataSourceToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { DataSource } from 'typeorm';

import {
  type CatalogueAImporter,
  CatalogueImportService,
} from '../src/modules/food/catalogue-import.service.js';
import { MEAL_IMAGE_MAX_FILE_SIZE } from '../src/modules/meals/entities/meal-image.entity.js';
import {
  MealImagesService,
  PHOTOS_MAX_PAR_REPAS,
} from '../src/modules/meals/meal-images.service.js';
import { MealStatus, MealType } from '../src/modules/meals/meals.enums.js';
import { APP_CONFIG, type AppConfiguration } from '../src/config/configuration.js';
import { StorageService } from '../src/modules/storage/storage.service.js';
import { API_ROOT, createTestApp } from './create-test-app.js';
import { heicReel, jpegReel, pasUneImage, pngReel, webpEnTete } from './image-fixtures.js';

/**
 * Tests de bout en bout — etape 7, « Repas et images ».
 *
 *   Prerequis :  npm run db:up
 *                npm run migration:run:test
 *                npm run storage:init:test
 *
 * PERIMETRE, selon le cahier des charges : « Tests du cycle de vie d'un
 * repas », plus le §11 - scenario normal, donnees invalides, erreurs de base,
 * acces non autorise, cas limites, duplications.
 *
 * ## CES TESTS TOUCHENT DEUX SYSTEMES, ET C'EST LEUR INTERET
 *
 * C'est la premiere suite du projet qui franchit la frontiere entre PostgreSQL
 * et un stockage d'objets. Les deux n'ont pas de transaction commune, donc
 * chaque ecriture peut laisser une incoherence - et c'est precisement ce qu'il
 * faut eprouver.
 *
 * Plusieurs tests verifient donc l'etat du SEAU, pas seulement celui de la
 * base : apres la suppression d'une photo, l'objet doit avoir disparu du
 * stockage ; apres la suppression d'un repas, les objets de ses photos aussi -
 * alors que `ON DELETE CASCADE` ne sait rien du stockage.
 *
 * Un test qui ne verifierait que le code HTTP et la base laisserait passer la
 * panne la plus probable de cette etape : un seau qui se remplit d'objets que
 * plus rien ne designe.
 *
 * ## LE JEU D'ESSAI EST MARQUE PAR EXECUTION
 *
 * Meme raison qu'a l'etape 6 : la base de test est partagee et survit d'une
 * execution a l'autre. L'aliment du catalogue porte donc une source propre a
 * l'execution, ce qui rend ses valeurs nutritionnelles connues et les
 * assertions de calcul exactes.
 */
describe('Tests de bout en bout — repas et images (etape 7)', () => {
  let app: INestApplication<Server>;
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let stockage: StorageService;
  let configuration: AppConfiguration;

  const MARQUE = randomUUID().slice(0, 8);
  const SOURCE = `essai-e2e-etape7-${MARQUE}`;
  const CATEGORIE = `Essais e2e — repas ${MARQUE}`;

  /**
   * Valeurs pour 100 g choisies pour que les multiplications soient
   * verifiables de tete, et que chaque nutriment soit DIFFERENT des autres.
   *
   * Des valeurs identiques masqueraient l'erreur la plus probable du calcul :
   * une formule qui viserait la mauvaise colonne source - les lipides calcules
   * depuis les glucides, par exemple. Avec cinq valeurs distinctes, une telle
   * erreur fait echouer le test.
   */
  const POUR_100G = {
    caloriesPer100g: '200.00',
    proteinsPer100g: '10.00',
    carbohydratesPer100g: '30.00',
    fatsPer100g: '5.00',
    fiberPer100g: '2.50',
  } as const;

  const CATALOGUE: CatalogueAImporter = {
    categories: [{ name: CATEGORIE, description: 'Jeu d’essai de l’etape 7.' }],
    items: [
      { name: `Aliment temoin ${MARQUE}`, categoryName: CATEGORIE, source: SOURCE, ...POUR_100G },
      { name: `Aliment second ${MARQUE}`, categoryName: CATEGORIE, source: SOURCE, ...POUR_100G },
      {
        // Fibre volontairement ABSENTE du fichier : c'est le cas de 60 % des
        // produits d'Open Food Facts, rendu possible par la migration
        // « FibreFacultative » du 2026-12-11.
        name: `Aliment sans fibre ${MARQUE}`,
        categoryName: CATEGORIE,
        source: SOURCE,
        caloriesPer100g: '200.00',
        proteinsPer100g: '10.00',
        carbohydratesPer100g: '30.00',
        fatsPer100g: '5.00',
      },
    ],
  };

  let idAliment: string;
  let idSecondAliment: string;
  let idSansFibre: string;

  /** Deux comptes distincts : le second sert a eprouver le cloisonnement. */
  let alice: { id: string; entetes: { Authorization: string } };
  let bob: { entetes: { Authorization: string } };

  const AUJOURDHUI = new Date().toISOString().slice(0, 10);

  interface ReponseTotaux {
    readonly calories: string;
    readonly proteins: string;
    readonly carbohydrates: string;
    readonly fats: string;
    readonly fiber: string | null;
  }

  interface ReponseRepas {
    readonly id: string;
    readonly mealType: MealType;
    readonly mealDate: string;
    readonly description: string | null;
    readonly status: MealStatus;
    readonly editable: boolean;
    readonly itemCount: number;
    readonly imageCount: number;
    readonly totals: ReponseTotaux;
    readonly createdAt: string;
    readonly updatedAt: string;
  }

  interface ReponseRepasDetaille extends ReponseRepas {
    readonly items: readonly ReponseAliment[];
    readonly images: readonly ReponsePhoto[];
  }

  interface ReponseAliment {
    readonly id: string;
    readonly foodItemId: string;
    readonly foodItemName: string;
    readonly source: string;
    readonly quantityG: string;
    readonly calories: string;
    readonly proteins: string;
    readonly carbohydrates: string;
    readonly fats: string;
    readonly fiber: string | null;
  }

  interface ReponsePhoto {
    readonly id: string;
    readonly mealId: string;
    readonly mimeType: string;
    readonly fileSize: number;
    readonly processingStatus: string;
    readonly uploadedAt: string;
  }

  /** Cree un compte et renvoie son identifiant et son en-tete d'autorisation. */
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
      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/consents`)
        .set(compte.entetes)
        .send({ consentType, isGranted: true })
        .expect(201);
    }
  }

  async function creerCompte(
    prefixe: string,
  ): Promise<{ id: string; entetes: { Authorization: string } }> {
    const reponse = await request(app.getHttpServer())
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
    await accorder(compte, ['photo_storage']);
    return compte;
  }

  /**
   * Liste les cles reellement presentes dans le seau sous le prefixe d'un repas.
   *
   * `StorageService` n'expose pas de methode de listage, et ne doit pas en
   * exposer une pour les seuls besoins d'un test : lister un seau n'est utile
   * a aucun appel de l'application. Le test parle donc au SDK directement.
   */
  async function objetsDuRepas(mealId: string): Promise<string[]> {
    const client = new S3Client({
      endpoint: configuration.storage.endpoint,
      region: configuration.storage.region,
      forcePathStyle: configuration.storage.forcePathStyle,
      credentials: {
        accessKeyId: configuration.storage.accessKey,
        secretAccessKey: configuration.storage.secretKey,
      },
    });

    try {
      const reponse = await client.send(
        new ListObjectsV2Command({ Bucket: stockage.nomDuSeau, Prefix: `meals/${mealId}/` }),
      );
      return (reponse.Contents ?? []).map((objet) => String(objet.Key));
    } finally {
      client.destroy();
    }
  }

  /** Cree un repas vide pour Alice et renvoie sa reponse. */
  async function creerRepas(
    mealType: MealType = MealType.Lunch,
    mealDate: string = AUJOURDHUI,
  ): Promise<ReponseRepas> {
    const reponse = await request(app.getHttpServer())
      .post(`${API_ROOT}/meals`)
      .set(alice.entetes)
      .send({ mealType, mealDate })
      .expect(201);

    return reponse.body as ReponseRepas;
  }

  /** Ajoute l'aliment temoin au repas, a la quantite donnee. */
  async function ajouterAliment(
    mealId: string,
    quantityG: string,
    foodItemId: string = idAliment,
  ): Promise<ReponseAliment> {
    const reponse = await request(app.getHttpServer())
      .post(`${API_ROOT}/meals/${mealId}/items`)
      .set(alice.entetes)
      .send({ foodItemId, quantityG })
      .expect(201);

    return reponse.body as ReponseAliment;
  }

  /** Lit le detail d'un repas, totaux compris. */
  async function lireRepas(mealId: string): Promise<ReponseRepasDetaille> {
    const reponse = await request(app.getHttpServer())
      .get(`${API_ROOT}/meals/${mealId}`)
      .set(alice.entetes)
      .expect(200);

    return reponse.body as ReponseRepasDetaille;
  }

  /** Envoie une photo. `typeAnnonce` est volontairement mensonger par defaut. */
  async function envoyerPhoto(
    mealId: string,
    octets: Buffer,
    options: { nom?: string; typeAnnonce?: string; attendu?: number } = {},
  ): Promise<request.Response> {
    return request(app.getHttpServer())
      .post(`${API_ROOT}/meals/${mealId}/images`)
      .set(alice.entetes)
      .attach('file', octets, {
        filename: options.nom ?? 'photo.bin',
        // Le type ANNONCE : le serveur ne doit jamais s'en servir.
        contentType: options.typeAnnonce ?? 'application/octet-stream',
      })
      .expect(options.attendu ?? 201);
  }

  /** Lit la cle de stockage d'une photo. Seul un test a besoin de la connaitre. */
  async function cleDeStockage(imageId: string): Promise<string> {
    const lignes = await dataSource.query<{ storage_key: string }[]>(
      `SELECT storage_key FROM meal_images WHERE id = $1`,
      [imageId],
    );
    return String(lignes[0]?.storage_key);
  }

  beforeAll(async () => {
    ({ app, moduleRef } = await createTestApp());
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    stockage = moduleRef.get(StorageService, { strict: false });
    configuration = moduleRef.get<AppConfiguration>(APP_CONFIG, { strict: false });

    // La suite doit se suffire a elle-meme apres un `docker compose down -v` :
    // le seau est cree s'il manque, exactement comme `npm run storage:init`.
    await stockage.creerLeSeauSiAbsent();

    const importCatalogue = moduleRef.get(CatalogueImportService, { strict: false });
    await importCatalogue.importer(CATALOGUE);

    const aliments = await dataSource.query<{ id: string; name: string }[]>(
      `SELECT id, name FROM food_items WHERE source = $1 ORDER BY name`,
      [SOURCE],
    );

    // Resolution par NOM et non par position. L'ordre alphabetique a change le
    // jour ou un troisieme aliment a ete ajoute au jeu d'essai : « Aliment sans
    // fibre » se range avant « Aliment second », et les deux identifiants
    // s'echangeaient en silence.
    const parNom = new Map(aliments.map((a) => [a.name, a.id]));
    idAliment = String(parNom.get(`Aliment temoin ${MARQUE}`));
    idSecondAliment = String(parNom.get(`Aliment second ${MARQUE}`));
    idSansFibre = String(parNom.get(`Aliment sans fibre ${MARQUE}`));

    alice = await creerCompte('alice');
    bob = await creerCompte('bob');
  });

  afterAll(async () => {
    await app.close();
  });

  // ==========================================================================
  describe("CONTROLE D'ACCES — aucune route n'est accessible sans jeton", () => {
    const ID = randomUUID();
    const ROUTES = [
      ['post', 'meals'],
      ['get', 'meals'],
      ['get', `meals/${ID}`],
      ['patch', `meals/${ID}`],
      ['patch', `meals/${ID}/status`],
      ['delete', `meals/${ID}`],
      ['get', `meals/${ID}/items`],
      ['post', `meals/${ID}/items`],
      ['patch', `meals/${ID}/items/${ID}`],
      ['delete', `meals/${ID}/items/${ID}`],
      ['get', `meals/${ID}/images`],
      ['post', `meals/${ID}/images`],
      ['get', `meals/${ID}/images/${ID}/url`],
      ['delete', `meals/${ID}/images/${ID}`],
    ] as const;

    it('les 14 routes de l’etape existent et exigent un jeton', () => {
      // Le compte, autant que la liste : si une route etait ajoutee sans etre
      // ajoutee ici, ce test ne la verifierait pas. Le nombre fige l'inventaire.
      expect(ROUTES).toHaveLength(14);
    });

    it.each(ROUTES)('%s /%s exige un jeton', async (verbe, chemin) => {
      await request(app.getHttpServer())[verbe](`${API_ROOT}/${chemin}`).expect(401);
    });

    it('refuse un jeton forge', async () => {
      await request(app.getHttpServer())
        .get(`${API_ROOT}/meals`)
        .set({ Authorization: 'Bearer pas.un.jeton' })
        .expect(401);
    });
  });

  // ==========================================================================
  describe('CREATION — le repas nait vide', () => {
    it('cree un repas au statut draft, modifiable, a zero', async () => {
      const reponse = await request(app.getHttpServer())
        .post(`${API_ROOT}/meals`)
        .set(alice.entetes)
        .send({ mealType: MealType.Lunch, mealDate: AUJOURDHUI, description: 'Dejeuner' })
        .expect(201);

      const repas = reponse.body as ReponseRepas;

      expect(repas.status).toBe(MealStatus.Draft);
      expect(repas.editable).toBe(true);
      expect(repas.itemCount).toBe(0);
      expect(repas.imageCount).toBe(0);
      expect(repas.description).toBe('Dejeuner');
      // Les totaux d'un repas vide sont « 0.00 » et non « 0 » : le cast en
      // `numeric(12,2)` garantit une forme constante, pour que le client n'ait
      // pas a traiter deux ecritures du meme zero.
      expect(repas.totals).toEqual({
        calories: '0.00',
        proteins: '0.00',
        carbohydrates: '0.00',
        fats: '0.00',
        fiber: '0.00',
      });
    });

    it('accepte une description absente', async () => {
      const repas = await creerRepas();
      expect(repas.description).toBeNull();
    });

    it('accepte la date de demain, mais pas celle d’apres', async () => {
      // Tolerance d'un jour : le serveur raisonne en UTC et l'utilisateur dans
      // son fuseau. Sans cette marge, un releve du soir serait refuse pour une
      // partie des utilisateurs.
      const demain = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      const surlendemain = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);

      await request(app.getHttpServer())
        .post(`${API_ROOT}/meals`)
        .set(alice.entetes)
        .send({ mealType: MealType.Dinner, mealDate: demain })
        .expect(201);

      await request(app.getHttpServer())
        .post(`${API_ROOT}/meals`)
        .set(alice.entetes)
        .send({ mealType: MealType.Dinner, mealDate: surlendemain })
        .expect(400);
    });

    it.each(['2026-02-31', '2026-13-01', '2026-00-10'] as const)(
      'refuse la date inexistante %s',
      async (mealDate) => {
        // Le DTO accepte le FORMAT ; c'est le service qui refuse la date. Sans
        // le controle de renormalisation, JavaScript ramenerait 2026-02-31 au
        // 2 mars et l'utilisateur enregistrerait un repas a une date qu'il n'a
        // pas saisie.
        await request(app.getHttpServer())
          .post(`${API_ROOT}/meals`)
          .set(alice.entetes)
          .send({ mealType: MealType.Lunch, mealDate })
          .expect(400);
      },
    );

    it('refuse une date anterieure a 1900', async () => {
      await request(app.getHttpServer())
        .post(`${API_ROOT}/meals`)
        .set(alice.entetes)
        .send({ mealType: MealType.Lunch, mealDate: '1899-12-31' })
        .expect(400);
    });
  });

  // ==========================================================================
  describe('CALCUL NUTRITIONNEL — fait par PostgreSQL', () => {
    it('calcule les CINQ nutriments depuis la fiche du catalogue', async () => {
      const repas = await creerRepas();
      const aliment = await ajouterAliment(repas.id, '150.00');

      // 150 g, donc exactement 1,5 fois les valeurs pour 100 g. Les cinq
      // valeurs de reference sont distinctes, donc une formule qui viserait la
      // mauvaise colonne source ferait echouer ce test.
      expect(aliment.calories).toBe('300.00'); // 1,5 x 200,00
      expect(aliment.proteins).toBe('15.00'); // 1,5 x  10,00
      expect(aliment.carbohydrates).toBe('45.00'); // 1,5 x  30,00
      expect(aliment.fats).toBe('7.50'); // 1,5 x   5,00
      expect(aliment.fiber).toBe('3.75'); // 1,5 x   2,50
      expect(aliment.quantityG).toBe('150.00');
    });

    it('renvoie les valeurs en CHAINES, et non en nombres', async () => {
      // Garde de la decision D-012 : toute arithmetique est faite par
      // PostgreSQL. Ce test echouerait si quelqu'un ajoutait un transformateur
      // TypeORM pour le confort.
      const repas = await creerRepas();
      const aliment = await ajouterAliment(repas.id, '100.00');

      for (const champ of [
        'quantityG',
        'calories',
        'proteins',
        'carbohydrates',
        'fats',
        'fiber',
      ] as const) {
        expect(typeof aliment[champ]).toBe('string');
      }
    });

    it('arrondit au centieme, et la precision de la base est conservee', async () => {
      // 33 g de 2,50 g/100 g de fibres = 0,825 -> arrondi a 0,83 par
      // PostgreSQL. C'est le genre de valeur ou un calcul en flottant binaire
      // donnerait 0,8250000000000001 avant arrondi.
      const repas = await creerRepas();
      const aliment = await ajouterAliment(repas.id, '33.00');

      expect(aliment.fiber).toBe('0.83');
      expect(aliment.calories).toBe('66.00');
    });

    it('accompagne l’aliment de son libelle et de sa provenance', async () => {
      // §5.8 : une valeur nutritionnelle sans provenance n'est pas verifiable.
      const repas = await creerRepas();
      const aliment = await ajouterAliment(repas.id, '100.00');

      expect(aliment.foodItemName).toBe(`Aliment temoin ${MARQUE}`);
      expect(aliment.source).toBe(SOURCE);
      expect(aliment.foodItemId).toBe(idAliment);
    });

    it('cumule le total du repas sur plusieurs aliments', async () => {
      const repas = await creerRepas();
      await ajouterAliment(repas.id, '100.00');
      await ajouterAliment(repas.id, '50.00', idSecondAliment);

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repas.id}`)
        .set(alice.entetes)
        .expect(200);

      const detail = reponse.body as ReponseRepasDetaille;

      expect(detail.itemCount).toBe(2);
      expect(detail.totals.calories).toBe('300.00'); // 200,00 + 100,00
      expect(detail.totals.proteins).toBe('15.00'); //  10,00 +   5,00
      expect(detail.totals.fiber).toBe('3.75'); //   2,50 +   1,25
    });

    it('accepte DEUX FOIS le meme aliment, en deux lignes distinctes', async () => {
      // Aucune contrainte d'unicite sur `(meal_id, food_item_id)`, et ce n'est
      // pas un oubli : deux portions distinctes du meme aliment sont une saisie
      // legitime, et les fusionner d'office empecherait l'utilisateur de
      // corriger l'une sans l'autre.
      const repas = await creerRepas();
      const premier = await ajouterAliment(repas.id, '100.00');
      const second = await ajouterAliment(repas.id, '100.00');

      expect(premier.id).not.toBe(second.id);

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repas.id}`)
        .set(alice.entetes)
        .expect(200);

      const detail = reponse.body as ReponseRepasDetaille;
      expect(detail.itemCount).toBe(2);
      expect(detail.totals.calories).toBe('400.00');
    });

    it('recalcule DEPUIS LA SOURCE quand la quantite change', async () => {
      // Pas un ajustement proportionnel de l'ancienne valeur : un ajustement
      // repete derive, un recalcul depuis la fiche, non.
      const repas = await creerRepas();
      const aliment = await ajouterAliment(repas.id, '150.00');

      const reponse = await request(app.getHttpServer())
        .patch(`${API_ROOT}/meals/${repas.id}/items/${aliment.id}`)
        .set(alice.entetes)
        .send({ quantityG: '75.00' })
        .expect(200);

      const modifie = reponse.body as ReponseAliment;

      expect(modifie.id).toBe(aliment.id);
      expect(modifie.quantityG).toBe('75.00');
      expect(modifie.calories).toBe('150.00'); // 0,75 x 200,00
      expect(modifie.fiber).toBe('1.88'); // 0,75 x   2,50 = 1,875 -> 1,88
    });

    it('fait retomber le total a zero quand le dernier aliment est retire', async () => {
      const repas = await creerRepas();
      const aliment = await ajouterAliment(repas.id, '100.00');

      await request(app.getHttpServer())
        .delete(`${API_ROOT}/meals/${repas.id}/items/${aliment.id}`)
        .set(alice.entetes)
        .expect(204);

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repas.id}`)
        .set(alice.entetes)
        .expect(200);

      const detail = reponse.body as ReponseRepasDetaille;
      expect(detail.itemCount).toBe(0);
      expect(detail.totals.calories).toBe('0.00');
    });

    it('refuse un aliment absent du catalogue', async () => {
      const repas = await creerRepas();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/meals/${repas.id}/items`)
        .set(alice.entetes)
        .send({ foodItemId: randomUUID(), quantityG: '100.00' })
        .expect(404);
    });

    it.each(['0', '0.00', '-1', '20000.01', '10.123', '1e3'] as const)(
      'refuse la quantite « %s »',
      async (quantityG) => {
        const repas = await creerRepas();

        await request(app.getHttpServer())
          .post(`${API_ROOT}/meals/${repas.id}/items`)
          .set(alice.entetes)
          .send({ foodItemId: idAliment, quantityG })
          .expect(400);
      },
    );

    it('accepte la borne haute EXACTE, que la base accepte aussi', async () => {
      // Les bornes de l'API et le CHECK `ck_meal_items_quantity_g` doivent
      // coincider. Si la constante de l'API devenait plus permissive, la base
      // refuserait et l'utilisateur recevrait une 500 ; plus restrictive, une
      // quantite licite serait rejetee. Ce test les met face a face.
      const repas = await creerRepas();
      const aliment = await ajouterAliment(repas.id, '20000.00');

      expect(aliment.quantityG).toBe('20000.00');
      expect(aliment.calories).toBe('40000.00'); // 200 x 200,00
    });
  });

  // ==========================================================================
  describe('FIBRE NON RENSEIGNEE — « inconnue » n’est pas « zero »', () => {
    // Migration « FibreFacultative » du 2026-12-11. Mesure qui l'a motivee :
    // Open Food Facts ne porte pas la fibre pour 60 % des produits. Ecrire 0
    // inventerait une valeur nutritionnelle ; rejeter la fiche perdrait ses
    // calories, ses macronutriments ET ses allergenes pour une seule valeur
    // manquante.

    it('la fiche du catalogue rend `null`, et non « 0.00 »', async () => {
      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/food/items/${idSansFibre}`)
        .set(alice.entetes)
        .expect(200);

      const fiche = reponse.body as { fiberPer100g: string | null; caloriesPer100g: string };

      expect(fiche.fiberPer100g).toBeNull();
      // Les quatre autres valeurs sont bien la : c'est tout l'interet de ne
      // plus rejeter la fiche.
      expect(fiche.caloriesPer100g).toBe('200.00');
    });

    it('la ligne de repas rend `null` pour la fibre, et calcule le reste', async () => {
      const repas = await creerRepas();
      const aliment = await ajouterAliment(repas.id, '150.00', idSansFibre);

      expect(aliment.fiber).toBeNull();
      expect(aliment.calories).toBe('300.00');
      expect(aliment.proteins).toBe('15.00');
      expect(aliment.carbohydrates).toBe('45.00');
      expect(aliment.fats).toBe('7.50');
    });

    it('le TOTAL du repas devient `null` des qu’un aliment manque', async () => {
      // Le point le plus important de cette serie. `sum()` ignore les NULL :
      // sans traitement, ce repas aurait affiche 3,75 g de fibres - la fibre
      // du seul aliment qui en declare - presentee comme le total du repas.
      // Une sous-estimation silencieuse, indetectable par le client.
      const repas = await creerRepas();
      await ajouterAliment(repas.id, '150.00'); // aliment temoin : 3,75 g
      await ajouterAliment(repas.id, '150.00', idSansFibre); // fibre inconnue

      const lu = await lireRepas(repas.id);

      expect(lu.totals.fiber).toBeNull();
      // Les autres totaux, eux, restent calcules : la fibre manquante
      // n'invalide pas le reste du repas.
      expect(lu.totals.calories).toBe('600.00');
      expect(lu.totals.proteins).toBe('30.00');
    });

    it('le total reste un NOMBRE quand toutes les fibres sont connues', async () => {
      // Le test qui empeche la correction de trop en faire : un repas
      // entierement renseigne ne doit pas repondre « inconnu ».
      const repas = await creerRepas();
      await ajouterAliment(repas.id, '100.00');
      await ajouterAliment(repas.id, '100.00', idSecondAliment);

      const lu = await lireRepas(repas.id);

      expect(lu.totals.fiber).toBe('5.00'); // 2,50 + 2,50
    });

    it('un repas vide garde un total de fibre a zero, et non `null`', async () => {
      // « Aucun aliment » n'est pas « fibre inconnue » : un repas vide a bien
      // zero gramme de fibres, et c'est vrai.
      const repas = await creerRepas();

      const lu = await lireRepas(repas.id);

      expect(lu.totals.fiber).toBe('0.00');
    });
  });

  describe('PHOTOS — le type vient des octets', () => {
    it.each([
      ['PNG', 'image/png'],
      ['JPEG', 'image/jpeg'],
      ['HEIC', 'image/heic'],
      ['WebP', 'image/webp'],
    ] as const)('enregistre un %s avec le type reel %s', async (format, typeAttendu) => {
      const octets = {
        PNG: pngReel(),
        JPEG: jpegReel(),
        HEIC: heicReel(),
        WebP: webpEnTete(),
      }[format];

      const repas = await creerRepas();
      // Le type ANNONCE est « application/octet-stream » : le serveur ne doit
      // jamais s'en servir.
      const reponse = await envoyerPhoto(repas.id, octets, { typeAnnonce: 'application/x-foo' });
      const photo = reponse.body as ReponsePhoto;

      expect(photo.mimeType).toBe(typeAttendu);
      expect(photo.fileSize).toBe(octets.byteLength);
      expect(photo.mealId).toBe(repas.id);
      expect(photo.processingStatus).toBe('uploaded');
    });

    it('REFUSE un script shell annonce comme image/jpeg', async () => {
      // L'assertion de securite de l'etape. Sans la detection par octets, ce
      // fichier entrerait dans le seau avec le type « image/jpeg », serait
      // transmis au moteur d'analyse a l'etape 8, et restitue au navigateur
      // avec un type mensonger.
      const repas = await creerRepas();

      await envoyerPhoto(repas.id, pasUneImage(), {
        nom: 'photo.jpg',
        typeAnnonce: 'image/jpeg',
        attendu: 415,
      });
    });

    it('refuse un GIF : une image, mais d’un format non accepte', async () => {
      const repas = await creerRepas();
      const gif = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(32)]);

      await envoyerPhoto(repas.id, gif, { typeAnnonce: 'image/gif', attendu: 415 });
    });

    it('refuse un fichier tronque, meme s’il commence comme un JPEG', async () => {
      const repas = await creerRepas();

      await envoyerPhoto(repas.id, Buffer.from([0xff, 0xd8, 0xff]), { attendu: 415 });
    });

    it('refuse un corps sans fichier', async () => {
      const repas = await creerRepas();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/meals/${repas.id}/images`)
        .set(alice.entetes)
        .expect(400);
    });

    it('refuse un fichier envoye sous un autre nom de champ', async () => {
      // Le champ attendu est « file ». Une requete qui emploie un autre nom ne
      // doit pas etre silencieusement acceptee sans photo.
      const repas = await creerRepas();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/meals/${repas.id}/images`)
        .set(alice.entetes)
        .attach('photo', pngReel(), { filename: 'p.png', contentType: 'image/png' })
        .expect(400);
    });

    it(`limite a ${String(PHOTOS_MAX_PAR_REPAS)} photos par repas`, async () => {
      // Sans plafond, un compte authentifie remplit le stockage a cout nul
      // pour lui. Le projet n'a pas encore de limitation de debit, donc ce
      // plafond est la seule borne existante.
      const repas = await creerRepas();

      for (let n = 0; n < PHOTOS_MAX_PAR_REPAS; n += 1) {
        await envoyerPhoto(repas.id, pngReel());
      }

      await envoyerPhoto(repas.id, pngReel(), { attendu: 400 });

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repas.id}/images`)
        .set(alice.entetes)
        .expect(200);

      expect(reponse.body as ReponsePhoto[]).toHaveLength(PHOTOS_MAX_PAR_REPAS);
    });

    it('refuse un fichier vide', async () => {
      const repas = await creerRepas();

      const reponse = await envoyerPhoto(repas.id, Buffer.alloc(0), { attendu: 400 });

      expect(JSON.stringify(reponse.body)).toMatch(/vide/);
    });

    it('refuse un fichier trop gros, meme appele hors de la route', async () => {
      // Multer pose deja une limite sur la route, donc ce refus-ci n'est jamais
      // atteint par HTTP. Il existe pour garantir que le service reste coherent
      // avec le CHECK de la base s'il est appele autrement - par un test, ou par
      // une future route d'import. Le verifier demande donc d'appeler le service
      // directement : c'est la seule facon honnete de le faire, et le passer
      // sous silence laisserait croire que la garde est inutile.
      const repas = await creerRepas();
      const service = moduleRef.get(MealImagesService, { strict: false });

      // Les octets sont une vraie image : la garde de taille doit se declencher
      // AVANT la detection de format, sinon un gros fichier serait entierement
      // analyse avant d'etre refuse.
      await expect(
        service.upload(alice.id, repas.id, {
          buffer: pngReel(),
          size: MEAL_IMAGE_MAX_FILE_SIZE + 1,
          originalname: 'enorme.png',
        }),
      ).rejects.toThrow(/au-dela de la limite/);

      // Et rien n'a ete ecrit.
      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM meal_images WHERE meal_id = $1`,
        [repas.id],
      );
      expect(lignes[0]?.n).toBe('0');
    });

    it("retire l'objet du seau si l'ecriture en base echoue", async () => {
      // L'ORDRE DES DEUX SYSTEMES, PRIS A CONTRE-PIED
      //
      // L'objet est depose avant la ligne. Si l'insertion echoue, l'objet doit
      // etre retire : sinon il reste dans le seau sans que rien n'y renvoie.
      // C'est la compensation decrite dans `StorageService`, et elle n'etait
      // verifiee par rien.
      //
      // L'echec est provoque par un declencheur PostgreSQL, pas par un faux
      // objet : un faux depot ne prouverait que ce que j'ai moi-meme ecrit,
      // alors qu'ici l'insertion echoue pour de vrai, dans la vraie base.
      const repas = await creerRepas();

      await dataSource.query(`
        CREATE FUNCTION essai_refus_insertion() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'refus volontaire pour le test de compensation';
        END $$`);
      await dataSource.query(`
        CREATE TRIGGER essai_refus_insertion BEFORE INSERT ON meal_images
          FOR EACH ROW EXECUTE FUNCTION essai_refus_insertion()`);

      try {
        await envoyerPhoto(repas.id, jpegReel(), { attendu: 500 });

        // Aucune ligne, c'etait le but du declencheur.
        const lignes = await dataSource.query<{ n: string }[]>(
          `SELECT count(*) AS n FROM meal_images WHERE meal_id = $1`,
          [repas.id],
        );
        expect(lignes[0]?.n).toBe('0');

        // Et aucun objet orphelin sous le prefixe de ce repas : c'est la
        // verification qui compte. Elle interroge le vrai seau.
        expect(await objetsDuRepas(repas.id)).toEqual([]);
      } finally {
        await dataSource.query(`DROP TRIGGER essai_refus_insertion ON meal_images`);
        await dataSource.query(`DROP FUNCTION essai_refus_insertion()`);
      }
    });

    it('supprime la ligne de la photo MEME SI le seau refuse sa cle', async () => {
      // Miroir du test de suppression de repas : une cle devenue invalide ne
      // doit pas rendre une photo indestructible.
      const repas = await creerRepas();
      // INSERT ... RETURNING rend les lignes directement - contrairement a
      // UPDATE et DELETE. La difference est verrouillee par un test dans
      // `database.e2e-spec.ts`.
      const insere = await dataSource.query<{ id: string }[]>(
        `INSERT INTO meal_images (meal_id, storage_key, mime_type, file_size)
              VALUES ($1, $2, 'image/png', 2048) RETURNING id`,
        [repas.id, `meals/${repas.id}/../../refusee-unitaire.png`],
      );
      const photoId = String(insere[0]?.id);

      await request(app.getHttpServer())
        .delete(`${API_ROOT}/meals/${repas.id}/images/${photoId}`)
        .set(alice.entetes)
        .expect(204);

      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM meal_images WHERE id = $1`,
        [photoId],
      );
      expect(lignes[0]?.n).toBe('0');
    });

    it('ne renvoie JAMAIS la cle de stockage', async () => {
      const repas = await creerRepas();
      const reponse = await envoyerPhoto(repas.id, pngReel());
      const photo = reponse.body as ReponsePhoto & Record<string, unknown>;

      expect(Object.keys(photo).sort()).toEqual([
        'fileSize',
        'id',
        'mealId',
        'mimeType',
        'processingStatus',
        'uploadedAt',
      ]);
      expect(photo['storageKey']).toBeUndefined();
      expect(photo['storage_key']).toBeUndefined();
    });

    it('depose un objet REELLEMENT lisible dans le seau', async () => {
      // Le test qui franchit la frontiere : l'objet doit exister dans le
      // stockage, avec la bonne taille et le bon type - pas seulement une ligne
      // en base qui pretend qu'il existe.
      const repas = await creerRepas();
      const octets = jpegReel();
      const reponse = await envoyerPhoto(repas.id, octets);
      const photo = reponse.body as ReponsePhoto;

      const decrit = await stockage.decrire(await cleDeStockage(photo.id));

      expect(decrit).not.toBeNull();
      expect(decrit?.tailleOctets).toBe(octets.byteLength);
      expect(decrit?.typeMime).toBe('image/jpeg');
    });
  });

  // ==========================================================================
  describe('PHOTOS — le consentement `photo_storage` est EXIGE', () => {
    /** Retire un consentement, comme le ferait l'utilisateur dans l'application. */
    async function retirer(
      compte: { entetes: { Authorization: string } },
      consentType: string,
    ): Promise<void> {
      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/consents`)
        .set(compte.entetes)
        .send({ consentType, isGranted: false })
        .expect(201);
    }

    it('un compte qui n a JAMAIS decide ne peut pas envoyer de photo', async () => {
      // « Jamais decide » n'est pas « accorde ». L'inscription n'inscrit que la
      // charte et la politique de confidentialite ; stocker la photo de
      // l'assiette de quelqu'un demande un accord explicite.
      const vierge = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/register`)
        .send({
          email: `sans.consentement.${randomUUID()}@example.test`,
          password: 'un cheval bleu mange des etoiles',
          acceptTermsOfService: true,
          acceptPrivacyPolicy: true,
        })
        .expect(201);
      const entetes = {
        Authorization: `Bearer ${(vierge.body as { accessToken: string }).accessToken}`,
      };

      const repas = await request(app.getHttpServer())
        .post(`${API_ROOT}/meals`)
        .set(entetes)
        .send({ mealType: 'lunch', mealDate: '2026-12-08' })
        .expect(201);

      const refus = await request(app.getHttpServer())
        .post(`${API_ROOT}/meals/${(repas.body as { id: string }).id}/images`)
        .set(entetes)
        .attach('file', pngReel(), { filename: 'photo.png', contentType: 'image/png' })
        .expect(403);

      // Le message doit nommer le consentement ET la route qui le repare : un
      // refus que le client ne sait pas corriger est un cul-de-sac.
      const message = JSON.stringify(refus.body);
      expect(message).toContain('photo_storage');
      expect(message).toContain('users/me/consents');
    });

    it('le RETRAIT prend effet immediatement, sans reconnexion', async () => {
      const repas = (await creerRepas()).id;

      // Accorde par `creerCompte` : l'envoi passe.
      await envoyerPhoto(repas, pngReel());

      await retirer(alice, 'photo_storage');

      // Meme jeton, meme repas : c'est l'etat du journal qui decide, et il est
      // lu a chaque appel. Un cache ferait survivre l'autorisation au retrait.
      await request(app.getHttpServer())
        .post(`${API_ROOT}/meals/${repas}/images`)
        .set(alice.entetes)
        .attach('file', pngReel(), { filename: 'photo.png', contentType: 'image/png' })
        .expect(403);
    });

    it('le retrait ne SUPPRIME pas les photos deja enregistrees', async () => {
      // « Je ne veux plus que vous stockiez mes photos » et « supprimez celles
      // que vous avez » ne sont pas la meme demande. La seconde a sa propre
      // route, explicite.
      const repas = (await creerRepas()).id;
      const envoyee = await envoyerPhoto(repas, pngReel());
      const imageId = (envoyee.body as { id: string }).id;

      await retirer(alice, 'photo_storage');

      const repasRelu = await lireRepas(repas);
      expect(repasRelu.images.map((i) => i.id)).toContain(imageId);
    });

    it('reaccorder reouvre l envoi', async () => {
      const repas = (await creerRepas()).id;
      await retirer(alice, 'photo_storage');
      await accorder(alice, ['photo_storage']);

      await envoyerPhoto(repas, pngReel());
    });

    afterEach(async () => {
      // Les tests suivants supposent le consentement accorde. Le journal etant
      // en ajout seul, on ne « defait » rien : on ajoute un nouvel acte.
      await accorder(alice, ['photo_storage']);
    });
  });

  // ==========================================================================
  describe('PHOTOS — URL pre-signee de lecture', () => {
    it('emet une URL qui restitue les octets d’origine, sans jeton', async () => {
      const repas = await creerRepas();
      const octets = jpegReel();
      const envoi = await envoyerPhoto(repas.id, octets);
      const photo = envoi.body as ReponsePhoto;

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repas.id}/images/${photo.id}/url`)
        .set(alice.entetes)
        .expect(200);

      const corps = reponse.body as { url: string; expiresInSeconds: number };

      expect(corps.expiresInSeconds).toBeGreaterThan(0);
      expect(corps.url).toContain(stockage.nomDuSeau);

      // Recuperation REELLE par l'URL, sans aucun en-tete d'autorisation :
      // c'est tout l'interet d'une URL pre-signee, et c'est aussi ce qu'elle
      // implique - une fois emise, elle donne acces a la photo.
      const lecture = await fetch(corps.url);

      expect(lecture.status).toBe(200);
      expect(lecture.headers.get('content-type')).toBe('image/jpeg');
      expect(Buffer.from(await lecture.arrayBuffer()).equals(octets)).toBe(true);
    });

    it('refuse une URL non signee sur le meme objet', async () => {
      // Verifie que le seau n'est PAS public : sans la signature, le stockage
      // doit refuser. Si ce test echouait, toutes les photos de tous les
      // utilisateurs seraient lisibles par quiconque devine une cle.
      const repas = await creerRepas();
      const envoi = await envoyerPhoto(repas.id, pngReel());
      const photo = envoi.body as ReponsePhoto;

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repas.id}/images/${photo.id}/url`)
        .set(alice.entetes)
        .expect(200);

      const signee = new URL((reponse.body as { url: string }).url);
      const nue = `${signee.origin}${signee.pathname}`;

      const lecture = await fetch(nue);
      expect(lecture.status).toBeGreaterThanOrEqual(400);
    });

    it('renvoie 404 pour une photo d’un AUTRE repas du meme utilisateur', async () => {
      // Le filtre porte sur le COUPLE (id, meal_id). Sans cela, l'identifiant
      // d'une photo suffirait a la lire depuis n'importe quel repas.
      const premier = await creerRepas();
      const second = await creerRepas();
      const envoi = await envoyerPhoto(premier.id, pngReel());
      const photo = envoi.body as ReponsePhoto;

      await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${second.id}/images/${photo.id}/url`)
        .set(alice.entetes)
        .expect(404);
    });
  });

  // ==========================================================================
  describe('SUPPRESSION — la base ET le seau', () => {
    it('supprime la ligne PUIS l’objet d’une photo', async () => {
      const repas = await creerRepas();
      const envoi = await envoyerPhoto(repas.id, jpegReel());
      const photo = envoi.body as ReponsePhoto;
      const cle = await cleDeStockage(photo.id);

      expect(await stockage.decrire(cle)).not.toBeNull();

      await request(app.getHttpServer())
        .delete(`${API_ROOT}/meals/${repas.id}/images/${photo.id}`)
        .set(alice.entetes)
        .expect(204);

      // Les DEUX systemes, pas seulement la base.
      const restantes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM meal_images WHERE id = $1`,
        [photo.id],
      );
      expect(restantes[0]?.n).toBe('0');
      expect(await stockage.decrire(cle)).toBeNull();
    });

    it('supprime le repas MEME SI le seau refuse une de ses cles', async () => {
      // L'inverse du test precedent, et le cas qui decide de l'ordre des deux
      // systemes : le stockage refuse, et la suppression doit aboutir quand
      // meme.
      //
      // Si la suppression de l'objet commandait celle de la ligne, une cle
      // devenue invalide rendrait le repas INDESTRUCTIBLE - l'utilisateur ne
      // pourrait plus effacer ses propres donnees a cause d'un incident de
      // stockage. L'objet orphelin est le moindre mal, et il est journalise.
      //
      // La cle est posee directement en base : l'API ne peut pas en produire
      // une que le seau refuse, puisque c'est elle qui les fabrique. MinIO
      // rejette celle-ci avec une 400 (`XMinioInvalidResourceName`), a cause
      // du « .. » qu'elle contient.
      const repas = await creerRepas();
      const valide = await envoyerPhoto(repas.id, jpegReel());
      const cleValide = await cleDeStockage((valide.body as ReponsePhoto).id);

      await dataSource.query(
        `INSERT INTO meal_images (meal_id, storage_key, mime_type, file_size)
              VALUES ($1, $2, 'image/png', 1024)`,
        [repas.id, `meals/${repas.id}/../../refusee.png`],
      );

      await request(app.getHttpServer())
        .delete(`${API_ROOT}/meals/${repas.id}`)
        .set(alice.entetes)
        .expect(204);

      // Le repas et ses deux lignes de photo ont bien disparu.
      const restes = await dataSource.query<{ repas: string; images: string }[]>(
        `SELECT (SELECT count(*) FROM meals       WHERE id      = $1) AS repas,
                (SELECT count(*) FROM meal_images WHERE meal_id = $1) AS images`,
        [repas.id],
      );
      expect(restes[0]).toEqual({ repas: '0', images: '0' });

      // Et l'objet dont la cle etait valide a tout de meme ete retire : l'echec
      // sur l'une n'a pas interrompu le menage des autres.
      expect(await stockage.decrire(cleValide)).toBeNull();
    });

    it('supprime un repas, ses aliments, ses photos ET les objets du seau', async () => {
      // LE test de cette etape. `ON DELETE CASCADE` efface les lignes mais ne
      // sait rien du stockage : les cles sont donc relevees AVANT la
      // suppression, sinon chaque photo resterait dans le seau pour toujours,
      // sans que rien ne permette de la retrouver.
      const repas = await creerRepas();
      await ajouterAliment(repas.id, '100.00');
      const photos = await Promise.all([
        envoyerPhoto(repas.id, jpegReel()),
        envoyerPhoto(repas.id, pngReel()),
      ]);
      const cles = await Promise.all(
        photos.map(async (envoi) => cleDeStockage((envoi.body as ReponsePhoto).id)),
      );

      for (const cle of cles) {
        expect(await stockage.decrire(cle)).not.toBeNull();
      }

      await request(app.getHttpServer())
        .delete(`${API_ROOT}/meals/${repas.id}`)
        .set(alice.entetes)
        .expect(204);

      const restes = await dataSource.query<{ repas: string; items: string; images: string }[]>(
        `SELECT (SELECT count(*) FROM meals       WHERE id      = $1) AS repas,
                (SELECT count(*) FROM meal_items  WHERE meal_id = $1) AS items,
                (SELECT count(*) FROM meal_images WHERE meal_id = $1) AS images`,
        [repas.id],
      );
      expect(restes[0]).toEqual({ repas: '0', items: '0', images: '0' });

      for (const cle of cles) {
        expect(await stockage.decrire(cle)).toBeNull();
      }

      await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repas.id}`)
        .set(alice.entetes)
        .expect(404);
    });

    it('renvoie 404 a la seconde suppression du meme repas', async () => {
      const repas = await creerRepas();

      await request(app.getHttpServer())
        .delete(`${API_ROOT}/meals/${repas.id}`)
        .set(alice.entetes)
        .expect(204);

      await request(app.getHttpServer())
        .delete(`${API_ROOT}/meals/${repas.id}`)
        .set(alice.entetes)
        .expect(404);
    });
  });

  // ==========================================================================
  describe('CYCLE DE VIE — ce que « confirme » rend impossible', () => {
    it('passe de draft a confirmed, et devient non modifiable', async () => {
      const repas = await creerRepas();
      await ajouterAliment(repas.id, '100.00');

      const reponse = await request(app.getHttpServer())
        .patch(`${API_ROOT}/meals/${repas.id}/status`)
        .set(alice.entetes)
        .send({ status: MealStatus.Confirmed })
        .expect(200);

      const confirme = reponse.body as ReponseRepas;
      expect(confirme.status).toBe(MealStatus.Confirmed);
      expect(confirme.editable).toBe(false);
      // Le contenu est conserve : confirmer ne vide pas le repas.
      expect(confirme.totals.calories).toBe('200.00');
    });

    it('passe de draft a discarded, en conservant la trace', async () => {
      // `discarded` n'est pas une suppression : l'etape 8 a besoin de la trace
      // pour son historique des analyses.
      const repas = await creerRepas();

      const reponse = await request(app.getHttpServer())
        .patch(`${API_ROOT}/meals/${repas.id}/status`)
        .set(alice.entetes)
        .send({ status: MealStatus.Discarded })
        .expect(200);

      expect((reponse.body as ReponseRepas).status).toBe(MealStatus.Discarded);

      await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repas.id}`)
        .set(alice.entetes)
        .expect(200);
    });

    describe('un repas confirme refuse toute modification', () => {
      let fige: ReponseRepas;
      let alimentDuFige: ReponseAliment;
      let photoDuFige: ReponsePhoto;

      beforeAll(async () => {
        fige = await creerRepas();
        alimentDuFige = await ajouterAliment(fige.id, '100.00');
        photoDuFige = (await envoyerPhoto(fige.id, pngReel())).body as ReponsePhoto;

        await request(app.getHttpServer())
          .patch(`${API_ROOT}/meals/${fige.id}/status`)
          .set(alice.entetes)
          .send({ status: MealStatus.Confirmed })
          .expect(200);
      });

      it('409 pour modifier le repas', async () => {
        await request(app.getHttpServer())
          .patch(`${API_ROOT}/meals/${fige.id}`)
          .set(alice.entetes)
          .send({ description: 'change' })
          .expect(409);
      });

      it('409 pour ajouter un aliment', async () => {
        await request(app.getHttpServer())
          .post(`${API_ROOT}/meals/${fige.id}/items`)
          .set(alice.entetes)
          .send({ foodItemId: idAliment, quantityG: '10.00' })
          .expect(409);
      });

      it('409 pour changer une quantite', async () => {
        await request(app.getHttpServer())
          .patch(`${API_ROOT}/meals/${fige.id}/items/${alimentDuFige.id}`)
          .set(alice.entetes)
          .send({ quantityG: '10.00' })
          .expect(409);
      });

      it('409 pour retirer un aliment', async () => {
        await request(app.getHttpServer())
          .delete(`${API_ROOT}/meals/${fige.id}/items/${alimentDuFige.id}`)
          .set(alice.entetes)
          .expect(409);
      });

      it('409 pour ajouter une photo', async () => {
        await envoyerPhoto(fige.id, pngReel(), { attendu: 409 });
      });

      it('409 pour supprimer une photo', async () => {
        await request(app.getHttpServer())
          .delete(`${API_ROOT}/meals/${fige.id}/images/${photoDuFige.id}`)
          .set(alice.entetes)
          .expect(409);
      });

      it('409 pour changer encore de statut', async () => {
        // La transition est conditionnelle en BASE, pas seulement verifiee :
        // l'UPDATE porte `status IN (...)` dans son WHERE et le nombre de
        // lignes affectees est teste. Deux confirmations simultanees ne
        // passeraient donc pas toutes les deux.
        await request(app.getHttpServer())
          .patch(`${API_ROOT}/meals/${fige.id}/status`)
          .set(alice.entetes)
          .send({ status: MealStatus.Discarded })
          .expect(409);
      });

      it('mais la LECTURE reste possible', async () => {
        const reponse = await request(app.getHttpServer())
          .get(`${API_ROOT}/meals/${fige.id}`)
          .set(alice.entetes)
          .expect(200);

        const detail = reponse.body as ReponseRepasDetaille;
        expect(detail.items).toHaveLength(1);
        expect(detail.images).toHaveLength(1);
      });

      it('et la SUPPRESSION du repas reste possible', async () => {
        // Volontaire : un repas confirme par erreur doit pouvoir etre retire.
        // C'est le seul recours, puisqu'il n'y a pas de reouverture - laquelle
        // demanderait de decider du sort des resumes quotidiens deja calcules.
        const jetable = await creerRepas();
        await request(app.getHttpServer())
          .patch(`${API_ROOT}/meals/${jetable.id}/status`)
          .set(alice.entetes)
          .send({ status: MealStatus.Confirmed })
          .expect(200);

        await request(app.getHttpServer())
          .delete(`${API_ROOT}/meals/${jetable.id}`)
          .set(alice.entetes)
          .expect(204);
      });
    });

    it.each([MealStatus.Draft, MealStatus.Analyzing, MealStatus.PendingConfirmation] as const)(
      'refuse le statut « %s », pose par le serveur',
      async (status) => {
        const repas = await creerRepas();

        await request(app.getHttpServer())
          .patch(`${API_ROOT}/meals/${repas.id}/status`)
          .set(alice.entetes)
          .send({ status })
          .expect(400);
      },
    );
  });

  // ==========================================================================
  describe('MODIFICATION — PATCH conserve les champs absents', () => {
    it('ne change que le champ fourni', async () => {
      const repas = await request(app.getHttpServer())
        .post(`${API_ROOT}/meals`)
        .set(alice.entetes)
        .send({ mealType: MealType.Lunch, mealDate: AUJOURDHUI, description: 'Initiale' })
        .expect(201);

      const avant = repas.body as ReponseRepas;

      const reponse = await request(app.getHttpServer())
        .patch(`${API_ROOT}/meals/${avant.id}`)
        .set(alice.entetes)
        .send({ mealType: MealType.Snack })
        .expect(200);

      const apres = reponse.body as ReponseRepas;

      expect(apres.mealType).toBe(MealType.Snack);
      // Les deux autres champs survivent : c'est la difference avec le PUT du
      // profil de l'etape 5, ou un champ absent signifie « effacé ».
      expect(apres.description).toBe('Initiale');
      expect(apres.mealDate).toBe(avant.mealDate);
    });

    it('efface la description avec une chaine vide', async () => {
      const repas = await request(app.getHttpServer())
        .post(`${API_ROOT}/meals`)
        .set(alice.entetes)
        .send({ mealType: MealType.Lunch, mealDate: AUJOURDHUI, description: 'A effacer' })
        .expect(201);

      const reponse = await request(app.getHttpServer())
        .patch(`${API_ROOT}/meals/${(repas.body as ReponseRepas).id}`)
        .set(alice.entetes)
        .send({ description: '' })
        .expect(200);

      // `null` et non chaine vide : les deux sont identiques a l'affichage mais
      // se distinguent dans toute requete `IS NULL`.
      expect((reponse.body as ReponseRepas).description).toBeNull();
    });

    it('change la date du repas', async () => {
      const repas = await creerRepas();
      const hier = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

      const reponse = await request(app.getHttpServer())
        .patch(`${API_ROOT}/meals/${repas.id}`)
        .set(alice.entetes)
        .send({ mealDate: hier })
        .expect(200);

      expect((reponse.body as ReponseRepas).mealDate).toBe(hier);
    });

    it('refuse une date future a la MODIFICATION, comme a la creation', async () => {
      // La verification de date vit dans le service, pas dans le DTO : le
      // format seul ne dit pas si la date est plausible. Elle doit donc etre
      // rejouee au PATCH, et pas seulement au POST - sinon une date refusee a
      // la creation passerait par une modification.
      const repas = await creerRepas();
      const futur = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

      const reponse = await request(app.getHttpServer())
        .patch(`${API_ROOT}/meals/${repas.id}`)
        .set(alice.entetes)
        .send({ mealDate: futur })
        .expect(400);

      expect(JSON.stringify(reponse.body)).toMatch(/futur/);

      // Et la date d'origine est intacte.
      const apres = await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repas.id}`)
        .set(alice.entetes)
        .expect(200);

      expect((apres.body as ReponseRepas).mealDate).toBe(repas.mealDate);
    });

    it('un PATCH vide ne touche pas a updated_at', async () => {
      const repas = await creerRepas();

      const reponse = await request(app.getHttpServer())
        .patch(`${API_ROOT}/meals/${repas.id}`)
        .set(alice.entetes)
        .send({})
        .expect(200);

      expect((reponse.body as ReponseRepas).updatedAt).toBe(repas.updatedAt);
    });
  });

  // ==========================================================================
  describe('HISTORIQUE — filtres et pagination', () => {
    const DATES = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'] as const;
    let historique: { entetes: { Authorization: string } };

    beforeAll(async () => {
      // Un compte dedie : les autres blocs creent des repas a la date du jour,
      // et un compteur partage dependrait de l'ordre d'execution.
      historique = await creerCompte('historique');

      for (const [index, mealDate] of DATES.entries()) {
        await request(app.getHttpServer())
          .post(`${API_ROOT}/meals`)
          .set(historique.entetes)
          .send({
            mealType: index % 2 === 0 ? MealType.Lunch : MealType.Dinner,
            mealDate,
          })
          .expect(201);
      }
    });

    async function lister(parametres = ''): Promise<{
      items: readonly ReponseRepas[];
      total: number;
      limit: number;
      offset: number;
    }> {
      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/meals?${parametres}`)
        .set(historique.entetes)
        .expect(200);

      return reponse.body as {
        items: readonly ReponseRepas[];
        total: number;
        limit: number;
        offset: number;
      };
    }

    it('renvoie les repas du plus recent au plus ancien', async () => {
      const page = await lister('limit=100');
      const dates = page.items.map((repas) => repas.mealDate);

      expect(page.total).toBe(DATES.length);
      expect(dates).toEqual([...DATES].reverse());
    });

    it('applique la taille de page par defaut', async () => {
      const page = await lister();
      expect(page.limit).toBe(20);
      expect(page.offset).toBe(0);
    });

    it('renvoie le total independamment du decalage', async () => {
      // `count(*) OVER ()` compte les lignes APRES le filtre et AVANT la
      // limite : c'est le total, obtenu sans seconde requete.
      const premiere = await lister('limit=3&offset=0');
      const seconde = await lister('limit=3&offset=3');

      expect(premiere.total).toBe(DATES.length);
      expect(seconde.total).toBe(DATES.length);
      expect(premiere.items).toHaveLength(3);
      expect(seconde.items).toHaveLength(2);
    });

    it('ne repete ni n’omet aucun repas d’une page a l’autre', async () => {
      // Le vrai risque de la pagination par decalage : un tri non
      // deterministe. Le tri final sur `id` existe pour cela.
      const [a, b] = await Promise.all([lister('limit=3&offset=0'), lister('limit=3&offset=3')]);
      const identifiants = [...a.items, ...b.items].map((repas) => repas.id);

      expect(identifiants).toHaveLength(DATES.length);
      expect(new Set(identifiants).size).toBe(DATES.length);
    });

    it('filtre par intervalle de dates, bornes INCLUSES', async () => {
      const page = await lister('from=2026-11-02&to=2026-11-04&limit=100');

      expect(page.total).toBe(3);
      expect(page.items.map((repas) => repas.mealDate)).toEqual([
        '2026-11-04',
        '2026-11-03',
        '2026-11-02',
      ]);
    });

    it('filtre par type de repas', async () => {
      const page = await lister(`mealType=${MealType.Lunch}&limit=100`);

      expect(page.total).toBe(3);
      for (const repas of page.items) {
        expect(repas.mealType).toBe(MealType.Lunch);
      }
    });

    it('filtre par statut', async () => {
      const page = await lister(`status=${MealStatus.Draft}&limit=100`);
      expect(page.total).toBe(DATES.length);

      const confirmes = await lister(`status=${MealStatus.Confirmed}&limit=100`);
      expect(confirmes.total).toBe(0);
    });

    it('renvoie une page vide, et non 404, pour un intervalle sans repas', async () => {
      const page = await lister('from=2020-01-01&to=2020-12-31');

      expect(page.items).toEqual([]);
      expect(page.total).toBe(0);
    });

    it('refuse un intervalle vide', async () => {
      await request(app.getHttpServer())
        .get(`${API_ROOT}/meals?from=2026-11-05&to=2026-11-01`)
        .set(historique.entetes)
        .expect(400);
    });

    it.each(['limit=0', 'limit=101', 'offset=-1', 'from=01-11-2026', 'page=2'] as const)(
      'renvoie 400 pour « ?%s »',
      async (parametres) => {
        await request(app.getHttpServer())
          .get(`${API_ROOT}/meals?${parametres}`)
          .set(historique.entetes)
          .expect(400);
      },
    );
  });

  // ==========================================================================
  describe('CLOISONNEMENT — ce que Bob ne peut pas atteindre chez Alice', () => {
    let repasDAlice: ReponseRepas;
    let alimentDAlice: ReponseAliment;
    let photoDAlice: ReponsePhoto;

    beforeAll(async () => {
      repasDAlice = await creerRepas();
      alimentDAlice = await ajouterAliment(repasDAlice.id, '100.00');
      photoDAlice = (await envoyerPhoto(repasDAlice.id, pngReel())).body as ReponsePhoto;
    });

    // Chaque route est eprouvee avec le jeton de Bob. La reponse attendue est
    // 404 et non 403 : un 403 confirmerait a Bob que l'identifiant existe, ce
    // qui est deja une information qu'il ne doit pas obtenir.
    it('404 pour lire le repas', async () => {
      await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repasDAlice.id}`)
        .set(bob.entetes)
        .expect(404);
    });

    it('404 pour modifier le repas', async () => {
      await request(app.getHttpServer())
        .patch(`${API_ROOT}/meals/${repasDAlice.id}`)
        .set(bob.entetes)
        .send({ description: 'intrusion' })
        .expect(404);
    });

    it('404 pour changer son statut', async () => {
      await request(app.getHttpServer())
        .patch(`${API_ROOT}/meals/${repasDAlice.id}/status`)
        .set(bob.entetes)
        .send({ status: MealStatus.Confirmed })
        .expect(404);
    });

    it('404 pour le supprimer', async () => {
      await request(app.getHttpServer())
        .delete(`${API_ROOT}/meals/${repasDAlice.id}`)
        .set(bob.entetes)
        .expect(404);
    });

    it('404 pour lister ses aliments', async () => {
      await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repasDAlice.id}/items`)
        .set(bob.entetes)
        .expect(404);
    });

    it('404 pour y ajouter un aliment', async () => {
      await request(app.getHttpServer())
        .post(`${API_ROOT}/meals/${repasDAlice.id}/items`)
        .set(bob.entetes)
        .send({ foodItemId: idAliment, quantityG: '10.00' })
        .expect(404);
    });

    it('404 pour changer la quantite d’un de ses aliments', async () => {
      await request(app.getHttpServer())
        .patch(`${API_ROOT}/meals/${repasDAlice.id}/items/${alimentDAlice.id}`)
        .set(bob.entetes)
        .send({ quantityG: '10.00' })
        .expect(404);
    });

    it('404 pour retirer un de ses aliments', async () => {
      await request(app.getHttpServer())
        .delete(`${API_ROOT}/meals/${repasDAlice.id}/items/${alimentDAlice.id}`)
        .set(bob.entetes)
        .expect(404);
    });

    it('404 pour lister ses photos', async () => {
      await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repasDAlice.id}/images`)
        .set(bob.entetes)
        .expect(404);
    });

    it('404 pour y envoyer une photo', async () => {
      await request(app.getHttpServer())
        .post(`${API_ROOT}/meals/${repasDAlice.id}/images`)
        .set(bob.entetes)
        .attach('file', pngReel(), { filename: 'p.png', contentType: 'image/png' })
        .expect(404);
    });

    it('404 pour obtenir l’URL d’une de ses photos', async () => {
      // Le plus important du bloc : si cette route fuitait, Bob obtiendrait une
      // URL lisible sans jeton vers la photo d'un repas d'Alice. Le §9 impose
      // que les photos soient protegees.
      await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repasDAlice.id}/images/${photoDAlice.id}/url`)
        .set(bob.entetes)
        .expect(404);
    });

    it('404 pour supprimer une de ses photos', async () => {
      await request(app.getHttpServer())
        .delete(`${API_ROOT}/meals/${repasDAlice.id}/images/${photoDAlice.id}`)
        .set(bob.entetes)
        .expect(404);
    });

    it('et l’historique de Bob ne contient rien d’Alice', async () => {
      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/meals?limit=100`)
        .set(bob.entetes)
        .expect(200);

      const page = reponse.body as { items: readonly ReponseRepas[]; total: number };
      expect(page.total).toBe(0);
      expect(page.items).toEqual([]);
    });

    it('le repas et la photo d’Alice sont restes intacts', async () => {
      // Verifie qu'aucune des douze tentatives n'a eu d'effet de bord. Un 404
      // rendu APRES avoir modifie la ligne serait le pire des cas.
      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repasDAlice.id}`)
        .set(alice.entetes)
        .expect(200);

      const detail = reponse.body as ReponseRepasDetaille;
      expect(detail.description).toBeNull();
      expect(detail.status).toBe(MealStatus.Draft);
      expect(detail.items).toHaveLength(1);
      expect(detail.images).toHaveLength(1);
      expect(detail.totals.calories).toBe('200.00');
    });
  });

  // ==========================================================================
  describe('IDENTIFIANTS ET CAS LIMITES', () => {
    // LE VERBE COMPTE, et ce test l'a appris a ses depens.
    //
    // Il employait `GET` partout, et `GET /meals/<uuid>/items/pas-un-uuid`
    // rendait 404 au lieu de 400. Ce n'etait pas un defaut du `ParseUUIDPipe` :
    // il n'existe AUCUNE route `GET /meals/:mealId/items/:itemId`. Seuls
    // `PATCH` et `DELETE` acceptent un identifiant d'aliment, parce que la
    // liste des aliments est renvoyee d'un bloc - par la collection et par la
    // fiche detaillee du repas - et qu'une lecture unitaire n'aurait aucun
    // usage. Nest ne trouvait donc pas de route, et repondait 404 AVANT tout
    // pipe.
    //
    // Chaque cas porte donc son verbe, celui que la route accepte reellement.
    it.each([
      ['get', 'meals/pas-un-uuid'],
      ['delete', `meals/${randomUUID()}/items/pas-un-uuid`],
      ['patch', `meals/${randomUUID()}/items/pas-un-uuid`],
      ['get', 'meals/pas-un-uuid/images'],
      ['get', `meals/${randomUUID()}/images/pas-un-uuid/url`],
      ['delete', `meals/${randomUUID()}/images/pas-un-uuid`],
    ] as const)('renvoie 400 pour l’identifiant mal forme de « %s /%s »', async (verbe, chemin) => {
      // Sans `ParseUUIDPipe`, la valeur atteindrait PostgreSQL et produirait
      // une 500 (SQLSTATE 22P02) la ou un 400 est la bonne reponse.
      await request(app.getHttpServer())
        [verbe](`${API_ROOT}/${chemin}`)
        .set(alice.entetes)
        .expect(400);
    });

    it('il n’existe pas de lecture unitaire d’un aliment', async () => {
      // Documente l'absence constatee ci-dessus, pour qu'on ne la prenne pas
      // pour un oubli. Un repas bien forme, un aliment bien forme : la reponse
      // reste 404, parce que la route n'existe pas.
      const repas = await creerRepas();
      const aliment = await ajouterAliment(repas.id, '100.00');

      await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${repas.id}/items/${aliment.id}`)
        .set(alice.entetes)
        .expect(404);
    });

    it('renvoie 404 pour un repas bien forme mais inexistant', async () => {
      await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${randomUUID()}`)
        .set(alice.entetes)
        .expect(404);
    });

    it('renvoie 404 pour un aliment absent du repas', async () => {
      const repas = await creerRepas();

      await request(app.getHttpServer())
        .patch(`${API_ROOT}/meals/${repas.id}/items/${randomUUID()}`)
        .set(alice.entetes)
        .send({ quantityG: '10.00' })
        .expect(404);
    });

    it('renvoie 404 pour un aliment appartenant a un AUTRE repas', async () => {
      const premier = await creerRepas();
      const second = await creerRepas();
      const aliment = await ajouterAliment(premier.id, '100.00');

      await request(app.getHttpServer())
        .delete(`${API_ROOT}/meals/${second.id}/items/${aliment.id}`)
        .set(alice.entetes)
        .expect(404);

      // Et la ligne est toujours dans son repas d'origine.
      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/meals/${premier.id}/items`)
        .set(alice.entetes)
        .expect(200);

      expect(reponse.body as ReponseAliment[]).toHaveLength(1);
    });

    it('la taille maximale de fichier est la MEME que celle du CHECK', async () => {
      // Les constantes de l'API et de la base doivent coincider. Si elles
      // divergeaient, la base refuserait un fichier que l'API a accepte, et
      // l'utilisateur recevrait une 500.
      const lignes = await dataSource.query<{ definition: string }[]>(
        `SELECT pg_get_constraintdef(oid) AS definition
           FROM pg_constraint
          WHERE conname = 'ck_meal_images_file_size'`,
      );

      expect(lignes[0]?.definition).toContain(String(MEAL_IMAGE_MAX_FILE_SIZE));
    });
  });
  /**
   * CHEMINS D'ERREUR DU SERVICE DE STOCKAGE
   *
   * Les tests ci-dessus exercent le stockage par l'API, donc uniquement quand
   * tout va bien. Trois comportements du service ne sont pourtant promis que
   * pour le cas ou ca va mal, et n'etaient verifies par rien :
   *
   *  - `supprimerPlusieurs` ne s'arrete pas a la premiere erreur ;
   *  - `decrire` distingue « objet absent » (qui rend `null`) de « le stockage
   *    a refuse ou est injoignable » (qui doit remonter) ;
   *  - `creerLeSeauSiAbsent` cree reellement le seau, et pas seulement quand il
   *    existe deja - c'est ce que fait `npm run storage:init` sur une machine
   *    neuve.
   *
   * Aucune de ces pannes n'est simulee : elles sont provoquees sur le vrai
   * MinIO, en lui envoyant respectivement une cle qu'il refuse, un mauvais
   * secret, et un port ou personne n'ecoute. Un faux client qui leverait
   * l'erreur que j'attends ne prouverait que ce que j'ai moi-meme ecrit.
   */
  describe("Service de stockage - chemins d'erreur", () => {
    /** Construit un second service, sur une configuration modifiee. */
    function serviceAvec(remplacements: Partial<AppConfiguration['storage']>): StorageService {
      return new StorageService({
        ...configuration,
        storage: { ...configuration.storage, ...remplacements },
      });
    }

    it('supprimerPlusieurs supprime les cles valides MALGRE une cle refusee', async () => {
      // MinIO refuse cette cle avec une 400 (`XMinioInvalidObjectName`). Elle
      // est placee ENTRE deux cles valides : si la methode s'arretait a la
      // premiere erreur, la troisieme survivrait.
      const refusee = 'x'.repeat(2000);
      const premiere = stockage.construireCle(randomUUID(), 'png');
      const derniere = stockage.construireCle(randomUUID(), 'png');
      const octets = pngReel();

      await stockage.deposer(premiere, octets, 'image/png');
      await stockage.deposer(derniere, octets, 'image/png');

      const echecs = await stockage.supprimerPlusieurs([premiere, refusee, derniere]);

      expect(echecs).toEqual([refusee]);
      expect(await stockage.decrire(premiere)).toBeNull();
      expect(await stockage.decrire(derniere)).toBeNull();
    });

    it('decrire remonte une erreur de droits au lieu de la confondre avec une absence', async () => {
      // Mauvais secret : MinIO repond 403. Rendre `null` ici serait le pire des
      // comportements - l'appelant conclurait que la photo n'existe pas, et
      // l'etape 8 traiterait une analyse comme impossible alors que l'objet est
      // bien la.
      const malAuthentifie = serviceAvec({ secretKey: 'mauvais-secret-volontairement' });

      try {
        await expect(malAuthentifie.decrire('meals/peu-importe/objet.png')).rejects.toThrow();
      } finally {
        malAuthentifie.onModuleDestroy();
      }
    });

    it("decrire remonte aussi une panne reseau, qui n'est pas une erreur S3", async () => {
      // Port ou personne n'ecoute : le SDK leve une `Error` ordinaire, sans
      // `$metadata`. Ce n'est donc PAS une `S3ServiceException`, et le test
      // verifie que la detection d'absence ne l'avale pas pour autant.
      const injoignable = serviceAvec({ endpoint: 'http://127.0.0.1:9199' });

      try {
        await expect(injoignable.decrire('meals/peu-importe/objet.png')).rejects.toThrow(
          /ECONNREFUSED/,
        );
      } finally {
        injoignable.onModuleDestroy();
      }
    });

    it('creerLeSeauSiAbsent ne cree RIEN si le stockage refuse les droits', async () => {
      // Avec un mauvais secret, MinIO repond 403 a la verification d'existence.
      // Conclure « le seau n'existe pas » et tenter de le creer serait doublement
      // faux : la creation echouerait aussi, et le message parlerait de creation
      // alors que le probleme est l'authentification. L'erreur remonte donc
      // telle quelle.
      const malAuthentifie = serviceAvec({ secretKey: 'mauvais-secret-volontairement' });

      try {
        await expect(malAuthentifie.creerLeSeauSiAbsent()).rejects.toThrow();
      } finally {
        malAuthentifie.onModuleDestroy();
      }
    });

    it("creerLeSeauSiAbsent cree le seau, puis signale qu'il existe deja", async () => {
      // Le seau de la suite existe depuis `beforeAll`, donc seul le cas « deja
      // present » y est joue. Un nom propre a cette execution permet de jouer
      // les deux, dans l'ordre.
      const seau = `essai-seau-${MARQUE}`;
      const service = serviceAvec({ bucket: seau });

      // Le menage est fait par le test lui-meme, avec le SDK directement :
      // supprimer un seau est une operation d'administration, et l'ajouter au
      // service de production lui donnerait un privilege dont il n'a aucun
      // besoin - c'est exactement ce que le commentaire de la methode explique.
      const administration = new S3Client({
        endpoint: configuration.storage.endpoint,
        region: configuration.storage.region,
        forcePathStyle: configuration.storage.forcePathStyle,
        credentials: {
          accessKeyId: configuration.storage.accessKey,
          secretAccessKey: configuration.storage.secretKey,
        },
      });

      try {
        expect(await service.creerLeSeauSiAbsent()).toBe(true);
        expect(await service.creerLeSeauSiAbsent()).toBe(false);
        expect(service.nomDuSeau).toBe(seau);
      } finally {
        service.onModuleDestroy();
        await administration.send(new DeleteBucketCommand({ Bucket: seau }));
        administration.destroy();
      }
    });
  });
});
