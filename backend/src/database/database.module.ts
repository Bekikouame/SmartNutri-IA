import { Logger, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppConfigModule } from '../config/config.module.js';
import { APP_CONFIG, type AppConfiguration } from '../config/configuration.js';
import { buildDataSourceOptions } from './data-source-options.js';

/**
 * Module d'acces a la base de donnees.
 *
 * ROLE
 * Etablir la connexion PostgreSQL et rendre `DataSource` ainsi que les
 * repositories injectables dans toute l'application.
 *
 * `forRootAsync` plutot que `forRoot` : les options dependent de la
 * configuration, qui n'est disponible qu'apres validation de l'environnement.
 * `inject: [APP_CONFIG]` garantit l'ordre — la configuration est resolue
 * avant que la connexion soit tentee.
 *
 * AUCUNE ENTITE N'EST ENCORE DECLAREE. Le modele de donnees — les 20 tables —
 * fait l'objet de l'etape 3. A ce stade, le module etablit et verifie la
 * connexion, rien de plus.
 */
@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      // `imports` est INDISPENSABLE : `forRootAsync` cree un module dynamique
      // distinct (TypeOrmCoreModule) qui ne voit pas les fournisseurs des
      // autres modules. Sans cette ligne, l'injection de APP_CONFIG echoue
      // au demarrage avec « Nest can't resolve dependencies ».
      imports: [AppConfigModule],
      inject: [APP_CONFIG],
      useFactory: (config: AppConfiguration) => {
        const logger = new Logger('DatabaseModule');

        // On journalise la cible de la connexion, JAMAIS le mot de passe.
        logger.log(
          `Connexion a PostgreSQL : ${config.database.user}@${config.database.host}:` +
            `${config.database.port}/${config.database.name} ` +
            `(TLS ${config.database.ssl ? 'actif' : 'inactif'}, pool max ${config.database.poolMax})`,
        );

        return {
          ...buildDataSourceOptions(config.database, config.isProduction),

          // Nombre de tentatives au demarrage. Utile sous Docker Compose :
          // l'application peut demarrer quelques instants avant que
          // PostgreSQL accepte les connexions.
          retryAttempts: config.isTest ? 1 : 5,
          retryDelay: 2_000,

          // Si la base reste injoignable, on veut un echec franc et un code
          // de sortie non nul, pour que l'orchestrateur le detecte.
          toRetry: () => true,
          autoLoadEntities: true,
        };
      },
    }),
  ],
})
export class DatabaseModule {}
