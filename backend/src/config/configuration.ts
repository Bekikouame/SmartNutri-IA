import type { ConfigService } from '@nestjs/config';
import type { ValidatedEnvironment } from './validation.js';

/**
 * Exposition de la configuration applicative sous forme typee.
 *
 * ROLE
 * Isoler le reste du code de l'environnement. Aucun service metier ne doit
 * lire `process.env` : il demande une valeur de configuration deja validee et
 * convertie. Cela rend les services testables (on injecte une configuration
 * factice) et supprime les fautes de frappe sur les noms de variables, qui ne
 * se manifestent qu'a l'execution.
 *
 * PIEGE EVITE ICI — a lire avant toute modification
 * Lorsque `ConfigModule.forRoot` recoit une fonction `validate`,
 * @nestjs/config n'injecte PAS les variables du fichier `.env` dans
 * `process.env` : il ne conserve que l'objet retourne par la validation,
 * accessible uniquement via `ConfigService`. Une fabrique de configuration
 * qui lirait `process.env` ne verrait donc que les valeurs par defaut, sans
 * aucune erreur visible — le backend demarrerait avec une configuration
 * silencieusement fausse. C'est pourquoi la configuration est construite
 * depuis `ConfigService`, et jamais depuis `process.env`.
 */

/** Prefixe HTTP commun a toutes les routes, hors numero de version. */
export const API_GLOBAL_PREFIX = 'api';

/** Version d'API par defaut, appliquee aux controleurs sans version explicite. */
export const API_DEFAULT_VERSION = '1';

/** Chemin d'exposition de la documentation Swagger. */
export const SWAGGER_PATH = 'api/docs';

/** Jeton d'injection de la configuration applicative. */
export const APP_CONFIG = 'APP_CONFIG';

/** Configuration d'acces a PostgreSQL. */
export interface DatabaseConfiguration {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly name: string;
  readonly logging: boolean;
  readonly poolMax: number;
  readonly ssl: boolean;
}

/** Configuration applicative, entierement typee et prete a l'emploi. */
export interface AppConfiguration {
  readonly nodeEnv: ValidatedEnvironment['NODE_ENV'];
  readonly port: number;
  readonly host: string;
  readonly corsOrigins: readonly string[];
  readonly swaggerEnabled: boolean;
  readonly logLevel: ValidatedEnvironment['LOG_LEVEL'];
  readonly isProduction: boolean;
  readonly isTest: boolean;
  readonly database: DatabaseConfiguration;
}

/**
 * Construit la configuration applicative depuis l'environnement valide.
 *
 * @param configService source des valeurs validees par `validateEnvironment`
 * @returns un objet de configuration immuable
 * @throws {Error} si une variable attendue est absente de l'environnement
 *         valide — signe d'une desynchronisation entre `validation.ts` et
 *         cette fabrique, qui doit arreter le demarrage.
 *
 * `getOrThrow` est prefere a `get` : une valeur manquante devient une erreur
 * de demarrage explicite plutot qu'un `undefined` propage dans le code.
 */
export function buildAppConfiguration(configService: ConfigService): AppConfiguration {
  const nodeEnv = configService.getOrThrow<ValidatedEnvironment['NODE_ENV']>('NODE_ENV');

  return {
    nodeEnv,
    port: configService.getOrThrow<number>('PORT'),
    host: configService.getOrThrow<string>('HOST'),
    corsOrigins: configService.getOrThrow<string[]>('CORS_ORIGINS'),
    swaggerEnabled: configService.getOrThrow<boolean>('SWAGGER_ENABLED'),
    logLevel: configService.getOrThrow<ValidatedEnvironment['LOG_LEVEL']>('LOG_LEVEL'),
    isProduction: nodeEnv === 'production',
    isTest: nodeEnv === 'test',
    database: {
      host: configService.getOrThrow<string>('DATABASE_HOST'),
      port: configService.getOrThrow<number>('DATABASE_PORT'),
      user: configService.getOrThrow<string>('DATABASE_USER'),
      password: configService.getOrThrow<string>('DATABASE_PASSWORD'),
      name: configService.getOrThrow<string>('DATABASE_NAME'),
      logging: configService.getOrThrow<boolean>('DATABASE_LOGGING'),
      poolMax: configService.getOrThrow<number>('DATABASE_POOL_MAX'),
      ssl: configService.getOrThrow<boolean>('DATABASE_SSL'),
    },
  };
}
