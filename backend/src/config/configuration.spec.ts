import type { ConfigService } from '@nestjs/config';
import { buildAppConfiguration } from './configuration.js';

/**
 * Tests de la fabrique de configuration applicative.
 *
 * POURQUOI CES TESTS EXISTENT
 * Un defaut reel a ete constate pendant l'etape 1 : la fabrique lisait
 * `process.env` au lieu de `ConfigService`. Comme @nestjs/config n'injecte
 * pas les variables du fichier `.env` dans `process.env` lorsqu'une fonction
 * `validate` est fournie, le backend demarrait avec les valeurs par defaut,
 * sans aucune erreur. Les origines CORS declarees dans `.env` etaient
 * silencieusement ignorees.
 *
 * Ces tests verrouillent la correction : si quelqu'un revient un jour a une
 * lecture de `process.env`, ils echouent.
 */
describe('buildAppConfiguration', () => {
  /** Valeurs telles que `validateEnvironment` les produit : deja converties. */
  const validatedEnvironment: Record<string, unknown> = {
    NODE_ENV: 'development',
    PORT: 3000,
    HOST: '0.0.0.0',
    CORS_ORIGINS: ['http://localhost:3000', 'http://localhost:8080'],
    SWAGGER_ENABLED: true,
    LOG_LEVEL: 'debug',
    DATABASE_HOST: 'localhost',
    DATABASE_PORT: 5432,
    DATABASE_USER: 'smartnutri',
    DATABASE_PASSWORD: 'motdepasse_local',
    DATABASE_NAME: 'smartnutri_dev',
    DATABASE_LOGGING: false,
    DATABASE_POOL_MAX: 10,
    DATABASE_SSL: false,
    JWT_SECRET: 'cle-de-test-unitaire-Kq7Zx92Lm4Pw8Rt1Vn6',
    JWT_ACCESS_TTL_SECONDS: 900,
    JWT_REFRESH_TTL_SECONDS: 2_592_000,
    JWT_ISSUER: 'smartnutri-backend',
    JWT_AUDIENCE: 'smartnutri-app',
    STORAGE_ENDPOINT: 'http://localhost:9000',
    STORAGE_REGION: 'us-east-1',
    STORAGE_ACCESS_KEY: 'cle-unitaire',
    STORAGE_SECRET_KEY: 'secret-de-stockage-unitaire-Jh3Bq81Ws5Yr2Mz7',
    STORAGE_BUCKET: 'smartnutri-unitaire',
    STORAGE_FORCE_PATH_STYLE: true,
    STORAGE_URL_TTL_SECONDS: 300,
    AI_ANALYSIS_TIMEOUT_MS: 15_000,
    AI_SIMULATED_LATENCY_MS: 0,
    RATE_LIMIT_TTL_SECONDS: 60,
    RATE_LIMIT_MAX: 120,
    RATE_LIMIT_AUTH_MAX: 10,
    REMINDERS_ENABLED: false,
    REMINDERS_SCAN_INTERVAL_MINUTES: 15,
    REMINDERS_BATCH_MAX: 500,
    REMINDER_HYDRATION_HOUR: 15,
    REMINDER_MEAL_HOUR: 20,
    REMINDER_ACTIVITY_HOUR: 18,
    REMINDER_ACTIVITY_INACTIVE_DAYS: 3,
    TRUST_PROXY_HOPS: 0,
    EMAIL_VERIFICATION_TTL_SECONDS: 86_400,
    APP_PUBLIC_BASE_URL: 'http://localhost:8080',
    MAIL_FROM: 'ne-pas-repondre@smartnutri.test',
  };

  /**
   * Double minimal de `ConfigService` : seule `getOrThrow` est utilisee.
   * Un double plutot que le vrai service, afin que ce test ne depende ni
   * d'un fichier `.env` ni de `process.env`.
   */
  const createConfigServiceStub = (source: Record<string, unknown>): ConfigService =>
    ({
      getOrThrow: (key: string): unknown => {
        if (!(key in source)) {
          throw new Error(`Variable de configuration absente : ${key}`);
        }
        return source[key];
      },
    }) as unknown as ConfigService;

  describe('scenario normal', () => {
    it('construit la configuration depuis les valeurs validees', () => {
      const config = buildAppConfiguration(createConfigServiceStub(validatedEnvironment));

      expect(config).toEqual({
        nodeEnv: 'development',
        port: 3000,
        host: '0.0.0.0',
        corsOrigins: ['http://localhost:3000', 'http://localhost:8080'],
        swaggerEnabled: true,
        logLevel: 'debug',
        isProduction: false,
        isTest: false,
        database: {
          host: 'localhost',
          port: 5432,
          user: 'smartnutri',
          password: 'motdepasse_local',
          name: 'smartnutri_dev',
          logging: false,
          poolMax: 10,
          ssl: false,
        },
        auth: {
          secret: 'cle-de-test-unitaire-Kq7Zx92Lm4Pw8Rt1Vn6',
          accessTtlSeconds: 900,
          refreshTtlSeconds: 2_592_000,
          issuer: 'smartnutri-backend',
          audience: 'smartnutri-app',
          emailVerificationTtlSeconds: 86_400,
        },
        storage: {
          endpoint: 'http://localhost:9000',
          region: 'us-east-1',
          accessKey: 'cle-unitaire',
          secretKey: 'secret-de-stockage-unitaire-Jh3Bq81Ws5Yr2Mz7',
          bucket: 'smartnutri-unitaire',
          forcePathStyle: true,
          urlTtlSeconds: 300,
        },
        ai: {
          analysisTimeoutMs: 15_000,
          simulatedLatencyMs: 0,
        },
        rateLimit: {
          ttlSeconds: 60,
          max: 120,
          authMax: 10,
        },
        reminders: {
          enabled: false,
          scanIntervalMinutes: 15,
          batchMax: 500,
          hydrationHour: 15,
          mealHour: 20,
          activityHour: 18,
          activityInactiveDays: 3,
        },
        mail: {
          from: 'ne-pas-repondre@smartnutri.test',
          publicBaseUrl: 'http://localhost:8080',
        },
        trustProxyHops: 0,
      });
    });

    it('expose le secret de signature uniquement sous auth.secret', () => {
      const config = buildAppConfiguration(createConfigServiceStub(validatedEnvironment));

      // Le secret ne doit figurer nulle part ailleurs dans l'objet de
      // configuration : celui-ci est journalise en partie au demarrage, et
      // serialise dans certains outils de diagnostic.
      const serialise = JSON.stringify({ ...config, auth: undefined });

      expect(serialise).not.toContain('cle-de-test-unitaire');
      expect(config.auth.secret).toBe('cle-de-test-unitaire-Kq7Zx92Lm4Pw8Rt1Vn6');
    });

    it('expose la cle du stockage uniquement sous storage.secretKey', () => {
      // Meme raisonnement que pour le secret des jetons, etendu a l'etape 7 :
      // la cle secrete du stockage ouvre l'acces a TOUTES les photos de repas,
      // qui sont des donnees personnelles (§9). Elle ne doit apparaitre nulle
      // part ailleurs dans un objet qui est journalise en partie au demarrage.
      const config = buildAppConfiguration(createConfigServiceStub(validatedEnvironment));

      const serialise = JSON.stringify({ ...config, storage: undefined });

      expect(serialise).not.toContain('secret-de-stockage-unitaire');
      expect(config.storage.secretKey).toBe('secret-de-stockage-unitaire-Jh3Bq81Ws5Yr2Mz7');
    });

    it('regroupe les reglages du moteur sous ai, et nulle part ailleurs', () => {
      // Le moteur n'a pas de secret, donc ce test ne protege pas une
      // confidence : il protege la lisibilite de la configuration. Les deux
      // valeurs servent la meme chose - borner une analyse - et les disperser
      // ferait qu'on les reglerait sans voir leur rapport, par exemple une
      // latence superieure au delai accorde.
      const config = buildAppConfiguration(createConfigServiceStub(validatedEnvironment));

      expect(config.ai).toEqual({ analysisTimeoutMs: 15_000, simulatedLatencyMs: 0 });
      expect(config).not.toHaveProperty('analysisTimeoutMs');
      expect(config).not.toHaveProperty('aiProvider');
    });

    it('regroupe les deux limites de debit sous rateLimit (etape 13)', () => {
      // Les deux limites protegent des choses differentes - le serveur et les
      // comptes - mais elles se reglent ensemble : separees, on en changerait
      // une en croyant avoir change les deux.
      const config = buildAppConfiguration(createConfigServiceStub(validatedEnvironment));

      expect(config.rateLimit).toEqual({ ttlSeconds: 60, max: 120, authMax: 10 });
      expect(config).not.toHaveProperty('rateLimitMax');
    });

    it('expose trustProxyHops a la racine, et non sous rateLimit', () => {
      // La confiance aux mandataires n'est pas un reglage de limitation : elle
      // determine l'adresse vue par TOUTE l'application, journaux compris. La
      // ranger sous `rateLimit` ferait croire qu'elle n'agit que la.
      const config = buildAppConfiguration(createConfigServiceStub(validatedEnvironment));

      expect(config.trustProxyHops).toBe(0);
      expect(config.rateLimit).not.toHaveProperty('trustProxyHops');
    });

    it('conserve TOUTES les origines CORS declarees', () => {
      const config = buildAppConfiguration(createConfigServiceStub(validatedEnvironment));

      // Regression directe du defaut constate : seule la premiere origine
      // etait retenue, car elle correspondait a la valeur par defaut.
      expect(config.corsOrigins).toHaveLength(2);
      expect(config.corsOrigins).toContain('http://localhost:8080');
    });
  });

  describe('non-regression : aucune lecture de process.env', () => {
    it("ignore process.env et n'utilise que ConfigService", () => {
      const previous = process.env.CORS_ORIGINS;
      process.env.CORS_ORIGINS = 'http://valeur-parasite.example';

      try {
        const config = buildAppConfiguration(createConfigServiceStub(validatedEnvironment));

        expect(config.corsOrigins).not.toContain('http://valeur-parasite.example');
        expect(config.corsOrigins).toEqual(['http://localhost:3000', 'http://localhost:8080']);
      } finally {
        if (previous === undefined) {
          delete process.env.CORS_ORIGINS;
        } else {
          process.env.CORS_ORIGINS = previous;
        }
      }
    });
  });

  describe('drapeaux deduits', () => {
    it('marque isProduction lorsque NODE_ENV vaut production', () => {
      const config = buildAppConfiguration(
        createConfigServiceStub({ ...validatedEnvironment, NODE_ENV: 'production' }),
      );

      expect(config.isProduction).toBe(true);
      expect(config.isTest).toBe(false);
    });

    it('marque isTest lorsque NODE_ENV vaut test', () => {
      const config = buildAppConfiguration(
        createConfigServiceStub({ ...validatedEnvironment, NODE_ENV: 'test' }),
      );

      expect(config.isTest).toBe(true);
      expect(config.isProduction).toBe(false);
    });
  });

  describe('configuration incomplete', () => {
    it('echoue explicitement si une variable attendue est absente', () => {
      const incomplete = { ...validatedEnvironment };
      delete incomplete.CORS_ORIGINS;

      expect(() => buildAppConfiguration(createConfigServiceStub(incomplete))).toThrow(
        /CORS_ORIGINS/,
      );
    });
  });
});
