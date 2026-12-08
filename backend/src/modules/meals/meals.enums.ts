/** Enumerations du module Repas. Voir `users.enums.ts` pour la justification
 *  du choix des types enum PostgreSQL. */

export const MEAL_TYPE_ENUM_NAME = 'meal_type';
export enum MealType {
  Breakfast = 'breakfast',
  Lunch = 'lunch',
  Dinner = 'dinner',
  Snack = 'snack',
}

/**
 * Cycle de vie d'un repas, qui materialise le flux metier du §7 du cahier des
 * charges :
 *
 *   draft                -> repas cree, aucune photo analysee
 *   analyzing            -> une analyse IA est en cours
 *   pending_confirmation -> des detections existent, NON validees
 *   confirmed            -> l'utilisateur a valide ; des `meal_items` existent
 *   discarded            -> abandonne par l'utilisateur
 *
 * Regle de securite liee a ce type (§5.19) : **seul** `confirmed` autorise le
 * repas a alimenter `daily_summaries`. Un repas `pending_confirmation` ne
 * contient que des detections brutes.
 */
export const MEAL_STATUS_ENUM_NAME = 'meal_status';
export enum MealStatus {
  Draft = 'draft',
  Analyzing = 'analyzing',
  PendingConfirmation = 'pending_confirmation',
  Confirmed = 'confirmed',
  Discarded = 'discarded',
}

/** Etat de traitement d'une photo. Distinct de `analysis_status` : une image
 *  peut etre stockee sans qu'aucune analyse n'ait encore ete demandee. */
export const IMAGE_PROCESSING_STATUS_ENUM_NAME = 'image_processing_status';
export enum ImageProcessingStatus {
  Uploaded = 'uploaded',
  Queued = 'queued',
  Processing = 'processing',
  Analyzed = 'analyzed',
  Failed = 'failed',
}
