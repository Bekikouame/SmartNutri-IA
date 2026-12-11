import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

import type { NumericString } from '../../../database/numeric.js';
import { GoalStatus, GoalType } from '../users.enums.js';
import { SiFourni } from '../../../common/si-fourni.js';

/** Format d'une date sans heure, tel que la colonne `date` l'attend. */
export const FORMAT_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Bornes du CHECK `ck_user_goals_target_calories`. Dupliquees volontairement :
 *  la base refuserait de toute facon, mais par une erreur 500 la ou un 400
 *  explicite est la bonne reponse. */
export const CIBLE_CALORIES_MIN = 500;
export const CIBLE_CALORIES_MAX = 10_000;

/** Bornes du CHECK `ck_user_goals_target_weight_kg`. */
export const CIBLE_POIDS_MIN = 20;
export const CIBLE_POIDS_MAX = 500;

/** Date la plus ancienne acceptee, par coherence avec le profil et les repas. */
export const OBJECTIF_DATE_MIN = '1900-01-01';

/**
 * Tolerance sur une date de debut future, en jours.
 *
 * Contrairement a un repas ou a une seance, un objectif qui commence demain a
 * un sens : on peut decider lundi de commencer un objectif le 1er du mois. La
 * tolerance est donc large, mais pas infinie - un objectif demarrant dans dix
 * ans n'est pas un objectif.
 */
export const DEBUT_FUTUR_JOURS_MAX = 365;

/**
 * Creation d'un objectif personnel.
 *
 * ## CE QUE CE DTO NE CONTIENT PAS, ET POURQUOI
 *
 * Le §5.3 impose : « Ne transforme pas automatiquement un objectif en
 * prescription medicale ou en restriction alimentaire. » Deux absences en
 * decoulent, et elles sont deliberees :
 *
 *  1. **Aucun champ d'aliment interdit, autorise ou recommande.** Un objectif
 *     dit ce que l'utilisateur vise, pas ce qu'il a le droit de manger. Une
 *     liste d'interdits serait exactement la restriction alimentaire que le
 *     cahier des charges refuse.
 *  2. **Le serveur ne calcule JAMAIS `targetCalories`.** Il serait facile de
 *     deriver un metabolisme de base du poids, de la taille, de l'age et du
 *     sexe - toutes ces donnees sont au profil - puis d'en deduire une cible.
 *     Ce serait produire une prescription calorique a partir de donnees
 *     corporelles, sans professionnel de sante dans la boucle. La cible vient
 *     donc de l'utilisateur, ou reste vide.
 *
 * `status` est absent aussi : un objectif nait toujours `active`. Le laisser
 * choisir permettrait de creer directement un objectif « atteint ».
 */
export class CreateGoalDto {
  @ApiProperty({
    enum: GoalType,
    enumName: 'GoalType',
    description: 'Ce que l’utilisateur vise. N’implique aucune restriction alimentaire.',
  })
  @IsEnum(GoalType)
  public goalType!: GoalType;

  @ApiPropertyOptional({
    type: Number,
    minimum: CIBLE_POIDS_MIN,
    maximum: CIBLE_POIDS_MAX,
    example: 68,
    description:
      'Poids cible en kg, FACULTATIF : un objectif de bien-etre general n’en a pas. ' +
      'Aucun objectif de variation n’est deduit automatiquement (§5.17).',
  })
  @IsOptional()
  @IsInt()
  @Min(CIBLE_POIDS_MIN)
  @Max(CIBLE_POIDS_MAX)
  public targetWeightKg?: number;

  @ApiPropertyOptional({
    minimum: CIBLE_CALORIES_MIN,
    maximum: CIBLE_CALORIES_MAX,
    example: 2000,
    description:
      'Cible calorique journaliere, FACULTATIVE. Fournie par l’utilisateur — le serveur ' +
      'ne la calcule jamais a partir du poids, de la taille ou de l’age : ce serait ' +
      'produire une prescription calorique (§5.3).',
  })
  @IsOptional()
  @IsInt()
  @Min(CIBLE_CALORIES_MIN)
  @Max(CIBLE_CALORIES_MAX)
  public targetCalories?: number;

  @ApiProperty({ example: '2026-12-01', description: 'Format AAAA-MM-JJ.' })
  @Matches(FORMAT_DATE, { message: 'startDate doit etre au format AAAA-MM-JJ.' })
  public startDate!: string;

  @ApiPropertyOptional({
    example: '2027-03-01',
    description:
      'Format AAAA-MM-JJ, FACULTATIVE. Un objectif sans date de fin court jusqu’a ce ' +
      'que l’utilisateur le cloture lui-meme : le serveur ne le fait pas a sa place.',
  })
  @IsOptional()
  @Matches(FORMAT_DATE, { message: 'endDate doit etre au format AAAA-MM-JJ.' })
  public endDate?: string;
}

/**
 * Modification d'un objectif ACTIF. Les champs absents sont conserves.
 *
 * `goalType` n'est pas modifiable : changer « perte de poids » en « prise de
 * masse » sur la meme ligne effacerait le fait qu'un objectif a existe puis a
 * ete remplace. Le §5.3 demande de prevoir plusieurs objectifs historiques ;
 * un changement de nature est un nouvel objectif, pas une correction.
 */
export class UpdateGoalDto {
  @ApiPropertyOptional({ type: Number, minimum: CIBLE_POIDS_MIN, maximum: CIBLE_POIDS_MAX })
  @SiFourni()
  @IsInt()
  @Min(CIBLE_POIDS_MIN)
  @Max(CIBLE_POIDS_MAX)
  public targetWeightKg?: number;

  @ApiPropertyOptional({ minimum: CIBLE_CALORIES_MIN, maximum: CIBLE_CALORIES_MAX })
  @SiFourni()
  @IsInt()
  @Min(CIBLE_CALORIES_MIN)
  @Max(CIBLE_CALORIES_MAX)
  public targetCalories?: number;

  @ApiPropertyOptional({ example: '2027-03-01' })
  @SiFourni()
  @Matches(FORMAT_DATE, { message: 'endDate doit etre au format AAAA-MM-JJ.' })
  public endDate?: string;
}

/** Les deux seuls statuts qu'un client peut demander. */
export const STATUTS_DEMANDABLES = [GoalStatus.Achieved, GoalStatus.Abandoned] as const;
export type StatutObjectifDemandable = (typeof STATUTS_DEMANDABLES)[number];

/**
 * Cloture d'un objectif.
 *
 * ## POURQUOI SEULEMENT DEUX STATUTS SUR QUATRE
 *
 * L'enumeration en compte quatre. `active` est l'etat de naissance et ne se
 * demande pas. `expired` **n'est jamais pose, ni par le client ni par le
 * serveur** : le serveur ne sait pas ce qu'est devenu un objectif dont la date
 * de fin est passee, et le decider a la place de l'utilisateur reviendrait a
 * inventer une information sur sa sante. Une recommandation de type `general`
 * signale l'echeance ; la cloture reste un geste de l'utilisateur.
 *
 * « Atteint » et « abandonne » sont precisement l'information que lui seul
 * detient.
 */
export class UpdateGoalStatusDto {
  @ApiProperty({
    enum: STATUTS_DEMANDABLES,
    enumName: 'StatutObjectifDemandable',
    description:
      'Cloture l’objectif. Irreversible : un objectif clos est de l’historique, et ' +
      'ne peut pas etre reactive.',
  })
  @IsEnum(GoalStatus)
  @Matches(new RegExp(`^(${STATUTS_DEMANDABLES.join('|')})$`), {
    message: `status doit valoir ${STATUTS_DEMANDABLES.join(' ou ')}.`,
  })
  public status!: StatutObjectifDemandable;
}

/** Un objectif personnel, tel que l'API le renvoie. */
export class GoalDto {
  @ApiProperty({ format: 'uuid' })
  public id!: string;

  @ApiProperty({ enum: GoalType, enumName: 'GoalType' })
  public goalType!: GoalType;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '68.00',
    description: 'CHAINE et non nombre, comme toutes les valeurs `numeric` du projet (D-012).',
  })
  public targetWeightKg!: NumericString | null;

  @ApiProperty({ type: Number, nullable: true, example: 2000 })
  public targetCalories!: number | null;

  @ApiProperty({ example: '2026-12-01' })
  public startDate!: string;

  @ApiProperty({ type: String, nullable: true, example: '2027-03-01' })
  public endDate!: string | null;

  @ApiProperty({ enum: GoalStatus, enumName: 'GoalStatus' })
  public status!: GoalStatus;

  @ApiProperty()
  public createdAt!: Date;

  @ApiProperty()
  public updatedAt!: Date;
}

/** Une page d'historique des objectifs. */
export class GoalPageDto {
  @ApiProperty({ type: [GoalDto] })
  public items!: GoalDto[];

  @ApiProperty()
  public total!: number;

  @ApiProperty()
  public limit!: number;

  @ApiProperty()
  public offset!: number;
}
