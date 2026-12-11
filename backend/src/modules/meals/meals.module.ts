import { Module } from '@nestjs/common';
import { TrackingModule } from '../tracking/tracking.module.js';
import { TypeOrmModule } from '@nestjs/typeorm';

import { FoodModule } from '../food/food.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { MealImage } from './entities/meal-image.entity.js';
import { MealItem } from './entities/meal-item.entity.js';
import { Meal } from './entities/meal.entity.js';
import { MealImagesController } from './meal-images.controller.js';
import { MealImagesService } from './meal-images.service.js';
import { MealItemsController } from './meal-items.controller.js';
import { MealItemsService } from './meal-items.service.js';
import { MealsController } from './meals.controller.js';
import { MealsService } from './meals.service.js';
import { UsersModule } from '../users/users.module.js';

/**
 * Repas et images — etape 7.
 *
 * Trois ressources, trois controleurs, treize routes, toutes protegees par le
 * garde global de l'etape 4 : aucune ne porte `@Public()`.
 *
 * ## LA DEPENDANCE ENTRE LES TROIS SERVICES VA DANS UN SEUL SENS
 *
 *     MealItemsService  ──┐
 *                         ├──>  MealsService  (controle d'appartenance)
 *     MealImagesService ──┘
 *                         └──>  StorageService
 *
 * `MealsService` ne depend d'AUCUN des deux autres, et c'est ce qui evite une
 * dependance circulaire. La fiche detaillee - repas + aliments + photos - est
 * donc assemblee par le controleur, pas par un service : voir le commentaire de
 * `MealsController`.
 *
 * `FoodItem` n'est pas enregistre ici : le calcul nutritionnel lit `food_items`
 * par du SQL, pas par un depot TypeORM, donc aucun depot n'est necessaire.
 */
@Module({
  // `FoodModule` est importe depuis la correction des allergenes :
  // `MealItemsService` a besoin de `AllergenAlertsService` pour alerter a
  // l'ajout d'un aliment. Le sens de la dependance est sur - `FoodModule`
  // ne connait pas les repas - donc aucun cycle n'est possible.
  imports: [
    TypeOrmModule.forFeature([Meal, MealItem, MealImage]),
    StorageModule,
    TrackingModule,
    FoodModule,
    // `UsersModule` depuis la correction des consentements : l'envoi d'une
    // photo exige `photo_storage`. Aucun cycle - ce module n'est connu ni de
    // `UsersModule` ni de ses dependances.
    UsersModule,
  ],
  controllers: [MealsController, MealItemsController, MealImagesController],
  providers: [MealsService, MealItemsService, MealImagesService],
  // Les trois services sont exportes depuis l'etape 8 : le module
  // Intelligence artificielle a besoin des trois, et pour une raison qui tient
  // a la propriete des donnees. Il ecrit dans `meal_items` a la confirmation
  // et change `meal_images.processing_status` pendant l'analyse ; il pourrait
  // le faire en SQL direct, mais la formule nutritionnelle et le controle
  // d'appartenance seraient alors ecrits a deux endroits. Les tables de ce
  // module ne sont ecrites que par ce module.
  exports: [MealsService, MealItemsService, MealImagesService],
})
export class MealsModule {}
