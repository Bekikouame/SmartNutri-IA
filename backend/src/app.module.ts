import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor.js';
import { AppConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';

/**
 * Module racine de l'application.
 *
 * ROLE
 * Assembler les modules fondamentaux et enregistrer les elements transverses.
 *
 * L'ORDRE DES IMPORTS EST SIGNIFICATIF
 * `AppConfigModule` vient en premier : il valide l'environnement. Si une
 * variable est absente ou invalide, le demarrage s'arrete AVANT qu'une
 * connexion a PostgreSQL soit tentee, ce qui donne un message d'erreur
 * pointant la vraie cause plutot qu'un echec de connexion trompeur.
 *
 * CHOIX : filtre et intercepteur declares ici plutot que dans `main.ts`.
 * Un `app.useGlobalFilters(...)` dans `main.ts` ne s'applique PAS aux tests
 * crees avec `Test.createTestingModule`, car ceux-ci ne passent pas par
 * `main.ts`. En les declarant comme fournisseurs `APP_FILTER` et
 * `APP_INTERCEPTOR`, le comportement est identique en production et en test,
 * et le filtre peut recevoir des dependances injectees.
 *
 * Les modules metier (auth, users, meals, ai-analysis...) seront ajoutes ici
 * au fur et a mesure des etapes 4 a 12.
 */
@Module({
  imports: [AppConfigModule, DatabaseModule, HealthModule],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
  ],
})
export class AppModule {}
