import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { User } from '../../users/entities/user.entity.js';
import { NOTIFICATION_TYPE_ENUM_NAME, NotificationType } from '../notifications.enums.js';

/**
 * Notification destinee a un utilisateur.
 *
 * ## Aucun canal de distribution suppose
 *
 * La table ne porte ni jeton d'appareil, ni identifiant de message push, ni
 * statut d'envoi. Elle decrit ce que l'utilisateur doit voir dans
 * l'application, pas comment on le lui achemine. L'ajout ulterieur d'un envoi
 * push (etape 12) se fera dans une table dediee aux appareils, sans toucher
 * celle-ci.
 *
 * ## UN VERROU A L'ECRITURE, UN AUTRE LE JOUR DE L'ENVOI PUSH
 *
 * Ce commentaire annoncait a l'etape 3 que deux verrous conditionneraient
 * l'ecriture : la preference `user_settings.notifications_enabled` et le
 * consentement `push_notifications`. L'etape 12 n'en a retenu qu'un, et le dit
 * ici plutot que de laisser le code contredire sa documentation.
 *
 *  1. **`user_settings.notifications_enabled`** conditionne l'ecriture d'une
 *     ligne. C'est la preference, revocable a tout moment.
 *  2. **Le consentement `push_notifications`** conditionnera l'**envoi push**
 *     vers un appareil, le jour ou cet envoi existera. Il ne conditionne pas
 *     l'ecriture : une notification interne, affichee dans l'application quand
 *     l'utilisateur l'ouvre, est une partie du service rendu - l'exiger
 *     priverait tout compte neuf de « votre analyse est terminee », sans que
 *     rien le lui dise.
 *
 * Le raisonnement complet est dans `NotificationsService` et dans D-023.
 */
@Entity({ name: 'notifications' })
/**
 * Index PARTIEL sur les notifications non lues.
 *
 * Le compteur de non-lues est la requete la plus frequente de l'application :
 * elle est executee a chaque ouverture d'ecran. L'index ne contient que les
 * lignes non lues, c'est-a-dire une poignee par utilisateur, alors que la table
 * grossit indefiniment. Il reste donc petit et tient en cache, quelle que soit
 * la taille de l'historique.
 */
@Index('idx_notifications_non_lues', ['userId', 'createdAt'], { where: 'is_read = false' })
// Un titre vide ne s'affiche pas ; 150 caracteres est la limite au-dela de
// laquelle un titre est tronque par les systemes de notification.
@Check('ck_notifications_title', 'length(title) BETWEEN 1 AND 150')
/**
 * `is_read` et `read_at` ne peuvent pas se contredire.
 *
 * Sans ce CHECK, une notification pourrait etre marquee lue sans date de
 * lecture, ou porter une date de lecture tout en etant non lue. Les deux cas
 * rendraient le compteur de non-lues et l'historique de lecture incoherents, et
 * le defaut ne se verrait qu'a l'usage.
 */
@Check(
  'ck_notifications_lecture_coherente',
  '(is_read = false AND read_at IS NULL) OR (is_read = true AND read_at IS NOT NULL)',
)
export class Notification {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  public userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_notifications_user' })
  public user!: User;

  @Column({ name: 'title', type: 'text' })
  public title!: string;

  @Column({ name: 'message', type: 'text' })
  public message!: string;

  @Column({
    name: 'notification_type',
    type: 'enum',
    enum: NotificationType,
    enumName: NOTIFICATION_TYPE_ENUM_NAME,
  })
  public notificationType!: NotificationType;

  @Column({ name: 'is_read', type: 'boolean', default: false })
  public isRead!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;

  /** Renseigne si et seulement si `is_read` est vrai - impose par le CHECK de
   *  coherence de lecture. */
  @Column({ name: 'read_at', type: 'timestamptz', nullable: true })
  public readAt!: Date | null;
}
