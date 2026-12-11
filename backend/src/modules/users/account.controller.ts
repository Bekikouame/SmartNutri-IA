import { Body, Controller, Delete, HttpCode, HttpStatus } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/jwt-payload.js';
import { AccountErasureService } from './account-erasure.service.js';
import { EraseAccountDto, ErasureResultDto } from './dto/account-erasure.dto.js';

/**
 * Le compte lui-même, sous `/api/v1/users/me`.
 *
 * ## UNE SEULE ROUTE, ET ELLE DETRUIT TOUT
 *
 * `DELETE /users/me` efface le compte et l'intégralité de ce qui lui
 * appartient. C'est la décision D-014, et le droit à l'effacement de
 * l'article 17 du RGPD : l'utilisateur doit pouvoir partir sans rien laisser.
 *
 * Elle est séparée des quatre ressources de l'étape 5 — profil, réglages,
 * allergies, consentements — parce qu'elle ne porte pas sur une **partie** du
 * dossier : elle porte sur le compte, et sa suppression emporte les quatre.
 *
 * ## IL N'Y A PAS DE `:userId`, ICI NON PLUS
 *
 * Le propriétaire vient du jeton vérifié. C'est la règle de toutes les routes
 * depuis l'étape 5, et elle compte doublement ici : une route d'effacement
 * acceptant un identifiant serait l'arme la plus simple contre les comptes des
 * autres.
 */
@ApiTags('Compte')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'users/me', version: '1' })
export class AccountController {
  constructor(private readonly effacement: AccountErasureService) {}

  @Delete()
  // 200 et non 204 : la réponse porte ce qui a été détruit, et notamment les
  // photos que le stockage aurait refusé de supprimer. Un 204 obligerait à
  // taire cette information.
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Effacer définitivement son compte',
    description:
      'IRREVERSIBLE. Supprime le compte et TOUT ce qui lui appartient : repas, photos, ' +
      'analyses, releves de poids, hydratation, resumes, objectifs, recommandations, ' +
      'notifications, allergies declarees, et le journal des consentements. ' +
      'Les photos sont retirees du stockage AVANT la base : pour un effacement, une photo ' +
      'qui survivrait sans qu’aucune ligne ne la designe serait pire qu’un lien casse. ' +
      'Votre mot de passe est exige : un jeton d’acces vole ne doit pas suffire a detruire ' +
      'un compte. ' +
      'Apres cet appel, votre adresse e-mail redevient libre pour une nouvelle inscription.',
  })
  @ApiOkResponse({ type: ErasureResultDto })
  @ApiForbiddenResponse({ description: 'Mot de passe incorrect.' })
  @ApiNotFoundResponse({ description: 'Ce compte n’existe plus.' })
  @ApiBadRequestResponse({ description: 'Mot de passe absent ou hors bornes.' })
  public async erase(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Body() dto: EraseAccountDto,
  ): Promise<ErasureResultDto> {
    const resultat = await this.effacement.erase(utilisateur.id, dto.password);

    return {
      photosDeleted: resultat.photosSupprimees,
      photosOrphaned: resultat.photosOrphelines,
    };
  }
}
