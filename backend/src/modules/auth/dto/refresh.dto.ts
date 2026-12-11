import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

/**
 * Jeton de rafraichissement presente par le client, pour un rafraichissement
 * comme pour une deconnexion.
 *
 * Il circule dans le CORPS de la requete et non dans l'URL : une URL se
 * retrouve dans les journaux du serveur, dans l'historique du navigateur et
 * dans l'en-tete `Referer`. Un jeton n'a rien a y faire.
 */
export class RefreshTokenDto {
  @ApiProperty({
    description:
      'Jeton de rafraichissement obtenu a la connexion ou au rafraichissement ' +
      'precedent. Opaque : 32 octets aleatoires encodes en base64url.',
    example: 'Zm9vYmFyYmF6cXV1eA_Hn3kL2pQ8sVt1wXyZ4aB6cD8eF0gH2i',
  })
  @IsString()
  // 43 caracteres est la longueur exacte de 32 octets en base64url. La borne
  // haute laisse de la marge sans accepter une charge arbitraire.
  @Length(43, 512)
  public refreshToken!: string;
}
