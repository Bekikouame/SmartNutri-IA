import { ApiProperty } from '@nestjs/swagger';

/**
 * Reponse d'une inscription, d'une connexion ou d'un rafraichissement.
 *
 * REGLE DE SECURITE PORTEE PAR CETTE CLASSE
 * Elle ne contient **aucune** donnee personnelle, et surtout jamais
 * `password_hash`. L'entite `User` n'est jamais renvoyee telle quelle : les
 * reponses sont construites champ par champ, ce qui rend impossible la fuite
 * d'une colonne ajoutee plus tard a la table.
 */
export class AuthTokensDto {
  @ApiProperty({
    description: "Jeton d'acces (JWT). A placer dans l'en-tete : Authorization: Bearer <jeton>.",
  })
  public accessToken!: string;

  @ApiProperty({
    description:
      'Jeton de rafraichissement. Renvoye UNE SEULE FOIS : la base n’en ' +
      'conserve qu’une empreinte. A conserver dans un stockage securise de ' +
      "l'appareil, jamais dans un stockage accessible au code de la page.",
  })
  public refreshToken!: string;

  @ApiProperty({
    description:
      "Duree de vie du jeton d'acces, en secondes. Le client doit rafraichir " +
      'avant son expiration.',
    example: 900,
  })
  public accessTokenExpiresInSeconds!: number;

  @ApiProperty({ description: "Identifiant de l'utilisateur authentifie." })
  public userId!: string;

  /**
   * Faux tant que l'adresse n'a pas ete confirmee.
   *
   * ## POURQUOI LE CLIENT A BESOIN DE LE SAVOIR
   *
   * Un compte non verifie garde aujourd'hui tous ses droits : rien ne le
   * bloque, et c'est une decision produit laissee ouverte (voir D-028). Le
   * client doit donc pouvoir relancer son utilisateur lui-meme - sans ce
   * champ, il n'aurait aucun moyen de savoir qu'une verification est en
   * attente.
   */
  @ApiProperty({
    example: false,
    description:
      'Faux tant que l’adresse n’a pas ete confirmee. Aucun droit n’est restreint pour ' +
      'autant : a vous de relancer l’utilisateur.',
  })
  public emailVerified!: boolean;
}
