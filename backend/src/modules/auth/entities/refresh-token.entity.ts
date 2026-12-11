import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { User } from '../../users/entities/user.entity.js';
import {
  REFRESH_TOKEN_REVOCATION_REASON_ENUM_NAME,
  RefreshTokenRevocationReason,
} from '../auth.enums.js';

/**
 * Jeton de rafraichissement : **21e table du projet**, ajoutee a l'etape 4.
 *
 * ## Pourquoi une table, alors que le cahier des charges n'en prevoit pas
 *
 * Le §4 du plan exige « refresh tokens » ET « deconnexion ». Les deux ensemble
 * imposent un etat cote serveur : un jeton purement autoporte (JWT) ne peut pas
 * etre revoque. Une deconnexion se contenterait alors d'effacer la copie du
 * client, et un jeton derobe resterait valide jusqu'a son expiration - trente
 * jours, sur une application qui manipule des donnees de sante.
 *
 * Cette table rend la deconnexion reelle : elle devient une ligne marquee
 * revoquee, verifiee a chaque rafraichissement.
 *
 * Aucune table du §5 n'a ete supprimee, fusionnee ni renommee. C'est un ajout,
 * et il est reversible par une migration.
 *
 * ## Le jeton n'est pas stocke : seule son empreinte l'est
 *
 * `token_hash` contient le SHA-256 du jeton, jamais le jeton lui-meme. Une
 * copie de la base ne permet donc pas de se connecter aux comptes.
 *
 * **Pourquoi SHA-256 et non argon2id**, alors que les mots de passe utilisent
 * argon2id : les deux secrets n'ont pas la meme nature.
 *
 *  - Un mot de passe a une entropie FAIBLE et devinable. Il faut donc un
 *    calcul volontairement lent et sale, pour qu'une attaque par dictionnaire
 *    coute cher.
 *  - Un jeton de rafraichissement est tire de 256 bits aleatoires. Il n'y a
 *    rien a deviner : aucun dictionnaire ne l'atteint. Le ralentir n'apporte
 *    rien.
 *
 * Et surtout, argon2id est **salé**, donc non deterministe : deux empreintes du
 * meme jeton diffèrent. Retrouver une ligne exigerait de comparer le jeton a
 * TOUTES les lignes de la table, une par une. SHA-256 permet une recherche par
 * index unique, en une seule lecture.
 *
 * ## Rotation et detection de reutilisation
 *
 * Chaque rafraichissement consomme le jeton presente (`revoked_at` renseigne,
 * raison `rotated`) et en emet un nouveau dans la MEME lignee (`family_id`).
 *
 * Si un jeton deja consomme est represente, c'est qu'il en existe deux
 * detenteurs. L'application revoque alors **toute la lignee** : le voleur et la
 * victime sont deconnectes, ce qui est preferable a laisser l'un des deux
 * garder un acces. Voir `TokenService`.
 *
 * ## Donnees volontairement ABSENTES
 *
 * Ni adresse IP, ni `User-Agent`. Les deux sont des donnees personnelles au
 * sens du §9, et elles ne sont indispensables a aucune des fonctions demandees.
 * Les collecter « au cas ou » reviendrait a constituer un journal de
 * deplacements de l'utilisateur. Si une liste d'appareils connectes est
 * demandee plus tard, ce sera une decision explicite.
 */
@Entity({ name: 'refresh_tokens' })
// Recherche du jeton presente : une lecture par index unique.
@Index('refresh_tokens_token_hash_unique', ['tokenHash'], { unique: true })
// Revocation de tous les jetons d'un compte (effacement, changement de mot de
// passe) et de toute une lignee (reutilisation detectee).
@Index('idx_refresh_tokens_user', ['userId'])
@Index('idx_refresh_tokens_family', ['familyId'])
// Index PARTIEL : les jetons actifs sont une poignee par utilisateur, alors que
// la table grossit indefiniment. Compter les sessions ouvertes ne doit pas
// couter un parcours de tout l'historique.
@Index('idx_refresh_tokens_actifs', ['userId'], { where: 'revoked_at IS NULL' })
// Un jeton revoque porte forcement une raison, et un jeton actif n'en porte
// aucune. Sans cette contrainte, une revocation sans motif serait possible et
// rendrait l'analyse d'un incident impossible.
@Check(
  'ck_refresh_tokens_revocation_coherente',
  '(revoked_at IS NULL AND revoked_reason IS NULL) OR (revoked_at IS NOT NULL AND revoked_reason IS NOT NULL)',
)
// Un jeton qui expire avant d'avoir ete cree signale une erreur de calcul de
// duree de vie, pas une donnee valide.
@Check('ck_refresh_tokens_expiration', 'expires_at > created_at')
export class RefreshToken {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  public userId!: string;

  /** `CASCADE` : l'effacement d'un compte emporte ses jetons. Sans cela, des
   *  empreintes survivraient a leur proprietaire. */
  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_refresh_tokens_user' })
  public user!: User;

  /**
   * Identifiant de la **lignee** : tous les jetons issus d'une meme connexion
   * le partagent, de la connexion initiale au dernier rafraichissement.
   *
   * Il n'y a volontairement pas de cle etrangere vers un premier jeton : la
   * lignee doit survivre a la suppression de ses maillons. C'est un simple
   * regroupement, et c'est suffisant pour tout revoquer d'un coup.
   */
  @Column({ name: 'family_id', type: 'uuid' })
  public familyId!: string;

  /** SHA-256 du jeton, en hexadecimal (64 caracteres). Voir le commentaire de
   *  classe pour le choix de l'algorithme. */
  @Column({ name: 'token_hash', type: 'text' })
  public tokenHash!: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  public expiresAt!: Date;

  /** Nul tant que le jeton est utilisable. Un jeton n'est jamais supprime :
   *  l'historique des revocations est ce qui permet de detecter un vol. */
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  public revokedAt!: Date | null;

  @Column({
    name: 'revoked_reason',
    type: 'enum',
    enum: RefreshTokenRevocationReason,
    enumName: REFRESH_TOKEN_REVOCATION_REASON_ENUM_NAME,
    nullable: true,
  })
  public revokedReason!: RefreshTokenRevocationReason | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
