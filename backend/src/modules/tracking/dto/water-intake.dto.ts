import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, Matches, Max, Min } from 'class-validator';

import { FORMAT_INSTANT } from '../../activities/dto/activity-session.dto.js';
import { SiFourni } from '../../../common/si-fourni.js';

/** Bornes du CHECK `ck_water_intake_quantity_ml`. 5 litres en une seule prise
 *  est deja au-dela du possible : la borne haute ecarte une confusion d'unite,
 *  des litres saisis comme des millilitres. */
export const QUANTITE_ML_MIN = 1;
export const QUANTITE_ML_MAX = 5000;

/**
 * Une prise d'eau.
 *
 * ## UNE LIGNE PAR PRISE, ET LES DOUBLONS SONT DES DONNEES
 *
 * Le §5.18 le dit : « Un utilisateur peut avoir plusieurs enregistrements par
 * jour. » Il n'y a donc **aucune unicite**, et deux prises identiques a la meme
 * seconde sont conservees toutes les deux : deux verres bus coup sur coup sont
 * un usage normal, pas une erreur a deviner.
 *
 * Le cumul journalier n'est jamais incremente en place dans
 * `daily_summaries` : il est **recalcule** depuis ces lignes. C'est ce qui rend
 * le recalcul idempotent, exigence du §5.19.
 *
 * ## CE QUE CE DTO NE CONTIENT PAS
 *
 * Aucune cible, aucun objectif d'hydratation, aucun pourcentage d'atteinte.
 * Fixer une quantite a boire serait un conseil medical, et `user_goals` n'a
 * d'ailleurs aucune colonne pour le porter. L'etape 10 compare l'utilisateur a
 * **sa propre** habitude, jamais a une norme.
 */
export class CreateWaterIntakeDto {
  @ApiProperty({
    minimum: QUANTITE_ML_MIN,
    maximum: QUANTITE_ML_MAX,
    example: 250,
    description:
      'Quantite en millilitres. Entier : le millilitre est deja l’unite la plus fine ' +
      'utile, et personne ne boit 250,37 ml.',
  })
  @IsInt()
  @Min(QUANTITE_ML_MIN)
  @Max(QUANTITE_ML_MAX)
  public quantityMl!: number;

  @ApiProperty({
    example: '2026-12-10T10:30:00Z',
    description:
      'Instant de la prise, au format ISO-8601 avec decalage OBLIGATOIRE. Ne peut pas ' +
      'etre dans le futur.',
  })
  @Matches(FORMAT_INSTANT, {
    message:
      'consumedAt doit etre un instant ISO-8601 avec son decalage, par exemple ' +
      '2026-12-10T10:30:00Z ou 2026-12-10T11:30:00+01:00.',
  })
  public consumedAt!: string;
}

/** Modification d'une prise. Au moins un champ doit etre fourni. */
export class UpdateWaterIntakeDto {
  @ApiPropertyOptional({ minimum: QUANTITE_ML_MIN, maximum: QUANTITE_ML_MAX, example: 330 })
  @SiFourni()
  @IsInt()
  @Min(QUANTITE_ML_MIN)
  @Max(QUANTITE_ML_MAX)
  public quantityMl?: number;

  @ApiPropertyOptional({ example: '2026-12-10T10:30:00Z' })
  @SiFourni()
  @Matches(FORMAT_INSTANT, {
    message:
      'consumedAt doit etre un instant ISO-8601 avec son decalage, par exemple ' +
      '2026-12-10T10:30:00Z ou 2026-12-10T11:30:00+01:00.',
  })
  public consumedAt?: string;
}

/** Une prise d'eau telle que l'API la rend. */
export class WaterIntakeDto {
  @ApiProperty({ format: 'uuid' })
  public id!: string;

  @ApiProperty({ example: 250 })
  public quantityMl!: number;

  @ApiProperty({ example: '2026-12-10T10:30:00.000Z' })
  public consumedAt!: Date;

  @ApiProperty({ example: '2026-12-10T10:31:02.000Z' })
  public createdAt!: Date;
}

/** Une page de prises d'eau. */
export class WaterIntakePageDto {
  @ApiProperty({ type: [WaterIntakeDto] })
  public items!: WaterIntakeDto[];

  @ApiProperty({ example: 42 })
  public total!: number;

  @ApiProperty({ example: 20 })
  public limit!: number;

  @ApiProperty({ example: 0 })
  public offset!: number;
}
