import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

import { MealStatus } from '../meals.enums.js';

/**
 * Les seuls statuts qu'un CLIENT peut demander a l'etape 7.
 *
 * ## POURQUOI DEUX VALEURS SEULEMENT, ALORS QUE L'ENUM EN COMPTE CINQ
 *
 * `meal_status` vaut `draft`, `analyzing`, `pending_confirmation`, `confirmed`
 * ou `discarded`. Les trois premiers ne sont PAS demandables par le client, et
 * la raison differe pour chacun :
 *
 * | Statut | Pourquoi pas |
 * |---|---|
 * | `draft` | c'est l'etat initial ; y revenir depuis `confirmed` serait une reouverture, qui demande de decider ce qu'il advient des resumes quotidiens deja calcules (etape 11) |
 * | `analyzing` | pose par le serveur quand il lance une analyse (etape 8), jamais par le client |
 * | `pending_confirmation` | pose par le serveur quand l'analyse rend ses resultats (etape 8) |
 *
 * Laisser un client ecrire `analyzing` lui permettrait de faire croire a une
 * analyse qui n'a pas lieu, et le §9 interdit d'alimenter les statistiques
 * definitives avec des detections non validees.
 *
 * Ce DTO n'expose donc que les deux actes qui appartiennent reellement a
 * l'utilisateur : **je valide ce repas**, ou **je l'ecarte**.
 */
export const STATUTS_DEMANDABLES = [MealStatus.Confirmed, MealStatus.Discarded] as const;

export type StatutDemandable = (typeof STATUTS_DEMANDABLES)[number];

export class UpdateMealStatusDto {
  @ApiProperty({
    enum: STATUTS_DEMANDABLES,
    enumName: 'StatutDemandable',
    description:
      '`confirmed` fige le repas et le rend comptable dans les resumes quotidiens. ' +
      '`discarded` l’ecarte en conservant sa trace. Les deux rendent le repas non ' +
      'modifiable.',
  })
  @IsIn(STATUTS_DEMANDABLES)
  public status!: StatutDemandable;
}
