import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_CONFIG, buildAppConfiguration } from './configuration.js';
import { resolveEnvFilePaths } from './env-files.js';
import { validateEnvironment } from './validation.js';

/**
 * Module de configuration de l'application.
 *
 * ROLE
 * Charger et valider l'environnement, puis exposer la configuration typee
 * sous le jeton `APP_CONFIG`.
 *
 * POURQUOI UN MODULE DEDIE PLUTOT QUE DES FOURNISSEURS DANS `AppModule`
 * Un module dynamique cree par `forRootAsync` — c'est le cas de
 * `TypeOrmCoreModule` — ne voit PAS les fournisseurs declares dans
 * `AppModule` : il ne peut donc pas injecter `APP_CONFIG`. En isolant la
 * configuration dans un module `@Global`, elle devient resoluble depuis
 * n'importe quel module, dynamique compris.
 *
 * `@Global` est justifie ici : la configuration est une dependance
 * transversale, demandee par presque tous les modules. L'alternative serait
 * de reimporter ce module dans chacun d'eux, sans aucun gain.
 */
@Global()
@Module({
  imports: [
    /**
     * - `isGlobal` evite de reimporter `ConfigModule` dans chaque module.
     * - `validate` bloque le demarrage si l'environnement est invalide.
     * - `cache` evite une lecture repetee de l'environnement.
     * - `envFilePath` est calcule depuis NODE_ENV par `resolveEnvFilePaths`,
     *   et NON par une liste de priorite fixe. Voir `env-files.ts` : une
     *   priorite fixe faisait charger `.env.test` en permanence, donc
     *   demarrer l'application de developpement sur la base de test.
     */
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment,
      envFilePath: resolveEnvFilePaths(process.env.NODE_ENV),
      // En production, la configuration vient de l'orchestrateur et non d'un
      // fichier depose sur le disque.
      ignoreEnvFile: process.env.NODE_ENV === 'production',
    }),
  ],
  providers: [
    {
      provide: APP_CONFIG,
      inject: [ConfigService],
      useFactory: buildAppConfiguration,
    },
  ],
  exports: [APP_CONFIG],
})
export class AppConfigModule {}
