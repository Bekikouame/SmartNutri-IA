/** Enumerations du module Notifications. */

/** Nature de la notification. Aucune valeur ne suppose un canal de
 *  distribution : l'ajout ulterieur d'un envoi push ne touchera pas ce type. */
export const NOTIFICATION_TYPE_ENUM_NAME = 'notification_type';
export enum NotificationType {
  MealReminder = 'meal_reminder',
  HydrationReminder = 'hydration_reminder',
  ActivityReminder = 'activity_reminder',
  AnalysisReady = 'analysis_ready',
  GoalProgress = 'goal_progress',
  System = 'system',
}
