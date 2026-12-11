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
import { type NumericString, PRECISION_ABSOLUTE } from '../../../database/numeric.js';
import { FoodItem } from '../../food/entities/food-item.entity.js';
import { Meal } from './meal.entity.js';

/**
 * Aliment **confirme par l'utilisateur** dans un repas, avec sa quantite et ses
 * valeurs nutritionnelles figees.
 *
 * ## Frontiere essentielle : `meal_items` n'est pas `detected_foods`
 *
 * `detected_foods` contient ce que le moteur d'IA croit avoir vu.
 * `meal_items` contient ce que l'utilisateur a **valide**. Seule cette table
 * alimente les statistiques.
 *
 * Deux tables distinctes plutot qu'un drapeau `is_confirmed` sur une table
 * unique : un drapeau se coche par erreur dans une requete de masse, alors
 * qu'un transfert d'une table a l'autre est un acte explicite, visible dans le
 * code et dans les journaux.
 *
 * ## Pourquoi les cinq valeurs nutritionnelles sont dupliquees
 *
 * Elles ne sont **pas** recalculees a la lecture depuis `food_items`. Si la
 * fiche d'un aliment du catalogue est corrigee demain, l'historique de
 * l'utilisateur ne doit pas changer retroactivement : ce qu'il a mange hier
 * reste ce qu'il a mange hier. C'est l'exigence d'instantane du §5.10.
 *
 * C'est aussi la raison du `ON DELETE RESTRICT` sur `food_item_id` : meme avec
 * les valeurs recopiees, perdre le lien vers la fiche d'origine rendrait
 * l'historique inverifiable.
 *
 * ## Calcul applique a la confirmation (§7.6)
 *
 *     valeur = round(quantity_g / 100 * valeur_pour_100g, 2)
 *
 * Execute **par PostgreSQL**, dans la requete d'insertion, et non en
 * TypeScript : voir `database/numeric.ts`. Verifie a l'etape 3 : 180 g de
 * poulet a 239 kcal/100 g donnent exactement 430,20 kcal.
 */
@Entity({ name: 'meal_items' })
@Index('idx_meal_items_meal', ['mealId'])
// Une quantite nulle n'est pas un aliment consomme ; 20 kg borne l'erreur de
// saisie tout en restant au-dela de tout repas reel.
@Check('ck_meal_items_quantity_g', 'quantity_g > 0 AND quantity_g <= 20000')
// Les valeurs absolues sont des resultats de calcul : elles ne peuvent pas etre
// negatives. Elles ne sont pas bornees par le haut, la borne venant de
// `quantity_g` et des CHECK de `food_items`.
@Check('ck_meal_items_calories', 'calories >= 0')
@Check('ck_meal_items_proteins', 'proteins >= 0')
@Check('ck_meal_items_carbohydrates', 'carbohydrates >= 0')
@Check('ck_meal_items_fats', 'fats >= 0')
@Check('ck_meal_items_fiber', 'fiber >= 0')
export class MealItem {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'meal_id', type: 'uuid' })
  public mealId!: string;

  /** `CASCADE` : une ligne de repas n'a aucun sens sans son repas. */
  @ManyToOne(() => Meal, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'meal_id', foreignKeyConstraintName: 'fk_meal_items_meal' })
  public meal!: Meal;

  @Column({ name: 'food_item_id', type: 'uuid' })
  public foodItemId!: string;

  /**
   * `ON DELETE RESTRICT` : **protege l'historique nutritionnel de
   * l'utilisateur**. PostgreSQL refusera de supprimer du catalogue un aliment
   * deja consomme par quelqu'un. Retirer un aliment du catalogue devient donc
   * une operation qui se remarque, au lieu de trouer des resumes quotidiens
   * deja calcules.
   */
  @ManyToOne(() => FoodItem, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'food_item_id', foreignKeyConstraintName: 'fk_meal_items_food_item' })
  public foodItem!: FoodItem;

  /** Quantite consommee, en grammes. Entree du calcul du §7.6. */
  @Column({ name: 'quantity_g', type: 'numeric', ...PRECISION_ABSOLUTE })
  public quantityG!: NumericString;

  /** Valeurs absolues figees pour cette ligne. Voir le commentaire de classe :
   *  ce sont des instantanes, jamais recalcules a la lecture. */
  @Column({ name: 'calories', type: 'numeric', ...PRECISION_ABSOLUTE })
  public calories!: NumericString;

  @Column({ name: 'proteins', type: 'numeric', ...PRECISION_ABSOLUTE })
  public proteins!: NumericString;

  @Column({ name: 'carbohydrates', type: 'numeric', ...PRECISION_ABSOLUTE })
  public carbohydrates!: NumericString;

  @Column({ name: 'fats', type: 'numeric', ...PRECISION_ABSOLUTE })
  public fats!: NumericString;

  /**
   * Fibres de cette ligne, **facultatives** depuis le 2026-12-11.
   *
   * Elle est CALCULEE depuis `food_items.fiber_per_100g`, devenue facultative :
   * `round(quantity_g / 100 * fiber_per_100g, 2)` rend `NULL` quand la source
   * est `NULL`. Garder la colonne obligatoire aurait rendu impossible l'ajout
   * de tout aliment sans fibre renseignee, avec une erreur 500 a la clef.
   *
   * `NULL` se lit « non renseignee », jamais « zero ».
   */
  @Column({ name: 'fiber', type: 'numeric', nullable: true, ...PRECISION_ABSOLUTE })
  public fiber!: NumericString | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  public updatedAt!: Date;
}
