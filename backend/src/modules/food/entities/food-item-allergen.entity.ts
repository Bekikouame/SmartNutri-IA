import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  Unique,
} from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { ALLERGEN_PRESENCE_ENUM_NAME, AllergenPresence } from '../food.enums.js';
import { Allergen } from './allergen.entity.js';
import { FoodItem } from './food-item.entity.js';

/**
 * Composition en allergenes d'une fiche d'aliment.
 *
 * ## LE DEFAUT QUE CETTE TABLE CORRIGE
 *
 * Jusqu'ici, l'alerte d'allergie se faisait sur le **nom** de l'aliment, par
 * similarite trigramme. Mesure en SQL sur le catalogue reel :
 *
 *     word_similarity('lait', 'riz au lait')            = 1,000
 *     word_similarity('lait', 'creme fraiche epaisse')  = 0,000
 *
 * Autrement dit : une creme fraiche contient du lait, et aucune alerte ne se
 * declenchait. Le nom d'un plat ne nomme pas ses ingredients, et aucune
 * requete ne pouvait trouver une information que la base ne portait pas.
 *
 * ## UNE LIGNE PAR ALLERGENE DECLARE, ET RIEN D'AUTRE
 *
 * L'absence de ligne ne signifie **pas** « ne contient pas ». Elle signifie
 * « rien n'est declare ». C'est pour cela qu'il n'existe aucune valeur
 * « absent » dans `AllergenPresence`, et que la distinction entre « verifie,
 * aucun allergene » et « jamais renseigne » est portee ailleurs, par
 * `food_items.allergens_reviewed_at`.
 *
 * Confondre les deux donnerait une fausse assurance, que le §9 interdit :
 * « Une simple detection visuelle ne suffit jamais a confirmer l'absence
 * d'allergenes. »
 *
 * ## DEUX COMPORTEMENTS DE SUPPRESSION, DELIBEREMENT DIFFERENTS
 *
 * | Reference | Action | Pourquoi |
 * |---|---|---|
 * | `food_item_id` | **CASCADE** | La composition n'a aucun sens sans sa fiche. Supprimer l'aliment doit emporter sa composition, sinon des lignes orphelines resteraient et pourraient etre rattachees par erreur a un futur aliment. |
 * | `allergen_id` | **RESTRICT** | Supprimer « lait » de la reference alors que 400 fiches le declarent ferait disparaitre 400 alertes en silence. La base refuse. |
 *
 * ## `source` N'EST PAS DECORATIVE
 *
 * Elle dit d'ou vient l'information : `openfoodfacts`, le nom d'un fabricant,
 * une saisie manuelle. Une alerte sur la sante doit pouvoir etre remontee a sa
 * source, et une source douteuse doit pouvoir etre retiree sans toucher aux
 * autres.
 */
@Entity({ name: 'food_item_allergens' })
// L'unicite est la garantie qu'une fiche ne porte pas deux fois le meme
// allergene avec deux niveaux contradictoires - « contient » ET « peut
// contenir » du lait n'aurait aucun sens, et l'alerte dependrait de l'ordre de
// lecture.
@Unique('food_item_allergens_unique', ['foodItemId', 'allergenId'])
// Lecture la plus frequente : « quels allergenes porte cette fiche ».
@Index('idx_food_item_allergens_item', ['foodItemId'])
// Lecture inverse, pour l'alerte : « quelles fiches portent cet allergene ».
@Index('idx_food_item_allergens_allergen', ['allergenId'])
// Une source vide rendrait l'information inexploitable : une alerte sur la
// sante doit pouvoir etre remontee a son origine.
@Check('ck_food_item_allergens_source', 'length(source) BETWEEN 1 AND 120')
export class FoodItemAllergen {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'food_item_id', type: 'uuid' })
  public foodItemId!: string;

  @ManyToOne(() => FoodItem, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'food_item_id', foreignKeyConstraintName: 'fk_food_item_allergens_item' })
  public foodItem!: FoodItem;

  @Column({ name: 'allergen_id', type: 'uuid' })
  public allergenId!: string;

  @ManyToOne(() => Allergen, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'allergen_id', foreignKeyConstraintName: 'fk_food_item_allergens_allergen' })
  public allergen!: Allergen;

  @Column({
    name: 'presence',
    type: 'enum',
    enum: AllergenPresence,
    enumName: ALLERGEN_PRESENCE_ENUM_NAME,
  })
  public presence!: AllergenPresence;

  /** D'ou vient l'information : `openfoodfacts`, un fabricant, une saisie. */
  @Column({ name: 'source', type: 'text' })
  public source!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
