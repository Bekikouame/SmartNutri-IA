import { ApiProperty } from '@nestjs/swagger';
import { Equals, IsBoolean, IsEmail, IsString, Length, MaxLength } from 'class-validator';

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../auth.constants.js';

/**
 * Donnees d'inscription.
 *
 * La validation est stricte par configuration globale : `whitelist` retire les
 * proprietes non declarees ici, et `forbidNonWhitelisted` fait echouer la
 * requete qui en contient. Un champ inattendu - `status`, `id`, `role` - est
 * donc refuse, et non silencieusement ignore.
 */
export class RegisterDto {
  @ApiProperty({
    description:
      "Adresse e-mail. L'unicite est insensible a la casse : Alice@X.com et " +
      'alice@x.com designent le meme compte.',
    example: 'alice.martin@example.com',
    maxLength: 254,
  })
  // 254 caracteres : longueur maximale d'une adresse e-mail selon la RFC 5321.
  @MaxLength(254)
  @IsEmail({}, { message: 'doit etre une adresse e-mail valide' })
  public email!: string;

  @ApiProperty({
    description:
      `Mot de passe, de ${String(PASSWORD_MIN_LENGTH)} a ${String(PASSWORD_MAX_LENGTH)} ` +
      'caracteres. Aucune regle de composition : la longueur seule est exigee.',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    example: 'un cheval bleu mange',
  })
  @IsString()
  @Length(PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH)
  public password!: string;

  @ApiProperty({
    description:
      "Acceptation des conditions d'utilisation. Doit valoir true : un compte " +
      'ne peut pas etre cree sans. Enregistre dans user_consents.',
    example: true,
  })
  @IsBoolean()
  @Equals(true, { message: "doit valoir true : les conditions d'utilisation sont obligatoires" })
  public acceptTermsOfService!: boolean;

  @ApiProperty({
    description:
      'Acceptation de la politique de confidentialite. Doit valoir true. ' +
      'Enregistre dans user_consents.',
    example: true,
  })
  @IsBoolean()
  @Equals(true, {
    message: 'doit valoir true : la politique de confidentialite est obligatoire',
  })
  public acceptPrivacyPolicy!: boolean;
}
