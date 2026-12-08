import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  UpdateDateColumn,
} from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { ACTIVITY_LEVEL_ENUM_NAME, ActivityLevel, SEX_ENUM_NAME, Sex } from '../users.enums.js';
import { User } from './user.entity.js';

/**
 * Informations personnelles d'un utilisateur, separees de `users`.
 *
 * Deux tables plutot qu'une, pour une raison de confidentialite : la table
 * `users` est lue a chaque requete authentifiee, alors que le profil ne l'est
 * que sur les ecrans qui en ont besoin. Separer limite la surface d'exposition
 * de donnees qui, prises ensemble (date de naissance, sexe, taille), relevent
 * du §9 du cahier des charges.
 *
 * **Toutes les colonnes sont nullables.** C'est volontaire : le §5.2 exige que
 * le profil soit renseigne par choix de l'utilisateur. Un compte parfaitement
 * utilisable peut n'avoir aucune de ces informations.
 */
@Entity({ name: 'user_profiles' })
// Bornes de vraisemblance. `birth_date < now()` est sans danger malgre l'usage
// d'une fonction non immuable : now() ne fait que croitre, donc une ligne
// valide le reste pour toujours, y compris apres une restauration de sauvegarde.
@Check(
  'ck_user_profiles_birth_date',
  "birth_date IS NULL OR (birth_date > DATE '1900-01-01' AND birth_date < now())",
)
@Check('ck_user_profiles_height_cm', 'height_cm IS NULL OR (height_cm >= 50 AND height_cm <= 280)')
export class UserProfile {
  @PrimaryUuidColumn()
  public id!: string;

  /** Relation 1:1 : l'unicite de `user_id` est portee par la contrainte UNIQUE
   *  que TypeORM genere pour un `@OneToOne` proprietaire. */
  @Column({ name: 'user_id', type: 'uuid' })
  public userId!: string;

  @OneToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_user_profiles_user' })
  public user!: User;

  @Column({ name: 'first_name', type: 'text', nullable: true })
  public firstName!: string | null;

  @Column({ name: 'last_name', type: 'text', nullable: true })
  public lastName!: string | null;

  /** Type `date` et non `timestamptz` : une date de naissance n'a pas d'heure,
   *  et ne doit surtout pas se decaler d'un jour selon le fuseau de lecture. */
  @Column({ name: 'birth_date', type: 'date', nullable: true })
  public birthDate!: string | null;

  @Column({
    name: 'sex',
    type: 'enum',
    enum: Sex,
    enumName: SEX_ENUM_NAME,
    nullable: true,
  })
  public sex!: Sex | null;

  /** Taille en centimetres. `smallint` suffit (max 32767) et documente a lui
   *  seul l'ordre de grandeur attendu. */
  @Column({ name: 'height_cm', type: 'smallint', nullable: true })
  public heightCm!: number | null;

  @Column({
    name: 'activity_level',
    type: 'enum',
    enum: ActivityLevel,
    enumName: ACTIVITY_LEVEL_ENUM_NAME,
    nullable: true,
  })
  public activityLevel!: ActivityLevel | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  public updatedAt!: Date;
}
