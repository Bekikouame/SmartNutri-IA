import { Check, Column, CreateDateColumn, Entity, UpdateDateColumn } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { USER_STATUS_ENUM_NAME, UserStatus } from '../users.enums.js';

/**
 * Compte utilisateur : la racine de toutes les donnees personnelles.
 *
 * Toutes les tables rattachees a cette entite le sont en `ON DELETE CASCADE`,
 * ce qui rend le droit a l'effacement realisable en une seule instruction
 * (voir la migration initiale et `docs/modele-de-donnees.md` §5).
 *
 * ## Regle de securite portee par cette classe
 *
 * `password_hash` est declare `select: false`. Consequence concrete : un
 * `repository.find()` ne ramene **pas** cette colonne, et elle ne peut donc pas
 * se retrouver par accident dans une reponse HTTP. La verification du mot de
 * passe devra la demander explicitement
 * (`createQueryBuilder().addSelect('user.password_hash')`), ce qui rend chaque
 * acces visible a la relecture du code.
 *
 * C'est l'interdit du §9 du cahier des charges : « Ne renvoie jamais
 * password_hash dans les reponses API. » La protection est ici structurelle et
 * non pas confiee a la vigilance de chaque DTO.
 */
@Entity({ name: 'users' })
// Garde-fou de dernier recours : refuse une adresse sans @ ou sans point dans
// le domaine. La validation fine (longueur, caracteres autorises) reste dans le
// DTO. Le but n'est pas de valider un e-mail - aucune regex ne le fait - mais
// d'empecher qu'une chaine manifestement invalide entre par un script.
@Check('ck_users_email_format', "email ~ '^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$'")
export class User {
  @PrimaryUuidColumn()
  public id!: string;

  /**
   * Adresse e-mail, identifiant de connexion.
   *
   * L'unicite n'est **pas** declaree ici mais par un index unique
   * **fonctionnel** sur `lower(email)`, cree par la migration initiale :
   * `alice@example.com` et `Alice@Example.com` doivent designer le meme compte.
   * Un simple `unique: true` sur la colonne laisserait creer les deux.
   *
   * TypeORM ne sait pas exprimer un index sur une expression ; la declaration
   * vit donc uniquement dans la migration. Le test
   * `test/schema.e2e-spec.ts` verifie sa presence pour que l'ecart ne passe
   * pas inapercu.
   */
  @Column({ name: 'email', type: 'text' })
  public email!: string;

  /** Empreinte Argon2id du mot de passe. Jamais renvoyee : voir le
   *  commentaire de classe. */
  @Column({ name: 'password_hash', type: 'text', select: false })
  public passwordHash!: string;

  @Column({
    name: 'status',
    type: 'enum',
    enum: UserStatus,
    enumName: USER_STATUS_ENUM_NAME,
    default: UserStatus.PendingVerification,
  })
  public status!: UserStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  public updatedAt!: Date;
}
