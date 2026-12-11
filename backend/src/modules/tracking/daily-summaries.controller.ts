import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/jwt-payload.js';
import { DailySummariesService } from './daily-summaries.service.js';
import {
  DailySummaryDto,
  DailySummaryPageDto,
  RecalculateDto,
  RecalculationResultDto,
} from './dto/daily-summary.dto.js';
import { SearchDailySummariesDto } from './dto/search-tracking.dto.js';
import { RECALCUL_JOURS_MAX } from './jour.js';

/**
 * Resumes quotidiens, sous `/api/v1/daily-summaries`.
 *
 * ## TROIS ROUTES, ET AUCUNE N'ECRIT DE VALEUR
 *
 * Il n'y a ni `POST` a la racine, ni `PATCH`, ni `DELETE`. La table est
 * **derivee** : ses huit totaux ne viennent que des repas confirmes, des
 * seances et des prises d'eau. Laisser un client en ecrire un seul reviendrait
 * a inscrire dans un dossier de sante un chiffre que rien ne justifie - et les
 * statistiques de la periode s'en nourriraient.
 *
 * `POST /recalculate` n'echappe pas a la regle : il ne prend **aucune valeur**,
 * seulement les journees a reconstruire depuis les sources.
 */
@ApiTags('Suivi — resumes quotidiens')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'daily-summaries', version: '1' })
export class DailySummariesController {
  constructor(private readonly resumes: DailySummariesService) {}

  // `recalculate` est declaree AVANT `:date`. Sans cet ordre, Nest ferait
  // correspondre le chemin au parametre et la route serait inatteignable.
  @Post('recalculate')
  @ApiOperation({
    summary: 'Recalculer une ou plusieurs journees',
    description:
      'La METHODE DE RECALCUL IDEMPOTENTE exigee par le §5.19. Sans bornes, recalcule la ' +
      'journee UTC en cours. Les valeurs sont entierement reconstruites depuis les repas ' +
      'CONFIRMES, les seances et les prises d’eau — jamais incrementees, ce qui serait ' +
      'faux des le second passage. Appeler cette route deux fois de suite laisse les ' +
      'memes valeurs et le meme identifiant de ligne ; seul `updatedAt` avance. ' +
      'Une journee SANS aucune donnee ne recoit pas de ligne, et une ligne dont la ' +
      'journee s’est videe est supprimee : une ligne a zero affirmerait « 0 kcal ' +
      'consommee », alors que l’utilisateur a mange sans rien enregistrer. ' +
      `Au plus ${String(RECALCUL_JOURS_MAX)} journees par appel.`,
  })
  @ApiCreatedResponse({ type: RecalculationResultDto })
  @ApiBadRequestResponse({ description: 'Dates invalides, bornes inversees, ou plage trop large.' })
  public async recalculate(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Body() dto: RecalculateDto,
  ): Promise<RecalculationResultDto> {
    return this.resumes.recalculate(utilisateur.id, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'Historique des resumes',
    description:
      'Sert les lignes STOCKEES, de la plus recente a la plus ancienne. Une journee ' +
      'absente signifie « rien d’enregistre ce jour-la » ou « jamais recalculee » : ' +
      '`updatedAt` permet de distinguer les deux.',
  })
  @ApiOkResponse({ type: DailySummaryPageDto })
  @ApiBadRequestResponse({ description: 'Dates invalides ou bornes inversees.' })
  public async search(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Query() dto: SearchDailySummariesDto,
  ): Promise<DailySummaryPageDto> {
    return this.resumes.search(utilisateur.id, dto);
  }

  @Get(':date')
  @ApiOperation({ summary: 'Lire le resume d’une journee' })
  @ApiParam({ name: 'date', example: '2026-12-10', description: 'Journee UTC, format AAAA-MM-JJ.' })
  @ApiOkResponse({ type: DailySummaryDto })
  @ApiBadRequestResponse({ description: 'Date invalide.' })
  @ApiNotFoundResponse({
    description: 'Journee sans donnee enregistree, ou jamais recalculee — le message distingue.',
  })
  public async read(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('date') date: string,
  ): Promise<DailySummaryDto> {
    return this.resumes.read(utilisateur.id, date);
  }
}
