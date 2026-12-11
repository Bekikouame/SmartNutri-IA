import { Module } from '@nestjs/common';
import { TrackingModule } from '../tracking/tracking.module.js';
import { TypeOrmModule } from '@nestjs/typeorm';

import { ActivitiesController } from './activities.controller.js';
import { ActivitiesImportService } from './activities-import.service.js';
import { ActivitiesService } from './activities.service.js';
import { ActivitySessionsController } from './activity-sessions.controller.js';
import { ActivitySessionsService } from './activity-sessions.service.js';
import { Activity } from './entities/activity.entity.js';
import { ActivitySession } from './entities/activity-session.entity.js';

/**
 * Module « Activites physiques » — etape 9.
 *
 * ## DEUX CONTROLEURS, CONTRAIREMENT AU MODULE ALIMENTAIRE
 *
 * Le module `FoodModule` n'a qu'un controleur pour deux ressources, parce que
 * les categories et les aliments ne forment qu'une seule chose du point de vue
 * du client - un catalogue qu'on parcourt - et que leurs routes sont toutes de
 * simples lectures.
 *
 * Ici les deux ressources n'ont rien en commun :
 *
 *  - le catalogue est une donnee de reference partagee, en lecture seule ;
 *  - les seances appartiennent a un utilisateur, et sont en ecriture complete.
 *
 * Elles n'ont ni le meme proprietaire, ni les memes verbes, ni les memes
 * regles de securite. Les melanger dans un controleur demanderait au lecteur
 * de verifier, route par route, de quel regime il s'agit.
 *
 * ## `WeightRecord` N'EST PAS DECLARE ICI, ET POURTANT IL EST LU
 *
 * L'estimation des calories lit `weight_records` par une sous-requete SQL, sans
 * passer par un depot TypeORM. Declarer l'entite dans `forFeature` serait
 * inutile - aucun depot n'est injecte - et trompeur, en suggerant que ce
 * module ecrit dans cette table. Il ne la lit que pour expliquer un chiffre ;
 * elle appartient au module des utilisateurs, et ses routes d'ecriture
 * arrivent a l'etape 11.
 *
 * ## `ActivitiesImportService` est exporte, mais n'a pas de route
 *
 * Il sert la commande `npm run activites:import`, pas l'API. L'exporter permet
 * aussi aux tests de peupler le catalogue par le meme chemin que la
 * production, et non par des insertions SQL ecrites pour l'occasion.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Activity, ActivitySession]), TrackingModule],
  controllers: [ActivitiesController, ActivitySessionsController],
  providers: [ActivitiesService, ActivitySessionsService, ActivitiesImportService],
  exports: [ActivitiesImportService],
})
export class ActivitiesModule {}
