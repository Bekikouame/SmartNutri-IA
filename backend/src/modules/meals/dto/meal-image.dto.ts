import { ApiProperty } from '@nestjs/swagger';

import { ImageProcessingStatus } from '../meals.enums.js';

/**
 * Metadonnees d'une photo de repas.
 *
 * ## CE QUE CE DTO NE CONTIENT PAS : LA CLE DE STOCKAGE
 *
 * `meal_images.storage_key` n'est JAMAIS renvoyee au client. Elle designe
 * l'objet dans le seau, et le client n'a aucun usage legitime de cette
 * information : il lit la photo par une URL pre-signee, obtenue sur demande.
 *
 * L'exposer n'ouvrirait pas d'acces par elle-meme - le seau n'est pas public -
 * mais elle renseignerait sur l'organisation interne du stockage, et toute
 * route future qui accepterait une cle fournie par le client deviendrait un
 * trou. Ne pas la publier ferme la question d'avance.
 */
export class MealImageDto {
  @ApiProperty()
  public id!: string;

  @ApiProperty({ description: 'Repas auquel la photo appartient.' })
  public mealId!: string;

  @ApiProperty({
    example: 'image/jpeg',
    description:
      'Type REEL, deduit des premiers octets du fichier et non du Content-Type ' +
      'declare par le client.',
  })
  public mimeType!: string;

  @ApiProperty({ example: 2_481_152, description: 'Taille en octets.' })
  public fileSize!: number;

  @ApiProperty({ enum: ImageProcessingStatus, enumName: 'ImageProcessingStatus' })
  public processingStatus!: ImageProcessingStatus;

  @ApiProperty()
  public uploadedAt!: string;
}

/**
 * URL temporaire de lecture d'une photo.
 *
 * Le seau n'est jamais public : c'est le seul chemin de lecture. L'URL est
 * signee et expire, d'ou `expiresInSeconds` - le client doit savoir qu'il ne
 * peut pas la conserver.
 */
export class MealImageUrlDto {
  @ApiProperty({ description: 'URL signee, a usage immediat.' })
  public url!: string;

  @ApiProperty({
    example: 300,
    description:
      'Duree de validite restante. Passe ce delai, l’URL est refusee par le stockage ' +
      'et il faut en demander une autre.',
  })
  public expiresInSeconds!: number;
}
