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
import { THEME_ENUM_NAME, Theme } from '../users.enums.js';
import { User } from './user.entity.js';

/**
 * Preferences d'affichage et de notification. Relation 1:1 avec `users`.
 *
 * Contrairement a `user_profiles`, toutes les colonnes sont NOT NULL avec une
 * valeur par defaut : l'application a toujours besoin d'une reponse a ces
 * trois questions, et un defaut explicite en base evite d'eparpiller des
 * `?? 'fr'` dans le code.
 */
@Entity({ name: 'user_settings' })
// Code ISO 639-1 sur deux lettres minuscules. Le CHECK porte sur la forme, pas
// sur la liste des langues reellement traduites, qui est un choix applicatif.
@Check('ck_user_settings_language', "language ~ '^[a-z]{2}$'")
export class UserSettings {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  public userId!: string;

  @OneToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_user_settings_user' })
  public user!: User;

  @Column({ name: 'language', type: 'text', default: 'fr' })
  public language!: string;

  @Column({
    name: 'theme',
    type: 'enum',
    enum: Theme,
    enumName: THEME_ENUM_NAME,
    default: Theme.System,
  })
  public theme!: Theme;

  /**
   * Interrupteur general des notifications.
   *
   * Il ne remplace pas le consentement `push_notifications` de
   * `user_consents` : ce drapeau est une preference revocable a tout moment,
   * le consentement est un acte juridique horodate et conserve. Les deux
   * doivent etre vrais pour qu'une notification soit envoyee.
   */
  @Column({ name: 'notifications_enabled', type: 'boolean', default: true })
  public notificationsEnabled!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  public updatedAt!: Date;
}
