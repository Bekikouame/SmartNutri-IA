import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { RateLimitGuard } from './common/rate-limit.guard.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor.js';
import { AppConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { ActivitiesModule } from './modules/activities/activities.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { FoodModule } from './modules/food/food.module.js';
import { AiModule } from './modules/ai/ai.module.js';
import { MealsModule } from './modules/meals/meals.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { RecommendationsModule } from './modules/recommendations/recommendations.module.js';
import { TrackingModule } from './modules/tracking/tracking.module.js';
import { StorageModule } from './modules/storage/storage.module.js';
import { UsersModule } from './modules/users/users.module.js';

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
 * Les modules metier restants (meals, ai-analysis...) seront ajoutes ici au
 * fur et a mesure des etapes 7 a 12. `UsersModule` a ete ajoute a l'etape 5
 * (profils, reglages, allergies, consentements) et `FoodModule` a l'etape 6
 * (catalogue alimentaire, en lecture seule).
 *
 * ATTENTION — `AuthModule` enregistre un garde GLOBAL (`APP_GUARD`). Depuis
 * l'etape 4, toute route de l'application est donc protegee par defaut, y
 * compris celles des modules ajoutes plus tard. Ouvrir une route exige le
 * decorateur `@Public()`. Ce sens de defaut est explique dans
 * `modules/auth/decorators/public.decorator.ts`.
 *
 * ## LIMITATION DE DEBIT — ETAPE 13
 *
 * Le §9 exige un « rate limiting ». `RateLimitGuard` est enregistre comme
 * SECOND garde global, apres celui de l'authentification.
 *
 * Le garde est ecrit dans le projet et non pris dans un paquet :
 * `@nestjs/throttler` a ete installe puis retire, parce qu'etant publie en
 * CommonJS il fait echouer le chargement de `AppModule` sous Jest - donc les
 * treize suites de bout en bout d'un coup. Le detail de la mesure est dans
 * `common/rate-limit.guard.ts`.
 *
 * **Ce que ce limiteur ne fait pas.** Son compteur vit dans la memoire du
 * processus. Deux instances derriere un repartiteur comptent donc chacune de
 * son cote, et la limite effective est multipliee par le nombre d'instances.
 * Pour une limite reellement partagee il faut un magasin commun - Redis -,
 * donc un service de plus et une dependance de plus : c'est une decision du
 * proprietaire, signalee dans l'audit de securite plutot que tranchee ici.
 */
@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    HealthModule,
    AuthModule,
    UsersModule,
    FoodModule,
    StorageModule,
    MealsModule,
    AiModule,
    ActivitiesModule,
    RecommendationsModule,
    TrackingModule,
    NotificationsModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    { provide: APP_GUARD, useClass: RateLimitGuard },
  ],
})
export class AppModule {}
