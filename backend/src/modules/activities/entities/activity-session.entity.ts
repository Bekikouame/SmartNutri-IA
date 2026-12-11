import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { type NumericString, PRECISION_ABSOLUTE } from '../../../database/numeric.js';
import { User } from '../../users/entities/user.entity.js';
import { Activity } from './activity.entity.js';

/**
 * Seance realisee par un utilisateur.
 *
 * ## Le nom de la colonne porte l'avertissement
 *
 * `calories_burned_estimated` et non `calories_burned` : le §5.15 est explicite
 * sur le fait qu'il s'agit d'une **estimation**, jamais d'une mesure. Le nom
 * est choisi pour que le doute soit impossible a la lecture d'une requete SQL,
 * d'un DTO ou d'un ecran. Un developpeur qui lit `calories_burned` suppose une
 * mesure ; personne ne le suppose en lisant `calories_burned_estimated`.
 *
 * La colonne est nullable : si aucun calcul fiable n'est possible, laisser
 * vide est preferable a inventer un chiffre.
 */
@Entity({ name: 'activity_sessions' })
// Memes bornes que `weight_records.weight_kg` : c'est de la que la valeur vient.
@Check(
  'ck_activity_sessions_weight_used',
  'weight_kg_used IS NULL OR (weight_kg_used >= 20 AND weight_kg_used <= 500)',
)
// Requete de l'ecran d'historique d'activite. Declare croissant : PostgreSQL
// parcourt l'index en sens inverse pour servir un `ORDER BY performed_at DESC`.
@Index('idx_activity_sessions_user_date', ['userId', 'performedAt'])
@Index('idx_activity_sessions_activity', ['activityId'])
// 1440 minutes = 24 heures. Une seance ne peut pas depasser une journee ; une
// duree nulle n'est pas une seance.
@Check('ck_activity_sessions_duration', 'duration_minutes > 0 AND duration_minutes <= 1440')
@Check(
  'ck_activity_sessions_calories',
  'calories_burned_estimated IS NULL OR calories_burned_estimated >= 0',
)
export class ActivitySession {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  public userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_activity_sessions_user' })
  public user!: User;

  @Column({ name: 'activity_id', type: 'uuid' })
  public activityId!: string;

  /** `RESTRICT` : preserve l'historique d'activite de l'utilisateur, comme
   *  `meal_items.food_item_id` preserve son historique nutritionnel. */
  @ManyToOne(() => Activity, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'activity_id', foreignKeyConstraintName: 'fk_activity_sessions_activity' })
  public activity!: Activity;

  /** `smallint` suffit (max 32767) et documente la borne attendue. */
  @Column({ name: 'duration_minutes', type: 'smallint' })
  public durationMinutes!: number;

  /** Estimation, jamais une mesure. Voir le commentaire de classe. */
  @Column({
    name: 'calories_burned_estimated',
    type: 'numeric',
    ...PRECISION_ABSOLUTE,
    nullable: true,
  })
  public caloriesBurnedEstimated!: NumericString | null;

  /** Moment de la seance. `timestamptz` et non `date` : contrairement a un
   *  repas, l'heure d'une seance a un sens pour l'utilisateur. Le regroupement
   *  journalier de `daily_summaries` se fera par conversion explicite. */
  @Column({ name: 'performed_at', type: 'timestamptz' })
  public performedAt!: Date;

  @Column({ name: 'notes', type: 'text', nullable: true })
  public notes!: string | null;

  /**
   * Poids retenu pour l'estimation, ou `null`.
   *
   * ## POURQUOI CONSERVER UNE VALEUR QU'ON POURRAIT RECALCULER
   *
   * Parce qu'on ne peut PAS la recalculer. L'estimation est une photographie :
   * elle utilise le releve de poids le plus proche de la seance **au moment du
   * calcul**, et un nouveau releve change ce voisinage. Sans cette colonne,
   * `calories_burned_estimated` etait un chiffre inverifiable.
   *
   * `null` exactement quand l'estimation est `null` : aucun poids n'etait
   * connu. La colonne distingue donc « estime avec 70 kg » de « estimation
   * impossible », ce que l'absence d'estimation seule ne disait pas.
   */
  @Column({ name: 'weight_kg_used', type: 'numeric', precision: 5, scale: 2, nullable: true })
  public weightKgUsed!: NumericString | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
