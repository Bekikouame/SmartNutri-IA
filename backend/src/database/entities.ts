import { Activity } from '../modules/activities/entities/activity.entity.js';
import { ActivitySession } from '../modules/activities/entities/activity-session.entity.js';
import { RefreshToken } from '../modules/auth/entities/refresh-token.entity.js';
import { AiAnalysis } from '../modules/ai/entities/ai-analysis.entity.js';
import { DetectedFood } from '../modules/ai/entities/detected-food.entity.js';
import { FoodCategory } from '../modules/food/entities/food-category.entity.js';
import { Allergen } from '../modules/food/entities/allergen.entity.js';
import { FoodItemAllergen } from '../modules/food/entities/food-item-allergen.entity.js';
import { FoodItem } from '../modules/food/entities/food-item.entity.js';
import { Meal } from '../modules/meals/entities/meal.entity.js';
import { MealImage } from '../modules/meals/entities/meal-image.entity.js';
import { MealItem } from '../modules/meals/entities/meal-item.entity.js';
import { Notification } from '../modules/notifications/entities/notification.entity.js';
import { Recommendation } from '../modules/recommendations/entities/recommendation.entity.js';
import { DailySummary } from '../modules/tracking/entities/daily-summary.entity.js';
import { WaterIntake } from '../modules/tracking/entities/water-intake.entity.js';
import { WeightRecord } from '../modules/tracking/entities/weight-record.entity.js';
import { User } from '../modules/users/entities/user.entity.js';
import { UserAllergy } from '../modules/users/entities/user-allergy.entity.js';
import { UserConsent } from '../modules/users/entities/user-consent.entity.js';
import { UserGoal } from '../modules/users/entities/user-goal.entity.js';
import { UserProfile } from '../modules/users/entities/user-profile.entity.js';
import { UserSettings } from '../modules/users/entities/user-settings.entity.js';

/**
 * Les 20 entites du projet, declarees UNE A UNE.
 *
 * POURQUOI UNE LISTE EXPLICITE ET NON UN CHEMIN AVEC JOKERS
 *
 * TypeORM accepte un glob du type `dist/modules/** /entities/*.entity.js`.
 * C'etait la premiere version, et elle a produit deux defauts a l'etape 3,
 * tous deux SILENCIEUX :
 *
 * 1. Le repertoire du projet s'appelant « smartNutri AI », le chemin obtenu
 *    par `URL.pathname` etait percent-encode (`smartNutri%20AI`) et ne
 *    correspondait a aucun fichier. TypeORM chargeait zero entite sans se
 *    plaindre : `migration:generate` repondait « No changes in database schema
 *    were found » alors que la base etait vide.
 *
 * 2. Meme corrige, le glob visait le code COMPILE (`dist/**.js`). Les tests,
 *    qui importent les entites depuis les sources TypeScript, obtenaient donc
 *    des classes DIFFERENTES de celles connues de TypeORM, et toute requete par
 *    entite echouait sur « No metadata for "User" was found ».
 *
 * Une liste d'imports n'a aucun de ces deux problemes : elle est resolue par le
 * systeme de modules, fonctionne a l'identique depuis les sources et depuis le
 * build, et un chemin faux devient une erreur de compilation au lieu d'un
 * silence.
 *
 * Le prix a payer est qu'une entite nouvelle doit etre ajoutee ici a la main.
 * `entities.spec.ts` compare donc cette liste au contenu reel du repertoire des
 * modules : un oubli fait echouer les tests, il ne passe pas inaperçu.
 */
export const ENTITIES = [
  // Module A — Utilisateurs et confidentialite
  User,
  UserProfile,
  UserGoal,
  UserConsent,
  UserSettings,
  UserAllergy,
  // Module B — Catalogue alimentaire
  FoodCategory,
  FoodItem,
  // Ajoutees par la migration « Allergenes » : la reference des 14 allergenes
  // reglementaires, et la composition des fiches. Elles portent le projet a 23
  // tables, avec l'accord du proprietaire du 2026-12-10.
  Allergen,
  FoodItemAllergen,
  // Module C — Gestion des repas
  Meal,
  MealItem,
  MealImage,
  // Module D — Intelligence artificielle
  AiAnalysis,
  DetectedFood,
  // Module E — Activites physiques
  Activity,
  ActivitySession,
  // Module F — Recommandations
  Recommendation,
  // Module G — Suivi
  WeightRecord,
  WaterIntake,
  DailySummary,
  // Module H — Notifications
  Notification,
  // Hors des 20 tables du cahier des charges : ajout de l'etape 4, necessaire
  // pour que la deconnexion puisse reellement revoquer un acces.
  RefreshToken,
] as const;
