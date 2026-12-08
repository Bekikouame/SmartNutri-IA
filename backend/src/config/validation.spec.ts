import { validateEnvironment } from './validation.js';

/**
 * Tests de la validation de l'environnement.
 *
 * Perimetre couvert : scenario normal, valeurs par defaut, donnees invalides,
 * conversions de type et garde-fou de production.
 */
describe('validateEnvironment', () => {
  /**
   * Environnement minimal acceptable. Les quatre variables PostgreSQL sans
   * valeur par defaut doivent toujours etre fournies.
   */
  const minimalEnvironment = {
    NODE_ENV: 'development',
    DATABASE_HOST: 'localhost',
    DATABASE_USER: 'smartnutri',
    DATABASE_PASSWORD: 'motdepasse_local',
    DATABASE_NAME: 'smartnutri_dev',
  };

  describe('scenario normal', () => {
    it('accepte un environnement complet et convertit les types', () => {
      const result = validateEnvironment({
        ...minimalEnvironment,
        NODE_ENV: 'production',
        PORT: '8080',
        HOST: '127.0.0.1',
        CORS_ORIGINS: 'https://a.example,https://b.example',
        SWAGGER_ENABLED: 'false',
        LOG_LEVEL: 'warn',
        DATABASE_PORT: '6543',
        DATABASE_SSL: 'true',
        DATABASE_POOL_MAX: '25',
      });

      expect(result.PORT).toBe(8080);
      expect(typeof result.PORT).toBe('number');
      expect(result.CORS_ORIGINS).toEqual(['https://a.example', 'https://b.example']);
      expect(result.SWAGGER_ENABLED).toBe(false);
      expect(result.LOG_LEVEL).toBe('warn');
      expect(result.DATABASE_PORT).toBe(6543);
      expect(result.DATABASE_POOL_MAX).toBe(25);
      expect(result.DATABASE_SSL).toBe(true);
    });

    it('applique les valeurs par defaut sur un environnement minimal', () => {
      const result = validateEnvironment(minimalEnvironment);

      expect(result).toEqual({
        NODE_ENV: 'development',
        PORT: 3000,
        HOST: '0.0.0.0',
        CORS_ORIGINS: ['http://localhost:3000'],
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
      });
    });
  });

  describe('conversion des booleens', () => {
    it.each([
      ['true', true],
      ['TRUE', true],
      ['1', true],
      ['false', false],
      ['FALSE', false],
      ['0', false],
    ])('convertit SWAGGER_ENABLED=%s en %s', (input, expected) => {
      expect(
        validateEnvironment({ ...minimalEnvironment, SWAGGER_ENABLED: input }).SWAGGER_ENABLED,
      ).toBe(expected);
    });

    it('rejette une valeur booleenne non reconnue', () => {
      expect(() => validateEnvironment({ ...minimalEnvironment, SWAGGER_ENABLED: 'oui' })).toThrow(
        /SWAGGER_ENABLED/,
      );
    });
  });

  describe('conversion des listes', () => {
    it('supprime les espaces et les entrees vides', () => {
      const result = validateEnvironment({
        ...minimalEnvironment,
        CORS_ORIGINS: ' https://a.example , , https://b.example ,',
      });

      expect(result.CORS_ORIGINS).toEqual(['https://a.example', 'https://b.example']);
    });
  });

  describe('donnees invalides', () => {
    it('rejette un NODE_ENV inconnu', () => {
      expect(() => validateEnvironment({ ...minimalEnvironment, NODE_ENV: 'staging' })).toThrow(
        /NODE_ENV/,
      );
    });

    it.each(['DATABASE_HOST', 'DATABASE_USER', 'DATABASE_PASSWORD', 'DATABASE_NAME'])(
      'rejette un environnement sans %s',
      (variable) => {
        const incomplete: Record<string, unknown> = { ...minimalEnvironment };
        delete incomplete[variable];

        expect(() => validateEnvironment(incomplete)).toThrow(new RegExp(variable));
      },
    );

    it('rejette un pool de connexions superieur a 100', () => {
      expect(() =>
        validateEnvironment({ ...minimalEnvironment, DATABASE_POOL_MAX: '500' }),
      ).toThrow(/DATABASE_POOL_MAX/);
    });

    it('rejette un port non numerique', () => {
      expect(() => validateEnvironment({ ...minimalEnvironment, PORT: 'abc' })).toThrow(/PORT/);
    });

    it('rejette un port hors bornes', () => {
      expect(() => validateEnvironment({ ...minimalEnvironment, PORT: '70000' })).toThrow(/PORT/);
    });

    it('rejette un port decimal', () => {
      expect(() => validateEnvironment({ ...minimalEnvironment, PORT: '3000.5' })).toThrow(/PORT/);
    });

    it('rejette un niveau de journalisation inconnu', () => {
      expect(() => validateEnvironment({ ...minimalEnvironment, LOG_LEVEL: 'trace' })).toThrow(
        /LOG_LEVEL/,
      );
    });

    it('produit un message mentionnant le fichier .env.example', () => {
      expect(() => validateEnvironment({ ...minimalEnvironment, NODE_ENV: 'staging' })).toThrow(
        /\.env\.example/,
      );
    });
  });

  describe('garde-fous de securite en production', () => {
    /** Environnement de production par ailleurs valide. */
    const productionEnvironment = {
      ...minimalEnvironment,
      NODE_ENV: 'production',
      CORS_ORIGINS: 'https://smartnutri.example',
      DATABASE_SSL: 'true',
      DATABASE_LOGGING: 'false',
    };

    it('accepte une configuration de production correcte', () => {
      expect(() => validateEnvironment(productionEnvironment)).not.toThrow();
    });

    it('refuse une origine CORS « * » en production', () => {
      expect(() => validateEnvironment({ ...productionEnvironment, CORS_ORIGINS: '*' })).toThrow(
        /production/,
      );
    });

    it('tolere « * » hors production', () => {
      expect(
        validateEnvironment({ ...minimalEnvironment, CORS_ORIGINS: '*' }).CORS_ORIGINS,
      ).toEqual(['*']);
    });

    it('EXIGE le TLS vers PostgreSQL en production', () => {
      expect(() =>
        validateEnvironment({ ...productionEnvironment, DATABASE_SSL: 'false' }),
      ).toThrow(/DATABASE_SSL/);
    });

    it('INTERDIT la journalisation SQL en production', () => {
      // Les requetes journalisees contiennent les valeurs des parametres,
      // donc des donnees de sante et des adresses e-mail.
      expect(() =>
        validateEnvironment({ ...productionEnvironment, DATABASE_LOGGING: 'true' }),
      ).toThrow(/DATABASE_LOGGING/);
    });
  });

  describe('ISOLATION DE LA BASE DE TEST', () => {
    const testEnvironment = { ...minimalEnvironment, NODE_ENV: 'test' };

    it('accepte une base dont le nom se termine par « _test »', () => {
      expect(
        validateEnvironment({ ...testEnvironment, DATABASE_NAME: 'smartnutri_test' }).DATABASE_NAME,
      ).toBe('smartnutri_test');
    });

    it.each(['smartnutri_dev', 'smartnutri', 'smartnutri_production', 'test_smartnutri'])(
      'REFUSE de demarrer en test sur la base « %s »',
      (databaseName) => {
        // Protection mecanique : les tests effacent des donnees. Une erreur
        // de configuration ne doit jamais pouvoir viser la base de
        // developpement ou de production.
        expect(() =>
          validateEnvironment({ ...testEnvironment, DATABASE_NAME: databaseName }),
        ).toThrow(/_test/);
      },
    );

    it('accepte une base non-test hors NODE_ENV=test', () => {
      expect(() =>
        validateEnvironment({ ...minimalEnvironment, DATABASE_NAME: 'smartnutri_dev' }),
      ).not.toThrow();
    });
  });

  describe('RECIPROQUE : hors test, interdiction de viser une base de test', () => {
    /**
     * Garde-fou ajoute apres un defaut REEL de l'etape 2 : l'application de
     * developpement demarrait sur `smartnutri_test` parce que `.env.test`
     * etait charge en permanence. Le travail de developpement etait alors
     * efface au lancement suivant de la suite de tests.
     */
    it.each(['development', 'production'])(
      'REFUSE de demarrer en NODE_ENV=%s sur une base « _test »',
      (nodeEnv) => {
        const environment = {
          ...minimalEnvironment,
          NODE_ENV: nodeEnv,
          DATABASE_NAME: 'smartnutri_test',
          // Requis pour que la production franchisse ses autres garde-fous
          // et atteigne bien ce controle.
          DATABASE_SSL: 'true',
          CORS_ORIGINS: 'https://smartnutri.example',
        };

        expect(() => validateEnvironment(environment)).toThrow(/base de TEST/);
      },
    );

    it('tolere cette base sous NODE_ENV=test', () => {
      expect(() =>
        validateEnvironment({
          ...minimalEnvironment,
          NODE_ENV: 'test',
          DATABASE_NAME: 'smartnutri_test',
        }),
      ).not.toThrow();
    });
  });
});
