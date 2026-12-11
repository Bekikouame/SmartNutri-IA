/** Enumerations du module Catalogue alimentaire. */

/**
 * Niveau de presence d'un allergene dans une fiche d'aliment.
 *
 * ## POURQUOI DEUX VALEURS, ET NON UN BOOLEEN
 *
 * « Contient » et « peut contenir » ne sont pas la meme information, ni
 * juridiquement ni medicalement. Le reglement UE 1169/2011 impose la premiere
 * mention ; la seconde releve d'une declaration volontaire du fabricant sur un
 * risque de contamination croisee.
 *
 * Pour un utilisateur allergique leger, la distinction change sa decision ;
 * pour un utilisateur anaphylactique, les deux doivent alerter. Les fusionner
 * priverait le premier d'une information utile, et les confondre priverait le
 * second d'une alerte.
 *
 * ## CE QUE L'ABSENCE DE LIGNE NE SIGNIFIE PAS
 *
 * Il n'existe volontairement **pas** de valeur « absent ». L'absence de ligne
 * dans `food_item_allergens` ne veut pas dire que l'aliment ne contient pas
 * l'allergene : elle veut dire que rien n'est declare. La distinction entre
 * « verifie, aucun allergene » et « jamais renseigne » est portee par
 * `food_items.allergens_reviewed_at`, et par elle seule.
 *
 * Ajouter une valeur « absent » ici serait le piege : elle finirait par etre
 * lue comme une garantie d'innocuite, ce que le §9 interdit explicitement.
 */
export const ALLERGEN_PRESENCE_ENUM_NAME = 'allergen_presence';
export enum AllergenPresence {
  /** La fiche declare l'allergene comme ingredient. */
  Contains = 'contains',
  /** La fiche declare un risque de trace ou de contamination croisee. */
  MayContain = 'may_contain',
}

/**
 * Les 14 allergenes a declaration obligatoire de l'Union europeenne.
 *
 * Source : reglement (UE) n° 1169/2011, **annexe II**. Cette liste n'est pas
 * un choix de conception : c'est la liste legale, et c'est ce qui la rend
 * verifiable. Elle est semee par la migration, et `allergens` est une table de
 * reference en lecture seule - aucune route ne l'ecrit, pour la meme raison
 * que le catalogue alimentaire (voir D-017).
 *
 * Les codes sont ceux d'Open Food Facts (`en:milk`, `en:gluten`...), sans le
 * prefixe de langue : ils permettent de rapprocher la composition importee
 * sans table de correspondance supplementaire.
 */
export const ALLERGENE_CODES = [
  'gluten',
  'crustaceans',
  'eggs',
  'fish',
  'peanuts',
  'soybeans',
  'milk',
  'nuts',
  'celery',
  'mustard',
  'sesame-seeds',
  'sulphur-dioxide-and-sulphites',
  'lupin',
  'molluscs',
] as const;

export type AllergeneCode = (typeof ALLERGENE_CODES)[number];
