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
// Forme seulement : ecarte les valeurs manifestement fausses - vide, espaces,
// demesuree - sans pretendre connaitre la liste des fuseaux.
@Check('ck_user_settings_timezone', "timezone ~ '^[A-Za-z][A-Za-z0-9_+/-]{1,63}$'")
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

  /**
   * Fuseau horaire de l'utilisateur, identifiant IANA. `UTC` par defaut.
   *
   * ## CE QU'IL DETERMINE
   *
   * A quelle JOURNEE appartient un instant. L'etape 11 regroupait tout en UTC
   * faute de cette colonne : un verre d'eau bu a 00 h 30 a Paris comptait la
   * veille, et le resume quotidien s'en trouvait faux.
   *
   * `UTC` par defaut, donc les comptes existants gardent EXACTEMENT le
   * comportement qu'ils avaient : aucun resume deja ecrit ne change de sens.
   *
   * ## AUCUN CHECK NE VALIDE LA LISTE
   *
   * La liste des fuseaux evolue avec les decisions politiques des Etats.
   * `pg_timezone_names` en compte 487 ici, `Intl.supportedValuesOf` 418 - et
   * ces deux nombres bougeront. Un CHECK devrait interroger la liste, donc ne
   * serait pas immuable, et une liste figee rendrait inecrivable un fuseau
   * cree demain.
   *
   * La base ne verifie donc que la FORME ; la validite est verifiee par le DTO,
   * contre `Intl.supportedValuesOf('timeZone')`.
   */
  @Column({ name: 'timezone', type: 'text', default: 'UTC' })
  public timezone!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  public updatedAt!: Date;
}
