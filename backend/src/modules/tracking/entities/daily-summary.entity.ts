import { Check, Column, Entity, JoinColumn, ManyToOne, Unique, UpdateDateColumn } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { type NumericString, PRECISION_DAILY_TOTAL } from '../../../database/numeric.js';
import { User } from '../../users/entities/user.entity.js';

/**
 * Synthese d'une journee pour un utilisateur. Table **derivee** : son contenu
 * est entierement reconstructible depuis les tables sources.
 *
 * ## `UNIQUE (user_id, summary_date)` est la cle de l'idempotence
 *
 * Le §5.19 exige qu'un recalcul lance deux fois donne le meme resultat. La
 * contrainte d'unicite permet d'ecrire le recalcul en une seule instruction :
 *
 *     INSERT INTO daily_summaries (user_id, summary_date, calories_consumed, ...)
 *     VALUES ($1, $2, $3, ...)
 *     ON CONFLICT (user_id, summary_date) DO UPDATE
 *       SET calories_consumed = EXCLUDED.calories_consumed, ...;
 *
 * Deux proprietes importantes :
 *
 *  - les valeurs sont **entierement recalculees** depuis les sources, jamais
 *    incrementees. Un `SET calories_consumed = calories_consumed + $1` serait
 *    faux des le second passage - c'est precisement ce que le §5.19 interdit ;
 *  - l'operation est atomique : il n'existe aucun instant ou la ligne du jour
 *    serait absente parce qu'elle vient d'etre supprimee pour etre recreee.
 *
 * ## Sources du recalcul, et elles seules
 *
 *  1. `meal_items` des repas dont **`status = 'confirmed'`** ;
 *  2. `activity_sessions` ;
 *  3. `water_intake`.
 *
 * **`detected_foods` n'est jamais une source.** C'est l'interdit explicite du
 * §5.19, et il est structurellement respecte : un repas non confirme ne possede
 * pas de `meal_items`.
 *
 * ## Absence de `created_at`
 *
 * Conforme au cahier des charges §5.19, qui ne liste que `updated_at`, et
 * valide explicitement le 2026-12-08. Une ligne de synthese n'a pas d'histoire
 * propre : elle est le reflet d'autres tables a un instant donne. La date qui
 * compte est celle du dernier recalcul.
 */
@Entity({ name: 'daily_summaries' })
@Unique('daily_summaries_user_date_unique', ['userId', 'summaryDate'])
// Tous les cumuls sont des sommes de valeurs positives : aucun ne peut etre
// negatif. Un total negatif signalerait un defaut du recalcul, pas une donnee.
@Check('ck_daily_summaries_meals_count', 'meals_count >= 0')
@Check('ck_daily_summaries_calories_consumed', 'calories_consumed >= 0')
@Check('ck_daily_summaries_calories_burned', 'calories_burned_estimated >= 0')
@Check('ck_daily_summaries_proteins', 'proteins >= 0')
@Check('ck_daily_summaries_carbohydrates', 'carbohydrates >= 0')
@Check('ck_daily_summaries_fats', 'fats >= 0')
@Check('ck_daily_summaries_water_ml', 'water_ml >= 0')
@Check('ck_daily_summaries_activity_minutes', 'activity_minutes >= 0')
export class DailySummary {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  public userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_daily_summaries_user' })
  public user!: User;

  /** Jour concerne. Type `date`, aligne sur `meals.meal_date` : le
   *  regroupement ne doit pas dependre du fuseau de celui qui calcule. */
  @Column({ name: 'summary_date', type: 'date' })
  public summaryDate!: string;

  /** Nombre de repas **confirmes** de la journee. */
  @Column({ name: 'meals_count', type: 'smallint', default: 0 })
  public mealsCount!: number;

  /**
   * Cumuls en `numeric(9,2)`, plus large que les valeurs realistes.
   *
   * Raison, decidee a l'etape 3 : une somme n'a pas de borne naturelle, et un
   * depassement de capacite ferait **echouer le recalcul** du resume, pas
   * seulement arrondir une valeur. Le cout de deux chiffres supplementaires est
   * nul ; le cout d'un recalcul qui echoue ne l'est pas.
   *
   * Les valeurs par defaut a 0 permettent d'inserer une ligne de journee vide
   * sans enumerer les huit colonnes.
   */
  @Column({ name: 'calories_consumed', type: 'numeric', ...PRECISION_DAILY_TOTAL, default: 0 })
  public caloriesConsumed!: NumericString;

  /** Somme des estimations de `activity_sessions`. Le nom conserve le mot
   *  `estimated` de la table source : agreger des estimations ne produit pas
   *  une mesure (§5.15). */
  @Column({
    name: 'calories_burned_estimated',
    type: 'numeric',
    ...PRECISION_DAILY_TOTAL,
    default: 0,
  })
  public caloriesBurnedEstimated!: NumericString;

  @Column({ name: 'proteins', type: 'numeric', ...PRECISION_DAILY_TOTAL, default: 0 })
  public proteins!: NumericString;

  @Column({ name: 'carbohydrates', type: 'numeric', ...PRECISION_DAILY_TOTAL, default: 0 })
  public carbohydrates!: NumericString;

  @Column({ name: 'fats', type: 'numeric', ...PRECISION_DAILY_TOTAL, default: 0 })
  public fats!: NumericString;

  /** Cumul d'hydratation, en millilitres. `integer` comme la table source. */
  @Column({ name: 'water_ml', type: 'integer', default: 0 })
  public waterMl!: number;

  /** Cumul des durees de seances. `integer` et non `smallint` : la somme d'une
   *  journee tres active peut depasser ce que porte une seule seance. */
  @Column({ name: 'activity_minutes', type: 'integer', default: 0 })
  public activityMinutes!: number;

  /** Date du dernier recalcul. Seule colonne temporelle de la table : voir le
   *  commentaire de classe. */
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  public updatedAt!: Date;
}
