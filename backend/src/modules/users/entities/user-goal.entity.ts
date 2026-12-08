import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  UpdateDateColumn,
} from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { type NumericString, PRECISION_WEIGHT_KG } from '../../../database/numeric.js';
import {
  GOAL_STATUS_ENUM_NAME,
  GOAL_TYPE_ENUM_NAME,
  GoalStatus,
  GoalType,
} from '../users.enums.js';
import { User } from './user.entity.js';

/**
 * Objectif nutritionnel ou de poids fixe par l'utilisateur.
 *
 * ## Un seul objectif actif a la fois
 *
 * La migration initiale cree un index unique **partiel** :
 *
 *     CREATE UNIQUE INDEX user_goals_un_seul_actif
 *       ON user_goals (user_id) WHERE status = 'active';
 *
 * L'historique reste illimite : seul le nombre d'objectifs *simultanement
 * actifs* est borne a un. Raison : le moteur de recommandations de l'etape 10
 * doit savoir quel objectif viser. Deux objectifs actifs contradictoires
 * (perdre du poids / prendre de la masse) ne permettraient aucune reponse
 * deterministe.
 *
 * Consequence pour les services : passer a un nouvel objectif impose de
 * basculer l'ancien vers `achieved` ou `abandoned` **dans la meme
 * transaction**, sinon l'index refuse l'insertion.
 */
@Entity({ name: 'user_goals' })
@Index('idx_user_goals_user', ['userId'])
// Un seul objectif actif par utilisateur (voir le commentaire de classe).
// L'index est PARTIEL : les objectifs clotures n'y figurent pas, donc
// l'historique n'est pas borne.
@Index('user_goals_un_seul_actif', ['userId'], { unique: true, where: "status = 'active'" })
@Check(
  'ck_user_goals_target_weight_kg',
  'target_weight_kg IS NULL OR (target_weight_kg >= 20 AND target_weight_kg <= 500)',
)
@Check(
  'ck_user_goals_target_calories',
  'target_calories IS NULL OR (target_calories >= 500 AND target_calories <= 10000)',
)
// Une periode ne peut pas se terminer avant de commencer. Un objectif sans date
// de fin reste legitime : il court jusqu'a ce que l'utilisateur le cloture.
@Check('ck_user_goals_periode', 'end_date IS NULL OR end_date >= start_date')
export class UserGoal {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  public userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_user_goals_user' })
  public user!: User;

  @Column({
    name: 'goal_type',
    type: 'enum',
    enum: GoalType,
    enumName: GOAL_TYPE_ENUM_NAME,
  })
  public goalType!: GoalType;

  /** Valeur exacte : voir `NumericString`. Nullable, car un objectif de
   *  bien-etre general n'a pas de poids cible. */
  @Column({ name: 'target_weight_kg', type: 'numeric', ...PRECISION_WEIGHT_KG, nullable: true })
  public targetWeightKg!: NumericString | null;

  /** Objectif calorique journalier. `integer` et non `numeric` : une cible au
   *  centieme de kilocalorie n'a aucun sens. */
  @Column({ name: 'target_calories', type: 'integer', nullable: true })
  public targetCalories!: number | null;

  @Column({ name: 'start_date', type: 'date' })
  public startDate!: string;

  @Column({ name: 'end_date', type: 'date', nullable: true })
  public endDate!: string | null;

  @Column({
    name: 'status',
    type: 'enum',
    enum: GoalStatus,
    enumName: GOAL_STATUS_ENUM_NAME,
    default: GoalStatus.Active,
  })
  public status!: GoalStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  public updatedAt!: Date;
}
