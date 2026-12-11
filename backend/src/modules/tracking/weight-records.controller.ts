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
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/jwt-payload.js';
import { SearchTrackingDto } from './dto/search-tracking.dto.js';
import {
  CreateWeightRecordDto,
  UpdateWeightRecordDto,
  WeightRecordDto,
  WeightRecordPageDto,
} from './dto/weight-record.dto.js';
import { WeightRecordsService } from './weight-records.service.js';

/**
 * Releves de poids, sous `/api/v1/weight-records`.
 *
 * A la racine et non sous `users/me`, comme les seances d'activite : la table
 * appartient au MODULE G (« Suivi ») du cahier des charges, pas au dossier
 * personnel du MODULE A. Aucun `userId` n'apparait dans les chemins ; il vient
 * du jeton verifie et n'est pas exprimable par le client.
 *
 * Aucune reponse de cette ressource ne contient de phrase a propos du poids.
 * Voir `WeightRecordsService` : c'est le §5.17 qui l'impose.
 */
@ApiTags('Suivi — releves de poids')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'weight-records', version: '1' })
export class WeightRecordsController {
  constructor(private readonly releves: WeightRecordsService) {}

  @Post()
  @ApiOperation({
    summary: 'Enregistrer un releve de poids',
    description:
      'Aucune frequence n’est attendue : se peser trois fois le meme jour, ou pas du tout ' +
      'pendant un mois, sont deux usages egalement valides (§5.17). Aucun objectif n’est ' +
      'cree, modifie ni cloture par cette route, meme si le poids atteint exactement la ' +
      'cible d’un objectif actif — le serveur ne sait pas si un objectif est atteint.',
  })
  @ApiCreatedResponse({ type: WeightRecordDto })
  @ApiBadRequestResponse({ description: 'Poids hors bornes, ou instant invalide ou futur.' })
  public async create(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Body() dto: CreateWeightRecordDto,
  ): Promise<WeightRecordDto> {
    return this.releves.create(utilisateur.id, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'Historique des releves',
    description:
      'Du plus recent au plus ancien, par instant de releve. Les bornes `from` et `to` ' +
      'portent sur la journee UTC, comme le decoupage des resumes quotidiens.',
  })
  @ApiOkResponse({ type: WeightRecordPageDto })
  @ApiBadRequestResponse({ description: 'Dates invalides ou bornes inversees.' })
  public async search(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Query() dto: SearchTrackingDto,
  ): Promise<WeightRecordPageDto> {
    return this.releves.search(utilisateur.id, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Lire un releve' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: WeightRecordDto })
  @ApiNotFoundResponse({ description: 'Releve inconnu, ou appartenant a un autre compte.' })
  public async read(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<WeightRecordDto> {
    return this.releves.read(utilisateur.id, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Corriger un releve',
    description: 'Au moins un champ doit etre fourni. Un corps vide est refuse en 400.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: WeightRecordDto })
  @ApiBadRequestResponse({ description: 'Aucun champ, poids hors bornes, ou instant invalide.' })
  @ApiNotFoundResponse({ description: 'Releve inconnu, ou appartenant a un autre compte.' })
  public async update(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateWeightRecordDto,
  ): Promise<WeightRecordDto> {
    return this.releves.update(utilisateur.id, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Supprimer un releve',
    description: 'Suppression REELLE, pas un marquage : c’est la regle du projet (D-014).',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiNoContentResponse({ description: 'Releve supprime.' })
  @ApiNotFoundResponse({ description: 'Releve inconnu, ou appartenant a un autre compte.' })
  public async remove(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.releves.remove(utilisateur.id, id);
  }
}
