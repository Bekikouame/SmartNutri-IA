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
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/jwt-payload.js';
import {
  CreateMealDto,
  MealDetailDto,
  MealDto,
  MealPageDto,
  UpdateMealDto,
} from './dto/meal.dto.js';
import { UpdateMealStatusDto } from './dto/meal-status.dto.js';
import { SearchMealsDto } from './dto/search-meals.dto.js';
import { MealImagesService } from './meal-images.service.js';
import { MealItemsService } from './meal-items.service.js';
import { MealsService } from './meals.service.js';

/**
 * Repas de l'utilisateur, sous `/api/v1/meals`.
 *
 * ## IL N'Y A PAS DE `userId` DANS CES URL
 *
 * Meme decision que pour `/users/me/...` a l'etape 5, pour la meme raison : le
 * §9 impose qu'un utilisateur ne puisse jamais consulter les donnees d'un
 * autre. L'identifiant du proprietaire vient du jeton verifie et n'est pas
 * exprimable par le client, donc il n'y a rien a comparer - et rien a oublier
 * de comparer.
 *
 * `/meals/:id` et non `/users/me/meals/:id` : le repas est designe par son
 * propre identifiant, et le prefixe `users/me` n'apporterait rien puisque
 * l'appartenance est de toute facon verifiee en base, dans le `WHERE`.
 *
 * ## POURQUOI LA FICHE DETAILLEE EST ASSEMBLEE ICI
 *
 * `GET /meals/:id` renvoie le repas, ses aliments et ses photos. Les trois
 * viennent de trois services, et c'est le controleur qui les assemble.
 *
 * L'alternative serait un `MealsService.readDetail` appelant les deux autres -
 * mais `MealItemsService` et `MealImagesService` dependent deja de
 * `MealsService` pour le controle d'appartenance, et la dependance deviendrait
 * circulaire. Nest sait la resoudre par `forwardRef`, au prix d'une
 * construction differee difficile a suivre. Un quatrieme service dedie
 * n'apporterait qu'un fichier de plus pour trois appels (§10).
 *
 * Assembler trois lectures est exactement le role d'un controleur : aucune
 * regle metier n'est ecrite ici, seules des delegations.
 */
@ApiTags('Repas')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'meals', version: '1' })
export class MealsController {
  constructor(
    private readonly meals: MealsService,
    private readonly items: MealItemsService,
    private readonly images: MealImagesService,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Creer un repas',
    description:
      'Le repas nait VIDE et au statut `draft`. Les aliments et les photos s’ajoutent ' +
      'ensuite par leurs propres routes : dans le flux central du projet, les aliments ' +
      'viennent de l’analyse de la photo et n’existent donc pas a la creation.',
  })
  @ApiCreatedResponse({ type: MealDto })
  @ApiBadRequestResponse({ description: 'Type inconnu, ou date inexistante ou hors bornes.' })
  public async create(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Body() dto: CreateMealDto,
  ): Promise<MealDto> {
    return this.meals.create(utilisateur.id, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'Historique des repas',
    description:
      'Du plus recent au plus ancien. Chaque entree porte ses totaux nutritionnels, ' +
      'calcules par PostgreSQL, ainsi que le nombre d’aliments et de photos — de quoi ' +
      'afficher un ecran d’historique sans charger le detail de chaque repas.',
  })
  @ApiOkResponse({ type: MealPageDto })
  @ApiBadRequestResponse({
    description: 'Critere inconnu, intervalle vide ou pagination hors bornes.',
  })
  public async search(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Query() dto: SearchMealsDto,
  ): Promise<MealPageDto> {
    return this.meals.search(utilisateur.id, dto);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Lire un repas, avec ses aliments et ses photos',
    description:
      'Renvoie 404 pour un repas inexistant COMME pour le repas d’un autre compte : un ' +
      '403 confirmerait au demandeur que l’identifiant existe.',
  })
  @ApiOkResponse({ type: MealDetailDto })
  @ApiNotFoundResponse({ description: 'Aucun repas de cet identifiant sur ce compte.' })
  public async read(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<MealDetailDto> {
    // Les trois lectures sont lancees en parallele : elles sont independantes,
    // et chacune verifie l'appartenance du repas de son cote. La premiere
    // leverait 404 pour un repas d'autrui, donc les deux autres ne peuvent rien
    // divulguer.
    const [repas, aliments, photos] = await Promise.all([
      this.meals.read(utilisateur.id, id),
      this.items.list(utilisateur.id, id),
      this.images.list(utilisateur.id, id),
    ]);

    return { ...repas, items: aliments, images: photos };
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Modifier le type, la date ou la description d’un repas',
    description:
      'Les champs absents sont CONSERVES. Une chaine vide dans `description` l’efface. ' +
      'Refuse avec 409 si le repas est deja confirme ou ecarte.',
  })
  @ApiOkResponse({ type: MealDto })
  @ApiNotFoundResponse({ description: 'Aucun repas de cet identifiant sur ce compte.' })
  @ApiConflictResponse({ description: 'Repas fige : il n’est plus modifiable.' })
  public async update(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMealDto,
  ): Promise<MealDto> {
    return this.meals.update(utilisateur.id, id, dto);
  }

  @Patch(':id/status')
  @ApiOperation({
    summary: 'Confirmer ou ecarter un repas',
    description:
      '`confirmed` fige le repas et le rend comptable dans les resumes quotidiens. ' +
      '`discarded` l’ecarte en conservant sa trace, dont l’etape 8 a besoin pour ' +
      'l’historique des analyses. Les statuts `analyzing` et `pending_confirmation` ' +
      'sont poses par le serveur et refuses ici.',
  })
  @ApiOkResponse({ type: MealDto })
  @ApiNotFoundResponse({ description: 'Aucun repas de cet identifiant sur ce compte.' })
  @ApiConflictResponse({ description: 'Repas deja fige : son statut ne peut plus changer.' })
  public async changeStatus(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMealStatusDto,
  ): Promise<MealDto> {
    return this.meals.changeStatus(utilisateur.id, id, dto.status);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Supprimer un repas, ses aliments et ses photos',
    description:
      'Suppression REELLE, y compris des objets du stockage. Distincte de `discarded`, ' +
      'qui signifie « ce repas a existe, je ne veux pas le compter ».',
  })
  @ApiNoContentResponse({ description: 'Repas supprime.' })
  @ApiNotFoundResponse({ description: 'Aucun repas de cet identifiant sur ce compte.' })
  public async remove(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.meals.remove(utilisateur.id, id);
  }
}
