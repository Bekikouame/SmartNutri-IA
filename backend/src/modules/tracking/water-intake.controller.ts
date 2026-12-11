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
  CreateWaterIntakeDto,
  UpdateWaterIntakeDto,
  WaterIntakeDto,
  WaterIntakePageDto,
} from './dto/water-intake.dto.js';
import { WaterIntakeService } from './water-intake.service.js';

/**
 * Prises d'eau, sous `/api/v1/water-intake`.
 *
 * Chaque ecriture recalcule le resume de la ou des journees touchees. Une
 * correction d'instant en touche deux : celle qu'on quitte et celle qu'on
 * rejoint.
 */
@ApiTags('Suivi — hydratation')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'water-intake', version: '1' })
export class WaterIntakeController {
  constructor(private readonly prises: WaterIntakeService) {}

  @Post()
  @ApiOperation({
    summary: 'Enregistrer une prise d’eau',
    description:
      'Une ligne par prise. Deux prises identiques a la meme seconde sont TOUTES LES DEUX ' +
      'conservees : le §5.18 autorise plusieurs enregistrements par jour, et le serveur ' +
      'ne peut pas distinguer un double clic d’un second verre — se tromper signifierait ' +
      'perdre une saisie. Le resume de la journee est recalcule.',
  })
  @ApiCreatedResponse({ type: WaterIntakeDto })
  @ApiBadRequestResponse({ description: 'Quantite hors bornes, ou instant invalide ou futur.' })
  public async create(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Body() dto: CreateWaterIntakeDto,
  ): Promise<WaterIntakeDto> {
    return this.prises.create(utilisateur.id, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'Historique des prises',
    description: 'De la plus recente a la plus ancienne. Bornes sur la journee UTC.',
  })
  @ApiOkResponse({ type: WaterIntakePageDto })
  @ApiBadRequestResponse({ description: 'Dates invalides ou bornes inversees.' })
  public async search(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Query() dto: SearchTrackingDto,
  ): Promise<WaterIntakePageDto> {
    return this.prises.search(utilisateur.id, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Lire une prise' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: WaterIntakeDto })
  @ApiNotFoundResponse({ description: 'Prise inconnue, ou appartenant a un autre compte.' })
  public async read(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<WaterIntakeDto> {
    return this.prises.read(utilisateur.id, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Corriger une prise',
    description:
      'Au moins un champ doit etre fourni. Si l’instant change de journee, LES DEUX ' +
      'journees sont recalculees.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: WaterIntakeDto })
  @ApiBadRequestResponse({ description: 'Aucun champ, quantite hors bornes, ou instant invalide.' })
  @ApiNotFoundResponse({ description: 'Prise inconnue, ou appartenant a un autre compte.' })
  public async update(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateWaterIntakeDto,
  ): Promise<WaterIntakeDto> {
    return this.prises.update(utilisateur.id, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Supprimer une prise',
    description: 'Suppression REELLE. Le resume de la journee est recalcule.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiNoContentResponse({ description: 'Prise supprimee.' })
  @ApiNotFoundResponse({ description: 'Prise inconnue, ou appartenant a un autre compte.' })
  public async remove(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.prises.remove(utilisateur.id, id);
  }
}
