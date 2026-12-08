import { ApiProperty } from '@nestjs/swagger';

/** Etats de sante possibles renvoyes par l'API. */
export const HEALTH_STATUSES = ['ok', 'degraded', 'error'] as const;
export type HealthStatus = (typeof HEALTH_STATUSES)[number];

/**
 * Reponse de l'endpoint `GET /api/v1/health`.
 *
 * ROLE
 * Decrire le contrat de l'endpoint de supervision, a la fois pour le client
 * mobile et pour Swagger. Cette classe est un DTO de sortie : elle sert a
 * documenter et a figer la forme de la reponse, pas a valider une entree.
 *
 * CONFIDENTIALITE
 * Cet endpoint est public et non authentifie, car il doit rester joignable
 * par un orchestrateur. Il ne doit donc exposer aucune information
 * exploitable : ni variable d'environnement, ni chaine de connexion, ni
 * version de dependance, ni nom de machine.
 */
export class HealthResponseDto {
  @ApiProperty({
    description: 'Etat global du service.',
    enum: HEALTH_STATUSES,
    example: 'ok',
  })
  public readonly status!: HealthStatus;

  @ApiProperty({
    description:
      'Nom du service, utile lorsque plusieurs services repondent derriere la meme passerelle.',
    example: 'smartnutri-backend',
  })
  public readonly service!: string;

  @ApiProperty({
    description: 'Version applicative, issue de package.json.',
    example: '0.1.0',
  })
  public readonly version!: string;

  @ApiProperty({
    description: "Duree de fonctionnement du processus, en secondes, arrondie a l'entier.",
    example: 128,
  })
  public readonly uptimeSeconds!: number;

  @ApiProperty({
    description: 'Horodatage de la reponse, au format ISO 8601 en UTC.',
    example: '2026-12-07T18:30:00.000Z',
  })
  public readonly timestamp!: string;

  @ApiProperty({
    description:
      "Etat de chaque dependance externe. PostgreSQL depuis l'etape 2 ; le stockage des images et le service IA s'y ajouteront aux etapes 7 et 8.",
    example: { database: 'ok' },
    additionalProperties: { type: 'string' },
  })
  public readonly dependencies!: Readonly<Record<string, HealthStatus>>;
}
