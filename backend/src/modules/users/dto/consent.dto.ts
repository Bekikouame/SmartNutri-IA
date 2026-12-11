import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsEnum } from 'class-validator';

import { ConsentType } from '../users.enums.js';

/**
 * Etat courant d'UN type de consentement.
 *
 * `isGranted` est **annulable**, et c'est l'information la plus utile de ce
 * DTO : `null` signifie « jamais repondu », a distinguer de `false` qui
 * signifie « refuse ». Le client sait ainsi quels consentements restent a
 * demander, sans avoir a deviner.
 */
export class ConsentStateDto {
  @ApiProperty({ enum: ConsentType, enumName: 'ConsentType' })
  public consentType!: ConsentType;

  @ApiProperty({
    nullable: true,
    type: Boolean,
    description: 'null = jamais repondu. false = refuse explicitement.',
  })
  public isGranted!: boolean | null;

  @ApiProperty({
    nullable: true,
    type: Date,
    description: 'Date de l’acte le plus recent pour ce type. null si jamais repondu.',
  })
  public decidedAt!: Date | null;
}

/** Une ligne du journal des consentements. */
export class ConsentRecordDto {
  @ApiProperty()
  public id!: string;

  @ApiProperty({ enum: ConsentType, enumName: 'ConsentType' })
  public consentType!: ConsentType;

  @ApiProperty()
  public isGranted!: boolean;

  @ApiProperty()
  public grantedAt!: Date;
}

/**
 * Enregistrement d'un acte de consentement.
 *
 * ## Ce point d'entree AJOUTE une ligne, il n'en modifie aucune
 *
 * `user_consents` est en ajout seul, et ce n'est pas une convention de code :
 * un declencheur PostgreSQL refuse tout `UPDATE` et tout `DELETE`, meme lances
 * a la main en production. Accorder puis retirer un consentement produit donc
 * **deux lignes**, et l'etat courant est la plus recente.
 *
 * C'est la raison pour laquelle il n'existe ni `PATCH` ni `DELETE` sur cette
 * ressource : ce ne sont pas des routes oubliees, ce sont des operations que la
 * base refuserait. Un journal de consentement reecrivable ne prouverait plus
 * rien.
 */
export class RecordConsentDto {
  @ApiProperty({ enum: ConsentType, enumName: 'ConsentType' })
  @IsEnum(ConsentType)
  public consentType!: ConsentType;

  @ApiProperty({
    description:
      'true pour accorder, false pour retirer. Un retrait n’efface pas l’accord ' +
      'precedent : il ajoute une ligne qui le remplace comme etat courant.',
  })
  @IsBoolean()
  public isGranted!: boolean;
}

/**
 * MANQUE IDENTIFIE A L'ETAPE 5, non comble : la VERSION du texte accepte.
 *
 * `user_consents` enregistre qu'un consentement a ete accorde, et quand - mais
 * pas **a quoi**. Le jour ou les conditions d'utilisation changent, le journal
 * ne permet plus de savoir quelle version chaque utilisateur a acceptee, ni
 * donc qui doit etre resollicite.
 *
 * Combler ce manque demande une colonne `consent_version`, donc une migration,
 * donc l'accord du proprietaire du projet (§9). Le champ n'a pas ete ajoute au
 * DTO en attendant : un champ que l'API accepte et jette silencieusement serait
 * pire que son absence.
 */
