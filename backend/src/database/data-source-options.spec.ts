import type { DataSourceOptions } from 'typeorm';
import type { DatabaseConfiguration } from '../config/configuration.js';
import { MIGRATIONS_TABLE_NAME, buildDataSourceOptions } from './data-source-options.js';

/**
 * Tests des options de connexion TypeORM.
 *
 * ENJEU
 * Ces options determinent si TypeORM peut modifier le schema de la base.
 * `synchronize: true` supprimerait des colonnes, donc des donnees, pour
 * aligner la base sur les entites. Les tests ci-dessous verrouillent les
 * trois garde-fous (`synchronize`, `migrationsRun`, `dropSchema`) et le
 * comportement du TLS, qui est une protection et non un reglage.
 */
/**
 * Options du pilote postgres, obtenues en discriminant l'union publique
 * `DataSourceOptions` sur son champ `type`.
 *
 * TypeORM 1.x n'exporte pas `PostgresConnectionOptions` : plutot que
 * d'importer un chemin interne du paquet — qui casserait a la premiere
 * refonte de son arborescence — on restreint le type public.
 */
type PostgresOptions = Extract<DataSourceOptions, { type: 'postgres' }>;

describe('buildDataSourceOptions', () => {
  const baseConfiguration: DatabaseConfiguration = {
    host: 'localhost',
    port: 5432,
    user: 'smartnutri',
    password: 'motdepasse_local',
    name: 'smartnutri_dev',
    logging: false,
    poolMax: 10,
    ssl: false,
  };

  /** Les options concretes du pilote postgres, pour acceder a `extra`. */
  const build = (
    configuration: DatabaseConfiguration = baseConfiguration,
    isProduction = false,
  ): PostgresOptions => buildDataSourceOptions(configuration, isProduction) as PostgresOptions;

  describe('connexion', () => {
    it('reprend fidelement les parametres fournis', () => {
      expect(build()).toMatchObject({
        type: 'postgres',
        host: 'localhost',
        port: 5432,
        username: 'smartnutri',
        password: 'motdepasse_local',
        database: 'smartnutri_dev',
      });
    });

    it('ne lit aucune valeur ailleurs que dans la configuration recue', () => {
      const options = build({ ...baseConfiguration, host: 'db.interne', port: 6543 });

      expect(options.host).toBe('db.interne');
      expect(options.port).toBe(6543);
    });
  });

  describe('GARDE-FOUS DU SCHEMA', () => {
    it.each([
      ['synchronize', false],
      ['migrationsRun', false],
      ['dropSchema', false],
    ])('%s vaut toujours %s', (option, expected) => {
      expect(build()[option as keyof PostgresOptions]).toBe(expected);
    });

    it('conserve ces garde-fous meme en production', () => {
      const options = build(baseConfiguration, true);

      expect(options.synchronize).toBe(false);
      expect(options.migrationsRun).toBe(false);
      expect(options.dropSchema).toBe(false);
    });

    it('declare la table de suivi des migrations', () => {
      expect(build().migrationsTableName).toBe(MIGRATIONS_TABLE_NAME);
    });

    it('declare les entites et les migrations comme des CLASSES, pas des chemins', () => {
      const options = build();

      // `MixedList` de TypeORM accepte un tableau OU un objet indexe : on
      // verifie la forme avant d'indexer, plutot que de la supposer.
      expect(Array.isArray(options.migrations)).toBe(true);
      expect(Array.isArray(options.entities)).toBe(true);

      const migrations = options.migrations as unknown[];
      const entities = options.entities as unknown[];

      // Les 20 tables du cahier des charges, plus `refresh_tokens` ajoutee a
      // l'etape 4, et les deux migrations.
      expect(entities).toHaveLength(23);
      expect(migrations).toHaveLength(6);

      // AUCUNE chaine de caracteres : un chemin avec jokers a produit deux
      // defauts silencieux a l'etape 3 - percent-encodage du nom de repertoire,
      // puis divergence entre les classes des sources et celles du build. Ce
      // test interdit d'y revenir.
      for (const element of [...entities, ...migrations]) {
        expect(typeof element).toBe('function');
      }
    });
  });

  describe('TLS', () => {
    it('desactive le TLS lorsque la configuration le demande', () => {
      expect(build({ ...baseConfiguration, ssl: false }).ssl).toBe(false);
    });

    it('VERIFIE le certificat lorsque le TLS est actif', () => {
      // `rejectUnauthorized: false` rendrait le TLS inutile face a une
      // attaque par interposition : le chiffrement serait en place, mais
      // l'identite du serveur ne serait pas verifiee.
      expect(build({ ...baseConfiguration, ssl: true }).ssl).toEqual({
        rejectUnauthorized: true,
      });
    });
  });

  describe('journalisation', () => {
    it('ne journalise que les erreurs par defaut', () => {
      expect(build({ ...baseConfiguration, logging: false }).logging).toEqual(['error']);
    });

    it("journalise les requetes lorsque c'est demande", () => {
      expect(build({ ...baseConfiguration, logging: true }).logging).toEqual([
        'query',
        'error',
        'warn',
      ]);
    });
  });

  describe('pool de connexions', () => {
    it('applique la taille maximale demandee', () => {
      const extra = build({ ...baseConfiguration, poolMax: 25 }).extra as Record<string, number>;

      expect(extra.max).toBe(25);
    });

    it("borne le delai d'etablissement de la connexion", () => {
      // Sans borne, une base injoignable fait attendre les requetes
      // indefiniment au lieu de renvoyer une erreur detectable.
      const extra = build().extra as Record<string, number>;

      expect(extra.connectionTimeoutMillis).toBeGreaterThan(0);
      expect(extra.idleTimeoutMillis).toBeGreaterThan(0);
    });

    it('distingue le nom applicatif en production', () => {
      // Visible dans `pg_stat_activity` : permet d'identifier l'origine
      // d'une requete lente lors d'un diagnostic.
      const production = build(baseConfiguration, true).extra as Record<string, string>;
      const developpement = build(baseConfiguration, false).extra as Record<string, string>;

      expect(production.application_name).toBe('smartnutri-backend');
      expect(developpement.application_name).toBe('smartnutri-backend-dev');
    });
  });
});
