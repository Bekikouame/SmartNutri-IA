import { Controller, Get, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { HealthResponseDto } from './dto/health-response.dto.js';
import { HealthService } from './health.service.js';

/**
 * Controleur de supervision.
 *
 * ROLE
 * Exposer `GET /api/v1/health`. Le controleur ne contient aucune logique :
 * il recoit la requete, delegue au service et renvoie le resultat,
 * conformement a la separation des responsabilites exigee.
 *
 * SECURITE
 * Cette route est volontairement publique. A l'etape 4, lorsque le garde JWT
 * deviendra global, elle devra etre explicitement exclue avec le decorateur
 * `@Public()` — sinon les sondes de disponibilite de l'orchestrateur
 * recevront des 401 et considereront le service comme mort.
 */
@ApiTags('Supervision')
@Controller({ path: 'health', version: '1' })
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  /**
   * Renvoie l'etat de sante du backend.
   *
   * @returns l'etat du service et de ses dependances, PostgreSQL comprise
   *
   * Le code 200 est force explicitement : un endpoint de supervision doit
   * avoir un code de retour previsible, independant du verbe HTTP et des
   * reglages par defaut de NestJS.
   */
  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Etat de sante du service',
    description:
      'Endpoint public et non authentifie, destine aux sondes de disponibilite. ' +
      "Il n'expose aucune donnee personnelle ni aucun detail de configuration.",
  })
  @ApiOkResponse({
    description: 'Le service repond.',
    type: HealthResponseDto,
  })
  public async getHealth(): Promise<HealthResponseDto> {
    return this.healthService.getHealth();
  }
}
