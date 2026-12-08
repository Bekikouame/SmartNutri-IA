import { Module } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

/**
 * Module de supervision.
 *
 * Isole dans son propre module plutot que place dans `app.module.ts` : il
 * grossira aux etapes 2, 7 et 8 (verification de PostgreSQL, du stockage des
 * images et du service IA), et doit rester testable seul.
 */
@Module({
  controllers: [HealthController],
  providers: [HealthService],
  exports: [HealthService],
})
export class HealthModule {}
