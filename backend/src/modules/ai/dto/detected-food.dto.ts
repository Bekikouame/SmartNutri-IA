import { ApiProperty } from '@nestjs/swagger';

import {
  AllergenAlertDto,
  COMPOSITION_STATUSES,
  type CompositionStatus,
} from '../../food/dto/allergen.dto.js';

import type { NumericString } from '../../../database/numeric.js';

/**
 * Un aliment que le moteur **croit** avoir reconnu, tel que l'API le rend.
 *
 * ## CE QUE CE DTO NE CONTIENT PAS : AUCUNE VALEUR NUTRITIONNELLE
 *
 * Ni calories, ni proteines, ni rien de comparable. C'est une consequence
 * directe du §9 : « Ne pas utiliser les detections IA non validees pour
 * alimenter les statistiques definitives. »
 *
 * Rien n'empecherait techniquement de calculer les calories d'une detection
 * rapprochee du catalogue. Ce serait pourtant la pire conception possible ici :
 * le client afficherait un total, l'utilisateur le lirait comme un fait, et
 * personne ne saurait plus que ce total repose sur une estimation de poids
 * faite depuis une photo. Les valeurs nutritionnelles n'apparaissent qu'apres
 * confirmation, dans `meal_items`.
 */
export class DetectedFoodDto {
  @ApiProperty({ format: 'uuid' })
  public id!: string;

  @ApiProperty({
    description:
      'Ce que le moteur a nomme, dans SON vocabulaire. Conserve tel quel, meme ' +
      'sans correspondance au catalogue.',
    example: 'poulet',
  })
  public detectedName!: string;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description:
      'Fiche du catalogue rapprochee, quand le rapprochement est SANS AMBIGUITE. ' +
      'Nulle sinon : une etiquette qui correspond aussi bien a deux fiches n’est ' +
      'pas rapprochee d’office, c’est a l’utilisateur de choisir.',
  })
  public foodItemId!: string | null;

  @ApiProperty({
    nullable: true,
    description: 'Nom de la fiche rapprochee, pour que le client n’ait pas a la relire.',
  })
  public foodItemName!: string | null;

  @ApiProperty({
    type: String,
    description:
      'Confiance de CETTE detection, entre 0 et 1. Chaine et non nombre : ' + 'decision D-012.',
    example: '0.930',
  })
  public confidenceScore!: NumericString;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Poids estime en grammes, ou null quand le moteur ne se prononce pas. ' +
      'Estimer un poids depuis une photo est bien moins fiable que reconnaitre ' +
      'un aliment ; un moteur doit pouvoir s’en abstenir.',
    example: '180.00',
  })
  public estimatedQuantityG!: NumericString | null;

  @ApiProperty({
    nullable: true,
    description: 'Zone de l’image, forme libre, dependante du moteur.',
  })
  public boundingBox!: Record<string, unknown> | null;

  @ApiProperty({
    type: [String],
    description:
      'Allergies DECLAREES par l’utilisateur que cette detection pourrait concerner. ' +
      'Un tableau vide ne signifie PAS que l’aliment est sans danger : voir ' +
      '`allergyNotice` sur l’analyse. ' +
      'Depuis la correction des allergenes, ce tableau reunit les alertes venues de la ' +
      'COMPOSITION de la fiche et celles venues du nom : il ne peut donc que s’etoffer.',
  })
  public allergyMatches!: string[];

  /**
   * Les memes alertes, detaillees.
   *
   * `allergyMatches` ne porte que les textes declares par l'utilisateur. Il est
   * conserve - un client ecrit avant la correction continue de fonctionner -
   * mais il ne dit pas d'ou vient l'alerte, ni ce que la fiche declare
   * exactement. Ce champ-ci le dit.
   */
  @ApiProperty({ type: [AllergenAlertDto] })
  public allergyAlerts!: AllergenAlertDto[];

  @ApiProperty({
    enum: COMPOSITION_STATUSES,
    description:
      'Etat de la composition de la fiche rapprochee. `unknown` pour une detection que ' +
      'rien n’a rapproche au catalogue : aucune composition n’existe alors, et l’absence ' +
      'd’alerte ne garantit RIEN.',
  })
  public allergenCompositionStatus!: CompositionStatus;
}
