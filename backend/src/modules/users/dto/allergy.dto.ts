import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, MaxLength, MinLength } from 'class-validator';

import { AllergySeverity } from '../users.enums.js';
import { SiFourni } from '../../../common/si-fourni.js';

/** Bornes reprises du CHECK `ck_user_allergies_nom`. */
export const NOM_ALLERGIE_MIN = 1;
export const NOM_ALLERGIE_MAX = 100;

/** Allergie ou intolerance declaree. */
export class AllergyDto {
  @ApiProperty()
  public id!: string;

  @ApiProperty({ example: 'Arachide' })
  public allergyName!: string;

  @ApiProperty({ enum: AllergySeverity, enumName: 'AllergySeverity' })
  public severity!: AllergySeverity;

  @ApiProperty({ nullable: true, type: String })
  public notes!: string | null;

  /**
   * Code de l'allergene de reference reconnu dans `allergyName`, ou `null`.
   *
   * ## POURQUOI LE CLIENT A BESOIN DE LE SAVOIR
   *
   * Il change la fiabilite des alertes a venir :
   *
   * | Valeur | Les alertes viendront de | Fiabilite |
   * |---|---|---|
   * | un code | la **composition** des fiches | exacte |
   * | `null` | un rapprochement sur le **nom** des aliments | indicative |
   *
   * Un `null` n'est pas une erreur - « fraise » est une vraie allergie, hors
   * des 14 du reglement europeen. Mais l'ecran de declaration peut proposer la
   * liste de `GET /api/v1/allergens` pour obtenir le niveau exact quand c'est
   * possible.
   */
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'milk',
    description: 'Code de reference reconnu, ou null pour une allergie hors liste.',
  })
  public allergenCode!: string | null;

  @ApiProperty()
  public createdAt!: Date;

  @ApiProperty()
  public updatedAt!: Date;
}

/**
 * Declaration d'une allergie.
 *
 * ## La gravite est OBLIGATOIRE, et c'est un choix de securite
 *
 * Elle pourrait avoir une valeur par defaut - `mild` serait le choix naturel.
 * Ce serait dangereux : une allergie anaphylactique enregistree comme legere
 * parce que le client a omis le champ produirait une alerte non bloquante la
 * ou elle doit l'etre. Le §9 distingue explicitement `anaphylactic` des autres
 * niveaux pour cette raison.
 *
 * Mieux vaut un 400 qui oblige le client a poser la question qu'un defaut
 * silencieux sur une donnee de sante.
 */
export class CreateAllergyDto {
  @ApiProperty({
    example: 'Arachide',
    description:
      'Nom libre. Un meme utilisateur ne peut pas declarer deux fois le meme allergene, ' +
      'la casse etant ignoree : « Arachide » et « arachide » sont le meme.',
  })
  @MinLength(NOM_ALLERGIE_MIN)
  @MaxLength(NOM_ALLERGIE_MAX)
  public allergyName!: string;

  @ApiProperty({
    enum: AllergySeverity,
    enumName: 'AllergySeverity',
    description: 'Declaree par l’utilisateur, jamais deduite. Obligatoire.',
  })
  @IsEnum(AllergySeverity)
  public severity!: AllergySeverity;

  @ApiPropertyOptional({ example: 'Reaction cutanee en moins de dix minutes.' })
  @IsOptional()
  @MaxLength(1000)
  public notes?: string;
}

/**
 * Modification d'une allergie.
 *
 * Partielle, et non un remplacement : `severity` est obligatoire a la
 * creation, donc la rendre obligatoire aussi a la modification empecherait de
 * corriger une simple faute de frappe dans le nom sans repeter la gravite.
 *
 * `notes` est le seul champ annulable. `null` l'efface, l'absence le conserve.
 */
export class UpdateAllergyDto {
  @ApiPropertyOptional({ example: 'Arachides' })
  @SiFourni()
  @MinLength(NOM_ALLERGIE_MIN)
  @MaxLength(NOM_ALLERGIE_MAX)
  public allergyName?: string;

  @ApiPropertyOptional({ enum: AllergySeverity, enumName: 'AllergySeverity' })
  @SiFourni()
  @IsEnum(AllergySeverity)
  public severity?: AllergySeverity;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'null efface la note ; l’absence du champ la conserve.',
  })
  @IsOptional()
  @MaxLength(1000)
  public notes?: string | null;
}
