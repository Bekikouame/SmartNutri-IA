import { ApiProperty } from '@nestjs/swagger';
import { IsUUID, Matches } from 'class-validator';

import type { NumericString } from '../../../database/numeric.js';
import {
  AllergenAlertDto,
  COMPOSITION_STATUSES,
  type CompositionStatus,
} from '../../food/dto/allergen.dto.js';

/**
 * Bornes de la quantite, en grammes.
 *
 * Ces deux valeurs doivent rester IDENTIQUES au CHECK
 * `ck_meal_items_quantity_g` pose a l'etape 3 :
 *
 *     quantity_g > 0 AND quantity_g <= 20000
 *
 * Si elles divergeaient, la base refuserait une valeur que l'API a acceptee,
 * et l'utilisateur recevrait une 500 au lieu d'un 400 explicite. Le test
 * `test/meals.e2e-spec.ts` verifie la borne haute des deux cotes pour cette
 * raison precise.
 *
 * 20 kg est volontairement large : la borne existe pour attraper une erreur de
 * saisie - une quantite en milligrammes, ou un chiffre de trop - pas pour
 * juger de ce qu'un utilisateur peut manger.
 */
export const QUANTITE_G_MAX = 20_000;

/**
 * Format d'une quantite : jusqu'a 2 decimales, pas de signe, pas d'exposant.
 *
 * La colonne est en `numeric(8,2)`. Accepter `1e3` ou `-5` ferait echouer la
 * conversion ou le CHECK cote base, donc le format est contraint ici.
 */
export const FORMAT_QUANTITE = /^\d{1,5}(\.\d{1,2})?$/;

/**
 * Ajout d'un aliment du catalogue a un repas.
 *
 * ## POURQUOI LA QUANTITE EST UNE CHAINE
 *
 * Decision D-012 : les valeurs `numeric` ne traversent jamais le `number` de
 * JavaScript. Accepter `quantityG: 150.1` en nombre reintroduirait l'imprecision
 * du flottant binaire des l'entree, AVANT meme que PostgreSQL ne calcule quoi
 * que ce soit. La chaine `"150.10"` arrive intacte jusqu'au `numeric`.
 *
 * ## CE QUE CETTE ROUTE NE DEMANDE PAS, ET POURQUOI
 *
 * Elle ne demande AUCUNE valeur nutritionnelle. Les calories, proteines,
 * glucides, lipides et fibres sont **calculees par PostgreSQL** a partir de la
 * fiche du catalogue et de la quantite :
 *
 *     round(quantity_g / 100 * calories_per_100g, 2)
 *
 * Les laisser fournir par le client serait la pire conception possible ici :
 * un client pourrait enregistrer 2000 kcal de salade, et surtout les valeurs
 * cesseraient de correspondre a la fiche du catalogue qu'elles pretendent
 * refleter. Le §9 impose que les valeurs nutritionnelles soient verifiables.
 */
export class AddMealItemDto {
  @ApiProperty({ format: 'uuid', description: 'Identifiant d’un aliment du catalogue.' })
  // Sans cette validation, un identifiant mal forme atteindrait PostgreSQL et
  // produirait une 500 (SQLSTATE 22P02) la ou un 400 est la bonne reponse.
  @IsUUID()
  public foodItemId!: string;

  @ApiProperty({
    type: String,
    example: '150.00',
    description:
      `Quantite en grammes, strictement positive et au plus ${String(QUANTITE_G_MAX)}. ` +
      'Chaine et non nombre : voir D-012.',
  })
  @Matches(FORMAT_QUANTITE, {
    message: 'quantityG doit etre un nombre positif avec au plus 2 decimales, sans signe.',
  })
  public quantityG!: string;
}

/**
 * Modification de la quantite d'un aliment deja dans le repas.
 *
 * Seule la quantite est modifiable. Changer l'aliment lui-meme reviendrait a
 * remplacer la ligne : la route de suppression puis celle d'ajout expriment
 * cela sans ambiguite, et sans qu'on ait a decider si l'identifiant de ligne
 * doit survivre a un changement d'aliment.
 *
 * Les valeurs nutritionnelles sont **recalculees** par PostgreSQL a partir de
 * la fiche du catalogue. Elles ne sont jamais ajustees proportionnellement a
 * l'ancienne valeur : un recalcul depuis la source ne derive pas, un ajustement
 * repete, si.
 */
export class UpdateMealItemDto {
  @ApiProperty({ type: String, example: '200.00' })
  @Matches(FORMAT_QUANTITE, {
    message: 'quantityG doit etre un nombre positif avec au plus 2 decimales, sans signe.',
  })
  public quantityG!: string;
}

/** Un aliment composant un repas, avec sa contribution nutritionnelle. */
export class MealItemDto {
  @ApiProperty()
  public id!: string;

  /**
   * Alertes d'allergie pour cet aliment, du point de vue du demandeur.
   *
   * ## POURQUOI ELLES SONT ICI, ET PAS SEULEMENT SUR LES DETECTIONS D'IA
   *
   * C'est le chemin le plus FIABLE : l'utilisateur a choisi une fiche du
   * catalogue, donc la composition est connue avec certitude - alors qu'une
   * detection sur photo est une estimation. Jusqu'a la correction des
   * allergenes, ce chemin ne verifiait rien du tout.
   *
   * Un tableau vide ne garantit rien : voir `allergenCompositionStatus`.
   */
  @ApiProperty({ type: [AllergenAlertDto] })
  public allergenAlerts!: AllergenAlertDto[];

  @ApiProperty({
    enum: COMPOSITION_STATUSES,
    description:
      '`unknown` : la composition de cette fiche n’a jamais ete renseignee. Aucune ' +
      'alerte ne peut alors etre calculee a partir d’elle, et l’absence d’alerte ne ' +
      'signifie PAS l’absence d’allergene.',
  })
  public allergenCompositionStatus!: CompositionStatus;

  @ApiProperty({ description: 'Identifiant de la fiche du catalogue.' })
  public foodItemId!: string;

  @ApiProperty({ example: 'Poulet roti', description: 'Libelle au moment de la lecture.' })
  public foodItemName!: string;

  @ApiProperty({
    example: 'ciqual',
    description: 'Provenance de la fiche. Une valeur sans provenance n’est pas verifiable (§5.8).',
  })
  public source!: string;

  @ApiProperty({ type: String, example: '150.00', description: 'grammes' })
  public quantityG!: NumericString;

  @ApiProperty({ type: String, example: '247.50', description: 'kcal, calcules par PostgreSQL' })
  public calories!: NumericString;

  @ApiProperty({ type: String, example: '46.50' })
  public proteins!: NumericString;

  @ApiProperty({ type: String, example: '0.00' })
  public carbohydrates!: NumericString;

  @ApiProperty({ type: String, example: '5.40' })
  public fats!: NumericString;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '0.00',
    description:
      'Grammes, ou **null** quand la fibre de l’aliment n’est pas renseignee a la source.',
  })
  public fiber!: NumericString | null;
}
