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
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/jwt-payload.js';
import { AddMealItemDto, MealItemDto, UpdateMealItemDto } from './dto/meal-item.dto.js';
import { MealItemsService } from './meal-items.service.js';

/**
 * Aliments composant un repas, sous `/api/v1/meals/:mealId/items`.
 *
 * ## POURQUOI UN CONTROLEUR SEPARE
 *
 * Les aliments sont une sous-ressource du repas : leur identifiant n'a de sens
 * que dans ce repas. Un controleur distinct rend cette imbrication visible
 * dans le code comme dans Swagger, et evite un `MealsController` de treize
 * routes ou l'essentiel - le controle d'appartenance - se perdrait.
 *
 * ## LES DEUX IDENTIFIANTS SONT TOUJOURS VERIFIES ENSEMBLE
 *
 * Chaque route porte `:mealId` et parfois `:itemId`. Le service filtre sur le
 * COUPLE `(id, meal_id)`, jamais sur le seul identifiant de la ligne. Un
 * aliment appartenant a un autre repas - meme un autre repas du MEME
 * utilisateur - ne peut donc pas etre atteint en changeant un identifiant dans
 * l'URL.
 */
@ApiTags('Repas — aliments')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'meals/:mealId/items', version: '1' })
export class MealItemsController {
  constructor(private readonly items: MealItemsService) {}

  @Get()
  @ApiOperation({ summary: 'Lister les aliments d’un repas' })
  @ApiOkResponse({ type: [MealItemDto] })
  @ApiNotFoundResponse({ description: 'Aucun repas de cet identifiant sur ce compte.' })
  public async list(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('mealId', ParseUUIDPipe) mealId: string,
  ): Promise<MealItemDto[]> {
    return this.items.list(utilisateur.id, mealId);
  }

  @Post()
  @ApiOperation({
    summary: 'Ajouter un aliment du catalogue, avec sa quantite',
    description:
      'Le corps ne porte AUCUNE valeur nutritionnelle : calories, proteines, glucides, ' +
      'lipides et fibres sont calculees par PostgreSQL depuis la fiche du catalogue et ' +
      'la quantite — `round(quantity_g / 100 * valeur_pour_100g, 2)`. Les laisser ' +
      'fournir par le client permettrait d’enregistrer 2000 kcal de salade, et les ' +
      'valeurs cesseraient de correspondre a la fiche qu’elles pretendent refleter.',
  })
  @ApiCreatedResponse({ type: MealItemDto })
  @ApiBadRequestResponse({ description: 'Quantite mal formee, nulle ou au-dela de la borne.' })
  @ApiNotFoundResponse({ description: 'Repas ou aliment du catalogue inconnu.' })
  @ApiConflictResponse({ description: 'Repas fige : il n’accepte plus d’aliment.' })
  public async add(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('mealId', ParseUUIDPipe) mealId: string,
    @Body() dto: AddMealItemDto,
  ): Promise<MealItemDto> {
    return this.items.add(utilisateur.id, mealId, dto);
  }

  @Patch(':itemId')
  @ApiOperation({
    summary: 'Changer la quantite d’un aliment',
    description:
      'Les valeurs nutritionnelles sont RECALCULEES depuis la fiche du catalogue, et ' +
      'non ajustees proportionnellement a l’ancienne valeur : un ajustement repete ' +
      'derive, un recalcul depuis la source, non.',
  })
  @ApiOkResponse({ type: MealItemDto })
  @ApiBadRequestResponse({ description: 'Quantite mal formee, nulle ou au-dela de la borne.' })
  @ApiNotFoundResponse({ description: 'Repas inconnu, ou aliment absent de ce repas.' })
  @ApiConflictResponse({ description: 'Repas fige : son contenu n’est plus modifiable.' })
  public async updateQuantity(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('mealId', ParseUUIDPipe) mealId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: UpdateMealItemDto,
  ): Promise<MealItemDto> {
    return this.items.updateQuantity(utilisateur.id, mealId, itemId, dto);
  }

  @Delete(':itemId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Retirer un aliment du repas' })
  @ApiNoContentResponse({ description: 'Aliment retire.' })
  @ApiNotFoundResponse({ description: 'Repas inconnu, ou aliment absent de ce repas.' })
  @ApiConflictResponse({ description: 'Repas fige : son contenu n’est plus modifiable.' })
  public async remove(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('mealId', ParseUUIDPipe) mealId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ): Promise<void> {
    await this.items.remove(utilisateur.id, mealId, itemId);
  }
}
