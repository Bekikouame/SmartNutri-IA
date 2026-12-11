import { Controller, Get, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SansLimiteDeDebit } from '../common/rate-limit.js';
import { Public } from '../modules/auth/decorators/public.decorator.js';
import { HealthResponseDto } from './dto/health-response.dto.js';
import { LivenessResponseDto } from './dto/liveness-response.dto.js';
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
 * Cette route est volontairement publique, et l'exemption est posee depuis
 * l'etape 4 avec `@Public()`. Sans elle, le garde JWT global repondrait 401
 * aux sondes de disponibilite de l'orchestrateur, qui conclurait que le
 * service est mort et le redemarrerait en boucle.
 *
 * La reponse ne contient aucune information exploitable sans authentification :
 * ni hote, ni nom de base, ni version de PostgreSQL. Voir `HealthService`.
 *
 * ## LES DEUX SONDES NE SONT PAS LIMITEES EN DEBIT — ETAPE 13
 *
 * `@SansLimiteDeDebit()` porte sur le controleur entier. Une sonde
 * d'orchestrateur interroge ces routes toutes les cinq ou dix secondes, et
 * plusieurs instances les interrogent en meme temps : les soumettre a la
 * limite generale ferait repondre 429 a l'orchestrateur, qui conclurait que
 * le service est mort et le redemarrerait. La limitation de debit aurait
 * alors provoque exactement la panne qu'elle devait empecher.
 *
 * Le risque assume : ces deux routes peuvent etre sollicitees sans limite.
 * Elles ne lisent aucune donnee personnelle, `health/live` ne touche a rien,
 * et `health` fait un `SELECT 1` borne a deux secondes.
 */
@ApiTags('Supervision')
@SansLimiteDeDebit()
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
  @Public()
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

  /**
   * Renvoie l'etat du PROCESSUS, sans consulter aucune dependance.
   *
   * @returns l'etat du processus et sa duree de fonctionnement
   *
   * Destinee a la sonde de VIE de l'orchestrateur. Voir `HealthService` : y
   * brancher une verification de PostgreSQL ferait redemarrer en boucle des
   * instances saines pendant une panne de base, ce qui allongerait la panne
   * au lieu de la corriger.
   *
   * Declaree APRES `GET /health` : l'ordre importe peu ici, les deux chemins
   * etant litteraux, mais il n'y a aucune route parametree dans ce
   * controleur - et il ne doit pas y en avoir, sous peine d'avaler
   * « live ».
   */
  @Public()
  @Get('live')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Le processus repond-il ?',
    description:
      'Sonde de VIE : aucune dependance n’est consultee. Un echec signifie que le ' +
      'processus doit etre redemarre, ce qu’une panne de PostgreSQL ne justifie pas.',
  })
  @ApiOkResponse({ description: 'Le processus repond.', type: LivenessResponseDto })
  public getLiveness(): LivenessResponseDto {
    return this.healthService.getLiveness();
  }
}
