import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { type NumericString, PRECISION_WEIGHT_KG } from '../../../database/numeric.js';
import { User } from '../../users/entities/user.entity.js';

/**
 * Releve de poids saisi par l'utilisateur.
 *
 * ## Ce que cette table n'impose pas, volontairement
 *
 * Le §5.17 demande qu'aucune saisie ne soit imposee et qu'aucun objectif de
 * variation ne soit deduit automatiquement. Le schema le respecte par ce qu'il
 * ne contient pas :
 *
 *  - aucune contrainte de frequence, aucune unicite sur la date : l'utilisateur
 *    peut se peser trois fois dans la journee ou pas du tout pendant un mois ;
 *  - aucune colonne derivee (variation, tendance, ecart a un objectif) : rien
 *    n'est calcule a l'insertion. Les tendances resteront des lectures.
 *
 * Le poids est une donnee de sante sensible, souvent chargee pour la personne
 * qui la saisit. Un schema qui reclamerait une saisie quotidienne ou afficherait
 * un ecart permanent a un objectif exercerait une pression que le cahier des
 * charges refuse explicitement.
 */
@Entity({ name: 'weight_records' })
@Index('idx_weight_records_user_date', ['userId', 'recordedAt'])
// Bornes de vraisemblance humaine. Elles ecartent une erreur de saisie (une
// virgule mal placee) sans juger de la valeur elle-meme.
@Check('ck_weight_records_weight_kg', 'weight_kg >= 20 AND weight_kg <= 500')
export class WeightRecord {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  public userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_weight_records_user' })
  public user!: User;

  @Column({ name: 'weight_kg', type: 'numeric', ...PRECISION_WEIGHT_KG })
  public weightKg!: NumericString;

  /** Moment du releve, distinct de `created_at` : l'utilisateur peut saisir le
   *  soir un poids mesure le matin. */
  @Column({ name: 'recorded_at', type: 'timestamptz' })
  public recordedAt!: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
