import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/jwt-payload.js';
import { AllergenAlertsService } from './allergen-alerts.service.js';
import { CategoriesService } from './categories.service.js';
import { CategoryDto } from './dto/category.dto.js';
import { FoodItemWithAllergensDto, FoodSearchPageDto } from './dto/food-item.dto.js';
import { SearchFoodDto } from './dto/search-food.dto.js';
import { FoodItemsService } from './food-items.service.js';

/**
 * Catalogue alimentaire, sous `/api/v1/food`.
 *
 * ## LECTURE SEULE, ET C'EST UN CHOIX DE SECURITE
 *
 * Aucune route `POST`, `PATCH` ou `DELETE`. Ces tables ne sont la propriete de
 * personne : la fiche « Riz blanc » est la meme pour tous les utilisateurs.
 * Faute de systeme de role dans le projet, ouvrir l'ecriture a tout compte
 * authentifie laisserait n'importe qui changer les calories d'un aliment pour
 * tout le monde. L'ecriture passe par `npm run catalogue:import`. Voir D-017.
 *
 * ## PROTEGEES MALGRE L'ABSENCE DE DONNEES PERSONNELLES
 *
 * Le catalogue ne contient rien de personnel, et ces routes pourraient donc
 * etre `@Public()`. Elles ne le sont pas : c'est l'API d'une application, pas
 * un service de donnees ouvertes. Les laisser publiques offrirait a n'importe
 * qui un point d'entree non authentifie, donc non attribuable et sans aucune
 * limite d'usage.
 */
@ApiTags('Catalogue alimentaire')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'food', version: '1' })
export class FoodController {
  constructor(
    private readonly categoriesService: CategoriesService,
    private readonly foodItemsService: FoodItemsService,
    private readonly alertes: AllergenAlertsService,
  ) {}

  @Get('categories')
  @ApiOperation({
    summary: 'Lister les categories',
    description:
      'Toutes les categories, par ordre alphabetique, avec le nombre d’aliments de ' +
      'chacune. Non paginee : le client en a besoin en entier pour afficher un filtre. ' +
      'Une categorie vide apparait avec itemCount: 0.',
  })
  @ApiOkResponse({ type: [CategoryDto] })
  public async listCategories(): Promise<CategoryDto[]> {
    return this.categoriesService.list();
  }

  @Get('categories/:id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Lire une categorie' })
  @ApiOkResponse({ type: CategoryDto })
  @ApiNotFoundResponse({ description: 'Categorie inexistante.' })
  public async readCategory(@Param('id', ParseUUIDPipe) id: string): Promise<CategoryDto> {
    return this.categoriesService.read(id);
  }

  /**
   * La recherche est declaree AVANT `items/:id` sans que l'ordre importe ici,
   * les deux chemins etant distincts (`items` et `items/:id`). L'ordre compte
   * en revanche pour `categories` / `categories/:id`, et il est respecte.
   */
  @Get('items')
  @ApiOperation({
    summary: 'Rechercher un aliment',
    description:
      'Insensible a la casse ET aux accents : « creme » trouve « Crème fraiche ». ' +
      'A partir de 4 caracteres, tolere les fautes de frappe. Les resultats sont tries ' +
      'par PERTINENCE quand un terme est fourni, par ordre alphabetique sinon. ' +
      'Sans aucun critere, renvoie le catalogue pagine. ' +
      'ATTENTION : les valeurs nutritionnelles sont des CHAINES, pas des nombres — ' +
      'voir la decision D-012, aucune arithmetique ne doit etre faite en JavaScript.',
  })
  @ApiOkResponse({ type: FoodSearchPageDto })
  @ApiBadRequestResponse({
    description: 'Terme de moins de 2 caracteres, limite hors bornes, ou critere inconnu.',
  })
  public async searchItems(@Query() dto: SearchFoodDto): Promise<FoodSearchPageDto> {
    return this.foodItemsService.search(dto);
  }

  @Get('items/:id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Lire la fiche d’un aliment, allergenes compris',
    description:
      'Valeurs nutritionnelles pour 100 g, et provenance de la donnee. Deux referentiels ' +
      'peuvent donner des valeurs differentes pour le meme aliment : ce sont alors deux ' +
      'fiches distinctes, chacune avec sa source. ' +
      'La reponse porte aussi la composition en allergenes et les alertes propres a VOS ' +
      'allergies declarees. `allergens.compositionStatus = "unknown"` signifie que la ' +
      'composition n’a jamais ete renseignee — ce n’est PAS une absence d’allergene.',
  })
  @ApiOkResponse({ type: FoodItemWithAllergensDto })
  @ApiNotFoundResponse({ description: 'Aliment inexistant.' })
  public async readItem(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<FoodItemWithAllergensDto> {
    // La fiche d'abord : elle donne le 404, et son nom sert au rapprochement
    // par le nom. Demander les alertes avant servirait a rien pour un aliment
    // qui n'existe pas.
    const fiche = await this.foodItemsService.read(id);

    const [composition, alertes] = await Promise.all([
      this.alertes.compositionDe(id),
      this.alertes.pourAliments(utilisateur.id, [{ foodItemId: id, nom: fiche.name }]),
    ]);

    return { ...fiche, allergens: composition, allergenAlerts: alertes[0]?.alerts ?? [] };
  }
}
