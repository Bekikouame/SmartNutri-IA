import { Column, CreateDateColumn, Entity, Unique } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';

/**
 * Categorie du catalogue alimentaire (fruits, viandes, feculents...).
 *
 * Donnee de **reference**, partagee par tous les utilisateurs : elle n'a pas de
 * `user_id` et n'est donc pas concernee par les regles de cloisonnement du §9.
 *
 * Pas de `updated_at` : le cahier des charges §5.7 ne liste que `created_at`
 * pour cette table, et une categorie est un libelle stable.
 *
 * La relation vers `food_items` est en `ON DELETE RESTRICT` : supprimer une
 * categorie ne doit pas detruire les aliments qu'elle classe. Voir
 * `food-item.entity.ts`.
 */
@Entity({ name: 'food_categories' })
@Unique('food_categories_name_unique', ['name'])
export class FoodCategory {
  @PrimaryUuidColumn()
  public id!: string;

  /** Unicite simple, sensible a la casse. Contrairement a `food_items.name`,
   *  il n'y a pas de source externe susceptible d'introduire des variantes de
   *  casse : les categories sont saisies par l'equipe. */
  @Column({ name: 'name', type: 'text' })
  public name!: string;

  @Column({ name: 'description', type: 'text', nullable: true })
  public description!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
