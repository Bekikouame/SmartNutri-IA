import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

import type { NumericString } from '../../../database/numeric.js';
import { AnalysisStatus } from '../ai.enums.js';
import { DetectedFoodDto } from './detected-food.dto.js';

/**
 * Avertissement joint a **toute** lecture de detections.
 *
 * Le §9 est explicite : « Une allergie declaree doit etre prise en compte dans
 * les recommandations et les alertes. Une simple detection visuelle ne suffit
 * jamais a confirmer l'absence d'allergenes. »
 *
 * La seconde phrase est la raison de cette constante. Signaler les detections
 * qui correspondent a une allergie declaree est la partie facile ; le danger
 * reel est le **silence** - un utilisateur allergique aux arachides qui ne voit
 * aucune alerte et en conclut que le plat est sans danger, alors qu'une
 * arachide ne se voit pas dans une sauce.
 *
 * Ce texte est donc renvoye systematiquement, y compris - et surtout - quand
 * aucune correspondance n'a ete trouvee. Il n'est pas conditionnel : un
 * avertissement qui n'apparait que parfois apprend au lecteur a l'ignorer.
 */
export const AVERTISSEMENT_ALLERGIES =
  'Ces detections sont des estimations produites a partir d’une image : elles ne ' +
  'constituent pas un avis medical. L’absence d’alerte ne garantit EN AUCUN CAS ' +
  'l’absence d’allergene — un ingredient peut etre invisible sur une photo. ' +
  'Verifiez toujours la composition reelle de ce que vous mangez.';

/** Resume d'une analyse, sans ses detections. Forme rendue par l'historique. */
export class AnalysisDto {
  @ApiProperty({ format: 'uuid' })
  public id!: string;

  @ApiProperty({ format: 'uuid' })
  public mealId!: string;

  @ApiProperty({ format: 'uuid', description: 'La photo analysee.' })
  public mealImageId!: string;

  @ApiProperty({
    description:
      'Nom du moteur. `simulation-interne` signifie qu’AUCUNE reconnaissance ' +
      'reelle n’a eu lieu : les resultats sont tires de l’empreinte de l’image.',
    example: 'simulation-interne',
  })
  public modelName!: string;

  @ApiProperty({
    description:
      'Version du moteur. Deux versions ne produisent pas des scores comparables ; ' +
      'c’est pourquoi elle est conservee avec chaque analyse (§8).',
    example: '1.0.0',
  })
  public modelVersion!: string;

  @ApiProperty({ enum: AnalysisStatus, enumName: 'AnalysisStatus' })
  public status!: AnalysisStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Confiance globale, entre 0 et 1. Nulle tant que l’analyse n’est pas terminee.',
    example: '0.930',
  })
  public confidenceScore!: NumericString | null;

  @ApiProperty({
    nullable: true,
    description: 'Renseigne si et seulement si le statut est `failed`.',
  })
  public errorMessage!: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Date de fin, succes ou echec. Nulle tant que l’analyse est en cours.',
  })
  public analyzedAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time' })
  public createdAt!: Date;

  @ApiProperty({ description: 'Nombre de detections enregistrees par cette analyse.' })
  public detectionCount!: number;
}

/** Une analyse avec ses detections. Forme rendue a la lecture d'une analyse. */
export class AnalysisDetailDto extends AnalysisDto {
  @ApiProperty({ type: [DetectedFoodDto] })
  public detectedFoods!: DetectedFoodDto[];

  @ApiProperty({
    description:
      'Avertissement systematique, jamais conditionnel. Un avertissement qui ' +
      'n’apparait que parfois apprend au lecteur a l’ignorer.',
  })
  public allergyNotice!: string;
}

/**
 * Demande de lancement d'une analyse.
 *
 * Le corps ne porte que l'identifiant de la photo. Il ne porte **ni** le nom du
 * moteur, **ni** sa version : un client qui pourrait les choisir pourrait faire
 * passer une simulation pour un moteur reel dans l'historique. Ces deux valeurs
 * viennent du fournisseur lui-meme.
 */
export class StartAnalysisDto {
  @ApiProperty({
    format: 'uuid',
    description: 'La photo a analyser. Elle doit appartenir au repas vise.',
  })
  @IsUUID()
  public mealImageId!: string;
}
