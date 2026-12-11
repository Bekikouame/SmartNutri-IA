import { Check, Column, CreateDateColumn, Entity, Unique } from 'typeorm';

import type { NumericString } from '../../../database/numeric.js';
import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { INTENSITY_ENUM_NAME, Intensity } from '../activities.enums.js';

/**
 * Activite physique de reference (marche, course, natation...).
 *
 * Donnee de **reference** partagee, sans `user_id` : comme `food_categories`,
 * elle n'est pas concernee par le cloisonnement du §9.
 *
 * La relation vers `activity_sessions` est en `ON DELETE RESTRICT`, pour la
 * meme raison que `food_items` vers `meal_items` : supprimer une activite du
 * catalogue ne doit pas trouer l'historique d'un utilisateur.
 */
@Entity({ name: 'activities' })
// Bornes du Compendium of Physical Activities : le repos complet vaut 1 par
// definition, et les efforts les plus intenses mesures plafonnent vers 23.
@Check('ck_activities_met', 'met IS NULL OR (met >= 1 AND met <= 25)')
@Unique('activities_name_unique', ['name'])
export class Activity {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'name', type: 'text' })
  public name!: string;

  @Column({ name: 'description', type: 'text', nullable: true })
  public description!: string | null;

  /**
   * Regroupement libre (cardio, renforcement, souplesse...).
   *
   * Texte et non enumeration ni table dediee : le cahier des charges §5.14 ne
   * fixe pas de liste, et creer un type enum qu'il faudrait modifier par
   * migration a chaque ajout de categorie serait disproportionne pour une
   * donnee de reference saisie par l'equipe.
   */
  @Column({ name: 'category', type: 'text' })
  public category!: string;

  /** Intensite de reference, entree du calcul d'estimation des calories. Ce
   *  n'est jamais une mesure (§5.15). */
  @Column({
    name: 'intensity',
    type: 'enum',
    enum: Intensity,
    enumName: INTENSITY_ENUM_NAME,
  })
  public intensity!: Intensity;

  /**
   * MET propre a cette activite, ou `null`.
   *
   * ## CE QUE LA COLONNE AMELIORE
   *
   * L'estimation des calories de l'etape 9 vaut `MET x poids x heures`, avec
   * un MET **representant de bande** : 2,5 / 4,5 / 7,0 pour les trois
   * intensites. Le Compendium of Physical Activities donne des valeurs par
   * activite - la marche rapide n'a pas le MET du yoga, meme si les deux sont
   * « moderes ». D-020 nommait ce point « la premiere source d'imprecision ».
   *
   * ## POURQUOI NULLABLE
   *
   * Une activite sans MET propre garde le representant de sa bande. La colonne
   * ameliore sans rien casser, et une valeur absente n'est **pas inventee** :
   * mettre 4,5 partout reviendrait a pretendre connaitre ce qu'on ignore.
   */
  @Column({ name: 'met', type: 'numeric', precision: 4, scale: 2, nullable: true })
  public met!: NumericString | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
