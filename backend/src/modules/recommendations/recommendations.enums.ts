/** Enumerations du module Recommandations. */

export const RECOMMENDATION_TYPE_ENUM_NAME = 'recommendation_type';
export enum RecommendationType {
  Nutrition = 'nutrition',
  Hydration = 'hydration',
  Activity = 'activity',
  General = 'general',
}

/** Suivi de ce que l'utilisateur a fait du conseil. `new` est l'etat initial ;
 *  l'historique complet est conserve, comme demande a l'etape 10. */
export const RECOMMENDATION_STATUS_ENUM_NAME = 'recommendation_status';
export enum RecommendationStatus {
  New = 'new',
  Seen = 'seen',
  Accepted = 'accepted',
  Dismissed = 'dismissed',
}
