import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { User } from '../../users/entities/user.entity.js';

/**
 * Prise d'eau enregistree par l'utilisateur.
 *
 * Une ligne par prise, et non un cumul journalier mis a jour : **aucune
 * unicite sur la date**. Plusieurs verres par jour sont la norme, et un cumul
 * incremente en place serait faux des qu'une requete serait rejouee. Le cumul
 * journalier est calcule dans `daily_summaries`, par recalcul complet.
 */
@Entity({ name: 'water_intake' })
@Index('idx_water_intake_user_date', ['userId', 'consumedAt'])
// 5 litres en une seule prise est deja au-dela du possible ; la borne ecarte
// une confusion d'unite (litres saisis comme millilitres).
@Check('ck_water_intake_quantity_ml', 'quantity_ml > 0 AND quantity_ml <= 5000')
export class WaterIntake {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  public userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_water_intake_user' })
  public user!: User;

  /** Millilitres. `integer` et non `numeric` : le millilitre est deja l'unite
   *  la plus fine utile, et personne ne boit 250,37 ml. */
  @Column({ name: 'quantity_ml', type: 'integer' })
  public quantityMl!: number;

  @Column({ name: 'consumed_at', type: 'timestamptz' })
  public consumedAt!: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
