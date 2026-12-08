import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  UpdateDateColumn,
} from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { User } from '../../users/entities/user.entity.js';
import {
  MEAL_STATUS_ENUM_NAME,
  MEAL_TYPE_ENUM_NAME,
  MealStatus,
  MealType,
} from '../meals.enums.js';

/**
 * Repas enregistre par un utilisateur. Point de depart du flux metier du §7.
 *
 * ## Le statut est la piece centrale du flux
 *
 *     draft -> analyzing -> pending_confirmation -> confirmed
 *
 * **Seul `confirmed` autorise le repas a alimenter `daily_summaries`.** Un
 * repas `pending_confirmation` porte des detections IA brutes, dans
 * `detected_foods`, qui ne sont pas des faits de consommation. C'est l'interdit
 * du §5.19 : « Ne pas utiliser les detections IA non validees pour alimenter
 * les statistiques definitives. »
 *
 * Cette regle est en outre respectee structurellement : le recalcul du resume
 * quotidien lit `meal_items`, et un repas non confirme n'en possede pas.
 *
 * ## Pas d'unicite sur (user_id, meal_type, meal_date)
 *
 * Volontaire : deux collations dans la meme journee sont legitimes, et imposer
 * un unique dejeuner par jour obligerait l'utilisateur a fusionner des repas
 * reellement distincts.
 */
@Entity({ name: 'meals' })
// Requete de l'ecran d'historique : les repas d'un utilisateur, du plus recent
// au plus ancien. L'index est declare croissant : PostgreSQL le parcourt en
// sens inverse au meme cout pour servir un `ORDER BY meal_date DESC`.
@Index('idx_meals_user_date', ['userId', 'mealDate'])
// Index PARTIEL : retrouver les repas en attente de confirmation sans parcourir
// tout l'historique. Les repas confirmes - l'immense majorite a terme - n'y
// figurent pas, ce qui garde l'index petit et donc en cache.
@Index('idx_meals_en_attente', ['userId', 'status'], { where: "status <> 'confirmed'" })
export class Meal {
  @PrimaryUuidColumn()
  public id!: string;

  /**
   * Proprietaire du repas.
   *
   * C'est la colonne sur laquelle repose le cloisonnement exige par le §9
   * (« Ne laisse jamais un utilisateur consulter les donnees d'un autre
   * utilisateur »). Toute lecture de repas devra filtrer sur `user_id` ; les
   * tables filles (`meal_items`, `meal_images`, `ai_analyses`) n'ont pas de
   * `user_id` et heritent de ce controle par leur `meal_id`.
   */
  @Column({ name: 'user_id', type: 'uuid' })
  public userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_meals_user' })
  public user!: User;

  @Column({
    name: 'meal_type',
    type: 'enum',
    enum: MealType,
    enumName: MEAL_TYPE_ENUM_NAME,
  })
  public mealType!: MealType;

  /**
   * Jour de consommation, **sans heure**.
   *
   * Type `date` et non `timestamptz` : c'est la cle de regroupement de
   * `daily_summaries`. Avec un horodatage, un repas pris a 23 h serait compte
   * dans la journee suivante pour un lecteur situe dans un autre fuseau, et le
   * resume quotidien dependrait du fuseau de celui qui le calcule.
   */
  @Column({ name: 'meal_date', type: 'date' })
  public mealDate!: string;

  @Column({ name: 'description', type: 'text', nullable: true })
  public description!: string | null;

  @Column({
    name: 'status',
    type: 'enum',
    enum: MealStatus,
    enumName: MEAL_STATUS_ENUM_NAME,
    default: MealStatus.Draft,
  })
  public status!: MealStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  public updatedAt!: Date;
}
