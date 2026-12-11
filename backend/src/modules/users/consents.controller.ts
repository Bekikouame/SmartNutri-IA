import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/jwt-payload.js';
import { ConsentsService } from './consents.service.js';
import { ConsentRecordDto, ConsentStateDto, RecordConsentDto } from './dto/consent.dto.js';

/**
 * Consentements, sous `/api/v1/users/me/consents`.
 *
 * ## TROIS ROUTES, ET AUCUNE QUI MODIFIE OU SUPPRIME
 *
 * `user_consents` est en ajout seul : un declencheur PostgreSQL refuse tout
 * `UPDATE` et tout `DELETE`, meme lances a la main en production. Il n'y a
 * donc ni `PATCH` ni `DELETE` ici - ce ne sont pas des routes oubliees, ce
 * sont des operations que la base refuserait.
 *
 * Retirer un consentement se fait donc par un `POST` avec `isGranted: false`,
 * qui AJOUTE une ligne. L'accord precedent reste visible dans l'historique :
 * un journal dont les lignes peuvent disparaitre ne prouve plus rien.
 */
@ApiTags('Consentements')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'users/me/consents', version: '1' })
export class ConsentsController {
  constructor(private readonly consentsService: ConsentsService) {}

  @Get()
  @ApiOperation({
    summary: 'Lire l’etat courant de ses consentements',
    description:
      'Renvoie TOUS les types, y compris ceux jamais repondus, qui ont isGranted: null. ' +
      'null (jamais repondu) et false (refuse explicitement) sont distincts : sans cette ' +
      'distinction, le client ne saurait pas quels consentements il reste a demander.',
  })
  @ApiOkResponse({ type: [ConsentStateDto] })
  public async currentState(
    @CurrentUser() utilisateur: AuthenticatedUser,
  ): Promise<ConsentStateDto[]> {
    return this.consentsService.currentState(utilisateur.id);
  }

  @Get('history')
  @ApiOperation({
    summary: 'Lire le journal complet de ses consentements',
    description:
      'Tous les actes, du plus recent au plus ancien. L’utilisateur a le droit de savoir ' +
      'ce qu’il a accepte et quand.',
  })
  @ApiOkResponse({ type: [ConsentRecordDto] })
  public async history(@CurrentUser() utilisateur: AuthenticatedUser): Promise<ConsentRecordDto[]> {
    return this.consentsService.history(utilisateur.id);
  }

  /**
   * 201 : une ligne est bien creee, y compris pour un retrait. C'est la nature
   * meme d'une table en ajout seul.
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Enregistrer un acte de consentement',
    description:
      'AJOUTE une ligne au journal : isGranted true pour accorder, false pour retirer. ' +
      'Un acte identique au precedent est quand meme enregistre - c’est un acte reel de ' +
      'l’utilisateur, a une date reelle. ' +
      'AVERTISSEMENT : retirer terms_of_service ou privacy_policy est accepte et ' +
      'enregistre, mais N’A AUCUNE CONSEQUENCE a ce stade. Le compte continue de ' +
      'fonctionner. Ce qui devrait alors se produire est une decision en attente.',
  })
  @ApiCreatedResponse({
    description: 'Acte enregistre. Renvoie l’etat courant de tous les types.',
    type: [ConsentStateDto],
  })
  @ApiBadRequestResponse({ description: 'Type de consentement inconnu.' })
  public async record(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Body() dto: RecordConsentDto,
  ): Promise<ConsentStateDto[]> {
    return this.consentsService.record(utilisateur.id, dto);
  }
}
