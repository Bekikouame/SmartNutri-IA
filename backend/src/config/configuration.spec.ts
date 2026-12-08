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
      });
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
