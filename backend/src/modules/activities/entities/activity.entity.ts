import { Column, CreateDateColumn, Entity, Unique } from 'typeorm';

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

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
