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

import { ActivitiesService } from './activities.service.js';
import { ActivityCategoryDto, ActivityDto, ActivityPageDto } from './dto/activity.dto.js';
import { SearchActivitiesDto } from './dto/search-activities.dto.js';

/**
 * Catalogue des activites physiques, sous `/api/v1/activities`.
 *
 * ## LECTURE SEULE, ET C'EST UN CHOIX DE SECURITE
 *
 * Aucune route `POST`, `PATCH` ou `DELETE`. Meme raisonnement qu'au catalogue
 * alimentaire (D-017), avec un enjeu plus direct : `intensity` est l'entree du
 * calcul d'estimation des calories. L'ecriture passe par
 * `npm run activites:import`.
 *
 * ## LES SEANCES NE SONT PAS ICI
 *
 * Elles sont sous `/api/v1/activity-sessions`, et non
 * `/api/v1/activities/:id/sessions`. Une seance appartient a un utilisateur et
 * se designe par son propre identifiant ; on ne liste jamais « les seances de
 * l'activite Course, tous utilisateurs confondus », qui serait justement la
 * lecture que le §9 interdit. Imbriquer la ressource suggererait cette lecture
 * dans l'URL meme.
 */
@ApiTags('Catalogue des activites')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'activities', version: '1' })
export class ActivitiesController {
  constructor(private readonly activities: ActivitiesService) {}

  /**
   * Declaree AVANT `:id` : sans cet ordre, Nest ferait correspondre
   * `/activities/categories` au parametre `:id`, et `ParseUUIDPipe`
   * repondrait 400 sur une route parfaitement valide.
   */
  @Get('categories')
  @ApiOperation({
    summary: 'Lister les categories d’activites',
    description:
      'Toutes les categories presentes dans le catalogue, par ordre alphabetique, avec ' +
      'leur effectif. Non paginee : le client en a besoin en entier pour afficher un ' +
      'filtre. ATTENTION : contrairement aux categories alimentaires, celles-ci sont ' +
      'calculees par regroupement de la colonne `activities.category` — une categorie ' +
      'sans aucune activite n’existe donc pas.',
  })
  @ApiOkResponse({ type: [ActivityCategoryDto] })
  public async listCategories(): Promise<ActivityCategoryDto[]> {
    return this.activities.listCategories();
  }

  @Get()
  @ApiOperation({
    summary: 'Rechercher une activite',
    description:
      'Insensible a la casse ET aux accents : « velo » trouve « Vélo ». Ne tolere PAS ' +
      'les fautes de frappe, contrairement au catalogue alimentaire — il n’existe pas ' +
      'd’index trigramme sur `activities.name`, et a l’echelle de quelques dizaines ' +
      'de lignes il ne servirait a rien. Sans critere, renvoie le catalogue pagine, ' +
      'par ordre alphabetique.',
  })
  @ApiOkResponse({ type: ActivityPageDto })
  @ApiBadRequestResponse({
    description: 'Terme de moins de 2 caracteres, intensite inconnue, ou pagination hors bornes.',
  })
  public async search(@Query() dto: SearchActivitiesDto): Promise<ActivityPageDto> {
    return this.activities.search(dto);
  }

  @Get(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Lire la fiche d’une activite',
    description:
      'Renvoie aussi le coefficient `met` applique aux seances de cette activite, pour ' +
      'que le client puisse expliquer l’estimation de calories au lieu de l’afficher ' +
      'sans justification. C’est un representant de BANDE d’intensite, pas une valeur ' +
      'propre a l’activite.',
  })
  @ApiOkResponse({ type: ActivityDto })
  @ApiNotFoundResponse({ description: 'Activite inexistante.' })
  public async read(@Param('id', ParseUUIDPipe) id: string): Promise<ActivityDto> {
    return this.activities.read(id);
  }
}
