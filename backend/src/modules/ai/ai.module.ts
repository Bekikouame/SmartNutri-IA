import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { FoodModule } from '../food/food.module.js';
import { MealsModule } from '../meals/meals.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { AiAnalysesController } from './ai-analyses.controller.js';
import { AiAnalysesService } from './ai-analyses.service.js';
import { AiAnalysis } from './entities/ai-analysis.entity.js';
import { DetectedFood } from './entities/detected-food.entity.js';
import { FOOD_ANALYSIS_PROVIDER } from './food-analysis.provider.js';
import { SimulatedFoodAnalysisProvider } from './simulated-food-analysis.provider.js';
import { UsersModule } from '../users/users.module.js';

/**
 * Intelligence artificielle — etape 8.
 *
 * ## LE SEUL ENDROIT OU LE MOTEUR EST CHOISI
 *
 * La liaison ci-dessous est l'unique point du projet qui decide quel moteur
 * tourne :
 *
 *     { provide: FOOD_ANALYSIS_PROVIDER, useClass: SimulatedFoodAnalysisProvider }
 *
 * C'est ce que le §8 demande : « Cree une interface de service permettant de
 * remplacer facilement un moteur simule par un veritable modele IA. » Le jour
 * ou un moteur reel existera - « un service Python independant », dit le
 * cahier des charges - une classe `HttpFoodAnalysisProvider` sera ecrite et
 * **cette ligne** changera. Aucun service, aucun controleur, aucun test de
 * comportement n'aura a bouger : `AiAnalysesService` ne connait que
 * l'interface.
 *
 * Il n'y a pas de variable d'environnement choisissant entre les deux. Une
 * seule implementation existe, et un reglage a valeur unique donnerait
 * l'illusion d'un choix tout en restant du code mort.
 *
 * ## DEPENDANCES
 *
 *     AiAnalysesService ──> MealsService          (appartenance, statut du repas)
 *                      ├──> MealImagesService     (URL signee, etat de la photo)
 *                      ├──> MealItemsService      (ecriture des lignes confirmees)
 *                      ├──> FoodItemsService      (rapprochement au catalogue)
 *                      └──> NotificationsService  (etape 12 : analyse terminee)
 *
 * Toutes vont dans le meme sens : ni `MealsModule` ni `FoodModule` ne connait
 * ce module. Aucune dependance circulaire n'est donc possible, et c'est ce qui
 * permet au flux metier du §7 de rester lisible de bout en bout.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([AiAnalysis, DetectedFood]),
    MealsModule,
    FoodModule,
    NotificationsModule,
    // `UsersModule` depuis la correction des consentements : lancer une analyse
    // exige `ai_photo_analysis`.
    UsersModule,
  ],
  controllers: [AiAnalysesController],
  providers: [
    AiAnalysesService,
    SimulatedFoodAnalysisProvider,
    { provide: FOOD_ANALYSIS_PROVIDER, useClass: SimulatedFoodAnalysisProvider },
  ],
})
export class AiModule {}
