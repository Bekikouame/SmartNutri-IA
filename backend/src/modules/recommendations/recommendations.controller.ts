import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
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
import {
  GenerationResultDto,
  RecommendationDto,
  RecommendationPageDto,
  UpdateRecommendationStatusDto,
} from './dto/recommendation.dto.js';
import { SearchRecommendationsDto } from './dto/search-recommendations.dto.js';
import { RecommendationsService } from './recommendations.service.js';

/**
 * Recommandations, sous `/api/v1/recommendations`.
 *
 * ## POURQUOI A LA RACINE, ALORS QUE LES OBJECTIFS SONT SOUS `users/me`
 *
 * L'URL suit le module du cahier des charges. `user_goals` appartient au
 * MODULE A, « Utilisateurs et confidentialite », servi sous `/users/me/...`
 * depuis l'etape 5 ; `recommendations` constitue a lui seul le MODULE F. Un
 * conseil n'est pas une piece du dossier personnel : c'est une production de
 * l'application, qui se consulte et se classe.
 *
 * ## IL N'Y A PAS DE `DELETE`
 *
 * Volontairement, et pour la raison de l'etape 8 sur les analyses : le §10
 * demande l'historique des recommandations. `dismissed` exprime deja « ce
 * conseil ne m'interesse pas » tout en conservant la trace de ce que
 * l'application a conseille - ce qui est verifiable apres coup, contrairement
 * a une ligne supprimee.
 *
 * Les conseils disparaissent avec leur compte, par cascade. Pas autrement.
 */
@ApiTags('Recommandations')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'recommendations', version: '1' })
export class RecommendationsController {
  constructor(private readonly recommendations: RecommendationsService) {}

  @Post('generate')
  @ApiOperation({
    summary: 'Produire les recommandations du moment',
    description:
      'Execute les regles sur vos donnees CONFIRMEES — repas confirmes, seances, ' +
      'hydratation, objectif actif, allergies declarees. Jamais sur les detections ' +
      'd’IA non validees (§9). ' +
      'Appeler deux fois de suite ne cree rien la seconde fois : un seul conseil par ' +
      'type est cree par tranche de 24 heures. ' +
      'Chaque conseil porte son `reason`, qui contient les chiffres ET les seuils ' +
      'ayant declenche la regle, de quoi refaire le raisonnement a la main.',
  })
  @ApiCreatedResponse({ type: GenerationResultDto })
  public async generate(
    @CurrentUser() utilisateur: AuthenticatedUser,
  ): Promise<GenerationResultDto> {
    return this.recommendations.generate(utilisateur.id);
  }

  @Get()
  @ApiOperation({
    summary: 'Historique des recommandations',
    description:
      'Du plus recent au plus ancien. `status=new` donne les conseils non encore vus. ' +
      'Les conseils ecartes restent lisibles : c’est ce qui permet de revenir sur une ' +
      'decision, et de verifier apres coup ce que l’application a conseille.',
  })
  @ApiOkResponse({ type: RecommendationPageDto })
  @ApiBadRequestResponse({ description: 'Critere inconnu ou pagination hors bornes.' })
  public async search(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Query() dto: SearchRecommendationsDto,
  ): Promise<RecommendationPageDto> {
    return this.recommendations.search(utilisateur.id, dto);
  }

  @Get(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Lire une recommandation',
    description:
      'Renvoie 404 pour un conseil inexistant COMME pour celui d’un autre compte : un ' +
      '403 confirmerait au demandeur que l’identifiant existe.',
  })
  @ApiOkResponse({ type: RecommendationDto })
  @ApiNotFoundResponse({ description: 'Aucune recommandation de cet identifiant sur ce compte.' })
  public async read(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<RecommendationDto> {
    return this.recommendations.read(utilisateur.id, id);
  }

  @Patch(':id/status')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Marquer un conseil vu, accepte ou ecarte',
    description:
      'Toutes les transitions sont permises, retour en arriere compris : aucune ' +
      'statistique ne depend de ce statut. `dismissed` libere la place pour un nouveau ' +
      'conseil du meme type — ecarter un conseil signifie « celui-ci ne m’interesse ' +
      'pas », pas « ne me parlez plus de nutrition ».',
  })
  @ApiOkResponse({ type: RecommendationDto })
  @ApiNotFoundResponse({ description: 'Aucune recommandation de cet identifiant sur ce compte.' })
  public async changeStatus(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRecommendationStatusDto,
  ): Promise<RecommendationDto> {
    return this.recommendations.changeStatus(utilisateur.id, id, dto.status);
  }
}
