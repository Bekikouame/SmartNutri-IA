import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Notification } from './entities/notification.entity.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';
import { RappelsScheduler } from './rappels.scheduler.js';
import { RappelsService } from './rappels.service.js';

/**
 * Module « Notifications » — etape 12.
 *
 * ## UNE ENTITE DECLAREE, DEUX TABLES LUES
 *
 * `forFeature` ne declare que `Notification`. Le service lit aussi
 * `user_settings`, pour la preference `notifications_enabled`, mais par une
 * requete SQL : declarer l'entite d'un autre module laisserait croire que
 * celui-ci y ecrit. Meme decision qu'aux etapes 9, 10 et 11.
 *
 * ## DEUX FONCTIONS IMPORTEES D'AUTRES MODULES, ET AUCUN MODULE IMPORTE
 *
 * `chercherTermeInterdit` vient de `recommendations/wording.js` et
 * `fenetreDeJours` de `tracking/jour.js`. Ce sont des fonctions **pures** :
 * elles n'ont ni etat ni dependance injectee, donc aucun module n'a besoin
 * d'etre importe ici, et aucune instance n'est partagee.
 *
 * Les deplacer dans `src/common/` serait plus propre a lire, mais toucherait
 * du code deja valide a l'etape 10 et a l'etape 11. La question est posee au
 * proprietaire du projet dans le rapport, a cote de celle - identique - de
 * `src/common/utils/dates.ts`, que les etapes 9 et 10 n'utilisent pas encore.
 *
 * ## CE MODULE N'EST IMPORTE QUE PAR CEUX QUI NOTIFIENT
 *
 * `AiModule` l'importe, parce qu'une analyse terminee est le seul evenement
 * que le serveur sache aujourd'hui signaler sans ordonnanceur. Les rappels de
 * repas, d'hydratation et d'activite - trois des six types de
 * `NotificationType` - n'ont aucun producteur : voir D-023, qui nomme ce
 * manque plutot que de le combler par un faux declencheur.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Notification])],
  controllers: [NotificationsController],
  // `RappelsService` lit `users`, `user_settings`, `water_intake`, `meals` et
  // `activity_sessions` en SQL, sans entite ni service de ces modules : il ne
  // fait que CHERCHER qui rappeler, et l'ecriture passe par
  // `NotificationsService`. Aucune dependance de module n'est donc ajoutee -
  // et surtout aucun cycle, alors que ce module est importe par l'IA.
  providers: [NotificationsService, RappelsService, RappelsScheduler],
  exports: [NotificationsService, RappelsService],
})
export class NotificationsModule {}
