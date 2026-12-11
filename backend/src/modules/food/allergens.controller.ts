import { Controller, Get } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { AllergenAlertsService } from './allergen-alerts.service.js';
import { AllergenDto } from './dto/allergen.dto.js';

/**
 * Allergènes de référence, sous `/api/v1/allergens`.
 *
 * ## UNE SEULE ROUTE, EN LECTURE
 *
 * Le client en a besoin pour proposer une liste à l'écran de déclaration
 * d'allergies, plutôt qu'un champ libre où « lactose » et « produits
 * laitiers » produisent deux déclarations que rien ne relie.
 *
 * Il n'y a **aucune route d'écriture**, pour la raison établie à l'étape 6
 * pour le catalogue alimentaire (D-017) : `users` n'a pas de colonne de rôle,
 * donc une route d'écriture serait ouverte à n'importe quel compte
 * authentifié. Et ici l'enjeu est plus lourd qu'un catalogue — renommer ou
 * supprimer un allergène changerait les alertes de **tous** les utilisateurs.
 *
 * Les 14 lignes sont semées par la migration, d'après le règlement (UE)
 * n° 1169/2011, annexe II.
 *
 * ## POURQUOI LA ROUTE N'EST PAS PUBLIQUE
 *
 * Elle ne contient aucune donnée personnelle, et pourrait l'être. Elle ne
 * l'est pas, pour la raison donnée à l'étape 6 : c'est l'API d'une
 * application, pas un service de données ouvert. Le garde global s'applique,
 * et aucun `@Public()` n'est posé.
 */
@ApiTags('Allergènes')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'allergens', version: '1' })
export class AllergensController {
  constructor(private readonly alertes: AllergenAlertsService) {}

  @Get()
  @ApiOperation({
    summary: 'Liste des allergènes de référence',
    description:
      'Les 14 allergènes à déclaration obligatoire du règlement (UE) 1169/2011, annexe II. ' +
      'Les déclarer par leur `code` plutôt qu’en texte libre rend l’alerte exacte : ' +
      'elle repose alors sur la composition des fiches, et non sur une ressemblance de nom.',
  })
  @ApiOkResponse({ type: [AllergenDto] })
  public async list(): Promise<AllergenDto[]> {
    return this.alertes.reference();
  }
}
