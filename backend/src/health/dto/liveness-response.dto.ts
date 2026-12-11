import { ApiProperty } from '@nestjs/swagger';

/**
 * Reponse de l'endpoint `GET /api/v1/health/live` — etape 13.
 *
 * ## POURQUOI UN DTO SEPARE, ET NON LE MEME QUE LA READINESS
 *
 * Il ne porte **pas** de champ `dependencies`, et c'est tout l'interet. Une
 * sonde de vie qui montrerait l'etat de PostgreSQL inviterait a la brancher
 * sur cet etat, ce qui ferait redemarrer en boucle des instances saines
 * pendant une panne de base. Le contrat dit donc, par sa forme meme, que
 * cette sonde ne connait aucune dependance.
 *
 * Le statut est toujours `ok` : si le processus ne pouvait pas repondre, il
 * n'y aurait pas de reponse du tout, et c'est precisement le signal attendu.
 */
export class LivenessResponseDto {
  @ApiProperty({ example: 'ok', description: 'Toujours `ok` : seule l’absence de reponse compte.' })
  public readonly status!: 'ok';

  @ApiProperty({ example: 'smartnutri-backend' })
  public readonly service!: string;

  @ApiProperty({ example: '0.1.0' })
  public readonly version!: string;

  @ApiProperty({ example: 128 })
  public readonly uptimeSeconds!: number;

  @ApiProperty({ example: '2026-12-10T18:30:00.000Z' })
  public readonly timestamp!: string;
}
