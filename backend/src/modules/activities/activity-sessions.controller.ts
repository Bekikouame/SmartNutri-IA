import {
  Body,
  Controller,
  Delete,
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
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/jwt-payload.js';
import { ActivitySessionsService } from './activity-sessions.service.js';
import {
  ActivitySessionDto,
  ActivitySessionPageDto,
  CreateActivitySessionDto,
  UpdateActivitySessionDto,
} from './dto/activity-session.dto.js';
import { SearchActivitySessionsDto } from './dto/search-activity-sessions.dto.js';

/**
 * Seances d'activite de l'utilisateur, sous `/api/v1/activity-sessions`.
 *
 * ## IL N'Y A PAS DE `userId` DANS CES URL
 *
 * Meme decision qu'aux etapes 5, 7 et 8, pour la meme raison : le §9 impose
 * qu'un utilisateur ne puisse jamais consulter les donnees d'un autre.
 * L'identifiant du proprietaire vient du jeton verifie et n'est pas exprimable
 * par le client, donc il n'y a rien a comparer - et rien a oublier de
 * comparer.
 *
 * ## AUCUNE ROUTE N'ACCEPTE DE CALORIES
 *
 * Ni `POST`, ni `PATCH`. L'estimation est calculee par le serveur a partir de
 * l'intensite de l'activite, de la duree et du releve de poids le plus proche
 * de la seance. Voir `calories-estimation.ts` pour la methode et ses trois
 * limites assumees.
 */
@ApiTags('Seances d’activite')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'activity-sessions', version: '1' })
export class ActivitySessionsController {
  constructor(private readonly sessions: ActivitySessionsService) {}

  @Post()
  @ApiOperation({
    summary: 'Enregistrer une seance realisee',
    description:
      'Le corps ne contient AUCUN champ de calories : le serveur les estime lui-meme. ' +
      'La reponse porte `caloriesBurnedEstimated` et `estimationMethod`, tous deux a ' +
      '`null` si l’utilisateur n’a aucun releve de poids — aucune valeur par defaut ' +
      'n’est inventee.',
  })
  @ApiCreatedResponse({ type: ActivitySessionDto })
  @ApiBadRequestResponse({
    description: 'Duree hors bornes, instant mal forme, inexistant ou dans le futur.',
  })
  @ApiNotFoundResponse({ description: 'Activite absente du catalogue.' })
  public async create(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Body() dto: CreateActivitySessionDto,
  ): Promise<ActivitySessionDto> {
    return this.sessions.create(utilisateur.id, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'Historique d’activite',
    description:
      'De la plus recente a la plus ancienne. Chaque entree porte son activite — nom, ' +
      'categorie, intensite — pour qu’un ecran d’historique s’affiche sans requete ' +
      'supplementaire. Les bornes `from` et `to` sont des INSTANTS avec decalage, et ' +
      'non des dates : l’heure d’une seance a un sens.',
  })
  @ApiOkResponse({ type: ActivitySessionPageDto })
  @ApiBadRequestResponse({
    description: 'Borne mal formee ou inexistante, intervalle vide, pagination hors bornes.',
  })
  public async search(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Query() dto: SearchActivitySessionsDto,
  ): Promise<ActivitySessionPageDto> {
    return this.sessions.search(utilisateur.id, dto);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Lire une seance',
    description:
      'Renvoie 404 pour une seance inexistante COMME pour celle d’un autre compte : un ' +
      '403 confirmerait au demandeur que l’identifiant existe.',
  })
  @ApiOkResponse({ type: ActivitySessionDto })
  @ApiNotFoundResponse({ description: 'Aucune seance de cet identifiant sur ce compte.' })
  public async read(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ActivitySessionDto> {
    return this.sessions.read(utilisateur.id, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Modifier une seance',
    description:
      'Les champs absents sont CONSERVES. Une chaine vide dans `notes` les efface. ' +
      'Changer l’activite, la duree ou l’instant RELANCE l’estimation ; modifier les ' +
      'seules notes ne la touche pas.',
  })
  @ApiOkResponse({ type: ActivitySessionDto })
  @ApiBadRequestResponse({ description: 'Duree hors bornes, ou instant invalide ou futur.' })
  @ApiNotFoundResponse({
    description: 'Aucune seance de cet identifiant sur ce compte, ou activite inexistante.',
  })
  public async update(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateActivitySessionDto,
  ): Promise<ActivitySessionDto> {
    return this.sessions.update(utilisateur.id, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Supprimer une seance',
    description:
      'Suppression REELLE. Une seance n’a pas de cycle de vie comme un repas et rien ne ' +
      'depend d’elle : il n’y a pas d’equivalent du statut `discarded` a conserver.',
  })
  @ApiNoContentResponse({ description: 'Seance supprimee.' })
  @ApiNotFoundResponse({ description: 'Aucune seance de cet identifiant sur ce compte.' })
  public async remove(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.sessions.remove(utilisateur.id, id);
  }
}
