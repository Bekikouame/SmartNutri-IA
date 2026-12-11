import { ApiProperty } from '@nestjs/swagger';

import { UserStatus } from '../../users/users.enums.js';

/**
 * Identite de l'utilisateur authentifie, renvoyee par `GET /auth/me`.
 *
 * Construite champ par champ depuis l'entite : `password_hash` ne peut donc
 * pas s'y retrouver, meme par accident. C'est la protection du §9 appliquee a
 * la sortie, en complement du `select: false` applique a l'entree.
 */
export class CurrentUserDto {
  @ApiProperty()
  public id!: string;

  @ApiProperty({ example: 'alice.martin@example.com' })
  public email!: string;

  @ApiProperty({ enum: UserStatus, enumName: 'UserStatus' })
  public status!: UserStatus;
}
