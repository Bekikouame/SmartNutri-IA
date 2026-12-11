import { ApiProperty } from '@nestjs/swagger';

import type { NumericString } from '../../../database/numeric.js';

/**
 * Statistiques d'une periode.
 *
 * ## RIEN QUE DES NOMBRES
 *
 * Cette reponse ne contient **aucune phrase**. C'est la facon la plus simple de
 * tenir deux exigences du cahier des charges a la fois :
 *
 *  - le §5.17, qui interdit les messages culpabilisants a propos du poids ;
 *  - le §5.16, qui veut des recommandations « non culpabilisantes et non
 *    medicales ».
 *
 * Un texte qui qualifie une moyenne — « eleve », « insuffisant », « en
 * progres » — serait un jugement. Les seuls textes de l'application sont les
 * conseils de l'etape 10, qui passent par un controle de vocabulaire. Les
 * statistiques, elles, n'en produisent aucun.
 *
 * Aucun score, aucun pourcentage d'atteinte d'objectif, aucune tendance : la
 * comparaison d'une moyenne a une cible appartient a l'etape 10, qui sait
 * l'ecrire sans reprocher.
 *
 * ## LES MOYENNES SONT PAR JOUR SUIVI
 *
 * Et non par jour de la periode. Diviser par trente ferait apparaitre un
 * deficit chez quiconque n'ouvre pas l'application le week-end : la moyenne ne
 * mesurerait plus l'alimentation mais l'assiduite de la saisie. C'est la lecon
 * de l'etape 10 (D-021 §5), appliquee ici.
 *
 * `daysInPeriod` et `daysTracked` sont tous deux rendus, pour que le lecteur
 * sache exactement sur quoi la moyenne porte.
 */
export class StatisticsDto {
  @ApiProperty({ example: '2026-11-11' })
  public from!: string;

  @ApiProperty({ example: '2026-12-10' })
  public to!: string;

  @ApiProperty({ example: 30, description: 'Nombre de journees dans la periode demandee.' })
  public daysInPeriod!: number;

  @ApiProperty({
    example: 22,
    description:
      'Nombre de journees ayant un resume, c’est-a-dire au moins une donnee source. ' +
      'C’est le DIVISEUR de toutes les moyennes ci-dessous.',
  })
  public daysTracked!: number;

  @ApiProperty({ example: 61, description: 'Total de repas confirmes sur la periode.' })
  public mealsTotal!: number;

  @ApiProperty({ type: String, example: '41800.00' })
  public caloriesConsumedTotal!: NumericString;

  @ApiProperty({
    type: String,
    example: '8400.00',
    description: 'Somme d’ESTIMATIONS, jamais une mesure (§5.15).',
  })
  public caloriesBurnedEstimatedTotal!: NumericString;

  @ApiProperty({ type: String, example: '2160.40' })
  public proteinsTotal!: NumericString;

  @ApiProperty({ type: String, example: '4620.80' })
  public carbohydratesTotal!: NumericString;

  @ApiProperty({ type: String, example: '1366.20' })
  public fatsTotal!: NumericString;

  @ApiProperty({ example: 38500 })
  public waterMlTotal!: number;

  @ApiProperty({ example: 1650 })
  public activityMinutesTotal!: number;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '1900.00',
    description:
      'Moyenne par JOUR SUIVI. `null` quand aucune journee n’est suivie : aucune valeur ' +
      'par defaut n’est inventee, et surtout pas zero, qui affirmerait que l’utilisateur ' +
      'n’a rien mange.',
  })
  public caloriesConsumedPerTrackedDay!: NumericString | null;

  @ApiProperty({ type: String, nullable: true, example: '381.82' })
  public caloriesBurnedEstimatedPerTrackedDay!: NumericString | null;

  @ApiProperty({ type: String, nullable: true, example: '98.20' })
  public proteinsPerTrackedDay!: NumericString | null;

  @ApiProperty({ type: String, nullable: true, example: '210.04' })
  public carbohydratesPerTrackedDay!: NumericString | null;

  @ApiProperty({ type: String, nullable: true, example: '62.10' })
  public fatsPerTrackedDay!: NumericString | null;

  @ApiProperty({ type: String, nullable: true, example: '1750.00' })
  public waterMlPerTrackedDay!: NumericString | null;

  @ApiProperty({ type: String, nullable: true, example: '75.00' })
  public activityMinutesPerTrackedDay!: NumericString | null;

  @ApiProperty({
    example: 4,
    description: 'Nombre de releves de poids dans la periode. Zero est un etat normal (§5.17).',
  })
  public weightRecordsCount!: number;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '74.20',
    description: 'Premier releve de la periode, par instant de releve. `null` s’il n’y en a pas.',
  })
  public weightFirst!: NumericString | null;

  @ApiProperty({ type: String, nullable: true, example: '72.40' })
  public weightLast!: NumericString | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '-1.80',
    description:
      'Difference arithmetique entre le dernier et le premier releve de la periode. ' +
      'C’est une soustraction entre deux valeurs declarees, pas une tendance, pas un ' +
      'resultat, et aucun objectif de variation n’en est deduit (§5.17).',
  })
  public weightDifference!: NumericString | null;
}
