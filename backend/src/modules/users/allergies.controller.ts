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
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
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
import { AllergiesService } from './allergies.service.js';
import { AllergyDto, CreateAllergyDto, UpdateAllergyDto } from './dto/allergy.dto.js';

/**
 * Allergies declarees, sous `/api/v1/users/me/allergies`.
 *
 * ## UN IDENTIFIANT D'ALLERGIE INCONNU ET CELUI D'UN AUTRE COMPTE DONNENT LE
 * MEME 404
 *
 * Jamais 403. Repondre « interdit » confirmerait que la ligne existe : en
 * essayant des identifiants, un tiers pourrait compter les allergies d'un
 * autre compte sans jamais en lire une seule. Deduire l'existence d'une donnee
 * de sante est deja une fuite.
 *
 * Le service obtient ce resultat sans aucune verification de propriete a
 * ecrire : toutes ses clauses `WHERE` portent sur `(id, user_id)`. Une ligne
 * d'autrui n'est pas trouvee, point.
 *
 * ## `ParseUUIDPipe` sur l'identifiant
 *
 * Sans lui, un identifiant qui n'est pas un UUID atteindrait PostgreSQL et
 * produirait une erreur 500 (`22P02`, entree invalide pour le type uuid) la ou
 * un 400 est la bonne reponse. Cela evite aussi d'envoyer a la base des
 * chaines arbitraires venues du client.
 */
@ApiTags('Allergies')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'users/me/allergies', version: '1' })
export class AllergiesController {
  constructor(private readonly allergiesService: AllergiesService) {}

  @Get()
  @ApiOperation({
    summary: 'Lister ses allergies',
    description:
      'Triees par gravite decroissante, l’anaphylaxie en tete, puis par nom. ' +
      'Le tri vient de l’ordre du type enum PostgreSQL `allergy_severity`.',
  })
  @ApiOkResponse({ type: [AllergyDto] })
  public async list(@CurrentUser() utilisateur: AuthenticatedUser): Promise<AllergyDto[]> {
    return this.allergiesService.list(utilisateur.id);
  }

  @Get(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Lire une allergie' })
  @ApiOkResponse({ type: AllergyDto })
  @ApiNotFoundResponse({
    description: 'Allergie inexistante, OU appartenant a un autre compte : la reponse est la meme.',
  })
  public async read(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AllergyDto> {
    return this.allergiesService.read(utilisateur.id, id);
  }

  @Post()
  @ApiOperation({
    summary: 'Declarer une allergie',
    description:
      'La gravite est OBLIGATOIRE : une valeur par defaut enregistrerait une allergie ' +
      'anaphylactique comme legere si le client omettait le champ, et l’alerte de ' +
      'l’etape 10 ne serait plus bloquante.',
  })
  @ApiCreatedResponse({ type: AllergyDto })
  @ApiBadRequestResponse({ description: 'Nom vide ou trop long, gravite absente ou inconnue.' })
  @ApiConflictResponse({
    description: 'Cet allergene est deja declare sur ce compte, la casse etant ignoree.',
  })
  public async create(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Body() dto: CreateAllergyDto,
  ): Promise<AllergyDto> {
    return this.allergiesService.create(utilisateur.id, dto);
  }

  @Patch(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Modifier une allergie',
    description:
      'Modification partielle. `notes: null` efface la note ; l’absence du champ la conserve.',
  })
  @ApiOkResponse({ type: AllergyDto })
  @ApiNotFoundResponse({ description: 'Allergie inexistante ou appartenant a un autre compte.' })
  @ApiConflictResponse({ description: 'Le nouveau nom est deja declare sur ce compte.' })
  public async update(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAllergyDto,
  ): Promise<AllergyDto> {
    return this.allergiesService.update(utilisateur.id, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Supprimer une allergie',
    description:
      'Suppression reelle. Une allergie que l’utilisateur declare ne plus avoir ne doit ' +
      'plus declencher d’alerte ; un indicateur « retiree » ferait porter cette ' +
      'responsabilite a chaque lecture.',
  })
  @ApiNoContentResponse({ description: 'Allergie supprimee.' })
  @ApiNotFoundResponse({ description: 'Allergie inexistante ou appartenant a un autre compte.' })
  public async remove(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.allergiesService.remove(utilisateur.id, id);
  }
}
