import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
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
  MarkAllReadResultDto,
  NotificationDto,
  NotificationPageDto,
  UnreadCountDto,
} from './dto/notification.dto.js';
import { SearchNotificationsDto } from './dto/search-notifications.dto.js';
import { NotificationsService } from './notifications.service.js';

/**
 * Notifications, sous `/api/v1/notifications`.
 *
 * ## CINQ ROUTES, ET AUCUNE N'ECRIT DE NOTIFICATION
 *
 * Le §12 du cahier des charges demande quatre operations : creation,
 * consultation, lecture, historique. Trois sont ici ; la creation est interne,
 * pour les raisons detaillees dans `NotificationsService`.
 *
 * ## L'ORDRE DE DECLARATION COMPTE
 *
 * `GET /notifications/unread-count` est declaree AVANT `GET /notifications/:id`.
 * NestJS teste les routes dans l'ordre de declaration : l'inverse ferait
 * tomber « unread-count » dans le parametre `:id`, et le `ParseUUIDPipe`
 * repondrait 400 a une route parfaitement valide. Un test verrouille ce point,
 * sans quoi un reordonnancement anodin casserait la route la plus appelee de
 * l'application.
 *
 * ## IL N'Y A PAS DE `DELETE`
 *
 * Meme raison qu'a l'etape 10 pour les recommandations : le §12 demande
 * l'« historique ». Marquer lu fait disparaitre la notification du compteur et
 * de la liste des non-lues, ce qui est le besoin reel ; la supprimer effacerait
 * en plus la trace de ce que l'application a signale, et quand.
 *
 * Les notifications disparaissent avec leur compte, par cascade. Pas autrement.
 */
@ApiTags('Notifications')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'notifications', version: '1' })
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({
    summary: 'Historique des notifications',
    description:
      'De la plus recente a la plus ancienne. `isRead=false` donne exactement la liste ' +
      'du compteur de non-lues. Les bornes `from` et `to` portent sur la journee UTC, ' +
      'comme tous les historiques depuis l’etape 11.',
  })
  @ApiOkResponse({ type: NotificationPageDto })
  @ApiBadRequestResponse({ description: 'Critere inconnu, date invalide ou bornes inversees.' })
  public async search(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Query() dto: SearchNotificationsDto,
  ): Promise<NotificationPageDto> {
    return this.notifications.search(utilisateur.id, dto);
  }

  @Get('unread-count')
  @ApiOperation({
    summary: 'Nombre de notifications non lues',
    description:
      'La requete la plus frequente de l’application : un nombre, sans le texte des ' +
      'notifications. Un index partiel lui est dedie.',
  })
  @ApiOkResponse({ type: UnreadCountDto })
  public async unreadCount(@CurrentUser() utilisateur: AuthenticatedUser): Promise<UnreadCountDto> {
    return this.notifications.unreadCount(utilisateur.id);
  }

  @Get(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Lire une notification',
    description:
      'Ne la marque PAS lue : consulter et marquer lu sont deux operations, et un GET ' +
      'ne doit rien modifier. ' +
      'Renvoie 404 pour une notification inexistante COMME pour celle d’un autre ' +
      'compte : un 403 confirmerait au demandeur que l’identifiant existe.',
  })
  @ApiOkResponse({ type: NotificationDto })
  @ApiNotFoundResponse({ description: 'Aucune notification de cet identifiant sur ce compte.' })
  public async read(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<NotificationDto> {
    return this.notifications.read(utilisateur.id, id);
  }

  @Patch(':id/read')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Marquer une notification lue',
    description:
      'Idempotent : rappeler cette route sur une notification deja lue renvoie 200 et ' +
      'ne deplace pas `readAt`, qui garde la date de PREMIERE lecture. ' +
      'Il n’existe pas de route pour revenir a « non lue » : l’utilisateur a lu, et ' +
      'l’application n’a pas a pretendre le contraire.',
  })
  @ApiOkResponse({ type: NotificationDto })
  @ApiNotFoundResponse({ description: 'Aucune notification de cet identifiant sur ce compte.' })
  public async markRead(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<NotificationDto> {
    return this.notifications.markRead(utilisateur.id, id);
  }

  @Post('read-all')
  // 200 et non 201 : cet appel ne cree aucune ressource, il change l'etat de
  // lignes existantes. Un 201 ferait chercher au client un identifiant qui
  // n'existe pas.
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Marquer lues toutes les notifications',
    description:
      'Renvoie le nombre de notifications qui ont REELLEMENT change d’etat. Zero si ' +
      'tout etait deja lu, ce qui n’est pas une erreur.',
  })
  @ApiOkResponse({ type: MarkAllReadResultDto })
  public async markAllRead(
    @CurrentUser() utilisateur: AuthenticatedUser,
  ): Promise<MarkAllReadResultDto> {
    return this.notifications.markAllRead(utilisateur.id);
  }
}
