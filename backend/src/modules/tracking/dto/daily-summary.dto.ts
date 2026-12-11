import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';

import type { NumericString } from '../../../database/numeric.js';
import { FORMAT_DATE } from '../../users/dto/goal.dto.js';

/**
 * Resume d'une journee, tel que l'API le rend.
 *
 * ## TABLE DERIVEE : AUCUN CHAMP N'EST SAISISSABLE
 *
 * Il n'existe aucun DTO de creation ni de modification pour cette ressource, et
 * c'est volontaire. Les huit totaux sont **entierement reconstructibles** depuis
 * `meal_items`, `activity_sessions` et `water_intake` ; laisser un client en
 * ecrire un seul reviendrait a inscrire dans un dossier de sante un chiffre que
 * rien ne justifie.
 *
 * La seule ecriture est `POST /daily-summaries/recalculate`, qui ne prend aucune
 * valeur : seulement les journees a recalculer.
 */
export class DailySummaryDto {
  @ApiProperty({ format: 'uuid' })
  public id!: string;

  @ApiProperty({ example: '2026-12-10', description: 'Journee concernee, format AAAA-MM-JJ.' })
  public summaryDate!: string;

  @ApiProperty({
    example: 3,
    description:
      'Nombre de repas CONFIRMES. Un repas confirme sans aucun aliment compte pour un ' +
      'repas ; un brouillon ne compte pas (§9 sur les detections non validees).',
  })
  public mealsCount!: number;

  @ApiProperty({ type: String, example: '1850.50', description: 'Kilocalories consommees.' })
  public caloriesConsumed!: NumericString;

  @ApiProperty({
    type: String,
    example: '420.00',
    description:
      'Somme des ESTIMATIONS de calories brulees — jamais une mesure (§5.15). Le nom ' +
      'conserve le mot « estimated » de la table source : agreger des estimations ne ' +
      'produit pas une mesure.',
  })
  public caloriesBurnedEstimated!: NumericString;

  @ApiProperty({ type: String, example: '98.20' })
  public proteins!: NumericString;

  @ApiProperty({ type: String, example: '210.40' })
  public carbohydrates!: NumericString;

  @ApiProperty({ type: String, example: '62.10' })
  public fats!: NumericString;

  @ApiProperty({ example: 1750, description: 'Cumul d’hydratation en millilitres.' })
  public waterMl!: number;

  @ApiProperty({ example: 75, description: 'Cumul des durees de seances, en minutes.' })
  public activityMinutes!: number;

  @ApiProperty({
    example: '2026-12-10T21:00:00.000Z',
    description:
      'Instant du dernier recalcul. C’est la SEULE colonne temporelle de la table : une ' +
      'ligne de synthese n’a pas d’histoire propre, elle est le reflet d’autres tables.',
  })
  public updatedAt!: Date;
}

/** Une page de resumes. */
export class DailySummaryPageDto {
  @ApiProperty({ type: [DailySummaryDto] })
  public items!: DailySummaryDto[];

  @ApiProperty({ example: 30 })
  public total!: number;

  @ApiProperty({ example: 31 })
  public limit!: number;

  @ApiProperty({ example: 0 })
  public offset!: number;
}

/**
 * Les journees a recalculer.
 *
 * Les deux bornes sont facultatives. Sans aucune des deux, **la journee UTC en
 * cours** est recalculee — le cas de loin le plus courant, et celui qu'un client
 * appellera apres une saisie.
 */
export class RecalculateDto {
  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Premiere journee a recalculer, incluse. Par defaut : aujourd’hui en UTC.',
  })
  @IsOptional()
  @Matches(FORMAT_DATE, { message: 'from doit etre une date au format AAAA-MM-JJ.' })
  public from?: string;

  @ApiPropertyOptional({
    example: '2026-12-10',
    description: 'Derniere journee a recalculer, incluse. Par defaut : identique a `from`.',
  })
  @IsOptional()
  @Matches(FORMAT_DATE, { message: 'to doit etre une date au format AAAA-MM-JJ.' })
  public to?: string;
}

/** Ce qu'un recalcul a produit. */
export class RecalculationResultDto {
  @ApiProperty({ example: '2026-12-01' })
  public from!: string;

  @ApiProperty({ example: '2026-12-10' })
  public to!: string;

  @ApiProperty({ example: 10, description: 'Nombre de journees examinees.' })
  public daysProcessed!: number;

  @ApiProperty({
    example: 7,
    description:
      'Nombre de journees qui ont une ligne apres le recalcul. Une journee SANS aucune ' +
      'donnee source n’en recoit aucune : voir la description de la route.',
  })
  public daysWithData!: number;

  @ApiProperty({
    example: 1,
    description:
      'Nombre de lignes SUPPRIMEES parce que leur journee n’a plus de donnee source — ' +
      'par exemple apres la suppression du seul repas de la journee. Conserver une ligne ' +
      'devenue vide laisserait une affirmation fausse dans un dossier de sante.',
  })
  public daysCleared!: number;

  @ApiProperty({
    type: [DailySummaryDto],
    description: 'Les resumes tels qu’ils sont apres le recalcul, journees vides exclues.',
  })
  public summaries!: DailySummaryDto[];
}
