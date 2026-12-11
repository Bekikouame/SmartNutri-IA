// `reflect-metadata` doit etre importe en PREMIER, avant tout decorateur :
// NestJS et TypeORM y stockent les metadonnees de type.
import 'reflect-metadata';

import { Logger, ValidationPipe, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import {
  API_DEFAULT_VERSION,
  API_GLOBAL_PREFIX,
  APP_CONFIG,
  SWAGGER_PATH,
  type AppConfiguration,
} from './config/configuration.js';

/**
 * Point d'entree du backend SmartNutri AI.
 *
 * Responsabilites, dans cet ordre precis :
 *   1. creer l'application NestJS ;
 *   2. appliquer les protections de securite ;
 *   3. fixer le prefixe et la version de l'API ;
 *   4. activer la validation globale des entrees ;
 *   5. exposer Swagger si la configuration l'autorise ;
 *   6. ecouter le port configure.
 */
async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');

  // Type Express explicite : `app.set('trust proxy', ...)` appartient a la
  // plateforme Express, pas a l'interface generique de NestJS. Le declarer
  // ici evite une assertion de type au point d'utilisation.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });

  // La configuration n'est lisible qu'une fois l'application creee : c'est
  // ConfigModule qui l'a validee pendant l'initialisation, et le fournisseur
  // APP_CONFIG qui l'a transformee en objet typee.
  const config = app.get<AppConfiguration>(APP_CONFIG);

  app.useLogger(buildLogLevels(config.logLevel));

  /**
   * SECURITE — confiance aux mandataires (etape 13).
   *
   * Express ne lit l'en-tete `X-Forwarded-For` que si on le lui demande, et
   * les deux reglages extremes sont dangereux :
   *
   *  - **ne jamais faire confiance** : derriere un repartiteur de charge,
   *    toutes les requetes portent l'adresse du repartiteur. La limitation de
   *    debit compte alors TOUS les utilisateurs ensemble, et le premier
   *    emballe fait repondre 429 aux autres ;
   *  - **faire confiance a tout** : n'importe quel client peut alors annoncer
   *    l'adresse qu'il veut, et contourner la limite a chaque requete.
   *
   * On declare donc un NOMBRE de mandataires de confiance. Express remonte
   * exactement ce nombre de sauts dans `X-Forwarded-For` et ignore le reste,
   * qui est sous le controle du client. Zero par defaut : aucune confiance,
   * le reglage sur pour une exposition directe.
   */
  if (config.trustProxyHops > 0) {
    app.set('trust proxy', config.trustProxyHops);
    logger.log(`Mandataires de confiance : ${String(config.trustProxyHops)}`);
  }

  /**
   * SECURITE — en-tetes HTTP.
   * helmet pose des en-tetes defensifs (nosniff, frameguard, HSTS...).
   * `crossOriginResourcePolicy` est assoupli car a l'etape 7 le client mobile
   * devra charger les photos de repas depuis un domaine de stockage distinct.
   */
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  /**
   * SECURITE — CORS.
   * Liste blanche explicite, jamais « * ». `credentials: true` est necessaire
   * pour que le refresh token puisse circuler dans un cookie a l'etape 4.
   */
  app.enableCors({
    origin: [...config.corsOrigins],
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 86_400,
  });

  /**
   * Versionnement par URL.
   * Combine au prefixe global, toute route devient `/api/v1/...`.
   * Ce mecanisme, plutot qu'un prefixe « api/v1 » en dur, permettra
   * d'exposer une v2 a cote de la v1 sans casser les applications mobiles
   * deja installees chez les utilisateurs.
   */
  app.setGlobalPrefix(API_GLOBAL_PREFIX);
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: API_DEFAULT_VERSION,
  });

  /**
   * SECURITE — validation globale des entrees.
   *
   * - `whitelist` supprime tout champ absent du DTO. Protection directe
   *   contre l'affectation de masse : un client qui enverrait
   *   `{"email": "...", "status": "admin"}` verrait `status` retire.
   * - `forbidNonWhitelisted` va plus loin et rejette la requete en 400, ce
   *   qui revele plus tot les erreurs d'integration du client mobile.
   * - `transform` convertit les charges utiles en instances de DTO, condition
   *   necessaire pour que les conversions de type fonctionnent.
   * - `enableImplicitConversion` permet de typer un parametre d'URL en
   *   `number` sans conversion manuelle dans chaque controleur.
   */
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
      // En production, on ne detaille pas les contraintes de validation :
      // elles renseignent un attaquant sur la structure interne des donnees.
      disableErrorMessages: config.isProduction,
    }),
  );

  // Arret propre : permet de fermer les connexions PostgreSQL a l'etape 2
  // au lieu de laisser des sessions ouvertes cote serveur.
  app.enableShutdownHooks();

  if (config.swaggerEnabled) {
    configureSwagger(app);
    logger.log(`Documentation Swagger : /${SWAGGER_PATH}`);

    /**
     * Swagger expose la forme complete de l'API : toutes les routes, tous les
     * champs, toutes les bornes de validation. Ce n'est pas une faille - rien
     * n'y est accessible sans jeton - mais c'est une carte offerte a qui
     * cherche une prise.
     *
     * Le demarrage n'est PAS interrompu : certaines equipes exposent
     * legitimement la documentation derriere un reseau prive, et refuser de
     * demarrer les en empecherait. L'avertissement, lui, est inscrit dans les
     * journaux de chaque demarrage, et le reglage figure dans la liste de
     * controle de deploiement.
     */
    if (config.isProduction) {
      logger.warn(
        'SWAGGER_ENABLED=true alors que NODE_ENV=production : la documentation de ' +
          'l’API est publiquement exposee. Mettez SWAGGER_ENABLED=false, ou ' +
          'restreignez l’acces en amont.',
      );
    }
  } else {
    logger.log('Documentation Swagger desactivee par configuration.');
  }

  await app.listen(config.port, config.host);

  logger.log(`SmartNutri AI — backend demarre en mode « ${config.nodeEnv} »`);
  logger.log(
    `API : http://${config.host}:${config.port}/${API_GLOBAL_PREFIX}/v${API_DEFAULT_VERSION}`,
  );
}

/**
 * Construit la liste des niveaux de journalisation actifs.
 *
 * Les niveaux de NestJS sont cumulatifs : demander `debug` active aussi
 * `log`, `warn` et `error`. On coupe la liste au niveau demande.
 */
function buildLogLevels(
  level: AppConfiguration['logLevel'],
): ('error' | 'warn' | 'log' | 'debug' | 'verbose')[] {
  const ordered = ['error', 'warn', 'log', 'debug', 'verbose'] as const;
  return [...ordered].slice(0, ordered.indexOf(level) + 1);
}

/**
 * Configure et monte la documentation Swagger.
 *
 * `addBearerAuth` est declare des maintenant : les modules des etapes 4 et
 * suivantes n'auront qu'a poser `@ApiBearerAuth()` sur leurs controleurs pour
 * que le bouton « Authorize » fonctionne dans l'interface.
 */
function configureSwagger(app: Parameters<typeof SwaggerModule.createDocument>[0]): void {
  const documentConfig = new DocumentBuilder()
    .setTitle('SmartNutri AI — API')
    .setDescription(
      'API REST de SmartNutri AI : nutrition, suivi du bien-etre et analyse des repas.\n\n' +
        'Les valeurs nutritionnelles et les calories brulees sont des ESTIMATIONS. ' +
        'Elles ne constituent ni un diagnostic ni un avis medical.',
    )
    .setVersion('0.1.0')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', in: 'header' },
      'access-token',
    )
    .addTag('Supervision', 'Etat de sante du service')
    .build();

  const document = SwaggerModule.createDocument(app, documentConfig);

  SwaggerModule.setup(SWAGGER_PATH, app, document, {
    swaggerOptions: {
      persistAuthorization: true,
      tagsSorter: 'alpha',
      operationsSorter: 'alpha',
    },
  });
}

// Une promesse rejetee au demarrage doit arreter le processus avec un code
// d'erreur, afin que Docker ou l'orchestrateur detecte l'echec au lieu de
// laisser un conteneur vivant mais non fonctionnel.
void bootstrap().catch((error: unknown) => {
  const logger = new Logger('Bootstrap');
  logger.error('Echec du demarrage du backend.', error instanceof Error ? error.stack : error);
  process.exit(1);
});
