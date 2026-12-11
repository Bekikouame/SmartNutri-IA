import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNumber, Matches, Max, Min } from 'class-validator';

import type { NumericString } from '../../../database/numeric.js';
import { FORMAT_INSTANT } from '../../activities/dto/activity-session.dto.js';
import { SiFourni } from '../../../common/si-fourni.js';

/** Bornes du CHECK `ck_weight_records_weight_kg`, dupliquees pour repondre 400
 *  plutot que 500 : la contrainte reste le dernier rempart, pas le premier. */
export const POIDS_KG_MIN = 20;
export const POIDS_KG_MAX = 500;

/**
 * Releve de poids saisi par l'utilisateur.
 *
 * ## CE QUE CE DTO NE CONTIENT PAS, ET C'EST LE POINT PRINCIPAL
 *
 * Le §5.17 impose : « Ne pas imposer de saisie de poids. Ne pas generer de
 * messages culpabilisants ou d'objectifs de variation automatique. » Trois
 * absences deliberees en decoulent :
 *
 *  1. **Aucun champ de variation, de tendance ou d'ecart a un objectif.** Rien
 *     n'est calcule a l'insertion, et la reponse ne contient aucune phrase :
 *     que des nombres et des dates.
 *  2. **Aucune notion de releve attendu ou manquant.** Il n'y a ni frequence,
 *     ni rappel, ni unicite sur la date : se peser trois fois le meme jour, ou
 *     pas du tout pendant un mois, sont deux usages egalement valides.
 *  3. **Aucun objectif deduit.** Creer un releve ne cree, ne modifie et ne
 *     cloture aucun objectif de `user_goals`.
 *
 * Le poids est une donnee de sante souvent chargee pour la personne qui la
 * saisit. L'API la stocke et la rend ; elle ne la commente pas.
 */
export class CreateWeightRecordDto {
  @ApiProperty({
    minimum: POIDS_KG_MIN,
    maximum: POIDS_KG_MAX,
    example: 72.4,
    description:
      'Poids en kilogrammes. Les bornes ecartent une erreur de saisie — une virgule mal ' +
      'placee — et ne portent aucun jugement sur la valeur.',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(POIDS_KG_MIN)
  @Max(POIDS_KG_MAX)
  public weightKg!: number;

  @ApiProperty({
    example: '2026-12-10T07:15:00Z',
    description:
      'Instant du releve, au format ISO-8601 avec decalage OBLIGATOIRE. Distinct de la ' +
      'date de saisie : on peut noter le soir un poids mesure le matin. Ne peut pas etre ' +
      'dans le futur.',
  })
  @Matches(FORMAT_INSTANT, {
    message:
      'recordedAt doit etre un instant ISO-8601 avec son decalage, par exemple ' +
      '2026-12-10T07:15:00Z ou 2026-12-10T08:15:00+01:00.',
  })
  public recordedAt!: string;
}

/** Modification d'un releve. Les deux champs sont facultatifs, mais au moins un
 *  doit etre fourni — un PATCH vide est refuse par le service. */
export class UpdateWeightRecordDto {
  @ApiPropertyOptional({ minimum: POIDS_KG_MIN, maximum: POIDS_KG_MAX, example: 71.8 })
  @SiFourni()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(POIDS_KG_MIN)
  @Max(POIDS_KG_MAX)
  public weightKg?: number;

  @ApiPropertyOptional({ example: '2026-12-10T07:15:00Z' })
  @SiFourni()
  @Matches(FORMAT_INSTANT, {
    message:
      'recordedAt doit etre un instant ISO-8601 avec son decalage, par exemple ' +
      '2026-12-10T07:15:00Z ou 2026-12-10T08:15:00+01:00.',
  })
  public recordedAt?: string;
}

/** Un releve de poids tel que l'API le rend. */
export class WeightRecordDto {
  @ApiProperty({ format: 'uuid' })
  public id!: string;

  @ApiProperty({
    type: String,
    example: '72.40',
    description:
      'Poids en kg. CHAINE et non nombre, comme toutes les valeurs `numeric` du projet ' +
      '(D-012) : un flottant JavaScript ne represente pas exactement 72,40.',
  })
  public weightKg!: NumericString;

  @ApiProperty({ example: '2026-12-10T07:15:00.000Z' })
  public recordedAt!: Date;

  @ApiProperty({
    example: '2026-12-10T20:03:11.000Z',
    description: 'Instant de la SAISIE, distinct de celui du releve.',
  })
  public createdAt!: Date;
}

/** Une page de releves. */
export class WeightRecordPageDto {
  @ApiProperty({ type: [WeightRecordDto] })
  public items!: WeightRecordDto[];

  @ApiProperty({ example: 42 })
  public total!: number;

  @ApiProperty({ example: 20 })
  public limit!: number;

  @ApiProperty({ example: 0 })
  public offset!: number;
}
