import { Test, type TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { MIGRATIONS_TABLE_NAME } from '../src/database/data-source-options.js';

/**
 * Tests d'INTEGRATION de la base de donnees — etape 2.
 *
 * Ces tests se connectent a une base PostgreSQL REELLE. Ils echouent si le
 * conteneur n'est pas demarre, et c'est voulu : un test de connexion qui
 * passerait sans base ne prouverait rien.
 *
 *   Prerequis :  npm run db:up
 *
 * La base visee est `smartnutri_test`, imposee par `.env.test`, que
 * `ConfigModule` lit en priorite. Le garde-fou `assertTestIsolation` refuse
 * de demarrer si `NODE_ENV=test` pointe vers une base dont le nom ne se
 * termine pas par « _test ».
 */
describe('Base de donnees (integration) — etape 2', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    await moduleRef.init();
  });

  afterAll(async () => {
    // Fermeture explicite du pool : sans elle, Jest signale des handles
    // ouverts et le processus de test ne se termine pas.
    await moduleRef?.close();
  });

  describe('Connexion', () => {
    it('la source de donnees est initialisee', () => {
      expect(dataSource.isInitialized).toBe(true);
    });

    it('PostgreSQL repond a une requete reelle', async () => {
      const rows = await dataSource.query<{ resultat: number }[]>('SELECT 1 AS resultat');

      expect(rows[0]?.resultat).toBe(1);
    });

    it('le serveur est bien un PostgreSQL 18', async () => {
      // `SHOW server_version` nomme sa colonne « server_version », et non
      // « version » : la forme du resultat a ete verifiee avec psql.
      const rows = await dataSource.query<{ server_version: string }[]>('SHOW server_version');

      // La majeure est verifiee explicitement : une montee de majeure de
      // PostgreSQL impose une migration du repertoire de donnees et ne doit
      // jamais passer inapercue.
      expect(rows[0]?.server_version).toMatch(/^18\./);
    });

    it('utilise le pilote postgres', () => {
      expect(dataSource.options.type).toBe('postgres');
    });
  });

  describe('SEPARATION DES ENVIRONNEMENTS', () => {
    it('les tests visent la base de TEST, jamais celle de developpement', async () => {
      const rows = await dataSource.query<{ nom: string }[]>('SELECT current_database() AS nom');

      expect(rows[0]?.nom).toBe('smartnutri_test');
      expect(rows[0]?.nom).not.toBe('smartnutri_dev');
    });

    it('le nom de la base se termine par « _test »', () => {
      expect(dataSource.options.database).toMatch(/_test$/);
    });

    it('NODE_ENV vaut test pendant la suite', () => {
      expect(process.env.NODE_ENV).toBe('test');
    });
  });

  describe('SECURITE DU SCHEMA', () => {
    it('synchronize est DESACTIVE — TypeORM ne peut pas modifier le schema', () => {
      // Garde-fou majeur : `synchronize: true` supprimerait des colonnes,
      // donc des donnees, pour aligner la base sur les entites.
      expect(dataSource.options.synchronize).toBe(false);
    });

    it('migrationsRun est DESACTIVE — aucune migration au demarrage', () => {
      expect(dataSource.options.migrationsRun).toBe(false);
    });

    it('dropSchema est DESACTIVE', () => {
      expect(dataSource.options.dropSchema).toBe(false);
    });

    it('la table de suivi des migrations porte le nom attendu', () => {
      expect(dataSource.options.migrationsTableName).toBe(MIGRATIONS_TABLE_NAME);
    });
  });

  describe('Etat du schema', () => {
    // MISE A JOUR A L'ETAPE 3
    //
    // Ce bloc verifiait a l'etape 2 qu'AUCUNE table applicative n'existait
    // encore, le modele de donnees n'etant pas valide. L'etape 3 a cree les 20
    // tables : l'assertion a donc ete inversee plutot que supprimee, pour que
    // le fichier continue de dire la verite sur l'etat attendu de la base.
    //
    // La structure fine du schema est verifiee par `schema.e2e-spec.ts`, son
    // comportement par `contraintes.e2e-spec.ts`. Ici on ne garde que le lien
    // entre la connexion de l'etape 2 et le schema de l'etape 3.
    it('les 20 tables applicatives existent, en plus de la table de suivi', async () => {
      const rows = await dataSource.query<{ nom: string }[]>(
        `SELECT table_name AS nom
           FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_type = 'BASE TABLE'
          ORDER BY table_name`,
      );

      const tablesApplicatives = rows
        .map((row) => row.nom)
        .filter((nom) => nom !== MIGRATIONS_TABLE_NAME);

      expect(tablesApplicatives).toHaveLength(20);
      expect(rows.map((row) => row.nom)).toContain(MIGRATIONS_TABLE_NAME);
    });

    it("aucune migration n'est en attente d'application", async () => {
      const migrations = await dataSource.showMigrations();

      // `showMigrations` renvoie true s'il reste des migrations a appliquer.
      // Depuis l'etape 3, la liste des migrations est explicite
      // (`src/database/migrations.ts`) : ce test compare donc reellement les
      // migrations connues du code a celles enregistrees en base, alors qu'avec
      // un chemin a jokers il comparait deux listes vides.
      expect(migrations).toBe(false);
    });
  });

  describe('Transactions', () => {
    it('une transaction annulee ne laisse aucune trace', async () => {
      const tableTemporaire = 'verification_transaction';

      await expect(
        dataSource.transaction(async (manager) => {
          await manager.query(`CREATE TABLE ${tableTemporaire} (id int)`);
          throw new Error('annulation volontaire');
        }),
      ).rejects.toThrow('annulation volontaire');

      const rows = await dataSource.query<{ nombre: string }[]>(
        `SELECT count(*) AS nombre
           FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = $1`,
        [tableTemporaire],
      );

      // Si le retour arriere n'avait pas fonctionne, la table existerait.
      expect(Number(rows[0]?.nombre)).toBe(0);
    });
  });

  describe('Pool de connexions', () => {
    it('supporte des requetes concurrentes', async () => {
      const resultats = await Promise.all(
        Array.from({ length: 20 }, (_unused, index) =>
          dataSource.query<{ valeur: number }[]>('SELECT $1::int AS valeur', [index]),
        ),
      );

      expect(resultats).toHaveLength(20);
      expect(resultats.map((rows) => rows[0]?.valeur)).toEqual(
        Array.from({ length: 20 }, (_unused, index) => index),
      );
    });
  });
});
