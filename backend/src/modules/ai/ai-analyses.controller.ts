import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/jwt-payload.js';
import { AiAnalysesService } from './ai-analyses.service.js';
import { AnalysisDetailDto, AnalysisDto, StartAnalysisDto } from './dto/analysis.dto.js';
import { ConfirmAnalysisDto } from './dto/confirm-analysis.dto.js';

/**
 * Analyses d'images, sous `/api/v1/meals/:mealId/analyses`.
 *
 * ## POURQUOI CES ROUTES SONT SOUS LE REPAS
 *
 * Une analyse n'a aucun sens hors de son repas : elle porte sur une photo de ce
 * repas, et son resultat n'alimente que ce repas. Une route de premier niveau
 * `/analyses/:id` obligerait a retrouver le proprietaire par une jointure a
 * chaque appel, et rendrait possible d'enumerer des analyses sans jamais nommer
 * de repas.
 *
 * Imbriquees, les deux identifiants sont verifies ensemble - le service filtre
 * sur le COUPLE `(id, meal_id)` - et une analyse d'un autre repas donne 404,
 * meme s'il s'agit d'un autre repas du meme utilisateur.
 *
 * ## IL N'Y A NI `PATCH` NI `DELETE`
 *
 * Et c'est volontaire. Une analyse est le **compte-rendu d'une tentative** :
 * la modifier reviendrait a reecrire l'histoire, et la supprimer a effacer la
 * trace que le §8 demande justement de conserver (« Prevois la possibilite de
 * relancer une analyse sans ecraser l'historique precedent »).
 *
 * Pour obtenir un autre resultat, on en relance une : `POST` cree une nouvelle
 * ligne et laisse la precedente intacte. Et les analyses disparaissent avec
 * leur repas, par cascade - pas autrement.
 */
@ApiTags('Repas — analyses IA')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'meals/:mealId/analyses', version: '1' })
export class AiAnalysesController {
  constructor(private readonly analyses: AiAnalysesService) {}

  @Post()
  @ApiOperation({
    summary: 'Lancer une analyse sur une photo du repas',
    description:
      'Attend le resultat. **Une reponse 201 ne signifie pas que l’analyse a reussi** : ' +
      'lisez `status`. Une analyse en echec est enregistree et renvoyee avec ' +
      '`status: "failed"` et son `errorMessage`, parce que la demande, elle, a bien ' +
      'ete traitee et laisse une trace dans l’historique.',
  })
  @ApiCreatedResponse({ type: AnalysisDetailDto })
  @ApiBadRequestResponse({ description: 'Identifiant de photo mal forme.' })
  @ApiNotFoundResponse({ description: 'Repas ou photo inconnu sur ce compte.' })
  @ApiConflictResponse({
    description:
      'Repas deja fige, ou analyse de cette photo deja en cours (§8 : protection ' +
      'contre les traitements en double).',
  })
  public async start(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('mealId', ParseUUIDPipe) mealId: string,
    @Body() dto: StartAnalysisDto,
  ): Promise<AnalysisDetailDto> {
    return this.analyses.start(utilisateur.id, mealId, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'Historique des analyses du repas',
    description:
      'La plus recente d’abord. Les echecs ne sont PAS filtres : trois echecs suivis ' +
      'd’un succes disent quelque chose qu’une liste expurgee cacherait.',
  })
  @ApiOkResponse({ type: [AnalysisDto] })
  @ApiNotFoundResponse({ description: 'Aucun repas de cet identifiant sur ce compte.' })
  public async list(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('mealId', ParseUUIDPipe) mealId: string,
  ): Promise<AnalysisDto[]> {
    return this.analyses.list(utilisateur.id, mealId);
  }

  @Get(':analysisId')
  @ApiOperation({
    summary: 'Lire une analyse et ses detections',
    description:
      'Les detections ne portent AUCUNE valeur nutritionnelle : elles ne sont pas ' +
      'confirmees (§9). Chacune signale les allergies declarees qu’elle pourrait ' +
      'concerner, et la reponse porte un avertissement systematique sur ce que ' +
      'l’absence d’alerte ne prouve pas.',
  })
  @ApiOkResponse({ type: AnalysisDetailDto })
  @ApiNotFoundResponse({ description: 'Repas ou analyse inconnu sur ce compte.' })
  public async read(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('mealId', ParseUUIDPipe) mealId: string,
    @Param('analysisId', ParseUUIDPipe) analysisId: string,
  ): Promise<AnalysisDetailDto> {
    return this.analyses.read(utilisateur.id, mealId, analysisId);
  }

  @Post(':analysisId/confirm')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Confirmer les resultats et figer le repas',
    description:
      'Ecrit dans `meal_items` ce que l’utilisateur declare avoir mange, calcule les ' +
      'valeurs nutritionnelles depuis le catalogue, et passe le repas en `confirmed`. ' +
      'Les detections ne sont NI modifiees NI supprimees : elles restent la trace de ' +
      'ce que le moteur avait propose. Omettre une detection la rejette ; ajouter une ' +
      'ligne jamais detectee est permis.',
  })
  @ApiCreatedResponse({
    schema: { type: 'object', properties: { created: { type: 'number', example: 2 } } },
  })
  @ApiBadRequestResponse({ description: 'Liste vide, quantite hors bornes ou mal formee.' })
  @ApiNotFoundResponse({
    description: 'Repas, analyse ou fiche du catalogue inconnu. Rien n’est alors enregistre.',
  })
  @ApiConflictResponse({
    description: 'Repas deja fige, ou analyse qui n’est pas terminee avec succes.',
  })
  public async confirm(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('mealId', ParseUUIDPipe) mealId: string,
    @Param('analysisId', ParseUUIDPipe) analysisId: string,
    @Body() dto: ConfirmAnalysisDto,
  ): Promise<{ created: number }> {
    return this.analyses.confirm(utilisateur.id, mealId, analysisId, dto);
  }
}
