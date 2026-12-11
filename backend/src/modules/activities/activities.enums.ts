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

/**
 * D'ou vient le coefficient MET applique a une activite.
 *
 * Ce n'est PAS un type PostgreSQL : rien ne le stocke. Il est deduit a la
 * lecture de la presence ou de l'absence de `activities.met`, et sert a ce que
 * le client ne presente pas un representant de bande comme une valeur propre a
 * l'activite.
 */
export enum MetSource {
  /** `activities.met` porte une valeur, issue d'une source verifiable. */
  Activity = 'activity',
  /** Repli : le milieu de la bande d'intensite ACSM. Moins precis. */
  IntensityBand = 'intensity-band',
}
