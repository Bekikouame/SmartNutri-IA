import { ApiProperty } from '@nestjs/swagger';

import { Intensity, MetSource } from '../activities.enums.js';
import { MET_PAR_INTENSITE } from '../calories-estimation.js';

/**
 * Une activite du catalogue.
 *
 * Donnee de reference partagee, sans proprietaire : la fiche « Marche » est la
 * meme pour tous les utilisateurs, comme « Riz blanc » au catalogue
 * alimentaire.
 */
export class ActivityDto {
  @ApiProperty({ format: 'uuid' })
  public id!: string;

  @ApiProperty({ example: 'Marche' })
  public name!: string;

  @ApiProperty({ type: String, nullable: true, example: 'Marche a allure normale.' })
  public description!: string | null;

  @ApiProperty({ example: 'cardio', description: 'Regroupement libre, defini par le catalogue.' })
  public category!: string;

  @ApiProperty({
    enum: Intensity,
    enumName: 'Intensity',
    description:
      'Bande d’intensite au sens de la classification ACSM : `low` 1,6–2,9 MET, ' +
      '`moderate` 3,0–5,9 MET, `high` 6,0 MET et plus. C’est l’entree du calcul ' +
      'd’estimation des calories.',
  })
  public intensity!: Intensity;

  @ApiProperty({
    description:
      'Coefficient MET REELLEMENT applique aux seances de cette activite. ' +
      'Jamais `null` : quand le catalogue ne porte pas de valeur propre a l’activite, ' +
      'c’est le representant de sa bande d’intensite. Lire `metSource` pour savoir ' +
      'lequel des deux — un representant de bande ne doit pas etre presente a ' +
      'l’utilisateur comme une valeur propre a son activite.',
    example: MET_PAR_INTENSITE[Intensity.Low],
  })
  public met!: number;

  @ApiProperty({
    enum: MetSource,
    enumName: 'MetSource',
    description:
      'Origine du MET ci-dessus. `activity` : valeur propre a l’activite. ' +
      '`intensity-band` : repli sur le milieu de la bande ACSM, nettement moins ' +
      'precis — la course a 12 km/h (11,5 MET) et la natation tranquille (6 MET) y ' +
      'recoivent le meme 7,0.',
  })
  public metSource!: MetSource;

  @ApiProperty()
  public createdAt!: Date;
}

/** Une page du catalogue d'activites. */
export class ActivityPageDto {
  @ApiProperty({ type: [ActivityDto] })
  public items!: ActivityDto[];

  @ApiProperty({ description: 'Nombre total de resultats, tous decalages confondus.' })
  public total!: number;

  @ApiProperty()
  public limit!: number;

  @ApiProperty()
  public offset!: number;
}

/**
 * Une categorie d'activites, avec le nombre d'activites qu'elle contient.
 *
 * Il n'y a pas de table `activity_categories` : `activities.category` est une
 * colonne texte (voir le commentaire de l'entite). Cette liste est donc
 * calculee par un regroupement, et non lue dans une table. Consequence
 * assumee : une categorie vide n'existe pas, puisqu'elle n'existe que par les
 * activites qui la portent. C'est la difference avec `GET /food/categories`,
 * ou une categorie sans aliment apparait avec `itemCount: 0`.
 */
export class ActivityCategoryDto {
  @ApiProperty({ example: 'cardio' })
  public name!: string;

  @ApiProperty({ example: 3 })
  public activityCount!: number;
}
