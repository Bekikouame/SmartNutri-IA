import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { CONSENT_TYPE_ENUM_NAME, ConsentType } from '../users.enums.js';
import { User } from './user.entity.js';

/**
 * Journal des consentements. **Table en ajout seul (append-only).**
 *
 * ## Modele retenu
 *
 * Il n'y a **aucune contrainte UNIQUE (user_id, consent_type)**, et c'est
 * delibere : une ligne par acte de l'utilisateur, jamais une ligne mise a jour.
 * L'etat courant d'un consentement est la ligne la plus recente pour le couple
 * (utilisateur, type) :
 *
 *     SELECT is_granted FROM user_consents
 *      WHERE user_id = $1 AND consent_type = $2
 *      ORDER BY granted_at DESC LIMIT 1;
 *
 * Exemple, verifie a l'etape 3 : accorde le 01/12, refuse le 05/12, accorde le
 * 08/12 -> trois lignes conservees, etat courant « accorde ».
 *
 * ## Protection contre les modifications accidentelles
 *
 * La migration initiale installe un declencheur `BEFORE UPDATE OR DELETE` qui
 * leve une exception. Un `UPDATE` ou un `DELETE`, meme lance a la main en
 * production, est **refuse par la base** : la ligne n'est jamais atteinte. Cela
 * ne depend donc pas du code applicatif.
 *
 * ## Articulation avec le droit a l'effacement
 *
 * Ce declencheur bloque aussi la suppression en cascade d'un compte, ce qui
 * rendrait l'effacement impossible. La migration prevoit pour cela une
 * echappatoire nommee, a poser dans la transaction d'effacement :
 *
 *     BEGIN;
 *       SET LOCAL smartnutri.effacement_compte = 'on';
 *       DELETE FROM users WHERE id = $1;
 *     COMMIT;
 *
 * `SET LOCAL` garantit que le drapeau retombe a la fin de la transaction : il
 * ne peut pas rester actif pour les requetes suivantes de la meme connexion
 * (verifie a l'etape 3).
 */
@Entity({ name: 'user_consents' })
/**
 * Index de lecture de l'etat courant.
 *
 * Declare en ordre croissant alors que la requete lit `granted_at DESC` : c'est
 * suffisant, PostgreSQL parcourant un index en sens inverse au meme cout. Un
 * index descendant n'apporterait rien ici et ne serait pas exprimable dans les
 * metadonnees TypeORM, ce qui creerait un ecart entre entites et schema.
 */
@Index('idx_user_consents_etat_courant', ['userId', 'consentType', 'grantedAt'])
export class UserConsent {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  public userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_user_consents_user' })
  public user!: User;

  @Column({
    name: 'consent_type',
    type: 'enum',
    enum: ConsentType,
    enumName: CONSENT_TYPE_ENUM_NAME,
  })
  public consentType!: ConsentType;

  /** `false` est une information aussi importante que `true` : c'est la trace
   *  d'un refus, opposable. */
  @Column({ name: 'is_granted', type: 'boolean' })
  public isGranted!: boolean;

  /** Date de l'acte, quel qu'il soit - octroi comme refus. Le nom vient du
   *  cahier des charges §5.4 et est conserve tel quel. */
  @Column({ name: 'granted_at', type: 'timestamptz', default: () => 'now()' })
  public grantedAt!: Date;

  /**
   * Conserve parce que le §5.4 l'exige, mais **toujours egal a `granted_at`** :
   * une ligne n'etant jamais modifiee, il n'existe pas de date de modification.
   *
   * Ce n'est volontairement pas un `@UpdateDateColumn` : TypeORM y ecrirait
   * lors d'un `save()` sur une entite existante, c'est-a-dire lors d'un
   * `UPDATE` - que le declencheur refuse de toute facon.
   */
  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'now()' })
  public updatedAt!: Date;
}
