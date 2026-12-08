import type { DataSourceOptions } from 'typeorm';

import type { DatabaseConfiguration } from '../config/configuration.js';
import { ENTITIES } from './entities.js';
import { MIGRATIONS } from './migrations.js';

/**
 * Construction des options de connexion TypeORM.
 *
 * ROLE
 * Produire, depuis une configuration deja validee, les options utilisees a la
 * fois par l'application NestJS et par la CLI de migrations. Une fonction pure
 * et unique, afin que les deux chemins ne puissent pas divergER : une CLI qui
 * se connecterait a une autre base que l'application est une source classique
 * de migrations appliquees au mauvais endroit.
 */

/**
 * DEFAUT CORRIGE A L'ETAPE 3 — pourquoi il n'y a plus de chemin avec jokers
 *
 * Les entites et les migrations etaient designees par un glob construit depuis
 * `import.meta.url`. Deux defauts SILENCIEUX en ont decoule :
 *
 * 1. `URL.pathname` renvoie un chemin percent-encode. Le repertoire du projet
 *    s'appelant « smartNutri AI », le glob obtenu contenait `smartNutri%20AI`
 *    et ne correspondait a aucun fichier. TypeORM chargeait zero entite sans se
 *    plaindre : `migration:generate` repondait « No changes in database schema
 *    were found » alors que la base etait vide et que 20 entites existaient.
 *
 * 2. Meme corrige avec `fileURLToPath`, le glob visait le code compile
 *    (`dist/**.js`). Les tests, qui importent les entites depuis les sources
 *    TypeScript, obtenaient donc des classes differentes de celles connues de
 *    TypeORM : « No metadata for "User" was found ».
 *
 * Les deux listes sont desormais explicites, dans `entities.ts` et
 * `migrations.ts`. Un chemin faux y devient une erreur de compilation, et les
 * memes classes servent aux sources comme au build.
 */

/** Nom de la table ou TypeORM enregistre les migrations deja appliquees. */
export const MIGRATIONS_TABLE_NAME = 'typeorm_migrations';

/**
 * Construit les options de connexion a PostgreSQL.
 *
 * @param database configuration d'acces validee
 * @param isProduction true si l'application tourne en production
 * @returns les options a passer a `DataSource` ou a `TypeOrmModule`
 *
 * REGLES DE SECURITE ET D'INTEGRITE APPLIQUEES ICI
 *
 * 1. `synchronize: false` SANS EXCEPTION. Cette option fait modifier le
 *    schema par TypeORM pour le faire correspondre aux entites : elle peut
 *    SUPPRIMER des colonnes, donc des donnees, sans confirmation. Toute
 *    evolution de schema passe par une migration explicite et versionnee.
 *
 * 2. `migrationsRun: false`. Les migrations ne sont pas appliquees au
 *    demarrage de l'application. Si plusieurs instances demarrent en
 *    parallele, elles tenteraient de migrer simultanement. Les migrations
 *    sont une etape de deploiement distincte et volontaire.
 *
 * 3. `dropSchema: false` explicitement, y compris en test. L'effacement de la
 *    base de test est declenche par le code de test lui-meme, jamais par une
 *    option de connexion qu'une erreur de configuration pourrait activer
 *    ailleurs.
 */
export function buildDataSourceOptions(
  database: DatabaseConfiguration,
  isProduction: boolean,
): DataSourceOptions {
  return {
    type: 'postgres',
    host: database.host,
    port: database.port,
    username: database.user,
    password: database.password,
    database: database.name,

    entities: [...ENTITIES],
    migrations: [...MIGRATIONS],
    migrationsTableName: MIGRATIONS_TABLE_NAME,

    // Voir les trois regles detaillees ci-dessus.
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,

    logging: database.logging ? ['query', 'error', 'warn'] : ['error'],

    // En production, le certificat du serveur doit etre verifie. `false`
    // desactiverait la verification et rendrait le TLS inutile face a une
    // attaque par interposition.
    ssl: database.ssl ? { rejectUnauthorized: true } : false,

    extra: {
      max: database.poolMax,
      // Delai d'etablissement de la connexion. Sans borne, une base
      // injoignable fait attendre les requetes indefiniment au lieu de
      // renvoyer une erreur que la supervision peut detecter.
      connectionTimeoutMillis: 10_000,
      // Fermeture des connexions inactives, pour ne pas epuiser le quota de
      // 100 connexions de PostgreSQL.
      idleTimeoutMillis: 30_000,
      // Nom visible dans `pg_stat_activity` : permet d'identifier l'origine
      // d'une requete lente lors d'un diagnostic.
      application_name: isProduction ? 'smartnutri-backend' : 'smartnutri-backend-dev',
    },
  };
}
