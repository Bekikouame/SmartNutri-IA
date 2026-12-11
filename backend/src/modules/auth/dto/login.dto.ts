import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

import { PASSWORD_MAX_LENGTH } from '../auth.constants.js';

/**
 * Donnees de connexion.
 *
 * La longueur minimale du mot de passe est volontairement fixee a 1 ici, et
 * non a `PASSWORD_MIN_LENGTH`. Raison : un compte cree avant un durcissement
 * de la politique doit rester utilisable, et surtout un refus a 400 pour
 * « mot de passe trop court » apprendrait a un attaquant que sa tentative n'a
 * meme pas ete comparee. Toute tentative est verifiee, puis refusee avec le
 * meme message.
 *
 * La borne HAUTE, elle, est conservee : elle protege le serveur d'une entree
 * de plusieurs megaoctets envoyee a argon2.
 */
export class LoginDto {
  @ApiProperty({ example: 'alice.martin@example.com', maxLength: 254 })
  @MaxLength(254)
  @IsEmail({}, { message: 'doit etre une adresse e-mail valide' })
  public email!: string;

  @ApiProperty({ example: 'un cheval bleu mange', maxLength: PASSWORD_MAX_LENGTH })
  @IsString()
  @MinLength(1)
  @MaxLength(PASSWORD_MAX_LENGTH)
  public password!: string;
}
