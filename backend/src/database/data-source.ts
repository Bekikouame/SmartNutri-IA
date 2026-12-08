/**
 * Source de donnees destinee a la CLI TypeORM.
 *
 * ROLE
 * Fournir un `DataSource` utilisable hors de NestJS, pour les commandes de
 * migration (`migration:generate`, `migration:run`, `migration:revert`).
 *
 * POURQUOI CE FICHIER EXISTE
 * La CLI TypeORM n'instancie pas l'application NestJS : elle n'a donc acces
 * ni a `ConfigModule` ni au fournisseur `APP_CONFIG`. Ce fichier est la
 * SEULE exception documentee a la regle « aucun fichier ne lit
 * l'environnement directement ». Il charge le fichier `.env` lui-meme, puis
 * reutilise EXACTEMENT la meme validation et les memes options que
 * l'application, afin que la CLI et l'application ne puissent jamais viser
 * des bases differentes.
 *
 * Ce fichier n'est jamais importe par le code applicatif.
 */
import dotenv from 'dotenv';
import { DataSource } from 'typeorm';
import { resolveEnvFilePaths } from '../config/env-files.js';
import { validateEnvironment } from '../config/validation.js';
import { buildDataSourceOptions } from './data-source-options.js';

/**
 * Chargement du fichier d'environnement, selon EXACTEMENT la meme regle que
 * `AppConfigModule` : le fichier est choisi d'apres NODE_ENV.
 *
 * Consequence sur les commandes de migration :
 *     npm run migration:run                 -> base de DEVELOPPEMENT
 *     NODE_ENV=test npm run migration:run   -> base de TEST
 *
 * Une priorite fixe faisait viser la base de test dans les deux cas, en
 * silence. Voir `../config/env-files.ts`.
 */
dotenv.config({ path: resolveEnvFilePaths(process.env.NODE_ENV), quiet: true });

// La meme validation que l'application : une migration ne doit jamais partir
// d'une configuration que l'application refuserait.
const environment = validateEnvironment(process.env);

/**
 * UN SEUL export de `DataSource` dans ce fichier.
 *
 * La CLI TypeORM refuse un fichier qui en expose plusieurs, avec le message
 * « Given data source file must contain only one export of DataSource
 * instance ». Un export nomme ET un export par defaut comptent pour deux.
 */
export default new DataSource(
  buildDataSourceOptions(
    {
      host: environment.DATABASE_HOST,
      port: environment.DATABASE_PORT,
      user: environment.DATABASE_USER,
      password: environment.DATABASE_PASSWORD,
      name: environment.DATABASE_NAME,
      logging: environment.DATABASE_LOGGING,
      poolMax: environment.DATABASE_POOL_MAX,
      ssl: environment.DATABASE_SSL,
    },
    environment.NODE_ENV === 'production',
  ),
);
