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
import {
  CreateGoalDto,
  GoalDto,
  GoalPageDto,
  UpdateGoalDto,
  UpdateGoalStatusDto,
} from './dto/goal.dto.js';
import { SearchGoalsDto } from './dto/search-goals.dto.js';
import { GoalsService } from './goals.service.js';

/**
 * Objectifs personnels, sous `/api/v1/users/me/goals`.
 *
 * ## POURQUOI SOUS `users/me` ET NON A LA RACINE
 *
 * Les seances d'activite sont a la racine (`/activity-sessions`), les objectifs
 * non. La raison est que l'URL suit le module du cahier des charges :
 * `user_goals` est la table 3 du MODULE A (« Utilisateurs et confidentialite »),
 * aux cotes du profil, des reglages, des allergies et des consentements, tous
 * servis sous `/users/me/...` depuis l'etape 5. Un objectif est une piece du
 * dossier personnel, pas une ressource autonome.
 *
 * Il n'y a aucun `userId` dans ces chemins : il vient du jeton verifie et n'est
 * pas exprimable par le client. Il n'y a donc rien a comparer, et rien a
 * oublier de comparer.
 */
@ApiTags('Objectifs personnels')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'users/me/goals', version: '1' })
export class GoalsController {
  constructor(private readonly goals: GoalsService) {}

  @Post()
  @ApiOperation({
    summary: 'Fixer un objectif',
    description:
      'L’objectif nait `active`. Refuse avec 409 si un objectif est deja actif : il faut ' +
      'cloturer l’ancien en disant s’il a ete ATTEINT ou ABANDONNE, car le serveur ne ' +
      'peut pas le savoir et ne choisit pas a votre place. ' +
      'Les deux cibles sont FACULTATIVES, et le serveur ne calcule jamais une cible ' +
      'calorique a partir du poids, de la taille ou de l’age : ce serait produire une ' +
      'prescription (§5.3).',
  })
  @ApiCreatedResponse({ type: GoalDto })
  @ApiBadRequestResponse({ description: 'Date inexistante, hors bornes, ou periode inversee.' })
  @ApiConflictResponse({ description: 'Un objectif est deja actif sur ce compte.' })
  public async create(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Body() dto: CreateGoalDto,
  ): Promise<GoalDto> {
    return this.goals.create(utilisateur.id, dto);
  }

  /**
   * Declaree AVANT `:id` : sans cet ordre, Nest ferait correspondre
   * `/users/me/goals/active` au parametre `:id`, et `ParseUUIDPipe`
   * repondrait 400 sur une route parfaitement valide.
   */
  @Get('active')
  @ApiOperation({
    summary: 'Lire l’objectif actif',
    description:
      'Route distincte de l’historique parce que c’est la lecture la plus frequente : ' +
      'tout ecran affichant une progression en a besoin. Renvoie 404 quand aucun ' +
      'objectif n’est actif — ce qui est un etat normal, pas une erreur du client.',
  })
  @ApiOkResponse({ type: GoalDto })
  @ApiNotFoundResponse({ description: 'Aucun objectif actif sur ce compte.' })
  public async readActive(@CurrentUser() utilisateur: AuthenticatedUser): Promise<GoalDto> {
    return this.goals.readActive(utilisateur.id);
  }

  @Get()
  @ApiOperation({
    summary: 'Historique des objectifs',
    description:
      'Du plus recent au plus ancien. Le §5.3 demande de prevoir plusieurs objectifs ' +
      'historiques : seul le nombre d’objectifs SIMULTANEMENT actifs est borne a un.',
  })
  @ApiOkResponse({ type: GoalPageDto })
  @ApiBadRequestResponse({ description: 'Critere inconnu ou pagination hors bornes.' })
  public async search(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Query() dto: SearchGoalsDto,
  ): Promise<GoalPageDto> {
    return this.goals.search(utilisateur.id, dto);
  }

  @Get(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Lire un objectif',
    description:
      'Renvoie 404 pour un objectif inexistant COMME pour celui d’un autre compte : un ' +
      '403 confirmerait au demandeur que l’identifiant existe.',
  })
  @ApiOkResponse({ type: GoalDto })
  @ApiNotFoundResponse({ description: 'Aucun objectif de cet identifiant sur ce compte.' })
  public async read(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<GoalDto> {
    return this.goals.read(utilisateur.id, id);
  }

  @Patch(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Ajuster les cibles ou l’echeance d’un objectif actif',
    description:
      'Les champs absents sont CONSERVES. `goalType` n’est PAS modifiable : changer la ' +
      'nature d’un objectif effacerait le fait qu’un objectif a existe puis a ete ' +
      'remplace. Refuse avec 409 sur un objectif cloture.',
  })
  @ApiOkResponse({ type: GoalDto })
  @ApiBadRequestResponse({ description: 'Cible hors bornes ou date de fin avant le debut.' })
  @ApiNotFoundResponse({ description: 'Aucun objectif de cet identifiant sur ce compte.' })
  @ApiConflictResponse({ description: 'Objectif cloture : il appartient a l’historique.' })
  public async update(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateGoalDto,
  ): Promise<GoalDto> {
    return this.goals.update(utilisateur.id, id, dto);
  }

  @Patch(':id/status')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Cloturer un objectif',
    description:
      '`achieved` ou `abandoned` uniquement — l’information que seul vous detenez. ' +
      '`expired` n’est JAMAIS pose : le serveur ne sait pas ce qu’est devenu un ' +
      'objectif dont l’echeance est passee, et le decider inventerait une information ' +
      'sur votre sante. Une recommandation de type `general` signale l’echeance. ' +
      'Irreversible.',
  })
  @ApiOkResponse({ type: GoalDto })
  @ApiNotFoundResponse({ description: 'Aucun objectif de cet identifiant sur ce compte.' })
  @ApiConflictResponse({ description: 'Objectif deja cloture.' })
  public async changeStatus(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateGoalStatusDto,
  ): Promise<GoalDto> {
    return this.goals.changeStatus(utilisateur.id, id, dto.status);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Supprimer un objectif',
    description:
      'Suppression REELLE, distincte de la cloture. `abandoned` signifie « cet objectif ' +
      'a existe, je ne l’ai pas tenu » ; la suppression signifie « il n’aurait jamais ' +
      'du etre saisi ». Les conseils deja produits ne sont pas affectes : ils portent ' +
      'leurs propres chiffres.',
  })
  @ApiNoContentResponse({ description: 'Objectif supprime.' })
  @ApiNotFoundResponse({ description: 'Aucun objectif de cet identifiant sur ce compte.' })
  public async remove(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.goals.remove(utilisateur.id, id);
  }
}
