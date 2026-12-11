import { Body, Controller, Get, Patch } from '@nestjs/common';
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
import { SettingsDto, UpdateSettingsDto } from './dto/settings.dto.js';
import { SettingsService } from './settings.service.js';

/**
 * Reglages de l'utilisateur, sous `/api/v1/users/me/settings`.
 *
 * Deux routes seulement : lire et modifier. Il n'y a ni creation - la ligne
 * nait avec le compte, dans la meme transaction - ni suppression, qui
 * laisserait l'application sans langue ni theme. « Revenir aux valeurs par
 * defaut » est une modification, pas une suppression.
 */
@ApiTags('Reglages')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'users/me/settings', version: '1' })
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get()
  @ApiOperation({ summary: 'Lire ses reglages' })
  @ApiOkResponse({ type: SettingsDto })
  public async read(@CurrentUser() utilisateur: AuthenticatedUser): Promise<SettingsDto> {
    return this.settingsService.read(utilisateur.id);
  }

  /**
   * `PATCH` et non `PUT`, a l'inverse du profil : aucun reglage n'etant
   * annulable, un champ absent ne peut signifier que « ne change pas ». La
   * justification complete est dans `UpdateSettingsDto`.
   */
  @Patch()
  @ApiOperation({
    summary: 'Modifier ses reglages',
    description:
      'Modification partielle : seuls les champs presents sont changes. Un corps vide ' +
      'est accepte et ne change rien.',
  })
  @ApiOkResponse({ description: 'Reglages apres modification.', type: SettingsDto })
  @ApiBadRequestResponse({ description: 'Code de langue ou theme invalide.' })
  public async update(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Body() dto: UpdateSettingsDto,
  ): Promise<SettingsDto> {
    return this.settingsService.update(utilisateur.id, dto);
  }
}
