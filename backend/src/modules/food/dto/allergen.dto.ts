import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { AllergySeverity } from '../../users/users.enums.js';
import { AllergenPresence } from '../food.enums.js';

/** Un allergène de la liste de référence. */
export class AllergenDto {
  @ApiProperty({ example: 'milk' })
  public code!: string;

  @ApiProperty({ example: 'Lait et produits laitiers' })
  public labelFr!: string;

  @ApiProperty({
    description: 'Vrai pour les 14 allergènes à déclaration obligatoire (UE 1169/2011, annexe II).',
  })
  public isRegulated!: boolean;
}

/**
 * État de la composition d'une fiche d'aliment.
 *
 * ## TROIS ÉTATS, ET JAMAIS DEUX
 *
 * C'est le cœur de la correction. Un tableau d'allergènes vide est ambigu :
 * il peut vouloir dire « vérifié, aucun allergène » ou « personne n'a jamais
 * renseigné cette fiche ». Répondre la même chose dans les deux cas revient à
 * affirmer une absence d'allergène qu'on n'a pas vérifiée — ce que le §9
 * interdit explicitement.
 */
export const COMPOSITION_STATUSES = ['reviewed', 'unknown'] as const;
export type CompositionStatus = (typeof COMPOSITION_STATUSES)[number];

/** Ce qu'une fiche déclare, et depuis quand. */
export class FoodAllergensDto {
  @ApiProperty({
    enum: COMPOSITION_STATUSES,
    description:
      '`reviewed` : la composition a été renseignée. `unknown` : elle ne l’a jamais été — ' +
      'ce n’est PAS une absence d’allergène.',
  })
  public compositionStatus!: CompositionStatus;

  @ApiProperty({ format: 'date-time', nullable: true })
  public reviewedAt!: Date | null;

  @ApiProperty({ type: [AllergenDto] })
  public allergens!: (AllergenDto & { presence: AllergenPresence; source: string })[];
}

/** Origine d'une alerte : ce qui la rend fiable, ou seulement indicative. */
export const ALERT_ORIGINS = ['composition', 'name'] as const;
export type AlertOrigin = (typeof ALERT_ORIGINS)[number];

/**
 * Une alerte d'allergie sur un aliment.
 *
 * ## POURQUOI L'ORIGINE EST DANS LA RÉPONSE
 *
 * Les deux origines n'ont pas la même valeur, et le client doit pouvoir le
 * dire à l'utilisateur :
 *
 * | Origine | Comment elle est obtenue | Fiabilité |
 * |---|---|---|
 * | `composition` | la fiche **déclare** l'allergène, jointure exacte sur la référence | exacte |
 * | `name` | le nom de l'aliment ressemble à l'allergène déclaré | indicative |
 *
 * Masquer la différence reviendrait à présenter « riz au lait » et une fiche
 * qui déclare réellement du lait comme deux certitudes équivalentes.
 */
export class AllergenAlertDto {
  @ApiProperty({
    description: 'Ce que l’utilisateur a déclaré, mot pour mot.',
    example: 'lait de vache',
  })
  public declaredAs!: string;

  @ApiProperty({ enum: AllergySeverity, enumName: 'AllergySeverity' })
  public severity!: AllergySeverity;

  @ApiProperty({ enum: ALERT_ORIGINS, description: 'Voir la fiabilité de chaque origine.' })
  public origin!: AlertOrigin;

  @ApiPropertyOptional({
    nullable: true,
    example: 'milk',
    description: 'Code de référence, renseigné quand l’alerte vient de la composition.',
  })
  public allergenCode!: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'Lait et produits laitiers' })
  public allergenLabel!: string | null;

  @ApiPropertyOptional({
    enum: AllergenPresence,
    enumName: 'AllergenPresence',
    nullable: true,
    description:
      '`contains` : déclaré comme ingrédient. `may_contain` : trace ou contamination croisée. ' +
      'Nul quand l’alerte vient du nom.',
  })
  public presence!: AllergenPresence | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'D’où vient l’information de composition : `openfoodfacts`, un fabricant…',
  })
  public source!: string | null;
}

/** Les alertes d'un aliment, avec l'état de sa composition. */
export class FoodAlertsDto {
  @ApiProperty({ enum: COMPOSITION_STATUSES })
  public compositionStatus!: CompositionStatus;

  @ApiProperty({ type: [AllergenAlertDto] })
  public alerts!: AllergenAlertDto[];
}
