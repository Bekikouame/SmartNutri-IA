import { ApiProperty } from '@nestjs/swagger';

import { NotificationType } from '../notifications.enums.js';

/**
 * Une notification telle que l'API la renvoie.
 *
 * ## IL N'Y A PAS DE `userId`
 *
 * Comme pour les recommandations, les seances et les releves : le proprietaire
 * est toujours le porteur du jeton. L'exposer serait au mieux inutile, au pire
 * une habitude qui finit par faire croire qu'un autre identifiant serait
 * acceptable en entree.
 */
export class NotificationDto {
  @ApiProperty({ format: 'uuid' })
  public id!: string;

  @ApiProperty({ enum: NotificationType, enumName: 'NotificationType' })
  public notificationType!: NotificationType;

  @ApiProperty({ example: 'Analyse de photo terminée' })
  public title!: string;

  @ApiProperty({
    example:
      'L’analyse de votre photo propose 3 aliments. Rien n’est compté dans vos totaux avant votre confirmation.',
  })
  public message!: string;

  @ApiProperty()
  public isRead!: boolean;

  @ApiProperty({ format: 'date-time' })
  public createdAt!: Date;

  @ApiProperty({
    format: 'date-time',
    nullable: true,
    description:
      'Date de PREMIERE lecture. Relire une notification deja lue ne la change pas : ' +
      'la premiere fois est la seule information utile.',
  })
  public readAt!: Date | null;
}

/** Une page d'historique. */
export class NotificationPageDto {
  @ApiProperty({ type: [NotificationDto] })
  public items!: NotificationDto[];

  @ApiProperty({ description: 'Nombre total de notifications repondant aux criteres.' })
  public total!: number;

  @ApiProperty()
  public limit!: number;

  @ApiProperty()
  public offset!: number;
}

/**
 * Compteur de non-lues.
 *
 * Une ressource a part, et non un champ de la page : c'est la requete la plus
 * frequente de l'application - elle est posee a chaque ouverture d'ecran - et
 * elle n'a aucune raison de ramener vingt lignes de texte pour un nombre.
 * L'index partiel `idx_notifications_non_lues` existe pour elle.
 */
export class UnreadCountDto {
  @ApiProperty({ example: 3 })
  public unread!: number;
}

/** Ce qu'un marquage global a reellement change. */
export class MarkAllReadResultDto {
  @ApiProperty({
    example: 3,
    description:
      'Nombre de notifications passees de non-lue a lue. Zero si tout etait deja lu : ' +
      'ce n’est pas une erreur, l’etat demande est bien celui obtenu.',
  })
  public marked!: number;
}
