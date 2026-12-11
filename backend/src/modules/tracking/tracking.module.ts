import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { DailySummariesController } from './daily-summaries.controller.js';
import { DailySummariesService } from './daily-summaries.service.js';
import { DailySummary } from './entities/daily-summary.entity.js';
import { WaterIntake } from './entities/water-intake.entity.js';
import { WeightRecord } from './entities/weight-record.entity.js';
import { StatisticsController } from './statistics.controller.js';
import { StatisticsService } from './statistics.service.js';
import { WaterIntakeController } from './water-intake.controller.js';
import { WaterIntakeService } from './water-intake.service.js';
import { WeightRecordsController } from './weight-records.controller.js';
import { WeightRecordsService } from './weight-records.service.js';

/**
 * Module « Suivi » — etape 11.
 *
 * Trois tables du MODULE G du cahier des charges, et aucune migration : elles
 * existent depuis l'etape 3.
 *
 * ## `DailySummariesService` EST EXPORTE, ET C'EST LE POINT D'ARTICULATION
 *
 * Les resumes quotidiens dependent de trois sources qui appartiennent a trois
 * modules differents : les repas (etape 7), les seances (etape 9) et
 * l'hydratation (celui-ci). Un resume qui ne serait recalcule que sur demande
 * serait une photographie perimee, et le §5.19 exige qu'il soit calcule depuis
 * ces sources.
 *
 * `MealsModule` et `ActivitiesModule` importent donc ce module et appellent
 * `recalculerJour` apres chaque ecriture qui peut changer une journee. La
 * dependance ne va que dans ce sens : ce module ne connait ni l'un ni l'autre,
 * il lit leurs tables en SQL. Il n'y a donc aucun cycle.
 *
 * ## POURQUOI `StatisticsService` EST SEPARE
 *
 * Les statistiques ne sont pas une lecture de plus des resumes : elles
 * agregent une periode et touchent une quatrieme table, `weight_records`, que
 * le §5.19 n'a pas mise dans les resumes. Les melanger au service des resumes
 * aurait donne un fichier qui fait deux choses sans rapport l'une avec
 * l'autre.
 */
@Module({
  imports: [TypeOrmModule.forFeature([WeightRecord, WaterIntake, DailySummary])],
  controllers: [
    WeightRecordsController,
    WaterIntakeController,
    DailySummariesController,
    StatisticsController,
  ],
  providers: [WeightRecordsService, WaterIntakeService, DailySummariesService, StatisticsService],
  exports: [DailySummariesService],
})
export class TrackingModule {}
