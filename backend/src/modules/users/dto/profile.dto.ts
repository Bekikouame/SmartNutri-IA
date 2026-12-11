import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsInt,
  IsOptional,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { ActivityLevel, Sex } from '../users.enums.js';

/** Bornes reprises **a l'identique** des contraintes CHECK du schema. */
export const TAILLE_CM_MIN = 50;
export const TAILLE_CM_MAX = 280;
export const DATE_NAISSANCE_MIN = '1900-01-01';

/** Format `AAAA-MM-JJ`, le type `date` de PostgreSQL. */
export const FORMAT_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Profil renvoye au client.
 *
 * Construit champ par champ depuis l'entite, comme `CurrentUserDto` : aucune
 * colonne ne peut se retrouver dans la reponse par accident, et l'ajout d'une
 * colonne au schema n'expose rien tant que ce fichier n'a pas change.
 */
export class ProfileDto {
  @ApiProperty({ description: "Identifiant du profil, distinct de celui de l'utilisateur." })
  public id!: string;

  @ApiProperty({ nullable: true, type: String })
  public firstName!: string | null;

  @ApiProperty({ nullable: true, type: String })
  public lastName!: string | null;

  @ApiProperty({ nullable: true, type: String, example: '1990-05-17' })
  public birthDate!: string | null;

  @ApiProperty({ nullable: true, enum: Sex, enumName: 'Sex' })
  public sex!: Sex | null;

  @ApiProperty({ nullable: true, type: Number, example: 172 })
  public heightCm!: number | null;

  @ApiProperty({ nullable: true, enum: ActivityLevel, enumName: 'ActivityLevel' })
  public activityLevel!: ActivityLevel | null;

  @ApiProperty()
  public createdAt!: Date;

  @ApiProperty()
  public updatedAt!: Date;
}

/**
 * Profil envoye par le client, en **remplacement complet** (`PUT`).
 *
 * ## Pourquoi un remplacement et non une mise a jour partielle
 *
 * Les six champs du profil sont tous **facultatifs et annulables**. Avec une
 * mise a jour partielle (`PATCH`), un champ absent du corps serait ambigu :
 * « ne touche pas a mon nom » ou « efface mon nom » ? Les deux lectures sont
 * defendables, et le client ne peut pas savoir laquelle le serveur a choisie.
 *
 * Le remplacement supprime l'ambiguite : **le corps envoye EST le profil**. Un
 * champ absent devient nul. Pour effacer son nom, on le retire du corps ; pour
 * le conserver, on le renvoie. Le client affiche deja le profil complet avant
 * de le modifier : il l'a donc sous la main.
 *
 * Consequence a connaitre : `PUT` avec un corps vide (`{}`) vide le profil.
 * C'est le comportement correct d'un remplacement, et il est documente dans
 * Swagger pour qu'il ne surprenne personne.
 *
 * Les reglages (`user_settings`) suivent la regle INVERSE, et pour la raison
 * inverse : leurs champs ne sont jamais nuls, donc un champ absent ne peut
 * signifier qu'une chose - « ne change pas ». Voir `UpdateSettingsDto`.
 */
export class ReplaceProfileDto {
  @ApiPropertyOptional({ example: 'Alice' })
  @IsOptional()
  @MinLength(1)
  @MaxLength(100)
  public firstName?: string;

  @ApiPropertyOptional({ example: 'Martin' })
  @IsOptional()
  @MinLength(1)
  @MaxLength(100)
  public lastName?: string;

  @ApiPropertyOptional({
    example: '1990-05-17',
    description: `Format AAAA-MM-JJ. Doit etre posterieure au ${DATE_NAISSANCE_MIN} et passee.`,
  })
  @IsOptional()
  // Le format est verifie ici, la vraisemblance de la date dans le service :
  // une expression reguliere ne sait pas qu'il n'y a pas de 31 fevrier.
  @Matches(FORMAT_DATE, { message: 'birthDate doit etre au format AAAA-MM-JJ.' })
  public birthDate?: string;

  @ApiPropertyOptional({ enum: Sex, enumName: 'Sex' })
  @IsOptional()
  @IsEnum(Sex)
  public sex?: Sex;

  @ApiPropertyOptional({ example: 172, minimum: TAILLE_CM_MIN, maximum: TAILLE_CM_MAX })
  @IsOptional()
  @IsInt()
  // Memes bornes que `ck_user_profiles_height_cm`. Dupliquer la regle ici n'est
  // pas une redondance inutile : sans elle, une taille de 500 cm provoquerait
  // une erreur 500 venue de PostgreSQL au lieu d'un 400 explicite. La base
  // reste la derniere barriere, pas la premiere.
  @Min(TAILLE_CM_MIN)
  @Max(TAILLE_CM_MAX)
  public heightCm?: number;

  @ApiPropertyOptional({ enum: ActivityLevel, enumName: 'ActivityLevel' })
  @IsOptional()
  @IsEnum(ActivityLevel)
  public activityLevel?: ActivityLevel;
}
