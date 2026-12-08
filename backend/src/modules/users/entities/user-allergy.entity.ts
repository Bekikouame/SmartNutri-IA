import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  UpdateDateColumn,
} from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { ALLERGY_SEVERITY_ENUM_NAME, AllergySeverity } from '../users.enums.js';
import { User } from './user.entity.js';

/**
 * Allergie ou intolerance declaree par l'utilisateur.
 *
 * ## Donnee de sante : traitement particulier
 *
 * Le §9 du cahier des charges impose de proteger ces lignes. Deux consequences
 * portees par le schema :
 *
 * 1. **Pas de doublon deguise par la casse.** La migration cree un index
 *    unique sur `(user_id, lower(allergy_name))`. « Arachide » et « arachide »
 *    ne peuvent pas coexister. Ce n'est pas de la cosmetique : une allergie
 *    presente en deux exemplaires, dont un seul serait corrige ou supprime,
 *    affaiblirait les alertes de l'etape 10.
 * 2. **Jamais de reponse rassurante deduite d'une absence.** Le §9 est
 *    explicite : « Une simple detection visuelle ne suffit jamais a confirmer
 *    l'absence d'allergenes. » Cette table permet d'**alerter**, jamais de
 *    certifier qu'un repas est sans danger. La regle vaudra pour le code de
 *    l'etape 10 ; elle est rappelee ici parce que c'est la table qui la porte.
 */
@Entity({ name: 'user_allergies' })
@Index('idx_user_allergies_user', ['userId'])
// Un nom vide rendrait l'alerte inutilisable ; 100 caracteres suffisent
// largement pour un allergene et bornent la place prise par un champ libre.
@Check('ck_user_allergies_nom', 'length(allergy_name) BETWEEN 1 AND 100')
export class UserAllergy {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  public userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_user_allergies_user' })
  public user!: User;

  /**
   * Texte libre et non reference vers une table d'allergenes.
   *
   * Choix assume : une liste fermee d'allergenes serait toujours incomplete, et
   * un utilisateur qui ne peut pas declarer son allergie est moins bien protege
   * qu'un utilisateur qui la declare avec un libelle imparfait. La
   * normalisation eventuelle viendra apres, sans perdre la saisie d'origine.
   */
  @Column({ name: 'allergy_name', type: 'text' })
  public allergyName!: string;

  @Column({
    name: 'severity',
    type: 'enum',
    enum: AllergySeverity,
    enumName: ALLERGY_SEVERITY_ENUM_NAME,
  })
  public severity!: AllergySeverity;

  @Column({ name: 'notes', type: 'text', nullable: true })
  public notes!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  public updatedAt!: Date;
}
