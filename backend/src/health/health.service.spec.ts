import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { getDataSourceToken } from '@nestjs/typeorm';
import { Test, type TestingModule } from '@nestjs/testing';
import type { DataSource } from 'typeorm';
import { StorageService } from '../modules/storage/storage.service.js';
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
  /** Etat des doubles, ajustable par chaque test. */
  interface DataSourceStubState {
    isInitialized: boolean;
    behaviour: 'ok' | 'throws' | 'hangs';
    /** Etat du stockage des images, sonde depuis l'etape 13. */
    storageAccessible: boolean;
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

  /**
   * Double de `StorageService` : seule `verifierAcces` est utilisee par la
   * sonde. Un double complet laisserait croire que la supervision depend de
   * tout le stockage, alors qu'elle n'en interroge que la joignabilite.
   */
  const createStorageStub = (): StorageService =>
    ({
      verifierAcces: (): Promise<boolean> => Promise.resolve(state.storageAccessible),
    }) as unknown as StorageService;

  const createService = async (): Promise<HealthService> => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        HealthService,
        { provide: getDataSourceToken(), useValue: createDataSourceStub() },
        { provide: StorageService, useValue: createStorageStub() },
      ],
    }).compile();

    return moduleRef.get<HealthService>(HealthService);
  };

  let service: HealthService;

  beforeEach(async () => {
    state = { isInitialized: true, behaviour: 'ok', storageAccessible: true };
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
      expect(health.dependencies).toEqual({ database: 'ok', storage: 'ok' });
    });

    it('renvoie tous les champs du contrat', async () => {
      await expect(service.getHealth()).resolves.toEqual({
        status: 'ok',
        service: 'smartnutri-backend',
        version: expect.any(String),
        uptimeSeconds: expect.any(Number),
        timestamp: expect.any(String),
        dependencies: { database: 'ok', storage: 'ok' },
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

      expect(health.dependencies).toEqual({ database: 'error', storage: 'ok' });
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

      expect(health.dependencies).toEqual({ database: 'error', storage: 'ok' });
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

  describe('stockage des images — sonde ajoutee a l’etape 13', () => {
    it('renvoie « error » lorsque le seau est injoignable', async () => {
      // Le §9 interdit de ranger les images dans PostgreSQL : le stockage est
      // donc une dependance aussi necessaire que la base.
      state.storageAccessible = false;
      const health = await service.getHealth();

      expect(health.dependencies).toEqual({ database: 'ok', storage: 'error' });
      expect(health.status).toBe('error');
    });

    it('degrade l’etat global meme quand la base va bien', async () => {
      // Sans cette sonde, l'orchestrateur declarait le service « pret » alors
      // que tout envoi de photo echouait - exactement la panne qu'une sonde
      // est censee empecher.
      state.storageAccessible = false;

      expect((await service.getHealth()).status).not.toBe('ok');
    });

    it('reste « ok » quand les deux dependances repondent', async () => {
      expect((await service.getHealth()).status).toBe('ok');
    });
  });

  describe('sonde de VIE — getLiveness', () => {
    it('ne consulte AUCUNE dependance', async () => {
      // Le test qui compte : avec la base ET le stockage en panne, la sonde de
      // vie doit toujours repondre « ok ». Y brancher l'etat de la base ferait
      // redemarrer en boucle des instances saines pendant une panne de
      // PostgreSQL, ce qui allongerait la panne au lieu de la corriger.
      state.behaviour = 'throws';
      state.isInitialized = false;
      state.storageAccessible = false;

      expect(service.getLiveness().status).toBe('ok');
      await expect(service.getHealth()).resolves.toMatchObject({ status: 'error' });
    });

    it('ne porte pas de champ `dependencies`', () => {
      // Le contrat dit, par sa forme meme, que cette sonde ne connait aucune
      // dependance : la montrer inviterait a y brancher le redemarrage.
      expect(service.getLiveness()).not.toHaveProperty('dependencies');
    });

    it('renvoie les memes identite, version et uptime que la readiness', async () => {
      const vie = service.getLiveness();
      const pret = await service.getHealth();

      expect(vie.service).toBe(pret.service);
      expect(vie.version).toBe(pret.version);
      expect(typeof vie.uptimeSeconds).toBe('number');
      expect(Number.isInteger(vie.uptimeSeconds)).toBe(true);
      expect(new Date(vie.timestamp).toISOString()).toBe(vie.timestamp);
    });

    it('est synchrone : aucune attente, donc aucune panne possible', () => {
      // Une sonde de vie qui attendrait un reseau pourrait expirer alors que
      // le processus est sain.
      expect(service.getLiveness()).toBeDefined();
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
