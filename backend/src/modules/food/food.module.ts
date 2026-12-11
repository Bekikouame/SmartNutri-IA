import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AllergenAlertsService } from './allergen-alerts.service.js';
import { AllergensController } from './allergens.controller.js';
import { CatalogueImportService } from './catalogue-import.service.js';
import { CategoriesService } from './categories.service.js';
import { FoodController } from './food.controller.js';
import { FoodItemsService } from './food-items.service.js';
import { FoodCategory } from './entities/food-category.entity.js';
import { Allergen } from './entities/allergen.entity.js';
import { FoodItem } from './entities/food-item.entity.js';

/**
 * Module « Catalogue alimentaire » — etape 6.
 *
 * ## Un seul controleur pour deux ressources
 *
 * Contrairement a l'etape 5, qui a quatre paires controleur/service, les
 * categories et les aliments partagent un controleur. La raison est qu'ils ne
 * forment qu'une seule chose du point de vue du client - un catalogue que l'on
 * parcourt - et que leurs quatre routes sont toutes de simples lectures, sans
 * regle propre a chacune. Deux controleurs de deux routes chacun n'apporteraient
 * qu'un fichier de plus.
 *
 * Les services, eux, restent separes : la recherche a sa propre logique, assez
 * dense pour ne pas etre melangee au comptage des categories.
 *
 * ## `CatalogueImportService` est exporte, mais n'a pas de route
 *
 * Il est utilise par la commande `npm run catalogue:import`, pas par l'API.
 * L'exporter permet aussi aux tests de peupler le catalogue par le meme chemin
 * que la production - et non par des insertions SQL ecrites pour l'occasion,
 * qui ne prouveraient rien sur l'import reel.
 */
@Module({
  imports: [TypeOrmModule.forFeature([FoodCategory, FoodItem, Allergen])],
  controllers: [FoodController, AllergensController],
  providers: [CategoriesService, FoodItemsService, CatalogueImportService, AllergenAlertsService],
  // `AllergenAlertsService` est exporte parce que TROIS modules en ont besoin :
  // les repas a l'ajout d'un aliment, l'IA sur ses detections, et ce module a
  // la lecture d'une fiche. Le calcul d'une alerte d'allergie ne doit exister
  // qu'a un seul endroit - trois copies finiraient par divergir, et une
  // divergence sur une alerte d'allergie ne se paie pas en ticket de bug.
  exports: [CatalogueImportService, FoodItemsService, AllergenAlertsService],
})
export class FoodModule {}
