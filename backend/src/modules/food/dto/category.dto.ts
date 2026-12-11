import { ApiProperty } from '@nestjs/swagger';

/**
 * Categorie du catalogue (fruits, viandes, feculents...).
 *
 * Donnee de **reference**, partagee par tous les utilisateurs : elle n'a pas de
 * `user_id` et n'est donc pas concernee par les regles de cloisonnement du §9.
 * C'est la premiere ressource du projet dans ce cas, et cela change deux
 * choses : la lecture n'est filtree par aucun utilisateur, et l'ECRITURE ne
 * peut pas etre ouverte a n'importe quel compte - voir `catalogue-import`.
 */
export class CategoryDto {
  @ApiProperty()
  public id!: string;

  @ApiProperty({ example: 'Feculents' })
  public name!: string;

  @ApiProperty({ nullable: true, type: String })
  public description!: string | null;

  @ApiProperty({
    description: 'Nombre d’aliments classes dans cette categorie.',
    example: 42,
  })
  public itemCount!: number;
}
