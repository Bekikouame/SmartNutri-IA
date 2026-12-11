import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Bornes du mot de passe exigé pour effacer un compte.
 *
 * Identiques à celles de la connexion : ce n'est pas un nouveau secret, c'est
 * le même, et des bornes différentes rendraient impossible l'effacement d'un
 * compte dont le mot de passe est aux limites.
 */
export const MOT_DE_PASSE_MIN = 12;
export const MOT_DE_PASSE_MAX = 200;

/**
 * Ce qu'il faut fournir pour effacer son compte.
 *
 * ## POURQUOI LE MOT DE PASSE, ALORS QU'UN JETON VALIDE EST DEJA EXIGE
 *
 * Un jeton d'accès vit quinze minutes et **n'est pas révocable**. S'il
 * suffisait à détruire un compte, un jeton volé suffirait à détruire le
 * compte — sans que son propriétaire puisse rien empêcher.
 *
 * La ré-authentification demande quelque chose que le voleur d'un jeton n'a
 * pas. C'est la pratique courante pour toute opération irréversible, et elle
 * coûte un champ.
 */
export class EraseAccountDto {
  @ApiProperty({
    description:
      'Votre mot de passe, exige parce que cette operation est IRREVERSIBLE et qu’un jeton ' +
      'volé ne doit pas suffire à détruire un compte.',
    minLength: MOT_DE_PASSE_MIN,
    maxLength: MOT_DE_PASSE_MAX,
  })
  @IsString()
  @MinLength(MOT_DE_PASSE_MIN)
  @MaxLength(MOT_DE_PASSE_MAX)
  public password!: string;
}

/**
 * Ce que l'effacement rapporte.
 *
 * ## POURQUOI LES ORPHELINES SONT DITES
 *
 * PostgreSQL et le stockage S3 n'ont pas de transaction commune. Si le
 * stockage refuse une suppression, l'objet reste dans le seau alors que la
 * ligne qui le désignait vient de disparaître. Le taire donnerait l'illusion
 * d'un effacement complet ; le dire permet une reprise — les clés concernées
 * sont journalisées côté serveur.
 */
export class ErasureResultDto {
  @ApiProperty({ example: 3, description: 'Photos réellement supprimées du stockage.' })
  public photosDeleted!: number;

  @ApiProperty({
    example: 0,
    description:
      'Photos que le stockage a refusé de supprimer. Elles restent dans le seau, et leurs ' +
      'clés sont journalisées côté serveur pour reprise. Zéro dans le cas normal.',
  })
  public photosOrphaned!: number;
}
