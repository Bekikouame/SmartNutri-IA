/** Enumerations du module Activites physiques. */

/** Intensite de reference d'une activite du catalogue. Elle sert d'entree au
 *  calcul d'estimation des calories depensees ; elle n'est jamais une mesure
 *  (cahier des charges §5.15). */
export const INTENSITY_ENUM_NAME = 'intensity';
export enum Intensity {
  Low = 'low',
  Moderate = 'moderate',
  High = 'high',
}
