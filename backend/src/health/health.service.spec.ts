import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { getDataSourceToken } from '@nestjs/typeorm';
import { Test, type TestingModule } from '@nestjs/testing';
import type { DataSource } from 'typeorm';
import { HEALTH_STATUSES } from './dto/health-response.dto.js';
import { HealthService } from './health.service.js';

/**
 * Tests unitaires du service de supervision.
 *
 * APPROCHE
 * `DataSource` est remplace par un double : ces tests ne doivent dependre
 * d'aucune base reelle. La connexion effective a PostgreSQL est verifiee par
 * les tests d'integration (`test/database.e2e-spec.ts`).
 *
 * On teste le contrat de la reponse, pas des valeurs figees : `uptimeSeconds`
 * et `timestamp` changent a chaque execution.
 */
describe('HealthService', () => {
  /** Etat du double de base de donnees, ajustable par chaque test. */
  interface DataSourceStubState {
    isInitialized: boolean;
    behaviour: 'ok' | 'throws' | 'hangs';
  }

  let state: DataSourceStubState;

  /**
   * Construit un double de `DataSource`.
   * Seuls `isInitialized` et `query` sont utilises par le service.
   */
  const createDataSourceStub = (): DataSource =>
    ({
      get isInitialized(): boolean {
        return state.isInitialized;
      },
      query: async (): Promise<unknown> => {
        if (state.behaviour === 'throws') {
          throw new Error('connexion refusee sur 127.0.0.1:5432');
        }
        if (state.behaviour === 'hangs') {
          // Promesse qui ne se resout JAMAIS, et sans minuteur : seul le
          // delai maximal du service peut trancher la course. Aucune
          // horloge n'est donc mesuree par le test.
          return new Promise<never>(() => {
            /* volontairement vide */
          });
        }
        return [{ '1': 1 }];
      },
    }) as unknown as DataSource;

  const createService = async (): Promise<HealthService> => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        HealthService,
        { provide: getDataSourceToken(), useValue: createDataSourceStub() },
      ],
    }).compile();

    return moduleRef.get<HealthService>(HealthService);
  };

  let service: HealthService;

  beforeEach(async () => {
    state = { isInitialized: true, behaviour: 'ok' };
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    service = await createService();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('est correctement instancie', () => {
    expect(service).toBeDefined();
  });

  describe('scenario normal — base joignable', () => {
    it('renvoie le statut « ok »', async () => {
      const health = await service.getHealth();

      expect(health.status).toBe('ok');
      expect(health.dependencies).toEqual({ database: 'ok' });
    });

    it('renvoie tous les champs du contrat', async () => {
      await expect(service.getHealth()).resolves.toEqual({
        status: 'ok',
        service: 'smartnutri-backend',
        version: expect.any(String),
        uptimeSeconds: expect.any(Number),
        timestamp: expect.any(String),
        dependencies: { database: 'ok' },
      });
    });

    it('renvoie un statut faisant partie des valeurs autorisees', async () => {
      expect(HEALTH_STATUSES).toContain((await service.getHealth()).status);
    });
  });

  describe('base de donnees en panne', () => {
    it('renvoie « error » lorsque la requete echoue', async () => {
      state.behaviour = 'throws';
      const health = await service.getHealth();

      expect(health.dependencies).toEqual({ database: 'error' });
      // La dependance la plus degradee determine l'etat global.
      expect(health.status).toBe('error');
    });

    it("renvoie « error » lorsque la source n'est pas initialisee", async () => {
      state.isInitialized = false;

      expect((await service.getHealth()).status).toBe('error');
    });

    it('ne laisse fuir AUCUN detail de connexion dans la reponse', async () => {
      state.behaviour = 'throws';
      const serialized = JSON.stringify(await service.getHealth());

      for (const forbidden of ['127.0.0.1', '5432', 'refusee', 'smartnutri_']) {
        expect(serialized).not.toContain(forbidden);
      }
    });

    it("journalise l'echec cote serveur", async () => {
      const errorSpy = jest.spyOn(Logger.prototype, 'error');
      state.behaviour = 'throws';

      await service.getHealth();

      expect(errorSpy).toHaveBeenCalled();
    });

    it("repond malgre tout, sans lever d'exception", async () => {
      state.behaviour = 'throws';

      await expect(service.getHealth()).resolves.toBeDefined();
    });
  });

  describe('base de donnees qui ne repond plus', () => {
    /**
     * Ce test ne mesure AUCUNE duree, volontairement.
     *
     * Une assertion du type « moins de 5 secondes » depend de la charge de
     * la machine : elle echoue au hasard quand Jest execute plusieurs suites
     * en parallele. Le double renvoie ici une promesse qui ne se resout
     * jamais : si le service n'imposait pas son propre delai maximal, ce
     * test ne se terminerait pas et echouerait par expiration de Jest. La
     * preuve que la borne existe tient donc au seul fait que le test passe.
     */
    it('borne son attente et degrade le statut au lieu de rester bloque', async () => {
      state.behaviour = 'hangs';

      const health = await service.getHealth();

      expect(health.dependencies).toEqual({ database: 'error' });
      expect(health.status).toBe('error');
    }, 10_000);
  });

  describe('cas limites', () => {
    it('renvoie un uptime entier et positif', async () => {
      const { uptimeSeconds } = await service.getHealth();

      expect(Number.isInteger(uptimeSeconds)).toBe(true);
      expect(uptimeSeconds).toBeGreaterThanOrEqual(0);
    });

    it('renvoie un horodatage ISO 8601 en UTC, relisible par Date', async () => {
      const { timestamp } = await service.getHealth();

      expect(timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(new Date(timestamp).toISOString()).toBe(timestamp);
    });
  });

  describe('version applicative', () => {
    it('renvoie la version reelle de package.json, et non une valeur figee', async () => {
      const { version } = await service.getHealth();

      expect(version).toMatch(/^\d+\.\d+\.\d+/);
      expect(version).not.toBe('0.0.0-unknown');
    });

    it('ne depend pas de process.env.npm_package_version', async () => {
      const previous = process.env.npm_package_version;
      delete process.env.npm_package_version;

      try {
        expect((await service.getHealth()).version).not.toBe('0.0.0-unknown');
      } finally {
        if (previous !== undefined) {
          process.env.npm_package_version = previous;
        }
      }
    });
  });

  describe('confidentialite', () => {
    /**
     * Test de non-regression de securite : si quelqu'un ajoute un jour un
     * champ de diagnostic a cet endpoint public, ce test doit echouer.
     */
    it("n'expose aucun champ sensible", async () => {
      const serialized = JSON.stringify(await service.getHealth()).toLowerCase();

      for (const forbidden of ['password', 'secret', 'token', 'database_', 'env', 'hostname']) {
        expect(serialized).not.toContain(forbidden);
      }
    });
  });
});
