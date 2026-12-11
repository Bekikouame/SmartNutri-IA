import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { AccountController } from './account.controller.js';
import { AccountErasureService } from './account-erasure.service.js';
import { AllergiesController } from './allergies.controller.js';
import { AllergiesService } from './allergies.service.js';
import { ConsentsController } from './consents.controller.js';
import { ConsentsService } from './consents.service.js';
import { GoalsController } from './goals.controller.js';
import { GoalsService } from './goals.service.js';
import { ProfileController } from './profile.controller.js';
import { ProfileService } from './profile.service.js';
import { SettingsController } from './settings.controller.js';
import { SettingsService } from './settings.service.js';
import { UserAllergy } from './entities/user-allergy.entity.js';
import { UserConsent } from './entities/user-consent.entity.js';
import { UserGoal } from './entities/user-goal.entity.js';
import { UserProfile } from './entities/user-profile.entity.js';
import { User } from './entities/user.entity.js';
import { UserSettings } from './entities/user-settings.entity.js';

/**
 * Module « Profils et confidentialite » — etape 5.
 *
 * ## Quatre ressources, quatre paires controleur/service
 *
 * Elles sont separees et non fondues dans un `UsersService` unique, parce que
 * leurs regles n'ont rien en commun :
 *
 * | Ressource | Regle qui lui est propre |
 * |---|---|
 * | Profil | une ligne au plus, creee a la demande, remplacee en entier |
 * | Reglages | une ligne toujours presente, modifiee partiellement |
 * | Allergies | une collection, sans doublon de nom, donnee de sante |
 * | Consentements | **ajout seul** : la base refuse toute modification |
 *
 * Les reunir donnerait une classe dont chaque methode suivrait une convention
 * differente - le pire des deux mondes : ni la concision d'un service unique,
 * ni la clarte de services dedies.
 *
 * ## Aucun garde n'est declare ici
 *
 * `JwtAuthGuard` est deja global (`APP_GUARD`, enregistre dans `AuthModule`).
 * Toutes les routes de ce module sont donc protegees sans rien ajouter, et
 * aucune ne porte `@Public()` : ce sont toutes des donnees personnelles.
 *
 * C'est le sens de defaut choisi a l'etape 4 qui donne ce resultat : un oubli
 * ici coute un 401, jamais une route ouverte.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([User, UserProfile, UserSettings, UserAllergy, UserConsent, UserGoal]),
    // Deux modules importes pour l'effacement d'un compte, et pour lui seul :
    // `AuthModule` fournit la verification du mot de passe - exigee parce que
    // l'operation est irreversible et qu'un jeton vole ne doit pas suffire -,
    // et `StorageModule` la suppression des photos, qui doit avoir lieu AVANT
    // celle de la base. Voir `AccountErasureService`.
    AuthModule,
    StorageModule,
  ],
  controllers: [
    ProfileController,
    SettingsController,
    AllergiesController,
    ConsentsController,
    GoalsController,
    AccountController,
  ],
  providers: [
    ProfileService,
    SettingsService,
    AllergiesService,
    ConsentsService,
    GoalsService,
    AccountErasureService,
  ],
  // `ConsentsService` est exporte depuis la correction des consentements : les
  // modules Repas et Intelligence artificielle doivent REFUSER une operation
  // dont le consentement est retire. Ils lisent donc `user_consents` par le
  // module qui en est proprietaire, et non en SQL direct - la table n'est
  // interrogee qu'ici. Le sens de la dependance est sur : ni l'un ni l'autre
  // n'est connu de ce module.
  exports: [GoalsService, ConsentsService],
})
export class UsersModule {}
