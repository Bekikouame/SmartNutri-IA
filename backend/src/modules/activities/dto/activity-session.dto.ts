import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

import type { NumericString } from '../../../database/numeric.js';
import { Intensity } from '../activities.enums.js';
import { METHODE_ESTIMATION } from '../calories-estimation.js';
import { SiFourni } from '../../../common/si-fourni.js';

/**
 * Format d'un instant ISO-8601 avec decalage OBLIGATOIRE.
 *
 * `2026-12-09T18:30:00Z` et `2026-12-09T19:30:00+01:00` sont acceptes ;
 * `2026-12-09T18:30:00` est refuse. Sans decalage, l'instant est ambigu : le
 * serveur l'interpreterait en UTC, et une seance faite a 19 h a Abidjan
 * ressortirait a 19 h UTC, soit une heure de decalage silencieux. La colonne
 * etant `timestamptz`, exiger le decalage est la seule facon d'etre sur de ce
 * qui est enregistre.
 */
export const FORMAT_INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Bornes de duree, identiques au CHECK `ck_activity_sessions_duration`.
 *
 *  Dupliquees volontairement : la base refuserait de toute facon la valeur,
 *  mais par une erreur 500 (violation de contrainte) la ou un 400 explicite
 *  est la bonne reponse. La contrainte reste le dernier rempart, pas le
 *  premier. */
export const DUREE_MINUTES_MIN = 1;
export const DUREE_MINUTES_MAX = 1440;

/** Longueur maximale des notes libres, comme la description d'un repas. */
export const NOTES_MAX = 2000;

/** Date la plus ancienne acceptee, par coherence avec le profil et les repas. */
export const SEANCE_DATE_MIN = '1900-01-01';

/**
 * Tolerance sur une seance « dans le futur », en minutes.
 *
 * Contrairement a la date d'un repas (etape 7), il n'y a aucun probleme de
 * fuseau a couvrir : un `timestamptz` envoye avec son decalage designe un
 * instant unique, et le comparer a `now()` est exact partout.
 *
 * Les cinq minutes ne couvrent que la **derive d'horloge** entre le telephone
 * et le serveur. Une seance est un releve de ce qui a ete fait : enregistrer
 * une seance planifiee fausserait les resumes quotidiens de l'etape 11.
 */
export const TOLERANCE_FUTUR_MINUTES = 5;

/**
 * Creation d'une seance.
 *
 * ## IL N'Y A AUCUN CHAMP POUR LES CALORIES, ET C'EST LE POINT CENTRAL
 *
 * Le §5.15 impose que les calories brulees soient presentees comme des
 * estimations. Les laisser arriver du client en ferait une **declaration**, ce
 * qui est pire qu'une estimation imprecise : invérifiable, et directement
 * utilisable pour gonfler son propre bilan energetique.
 *
 * Le serveur les calcule donc lui-meme, a partir de l'intensite de l'activite,
 * de la duree, et du releve de poids le plus proche de la seance. Meme regle
 * qu'au §7.6 pour les valeurs nutritionnelles d'un repas : ce que le client
 * envoie, c'est ce qu'il a fait, pas ce que cela vaut.
 */
export class CreateActivitySessionDto {
  @ApiProperty({ format: 'uuid', description: 'Activite du catalogue (`GET /activities`).' })
  @IsUUID()
  public activityId!: string;

  @ApiProperty({
    minimum: DUREE_MINUTES_MIN,
    maximum: DUREE_MINUTES_MAX,
    example: 45,
    description: `Duree en minutes. Au plus ${String(DUREE_MINUTES_MAX)} (24 heures).`,
  })
  @IsInt()
  @Min(DUREE_MINUTES_MIN)
  @Max(DUREE_MINUTES_MAX)
  public durationMinutes!: number;

  @ApiProperty({
    example: '2026-12-09T18:30:00Z',
    description:
      'Instant de la seance, au format ISO-8601 avec decalage OBLIGATOIRE (`Z` ou ' +
      '`+01:00`). Ne peut pas etre dans le futur.',
  })
  @Matches(FORMAT_INSTANT, {
    message:
      'performedAt doit etre un instant ISO-8601 avec son decalage, par exemple ' +
      '2026-12-09T18:30:00Z ou 2026-12-09T19:30:00+01:00.',
  })
  public performedAt!: string;

  @ApiPropertyOptional({ maxLength: NOTES_MAX, example: 'Parcours du bord de lagune.' })
  @IsOptional()
  @MaxLength(NOTES_MAX)
  public notes?: string;
}

/**
 * Modification d'une seance. Les champs absents sont conserves.
 *
 * Changer l'activite, la duree ou l'instant **relance l'estimation** : garder
 * l'ancien chiffre apres avoir double la duree laisserait une valeur qui ne
 * correspond plus a rien. Voir `ActivitySessionsService.update`.
 */
export class UpdateActivitySessionDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @SiFourni()
  @IsUUID()
  public activityId?: string;

  @ApiPropertyOptional({ minimum: DUREE_MINUTES_MIN, maximum: DUREE_MINUTES_MAX })
  @SiFourni()
  @IsInt()
  @Min(DUREE_MINUTES_MIN)
  @Max(DUREE_MINUTES_MAX)
  public durationMinutes?: number;

  @ApiPropertyOptional({ example: '2026-12-09T18:30:00Z' })
  @SiFourni()
  @Matches(FORMAT_INSTANT, {
    message:
      'performedAt doit etre un instant ISO-8601 avec son decalage, par exemple ' +
      '2026-12-09T18:30:00Z ou 2026-12-09T19:30:00+01:00.',
  })
  public performedAt?: string;

  @ApiPropertyOptional({
    maxLength: NOTES_MAX,
    description: 'Une chaine vide EFFACE les notes.',
  })
  @SiFourni()
  @MaxLength(NOTES_MAX)
  public notes?: string;
}

/**
 * L'activite telle qu'elle apparait DANS une seance.
 *
 * Volontairement plus pauvre que `ActivityDto` : ni `description`, ni
 * `createdAt`, ni `met`. Un ecran d'historique a besoin du nom, de la
 * categorie et de l'intensite ; la fiche complete se lit par
 * `GET /activities/:id`. Renvoyer la fiche entiere sur chaque ligne
 * alourdirait une page de vingt seances sans servir a rien.
 */
export class SessionActivityDto {
  @ApiProperty({ format: 'uuid' })
  public id!: string;

  @ApiProperty({ example: 'Course' })
  public name!: string;

  @ApiProperty({ example: 'cardio' })
  public category!: string;

  @ApiProperty({ enum: Intensity, enumName: 'Intensity' })
  public intensity!: Intensity;
}

/**
 * Une seance realisee, telle que l'API la renvoie.
 *
 * L'activite est **incluse**, et non reduite a son identifiant : un ecran
 * d'historique affiche « Course, 45 min » et non un UUID. L'inclure evite au
 * client une requete par ligne, ou le chargement du catalogue entier pour
 * resoudre des noms.
 *
 * ## LE POIDS UTILISE EST RENVOYE, PARCE QU'IL EST DESORMAIS STOCKE
 *
 * L'etape 9 avait d'abord renvoye un `estimationWeightKg`, puis l'avait
 * RETIRE : il etait relu a chaque lecture au lieu d'etre stocke, et pouvait
 * donc contredire le chiffre qu'il pretendait expliquer.
 *
 *     seance du 09/12, estimee sur un releve de 70 kg  ->  490,00 kcal
 *     l'utilisateur saisit ensuite un releve de 65 kg, plus proche de la seance
 *     la lecture renvoyait alors : 490,00 kcal « pour 65 kg »
 *
 *     or 7,0 x 65 x 1 h = 455,00. Le poids affiche ne produisait pas le
 *     chiffre affiche, et un client l'aurait presente comme si.
 *
 * La colonne `activity_sessions.weight_kg_used` (migration `SuiviEtActivites`)
 * supprime la cause : le poids est ecrit **dans la meme instruction** que
 * l'estimation, et relu tel quel. Il ne peut donc plus la contredire, et le
 * champ revient sous son nom definitif, `weightKgUsed`.
 *
 * Ce que le champ permet : retrouver le MET applique, par
 * `kcal / (poids x heures)`. C'est la seule facon de le savoir, la seance ne
 * conservant pas lequel des deux MET - celui de l'activite ou celui de sa
 * bande - a servi. Voir `METHODE_ESTIMATION` pour la raison de ce choix.
 */
export class ActivitySessionDto {
  @ApiProperty({ format: 'uuid' })
  public id!: string;

  @ApiProperty({ type: SessionActivityDto, description: 'L’activite du catalogue.' })
  public activity!: SessionActivityDto;

  @ApiProperty({ example: 45 })
  public durationMinutes!: number;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '236.25',
    description:
      'ESTIMATION des calories depensees, en kcal — JAMAIS une mesure (§5.15). ' +
      '`null` quand l’utilisateur n’a aucun releve de poids : aucune valeur par defaut ' +
      'n’est inventee. C’est une CHAINE et non un nombre, comme toutes les valeurs ' +
      '`numeric` du projet (D-012).',
  })
  public caloriesBurnedEstimated!: NumericString | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '70.00',
    description:
      'Poids en kg AYANT SERVI au calcul, fige au moment du calcul — ce n’est pas le ' +
      'poids actuel de l’utilisateur. `null` exactement quand l’estimation est `null`, ' +
      'c’est-a-dire quand aucun releve de poids n’existait. Avec la duree, il rend ' +
      'l’estimation reproductible : `kcal = MET x poids x duree / 60`.',
  })
  public weightKgUsed!: NumericString | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: METHODE_ESTIMATION,
    description:
      'Methode ayant produit l’estimation, versionnee. `null` quand il n’y a pas ' +
      'd’estimation. Renvoye avec CHAQUE seance pour que le client ne puisse pas ' +
      'afficher le chiffre sans pouvoir dire d’ou il vient.',
  })
  public estimationMethod!: string | null;

  @ApiProperty({ example: '2026-12-09T18:30:00.000Z' })
  public performedAt!: Date;

  @ApiProperty({ type: String, nullable: true })
  public notes!: string | null;

  @ApiProperty()
  public createdAt!: Date;
}

/** Une page d'historique d'activite. */
export class ActivitySessionPageDto {
  @ApiProperty({ type: [ActivitySessionDto] })
  public items!: ActivitySessionDto[];

  @ApiProperty({ description: 'Nombre total de seances correspondant aux criteres.' })
  public total!: number;

  @ApiProperty()
  public limit!: number;

  @ApiProperty()
  public offset!: number;
}
