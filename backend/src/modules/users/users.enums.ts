/**
 * Enumerations du module Utilisateurs.
 *
 * Chacune de ces listes est materialisee par un **type enum PostgreSQL**, et
 * non par une colonne texte avec un CHECK. Raison : la base refuse alors toute
 * valeur inconnue, y compris celles venant d'un script ecrit a la main ou d'une
 * correction manuelle en production. La liste reste extensible par
 * `ALTER TYPE ... ADD VALUE`.
 *
 * Le nom du type PostgreSQL est declare explicitement via `enumName` dans
 * chaque entite ; il ne doit jamais etre deduit par TypeORM, sous peine de voir
 * le nom changer au moindre renommage de classe.
 */

/** Cycle de vie d'un compte. `deleted` n'est utilise que par la voie
 *  d'anonymisation ; l'effacement reel supprime la ligne. */
export const USER_STATUS_ENUM_NAME = 'user_status';
export enum UserStatus {
  PendingVerification = 'pending_verification',
  Active = 'active',
  Suspended = 'suspended',
  Deleted = 'deleted',
}

/** Niveau d'activite declaratif, utilise par le calcul de besoins
 *  energetiques de l'etape 10. Jamais mesure. */
export const ACTIVITY_LEVEL_ENUM_NAME = 'activity_level';
export enum ActivityLevel {
  Sedentary = 'sedentary',
  Light = 'light',
  Moderate = 'moderate',
  Active = 'active',
  VeryActive = 'very_active',
}

/** Donnee facultative (cahier des charges §5.2) : la colonne est nullable et
 *  `prefer_not_to_say` existe pour distinguer « non renseigne » de « refus
 *  explicite ». */
export const SEX_ENUM_NAME = 'sex';
export enum Sex {
  Female = 'female',
  Male = 'male',
  Other = 'other',
  PreferNotToSay = 'prefer_not_to_say',
}

export const GOAL_TYPE_ENUM_NAME = 'goal_type';
export enum GoalType {
  WeightLoss = 'weight_loss',
  WeightGain = 'weight_gain',
  Maintenance = 'maintenance',
  MuscleGain = 'muscle_gain',
  GeneralWellbeing = 'general_wellbeing',
}

export const GOAL_STATUS_ENUM_NAME = 'goal_status';
export enum GoalStatus {
  Active = 'active',
  Achieved = 'achieved',
  Abandoned = 'abandoned',
  Expired = 'expired',
}

/** Types de consentement traces separement : un refus de l'analyse photo par
 *  l'IA ne doit pas se confondre avec un refus des notifications. */
export const CONSENT_TYPE_ENUM_NAME = 'consent_type';
export enum ConsentType {
  TermsOfService = 'terms_of_service',
  PrivacyPolicy = 'privacy_policy',
  AiPhotoAnalysis = 'ai_photo_analysis',
  PhotoStorage = 'photo_storage',
  HealthDataProcessing = 'health_data_processing',
  PushNotifications = 'push_notifications',
  Analytics = 'analytics',
}

export const THEME_ENUM_NAME = 'theme';
export enum Theme {
  Light = 'light',
  Dark = 'dark',
  System = 'system',
}

/** Gravite declaree par l'utilisateur. `anaphylactic` est distingue de
 *  `severe` parce que les alertes de l'etape 10 doivent pouvoir etre
 *  bloquantes dans ce seul cas. */
export const ALLERGY_SEVERITY_ENUM_NAME = 'allergy_severity';
export enum AllergySeverity {
  Mild = 'mild',
  Moderate = 'moderate',
  Severe = 'severe',
  Anaphylactic = 'anaphylactic',
}
