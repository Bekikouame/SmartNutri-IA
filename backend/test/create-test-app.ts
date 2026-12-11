import type { Server } from 'node:http';

import { type INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';

import { AppModule } from '../src/app.module.js';
import {
  API_DEFAULT_VERSION,
  API_GLOBAL_PREFIX,
  APP_CONFIG,
  buildAppConfiguration,
  type AppConfiguration,
} from '../src/config/configuration.js';

/** Racine des routes versionnees, par exemple « /api/v1 ». */
export const API_ROOT = `/${API_GLOBAL_PREFIX}/v${API_DEFAULT_VERSION}`;

/** Application de test, accompagnee de son module pour acceder aux services. */
export interface TestApp {
  readonly app: INestApplication<Server>;
  readonly moduleRef: TestingModule;
}

/**
 * Demarre l'application dans la meme configuration que `src/main.ts`.
 *
 * POURQUOI CETTE FONCTION EXISTE
 *
 * `Test.createTestingModule` ne passe pas par `main.ts` : ni le prefixe
 * global, ni le versionnement, ni le `ValidationPipe` ne sont appliques. Chaque
 * fichier de test devait donc les reappliquer, et le faisait par copie.
 *
 * Le risque est reel et deja identifie a l'etape 1 : un reglage change dans
 * `main.ts` et oublie dans un test donne une suite verte sur une application
 * qui ne se comporte plus comme en production. Le cas le plus dangereux est
 * `forbidNonWhitelisted` : sans lui, un test croirait qu'un champ inattendu est
 * accepte, alors que la production le refuse - ou l'inverse.
 *
 * Les reglages sont donc poses une seule fois, ici, pour tous les tests de bout
 * en bout.
 *
 * CE QUI N'EST PAS REPRODUIT, ET POURQUOI
 *  - helmet et CORS : ce sont des en-tetes de reponse, sans effet sur les
 *    requetes faites par supertest, qui n'est pas un navigateur.
 *  - Swagger : monte uniquement par les tests qui le verifient.
 *  - `enableShutdownHooks` : les tests ferment l'application eux-memes.
 *
 * @param options.logger true pour voir les journaux de Nest pendant un
 *   diagnostic. Desactive par defaut, sinon la sortie des tests est illisible.
 * @param options.surchargeConfig transforme la configuration REELLE avant
 *   qu'elle ne soit injectee. Ajoute a l'etape 13.
 *
 * ## POURQUOI UNE SURCHARGE DE CONFIGURATION EXISTE
 *
 * La limitation de debit ne se teste pas avec les valeurs de `.env.test`, qui
 * sont volontairement enormes : sans cela, les centaines de requetes des
 * autres suites - toutes emises depuis la meme adresse en quelques secondes -
 * recevraient des 429 et feraient echouer des tests qui n'ont rien a voir
 * avec le debit.
 *
 * La surcharge part de la configuration reelle, construite par la VRAIE
 * fabrique a partir de l'environnement valide, et n'en change que ce que le
 * test demande. Fournir un objet entier a la main aurait laisse le test
 * passer avec une base ou un stockage faux.
 */
export async function createTestApp(
  options: {
    logger?: boolean;
    surchargeConfig?: (config: AppConfiguration) => AppConfiguration;
  } = {},
): Promise<TestApp> {
  const constructeur = Test.createTestingModule({ imports: [AppModule] });

  if (options.surchargeConfig !== undefined) {
    const surcharge = options.surchargeConfig;

    constructeur.overrideProvider(APP_CONFIG).useFactory({
      inject: [ConfigService],
      factory: (configService: ConfigService) => surcharge(buildAppConfiguration(configService)),
    });
  }

  const moduleRef = await constructeur.compile();

  const app = moduleRef.createNestApplication<INestApplication<Server>>({
    logger: options.logger === true ? undefined : false,
  });

  app.setGlobalPrefix(API_GLOBAL_PREFIX);
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: API_DEFAULT_VERSION });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  await app.init();

  return { app, moduleRef };
}
