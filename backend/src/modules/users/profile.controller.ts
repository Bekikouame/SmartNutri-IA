import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Put } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/jwt-payload.js';
import { ProfileDto, ReplaceProfileDto } from './dto/profile.dto.js';
import { ProfileService } from './profile.service.js';

/**
 * Profil de l'utilisateur, sous `/api/v1/users/me/profile`.
 *
 * ## « me » ET NON UN IDENTIFIANT DANS L'URL
 *
 * Il n'existe pas de route `/users/:id/profile`, et c'est la decision de
 * conception la plus importante de cette etape. Le §9 du cahier des charges
 * impose : « Ne laisse jamais un utilisateur consulter les donnees d'un autre
 * utilisateur. »
 *
 * Avec un identifiant dans l'URL, respecter cette regle demande de comparer
 * cet identifiant a celui du jeton **sur chaque route** - et un seul oubli
 * ouvre l'acces aux donnees de sante d'un tiers. Avec `me`, il n'y a rien a
 * comparer : l'identifiant vient du jeton verifie, et le client n'a aucun
 * moyen d'en designer un autre.
 *
 * Le jour ou un acces administrateur sera necessaire, il faudra des routes
 * distinctes, avec leur propre controle de role. Ce ne sera pas un
 * amenagement de celles-ci.
 */
@ApiTags('Profil')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'users/me/profile', version: '1' })
export class ProfileController {
  constructor(private readonly profileService: ProfileService) {}

  @Get()
  @ApiOperation({
    summary: 'Lire son profil',
    description:
      "Renvoie 404 tant que le profil n'a jamais ete enregistre. L'inscription ne cree " +
      'pas de profil vide, afin de distinguer « jamais renseigne » de « volontairement vide ».',
  })
  @ApiOkResponse({ type: ProfileDto })
  @ApiNotFoundResponse({ description: 'Aucun profil enregistre pour ce compte.' })
  public async read(@CurrentUser() utilisateur: AuthenticatedUser): Promise<ProfileDto> {
    return this.profileService.read(utilisateur.id);
  }

  /**
   * `PUT` et non `PATCH` : le corps envoye EST le profil. La justification
   * complete est dans `ReplaceProfileDto`.
   */
  @Put()
  @ApiOperation({
    summary: 'Enregistrer son profil (remplacement complet)',
    description:
      'Cree le profil s’il n’existe pas, le remplace sinon. ATTENTION : tout champ ' +
      'absent du corps devient nul. Un corps vide ({}) vide donc le profil. ' +
      'C’est le comportement voulu d’un remplacement : pour conserver un champ, il faut ' +
      'le renvoyer.',
  })
  @ApiOkResponse({ description: 'Profil enregistre.', type: ProfileDto })
  @ApiBadRequestResponse({ description: 'Date de naissance ou taille invraisemblable.' })
  public async replace(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Body() dto: ReplaceProfileDto,
  ): Promise<ProfileDto> {
    return this.profileService.replace(utilisateur.id, dto);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Effacer ses informations personnelles',
    description:
      'Supprime reellement la ligne de profil. LE COMPTE EST CONSERVE, ainsi que ' +
      'l’historique des repas : c’est un besoin distinct de la suppression du compte. ' +
      'Suppression reelle et non anonymisation, conformement a la decision D-014.',
  })
  @ApiNoContentResponse({ description: 'Profil efface.' })
  @ApiNotFoundResponse({ description: 'Aucun profil a effacer.' })
  public async erase(@CurrentUser() utilisateur: AuthenticatedUser): Promise<void> {
    await this.profileService.erase(utilisateur.id);
  }
}
