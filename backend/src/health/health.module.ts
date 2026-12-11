import { Module } from '@nestjs/common';
import { StorageModule } from '../modules/storage/storage.module.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

/**
 * Module de supervision.
 *
 * Isole dans son propre module plutot que place dans `app.module.ts` : il
 * doit rester testable seul.
 *
 * `StorageModule` est importe depuis l'etape 13 : la sonde de disponibilite
 * verifie desormais le stockage des images en plus de PostgreSQL. Sans cette
 * verification, l'orchestrateur aurait declare le service « pret » alors que
 * tout envoi de photo echouait - exactement la panne qu'une sonde est censee
 * empecher.
 */
@Module({
  imports: [StorageModule],
  controllers: [HealthController],
  providers: [HealthService],
  exports: [HealthService],
})
export class HealthModule {}
