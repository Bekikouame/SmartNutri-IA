import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/jwt-payload.js';
import { StatisticsPeriodDto } from './dto/search-tracking.dto.js';
import { StatisticsDto } from './dto/statistics.dto.js';
import { PERIODE_DEFAUT_JOURS, StatisticsService } from './statistics.service.js';
import { PERIODE_JOURS_MAX } from './jour.js';

/**
 * Statistiques d'une periode, sous `/api/v1/statistics`.
 *
 * Une seule route, en lecture. Rien a ecrire : tout est derive.
 */
@ApiTags('Suivi — statistiques')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'statistics', version: '1' })
export class StatisticsController {
  constructor(private readonly statistiques: StatisticsService) {}

  @Get()
  @ApiOperation({
    summary: 'Statistiques d’une periode',
    description:
      `Par defaut les ${String(PERIODE_DEFAUT_JOURS)} derniers jours, au plus ` +
      `${String(PERIODE_JOURS_MAX)}. Calculees a partir des resumes quotidiens STOCKES, ` +
      'pour que l’utilisateur retrouve dans la statistique les chiffres qu’il a vus jour ' +
      'par jour : une periode jamais recalculee rend donc des totaux incomplets, et ' +
      '`daysTracked` dit exactement sur combien de journees la reponse porte. ' +
      'Les moyennes sont PAR JOUR SUIVI et non par jour de la periode — diviser par 30 ' +
      'ferait apparaitre un deficit chez quiconque n’ouvre pas l’application le week-end. ' +
      'La reponse ne contient AUCUNE phrase : ni score, ni tendance, ni qualificatif. ' +
      'Comparer une moyenne a une cible appartient aux recommandations de l’etape 10, ' +
      'qui savent l’ecrire sans reprocher (§5.16, §5.17).',
  })
  @ApiOkResponse({ type: StatisticsDto })
  @ApiBadRequestResponse({
    description: 'Dates invalides, bornes inversees, ou periode trop large.',
  })
  public async compute(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Query() dto: StatisticsPeriodDto,
  ): Promise<StatisticsDto> {
    return this.statistiques.compute(utilisateur.id, dto);
  }
}
