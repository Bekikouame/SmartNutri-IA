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

/**
 * Configuration de l'authentification.
 *
 * `secret` n'est jamais journalise ni renvoye : il n'apparait dans aucune
 * trace de demarrage, contrairement aux parametres de connexion a la base dont
 * l'hote et le nom sont affiches.
 */
export interface AuthConfiguration {
  readonly secret: string;
  readonly accessTtlSeconds: number;
  readonly refreshTtlSeconds: number;
  readonly issuer: string;
  readonly audience: string;
  /** Duree de validite d'un lien de verification d'adresse, en secondes. */
  readonly emailVerificationTtlSeconds: number;
}

/**
 * Verification des adresses e-mail.
 *
 * `publicBaseUrl` est l'adresse du CLIENT, pas celle de l'API : un lien
 * d'e-mail doit ouvrir une page, pas repondre du JSON.
 */
export interface MailConfiguration {
  readonly from: string;
  readonly publicBaseUrl: string;
}

/** Configuration applicative, entierement typee et prete a l'emploi. */
/**
 * Stockage des images de repas, compatible S3.
 *
 * Le §9 interdit PostgreSQL pour les images et impose un service de fichiers
 * independant. Le code ne connait que l'interface S3 : passer de MinIO a un
 * vrai S3 ne demande que de changer ces valeurs.
 */
export interface StorageConfiguration {
  readonly endpoint: string;
  readonly region: string;
  readonly accessKey: string;
  readonly secretKey: string;
  readonly bucket: string;
  /** MinIO attend `http://hote/seau/cle` ; AWS prefere le sous-domaine. */
  readonly forcePathStyle: boolean;
  /** Duree de vie d'une URL pre-signee de lecture, en secondes. */
  readonly urlTtlSeconds: number;
}

/**
 * Reglages du moteur d'analyse d'images (etape 8).
 *
 * Aucun choix de fournisseur ici : voir le commentaire de `validation.ts`. Les
 * deux valeurs presentes servent le §8, qui exige un delai d'attente et rend
 * ce delai verifiable.
 */
export interface AiConfiguration {
  /** Delai accorde a une analyse, en millisecondes. */
  readonly analysisTimeoutMs: number;
  /** Latence artificielle du fournisseur simule. Zero hors des tests. */
  readonly simulatedLatencyMs: number;
}

/**
 * Limitation de debit, exigee par le §9.
 *
 * `authMax` est distinct de `max` parce que les deux protegent des choses
 * differentes : la limite generale protege le serveur, la limite
 * d'authentification protege les comptes des utilisateurs.
 */
export interface RateLimitConfiguration {
  readonly ttlSeconds: number;
  readonly max: number;
  readonly authMax: number;
}

/**
 * Rappels programmes. Voir `validation.ts` pour le raisonnement : les heures
 * sont les seules decisions de produit du mecanisme, et elles vivent donc dans
 * l'environnement.
 */
export interface RemindersConfiguration {
  readonly enabled: boolean;
  readonly scanIntervalMinutes: number;
  readonly batchMax: number;
  readonly hydrationHour: number;
  readonly mealHour: number;
  readonly activityHour: number;
  readonly activityInactiveDays: number;
}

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
  readonly auth: AuthConfiguration;
  readonly storage: StorageConfiguration;
  readonly ai: AiConfiguration;
  readonly rateLimit: RateLimitConfiguration;
  readonly mail: MailConfiguration;
  readonly reminders: RemindersConfiguration;
  /** Nombre de mandataires de confiance devant l'application. Voir
   *  `TRUST_PROXY_HOPS` dans `validation.ts`. */
  readonly trustProxyHops: number;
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
    auth: {
      secret: configService.getOrThrow<string>('JWT_SECRET'),
      accessTtlSeconds: configService.getOrThrow<number>('JWT_ACCESS_TTL_SECONDS'),
      refreshTtlSeconds: configService.getOrThrow<number>('JWT_REFRESH_TTL_SECONDS'),
      issuer: configService.getOrThrow<string>('JWT_ISSUER'),
      audience: configService.getOrThrow<string>('JWT_AUDIENCE'),
      emailVerificationTtlSeconds: configService.getOrThrow<number>(
        'EMAIL_VERIFICATION_TTL_SECONDS',
      ),
    },
    storage: {
      endpoint: configService.getOrThrow<string>('STORAGE_ENDPOINT'),
      region: configService.getOrThrow<string>('STORAGE_REGION'),
      accessKey: configService.getOrThrow<string>('STORAGE_ACCESS_KEY'),
      secretKey: configService.getOrThrow<string>('STORAGE_SECRET_KEY'),
      bucket: configService.getOrThrow<string>('STORAGE_BUCKET'),
      forcePathStyle: configService.getOrThrow<boolean>('STORAGE_FORCE_PATH_STYLE'),
      urlTtlSeconds: configService.getOrThrow<number>('STORAGE_URL_TTL_SECONDS'),
    },
    ai: {
      analysisTimeoutMs: configService.getOrThrow<number>('AI_ANALYSIS_TIMEOUT_MS'),
      simulatedLatencyMs: configService.getOrThrow<number>('AI_SIMULATED_LATENCY_MS'),
    },
    rateLimit: {
      ttlSeconds: configService.getOrThrow<number>('RATE_LIMIT_TTL_SECONDS'),
      max: configService.getOrThrow<number>('RATE_LIMIT_MAX'),
      authMax: configService.getOrThrow<number>('RATE_LIMIT_AUTH_MAX'),
    },
    mail: {
      from: configService.getOrThrow<string>('MAIL_FROM'),
      publicBaseUrl: configService.getOrThrow<string>('APP_PUBLIC_BASE_URL'),
    },
    reminders: {
      enabled: configService.getOrThrow<boolean>('REMINDERS_ENABLED'),
      scanIntervalMinutes: configService.getOrThrow<number>('REMINDERS_SCAN_INTERVAL_MINUTES'),
      batchMax: configService.getOrThrow<number>('REMINDERS_BATCH_MAX'),
      hydrationHour: configService.getOrThrow<number>('REMINDER_HYDRATION_HOUR'),
      mealHour: configService.getOrThrow<number>('REMINDER_MEAL_HOUR'),
      activityHour: configService.getOrThrow<number>('REMINDER_ACTIVITY_HOUR'),
      activityInactiveDays: configService.getOrThrow<number>('REMINDER_ACTIVITY_INACTIVE_DAYS'),
    },
    trustProxyHops: configService.getOrThrow<number>('TRUST_PROXY_HOPS'),
  };
}
