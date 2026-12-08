import type { Server } from 'node:http';
import { type INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import type { HealthResponseDto } from '../src/health/dto/health-response.dto.js';
import {
  API_DEFAULT_VERSION,
  API_GLOBAL_PREFIX,
  SWAGGER_PATH,
} from '../src/config/configuration.js';

/**
 * Tests de bout en bout de l'etape 1.
 *
 * PERIMETRE
 * Verifier que l'application demarre reellement, que le prefixe et la version
 * de l'API sont appliques, que l'endpoint de supervision respecte le contrat
 * publie, et que Swagger est servi.
 *
 * NOTE SUR LA FIDELITE DU TEST
 * `Test.createTestingModule` ne passe pas par `src/main.ts`. Le prefixe, le
 * versionnement, la validation et Swagger doivent donc etre reappliques ici a
 * l'identique. Cette duplication est assumee, mais c'est un risque de derive
 * reconnu : si `main.ts` change, ce fichier doit changer aussi. Les constantes
 * partagees sont importees depuis la configuration precisement pour limiter
 * cette derive.
 */
describe('Application (e2e) — etape 1', () => {
  let app: INestApplication<Server>;

  /** Racine des routes versionnees, par exemple « /api/v1 ». */
  const apiRoot = `/${API_GLOBAL_PREFIX}/v${API_DEFAULT_VERSION}`;

  /** Minimum attendu d'un document OpenAPI, pour un typage sans `any`. */
  interface OpenApiDocument {
    openapi: string;
    paths: Record<string, unknown>;
  }

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<INestApplication<Server>>({ logger: false });

    app.setGlobalPrefix(API_GLOBAL_PREFIX);
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: API_DEFAULT_VERSION });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );

    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('SmartNutri AI — API').setVersion('0.1.0').build(),
    );
    SwaggerModule.setup(SWAGGER_PATH, app, document);

    await app.init();
  });

  afterAll(async () => {
    // Sans fermeture explicite, Jest signale des handles ouverts et le
    // processus de test ne se termine pas.
    await app?.close();
  });

  describe('Demarrage', () => {
    it("l'application s'initialise sans erreur", () => {
      expect(app).toBeDefined();
    });
  });

  describe(`GET ${apiRoot}/health — scenario normal`, () => {
    it('repond 200 avec le contrat attendu', async () => {
      const response = await request(app.getHttpServer()).get(`${apiRoot}/health`).expect(200);
      const body = response.body as HealthResponseDto;

      expect(body).toMatchObject({
        status: 'ok',
        service: 'smartnutri-backend',
        // Depuis l'etape 2, PostgreSQL est reellement interroge par un
        // SELECT 1 : un statut « ok » prouve que la base repond.
        dependencies: { database: 'ok' },
      });
      expect(typeof body.version).toBe('string');
      expect(typeof body.uptimeSeconds).toBe('number');
      expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
    });

    it('renvoie du JSON', async () => {
      await request(app.getHttpServer())
        .get(`${apiRoot}/health`)
        .expect('Content-Type', /application\/json/);
    });

    it("n'expose aucune donnee sensible", async () => {
      const response = await request(app.getHttpServer()).get(`${apiRoot}/health`);
      const serialized = JSON.stringify(response.body).toLowerCase();

      // « database » est desormais une CLE legitime de la reponse. On
      // verifie donc qu'aucune VALEUR de connexion ne fuit : ni hote, ni
      // port, ni nom de base, ni identifiant.
      for (const forbidden of [
        'password',
        'secret',
        'token',
        'cors',
        'smartnutri_test',
        'smartnutri_dev',
        'localhost',
        '5432',
      ]) {
        expect(serialized).not.toContain(forbidden);
      }
    });
  });

  describe('Versionnement et prefixe', () => {
    it('refuse la route sans prefixe ni version', async () => {
      await request(app.getHttpServer()).get('/health').expect(404);
    });

    it('refuse la route prefixee mais non versionnee', async () => {
      await request(app.getHttpServer()).get(`/${API_GLOBAL_PREFIX}/health`).expect(404);
    });

    it("refuse une version d'API inexistante", async () => {
      await request(app.getHttpServer()).get(`/${API_GLOBAL_PREFIX}/v99/health`).expect(404);
    });
  });

  describe('Routes inconnues', () => {
    it('renvoie 404 sur une route inexistante', async () => {
      await request(app.getHttpServer()).get(`${apiRoot}/inexistant`).expect(404);
    });

    it('refuse une methode non declaree sur /health', async () => {
      const response = await request(app.getHttpServer()).post(`${apiRoot}/health`).send({});

      // POST n'est declare sur aucun controleur : Nest renvoie 404, et non 405.
      expect(response.status).toBe(404);
    });
  });

  describe("Format des reponses d'erreur", () => {
    it('normalise une erreur 404 et conserve le chemin COMPLET', async () => {
      const response = await request(app.getHttpServer()).get(`${apiRoot}/inexistant`).expect(404);
      const body = response.body as {
        statusCode: number;
        message: string;
        error: string;
        path: string;
        timestamp: string;
      };

      expect(body.statusCode).toBe(404);
      expect(body.error).toBe('Not Found');
      // Regression : avec `request.url`, le prefixe « /api » etait absent du
      // chemin journalise, rendant les erreurs difficiles a rapprocher des
      // appels reels du client mobile.
      expect(body.path).toBe(`${apiRoot}/inexistant`);
      expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
    });

    it("n'expose aucune pile d'appels ni detail interne", async () => {
      const response = await request(app.getHttpServer()).get(`${apiRoot}/inexistant`);
      const serialized = JSON.stringify(response.body).toLowerCase();

      for (const forbidden of ['stack', 'node_modules', 'at object', '.ts:', '.js:']) {
        expect(serialized).not.toContain(forbidden);
      }
    });
  });

  describe('Documentation Swagger', () => {
    it('sert la page de documentation', async () => {
      await request(app.getHttpServer()).get(`/${SWAGGER_PATH}`).expect(200);
    });

    it('expose un document OpenAPI valide contenant /health', async () => {
      const response = await request(app.getHttpServer()).get(`/${SWAGGER_PATH}-json`).expect(200);
      const document = response.body as OpenApiDocument;

      expect(document.openapi).toMatch(/^3\./);
      expect(Object.keys(document.paths)).toContain(`${apiRoot}/health`);
    });
  });
});
