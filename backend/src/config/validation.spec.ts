import { validateEnvironment } from './validation.js';

/**
 * Tests de la validation de l'environnement.
 *
 * Perimetre couvert : scenario normal, valeurs par defaut, donnees invalides,
 * conversions de type et garde-fou de production.
 */
describe('validateEnvironment', () => {
  /**
   * Environnement minimal acceptable : les NEUF variables sans valeur par
   * defaut. Quatre concernent PostgreSQL, une est le secret de signature des
   * jetons (etape 4), et quatre decrivent le stockage d'images (etape 7).
   *
   * Le secret et la cle de stockage sont volontairement differents de ceux de
   * `.env.example` et de `.env.test`, qui figurent dans la liste des valeurs
   * refusees en production : cela permet aux tests de production ci-dessous de
   * porter sur le critere qu'ils visent, et non sur cette liste.
   */
  const minimalEnvironment = {
    NODE_ENV: 'development',
    DATABASE_HOST: 'localhost',
    DATABASE_USER: 'smartnutri',
    DATABASE_PASSWORD: 'motdepasse_local',
    DATABASE_NAME: 'smartnutri_dev',
    JWT_SECRET: 'cle-de-test-unitaire-Kq7Zx92Lm4Pw8Rt1Vn6',
    STORAGE_ENDPOINT: 'http://localhost:9000',
    STORAGE_ACCESS_KEY: 'cle-unitaire',
    STORAGE_SECRET_KEY: 'secret-unitaire-Jh3Bq81Ws5Yr2Mz7',
    STORAGE_BUCKET: 'smartnutri-unitaire',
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
        // https : exige des que NODE_ENV vaut production.
        STORAGE_ENDPOINT: 'https://s3.example',
        STORAGE_REGION: 'eu-west-3',
        STORAGE_FORCE_PATH_STYLE: 'false',
        STORAGE_URL_TTL_SECONDS: '600',
        AI_ANALYSIS_TIMEOUT_MS: '9000',
        AI_SIMULATED_LATENCY_MS: '250',
      });

      expect(result.PORT).toBe(8080);
      expect(typeof result.PORT).toBe('number');
      expect(result.CORS_ORIGINS).toEqual(['https://a.example', 'https://b.example']);
      expect(result.SWAGGER_ENABLED).toBe(false);
      expect(result.LOG_LEVEL).toBe('warn');
      expect(result.DATABASE_PORT).toBe(6543);
      expect(result.DATABASE_POOL_MAX).toBe(25);
      expect(result.DATABASE_SSL).toBe(true);
      expect(result.STORAGE_REGION).toBe('eu-west-3');
      // `false` pour AWS S3, qui prefere `https://seau.s3.region.amazonaws.com`
      // au chemin `https://hote/seau`.
      expect(result.STORAGE_FORCE_PATH_STYLE).toBe(false);
      expect(result.STORAGE_URL_TTL_SECONDS).toBe(600);
      expect(typeof result.STORAGE_URL_TTL_SECONDS).toBe('number');
      expect(result.AI_ANALYSIS_TIMEOUT_MS).toBe(9000);
      expect(result.AI_SIMULATED_LATENCY_MS).toBe(250);
    });

    it('convertit les reglages de limitation de debit (etape 13)', () => {
      const result = validateEnvironment({
        ...minimalEnvironment,
        RATE_LIMIT_TTL_SECONDS: '30',
        RATE_LIMIT_MAX: '500',
        RATE_LIMIT_AUTH_MAX: '5',
        TRUST_PROXY_HOPS: '2',
      });

      expect(result.RATE_LIMIT_TTL_SECONDS).toBe(30);
      expect(result.RATE_LIMIT_MAX).toBe(500);
      expect(result.RATE_LIMIT_AUTH_MAX).toBe(5);
      expect(result.TRUST_PROXY_HOPS).toBe(2);
    });

    it('convertit les reglages de verification d’adresse', () => {
      const result = validateEnvironment({
        ...minimalEnvironment,
        EMAIL_VERIFICATION_TTL_SECONDS: '3600',
        APP_PUBLIC_BASE_URL: 'https://app.smartnutri.test',
        MAIL_FROM: 'bonjour@smartnutri.test',
      });

      expect(result.EMAIL_VERIFICATION_TTL_SECONDS).toBe(3600);
      expect(result.APP_PUBLIC_BASE_URL).toBe('https://app.smartnutri.test');
      expect(result.MAIL_FROM).toBe('bonjour@smartnutri.test');
    });

    it.each([
      ['EMAIL_VERIFICATION_TTL_SECONDS', '599'],
      ['EMAIL_VERIFICATION_TTL_SECONDS', '604801'],
      ['APP_PUBLIC_BASE_URL', 'pas-une-url'],
      ['MAIL_FROM', 'pas-une-adresse'],
    ])('refuse %s=%s pour la verification d’adresse', (variable, valeur) => {
      // Un lien forme a partir d'une URL invalide ne menerait nulle part, et
      // une duree de dix minutes a sept jours borne un jeton qui vaut
      // activation du compte.
      expect(() => validateEnvironment({ ...minimalEnvironment, [variable]: valeur })).toThrow(
        variable,
      );
    });

    it.each([
      ['RATE_LIMIT_TTL_SECONDS', '0'],
      ['RATE_LIMIT_MAX', '0'],
      ['RATE_LIMIT_AUTH_MAX', '0'],
      ['TRUST_PROXY_HOPS', '-1'],
      ['TRUST_PROXY_HOPS', '11'],
      ['RATE_LIMIT_MAX', '1.5'],
    ])('refuse %s=%s', (variable, valeur) => {
      // Une limite a zero bloquerait TOUTE requete, y compris la sonde de
      // disponibilite : l'application ne doit pas pouvoir demarrer ainsi.
      // Au-dela de dix mandataires, la valeur n'a plus de sens et trahit une
      // erreur de configuration.
      expect(() => validateEnvironment({ ...minimalEnvironment, [variable]: valeur })).toThrow(
        variable,
      );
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
        JWT_SECRET: 'cle-de-test-unitaire-Kq7Zx92Lm4Pw8Rt1Vn6',
        // Durees par defaut : 15 minutes pour l'acces, 30 jours pour le
        // rafraichissement. L'ecart est voulu : le premier n'est pas
        // revocable, le second l'est.
        JWT_ACCESS_TTL_SECONDS: 900,
        JWT_REFRESH_TTL_SECONDS: 2_592_000,
        JWT_ISSUER: 'smartnutri-backend',
        JWT_AUDIENCE: 'smartnutri-app',
        STORAGE_ENDPOINT: 'http://localhost:9000',
        STORAGE_ACCESS_KEY: 'cle-unitaire',
        STORAGE_SECRET_KEY: 'secret-unitaire-Jh3Bq81Ws5Yr2Mz7',
        STORAGE_BUCKET: 'smartnutri-unitaire',
        // `us-east-1` : MinIO l'ignore, mais le SDK S3 exige une region pour
        // signer la requete.
        STORAGE_REGION: 'us-east-1',
        // `true` par defaut, pour MinIO qui attend `http://hote/seau/cle`.
        // AWS S3 prefere le sous-domaine, et demande donc `false`.
        STORAGE_FORCE_PATH_STYLE: true,
        // 5 minutes : le temps d'afficher un ecran, pas de partager un lien.
        STORAGE_URL_TTL_SECONDS: 300,
        // 15 s pour UNE analyse : assez pour un moteur distant, assez court
        // pour qu'une requete HTTP ne reste pas suspendue.
        AI_ANALYSIS_TIMEOUT_MS: 15_000,
        // Zero : la latence artificielle du fournisseur simule ne sert qu'a
        // rendre le timeout ci-dessus verifiable par un test.
        AI_SIMULATED_LATENCY_MS: 0,
        // Limitation de debit (etape 13). 120 requetes par minute pour l'API,
        // 10 pour les routes d'authentification : un ecran qui s'ouvre fait
        // une dizaine de requetes legitimes, une connexion n'en fait qu'une.
        RATE_LIMIT_TTL_SECONDS: 60,
        RATE_LIMIT_MAX: 120,
        RATE_LIMIT_AUTH_MAX: 10,
        // Aucune confiance aux mandataires par defaut : faire confiance sans
        // mandataire reel laisserait n'importe quel client falsifier son
        // adresse et contourner la limite.
        // Rappels programmes : ETEINTS par defaut. Un traitement de fond qui
        // ecrit des messages a des utilisateurs ne s'allume pas parce qu'on a
        // deploye.
        REMINDERS_ENABLED: false,
        REMINDERS_SCAN_INTERVAL_MINUTES: 15,
        REMINDERS_BATCH_MAX: 500,
        // Heures LOCALES : les seules decisions de produit du mecanisme, donc
        // dans l'environnement et non dans le code.
        REMINDER_HYDRATION_HOUR: 15,
        REMINDER_MEAL_HOUR: 20,
        REMINDER_ACTIVITY_HOUR: 18,
        REMINDER_ACTIVITY_INACTIVE_DAYS: 3,
        TRUST_PROXY_HOPS: 0,
        // Verification des adresses e-mail. 24 h : assez pour qu'un
        // utilisateur releve sa boite, assez court pour qu'un lien oublie dans
        // une boite compromise ne vaille plus activation.
        EMAIL_VERIFICATION_TTL_SECONDS: 86_400,
        // L'adresse du CLIENT, et non de l'API : un lien d'e-mail doit ouvrir
        // une page.
        APP_PUBLIC_BASE_URL: 'http://localhost:8080',
        MAIL_FROM: 'ne-pas-repondre@smartnutri.test',
      });
    });
  });

  describe('Moteur d’analyse d’images (etape 8)', () => {
    it.each([
      ['AI_ANALYSIS_TIMEOUT_MS', '99'], // sous le plancher de 100 ms
      ['AI_ANALYSIS_TIMEOUT_MS', '120001'], // au-dela de 2 minutes
      ['AI_ANALYSIS_TIMEOUT_MS', '0'],
      ['AI_ANALYSIS_TIMEOUT_MS', '-1'],
      ['AI_ANALYSIS_TIMEOUT_MS', '1500.5'], // doit etre entier
      ['AI_ANALYSIS_TIMEOUT_MS', 'beaucoup'],
      ['AI_SIMULATED_LATENCY_MS', '-1'],
      ['AI_SIMULATED_LATENCY_MS', '60001'],
      ['AI_SIMULATED_LATENCY_MS', '1.5'],
    ])('refuse %s = %s', (variable, valeur) => {
      expect(() => validateEnvironment({ ...minimalEnvironment, [variable]: valeur })).toThrow(
        new RegExp(variable),
      );
    });

    it.each([
      ['AI_ANALYSIS_TIMEOUT_MS', '100', 100], // la borne basse exacte
      ['AI_ANALYSIS_TIMEOUT_MS', '120000', 120_000], // la borne haute exacte
      ['AI_SIMULATED_LATENCY_MS', '0', 0],
      ['AI_SIMULATED_LATENCY_MS', '60000', 60_000],
    ])('accepte %s = %s', (variable, valeur, attendu) => {
      const resultat = validateEnvironment({ ...minimalEnvironment, [variable]: valeur });
      expect(resultat[variable as 'AI_ANALYSIS_TIMEOUT_MS']).toBe(attendu);
    });

    it('n’exige AUCUNE variable pour choisir le moteur', () => {
      // Volontaire : une seule implementation existe. Une variable a valeur
      // unique donnerait l'illusion d'un choix tout en restant du code mort, et
      // la liaison du jeton dans `ai.module.ts` est le seul point de decision.
      const resultat = validateEnvironment({ ...minimalEnvironment });

      expect(Object.keys(resultat).filter((cle) => cle.startsWith('AI_'))).toEqual([
        'AI_ANALYSIS_TIMEOUT_MS',
        'AI_SIMULATED_LATENCY_MS',
      ]);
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
      // Le stockage doit etre en https en production : une photo de repas est
      // une donnee personnelle (§9), et la cle secrete circule avec elle.
      STORAGE_ENDPOINT: 'https://s3.example',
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

    it('EXIGE https sur le stockage en production', () => {
      // Ajoute a l'etape 7. Sans TLS, la photo ET la cle secrete du stockage
      // circulent en clair : les deux sont des donnees a proteger (§9).
      expect(() =>
        validateEnvironment({ ...productionEnvironment, STORAGE_ENDPOINT: 'http://s3.example' }),
      ).toThrow(/STORAGE_ENDPOINT/);
    });

    it('tolere http sur le stockage hors production', () => {
      expect(
        validateEnvironment({ ...minimalEnvironment, STORAGE_ENDPOINT: 'http://localhost:9000' })
          .STORAGE_ENDPOINT,
      ).toBe('http://localhost:9000');
    });

    it("REFUSE la cle de stockage d'exemple du depot en production", () => {
      // `smartnutri_local_dev_storage` figure dans `.env.example` et dans
      // `.env.test` : quiconque lit le depot la connait.
      expect(() =>
        validateEnvironment({
          ...productionEnvironment,
          STORAGE_SECRET_KEY: 'smartnutri_local_dev_storage',
        }),
      ).toThrow(/STORAGE_SECRET_KEY/);
    });

    it("refuse une URL de stockage qui n'est pas une URL", () => {
      expect(() =>
        validateEnvironment({ ...minimalEnvironment, STORAGE_ENDPOINT: 'localhost:9000' }),
      ).toThrow(/STORAGE_ENDPOINT/);
    });

    it.each(['STORAGE_ENDPOINT', 'STORAGE_ACCESS_KEY', 'STORAGE_SECRET_KEY', 'STORAGE_BUCKET'])(
      '%s est OBLIGATOIRE, sans valeur par defaut',
      (variable) => {
        // Meme raisonnement que pour la base : un defaut ferait qu'un
        // deploiement mal configure ecrirait des photos de repas dans un seau
        // inattendu, au lieu d'echouer franchement.
        const incomplet: Record<string, unknown> = { ...minimalEnvironment };
        delete incomplet[variable];

        expect(() => validateEnvironment(incomplet)).toThrow(new RegExp(variable));
      },
    );
  });

  describe('ISOLATION DE LA BASE DE TEST', () => {
    // Le seau suit la meme regle que la base depuis l'etape 7 : sous
    // NODE_ENV=test, son nom doit se terminer par « -test ».
    const testEnvironment = {
      ...minimalEnvironment,
      NODE_ENV: 'test',
      STORAGE_BUCKET: 'smartnutri-unitaire-test',
    };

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
          // et atteigne bien ce controle. `STORAGE_ENDPOINT` en https a ete
          // ajoute a l'etape 7 pour la meme raison : sans lui, le test
          // echouait sur le garde-fou du stockage et ne prouvait plus rien
          // sur celui qu'il vise.
          DATABASE_SSL: 'true',
          CORS_ORIGINS: 'https://smartnutri.example',
          STORAGE_ENDPOINT: 'https://s3.example',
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
          STORAGE_BUCKET: 'smartnutri-unitaire-test',
        }),
      ).not.toThrow();
    });
  });

  // ==========================================================================
  describe("ISOLATION DU SEAU D'IMAGES", () => {
    /**
     * Meme raisonnement que pour la base, applique au stockage a l'etape 7.
     *
     * La suite de bout en bout depose et SUPPRIME de vrais objets. Si elle
     * visait le seau de developpement, elle effacerait des photos de travail ;
     * et dans l'autre sens, l'application de developpement ecrirait dans un
     * seau que les tests vident. Le nom est donc verifie au demarrage, dans
     * les deux sens.
     */
    const enTest = {
      ...minimalEnvironment,
      NODE_ENV: 'test',
      DATABASE_NAME: 'smartnutri_test',
    };

    it('accepte un seau dont le nom se termine par « -test »', () => {
      expect(
        validateEnvironment({ ...enTest, STORAGE_BUCKET: 'smartnutri-meals-test' }).STORAGE_BUCKET,
      ).toBe('smartnutri-meals-test');
    });

    it.each(['smartnutri-meals', 'smartnutri', 'test-smartnutri', 'smartnutri_test'])(
      'REFUSE de demarrer en test sur le seau « %s »',
      (bucket) => {
        // `smartnutri_test` figure dans la liste a dessein : le suffixe attendu
        // est « -test » avec un TIRET, parce qu'un nom de seau S3 n'autorise
        // pas le souligne. Un nom calque sur celui de la base serait refuse par
        // le stockage lui-meme.
        expect(() => validateEnvironment({ ...enTest, STORAGE_BUCKET: bucket })).toThrow(/-test/);
      },
    );

    it('REFUSE un seau de test hors NODE_ENV=test', () => {
      expect(() =>
        validateEnvironment({ ...minimalEnvironment, STORAGE_BUCKET: 'smartnutri-meals-test' }),
      ).toThrow(/seau de TEST/);
    });

    it('accepte un seau non-test hors NODE_ENV=test', () => {
      expect(() =>
        validateEnvironment({ ...minimalEnvironment, STORAGE_BUCKET: 'smartnutri-meals' }),
      ).not.toThrow();
    });
  });
});
