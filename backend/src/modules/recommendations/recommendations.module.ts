import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Recommendation } from './entities/recommendation.entity.js';
import { ObservationsService } from './observations.service.js';
import { RecommendationsController } from './recommendations.controller.js';
import { RecommendationsService } from './recommendations.service.js';

/**
 * Module « Recommandations » — etape 10.
 *
 * ## UNE SEULE ENTITE DECLAREE, POUR SIX TABLES LUES
 *
 * `forFeature` ne declare que `Recommendation`. Le moteur lit pourtant
 * `meals`, `meal_items`, `activity_sessions`, `water_intake`, `user_goals`,
 * `user_allergies` et `ai_analyses` - toutes par une requete SQL, aucune par
 * un depot TypeORM.
 *
 * C'est deliberé, et c'est la meme decision qu'a l'etape 9 pour
 * `weight_records`. Declarer sept entites laisserait croire que ce module
 * ecrit dans sept tables. Il n'ecrit que dans la sienne ; il **observe** les
 * autres, et elles appartiennent a leurs modules.
 *
 * ## POURQUOI `ObservationsService` EST SEPARE DU SERVICE PRINCIPAL
 *
 * Ce n'est pas une abstraction de confort - le §10 du cahier des charges
 * demande de ne pas les multiplier. La lecture des observations est une
 * requete de cinquante lignes qui touche sept tables, et c'est la seule partie
 * du moteur dont la justesse se verifie par du SQL. La separer permet de la
 * tester pour ce qu'elle est - des chiffres - independamment des regles, qui se
 * testent sur des chiffres fournis.
 *
 * ## LES OBJECTIFS NE SONT PAS ICI
 *
 * `user_goals` est servi par `UsersModule`, sous `/users/me/goals`, parce que
 * la table appartient au MODULE A du cahier des charges. Ce module ne lit
 * l'objectif actif que pour en deduire des observations.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Recommendation])],
  controllers: [RecommendationsController],
  providers: [RecommendationsService, ObservationsService],
  exports: [RecommendationsService],
})
export class RecommendationsModule {}
