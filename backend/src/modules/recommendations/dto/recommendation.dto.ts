import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';

import { RecommendationStatus, RecommendationType } from '../recommendations.enums.js';

/**
 * Un conseil, tel que l'API le renvoie.
 *
 * ## `reason` EST TOUJOURS RENVOYE
 *
 * La colonne est `NOT NULL` depuis l'etape 3, et le champ n'est pas reserve a
 * un usage interne : il est renvoye au client. Un conseil sur des donnees de
 * sante dont on ne peut pas savoir d'ou il vient n'est pas acceptable - ni
 * pour l'utilisateur, qui doit pouvoir juger s'il le concerne, ni pour un
 * support, qui doit pouvoir distinguer un conseil justifie d'un defaut de
 * calcul.
 *
 * Le motif porte les chiffres ET les seuils qui ont declenche la regle, ce qui
 * permet de refaire le raisonnement a la main.
 */
export class RecommendationDto {
  @ApiProperty({ format: 'uuid' })
  public id!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    format: 'uuid',
    description:
      'Repas concerne, FACULTATIF. `null` pour toutes les regles actuelles, qui ' +
      'raisonnent sur une fenetre de plusieurs jours et non sur un repas precis.',
  })
  public mealId!: string | null;

  @ApiProperty({ enum: RecommendationType, enumName: 'RecommendationType' })
  public recommendationType!: RecommendationType;

  @ApiProperty({
    description: 'Le texte destine a l’utilisateur.',
    example:
      'Sur les 6 journées où vous avez enregistré des repas ces 7 derniers jours, vos ' +
      'apports représentent en moyenne 1 450 kcal par jour, soit 27 % en dessous de la ' +
      'cible de 2 000 kcal que vous vous êtes fixée.',
  })
  public content!: string;

  @ApiProperty({
    description:
      'La JUSTIFICATION, chiffres et seuils compris. Permet de refaire le raisonnement ' +
      'a la main. Jamais vide.',
    example:
      'Apport moyen 1450.00 kcal/jour sur 6 journées enregistrées, cible 2000 kcal, ' +
      'écart -27.5 %. Seuil de déclenchement : 20 %.',
  })
  public reason!: string;

  @ApiProperty({ enum: RecommendationStatus, enumName: 'RecommendationStatus' })
  public status!: RecommendationStatus;

  @ApiProperty()
  public createdAt!: Date;
}

/** Une page d'historique des recommandations. */
export class RecommendationPageDto {
  @ApiProperty({ type: [RecommendationDto] })
  public items!: RecommendationDto[];

  @ApiProperty()
  public total!: number;

  @ApiProperty()
  public limit!: number;

  @ApiProperty()
  public offset!: number;
}

/**
 * Resultat d'une generation.
 *
 * `skipped` est renvoye et non tu : une generation qui ne cree rien n'est pas
 * une erreur, mais le client - et surtout un developpeur qui diagnostique -
 * doit pouvoir distinguer « aucune regle ne s'est declenchee » de « une regle
 * s'est declenchee mais le conseil existait deja ».
 */
export class GenerationResultDto {
  @ApiProperty({ type: [RecommendationDto], description: 'Les conseils effectivement crees.' })
  public created!: RecommendationDto[];

  @ApiProperty({
    type: [String],
    description:
      'Les regles declenchees dont le conseil n’a PAS ete cree, avec la raison : ' +
      'conseil du meme type trop recent, ou formulation refusee par le controle de ' +
      'vocabulaire.',
    example: ['ecart-calorique : un conseil « nutrition » est deja recent'],
  })
  public skipped!: string[];
}

/** Changement de statut d'un conseil. */
export class UpdateRecommendationStatusDto {
  @ApiProperty({
    enum: RecommendationStatus,
    enumName: 'RecommendationStatus',
    description:
      'Toutes les transitions sont permises, y compris le retour en arriere : un ' +
      'changement d’avis sur un conseil est legitime, et aucune statistique ne depend ' +
      'de ce statut. Passer a `dismissed` libere la place pour un nouveau conseil du ' +
      'meme type.',
  })
  @IsEnum(RecommendationStatus)
  public status!: RecommendationStatus;
}
