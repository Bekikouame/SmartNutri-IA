import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

/** Bornes du jeton reçu dans le lien. */
export const JETON_MIN = 20;
export const JETON_MAX = 2000;

/** Le jeton reçu dans le lien de vérification. */
export class VerifyEmailDto {
  @ApiProperty({
    description:
      'Le jeton du parametre `token` du lien recu par e-mail. C’est un JWT signe, portant ' +
      'une audience dediee : un jeton d’acces presente ici est refuse.',
    minLength: JETON_MIN,
    maxLength: JETON_MAX,
  })
  @IsString()
  @MinLength(JETON_MIN)
  @MaxLength(JETON_MAX)
  public token!: string;
}

/** L'adresse pour laquelle redemander un lien. */
export class ResendVerificationDto {
  @ApiProperty({
    example: 'personne@example.test',
    description:
      'L’adresse du compte. La reponse est la MEME que l’adresse existe ou non : sans cela, ' +
      'cette route dirait quelles adresses sont inscrites.',
  })
  @IsEmail()
  @MaxLength(320)
  public email!: string;
}

/**
 * Ce qu'une demande de lien rapporte.
 *
 * ## `sent: false` N'EST PAS UNE ERREUR — C'EST L'ETAT DU PROJET
 *
 * Le projet n'a aucun fournisseur d'e-mail. L'implémentation livrée,
 * `journal-interne`, **journalise le lien au lieu de l'envoyer**. Le dire dans
 * la réponse est une exigence du §13 : une simulation doit être signalée.
 *
 * Le jour où un vrai fournisseur est branché, `sent` vaudra vrai et
 * `provider` portera son nom — sans changer ce contrat.
 */
export class VerificationRequestedDto {
  @ApiProperty({
    example: 'journal-interne',
    description: 'Fournisseur ayant traite la demande.',
  })
  public provider!: string;

  @ApiProperty({
    example: false,
    description:
      'Vrai seulement si un e-mail a REELLEMENT quitte le serveur. Faux avec le ' +
      'fournisseur `journal-interne`, qui ecrit le lien dans les journaux du serveur.',
  })
  public sent!: boolean;

  @ApiProperty({
    description:
      'Message destine a l’utilisateur. Identique que l’adresse existe ou non, pour ne pas ' +
      'reveler quelles adresses sont inscrites.',
  })
  public message!: string;
}

/** Ce qu'une vérification rapporte. */
export class EmailVerifiedDto {
  @ApiProperty({
    example: true,
    description:
      'Vrai si CET appel a active le compte. Faux si le compte l’etait deja — un lien ' +
      'cliquee deux fois n’est pas une erreur.',
  })
  public activated!: boolean;
}
