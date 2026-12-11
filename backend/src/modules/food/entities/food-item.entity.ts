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
import { type NumericString, PRECISION_PER_100G } from '../../../database/numeric.js';
import { FoodCategory } from './food-category.entity.js';

/**
 * Fiche d'un aliment du catalogue : valeurs nutritionnelles **pour 100 g**.
 *
 * ## Deux index crees uniquement par la migration
 *
 * 1. `UNIQUE (lower(name), source)` : le meme aliment peut exister dans deux
 *    referentiels (CIQUAL et USDA ne donnent pas les memes valeurs), mais pas
 *    deux fois dans le meme. L'unicite porte sur `lower(name)` pour qu'une
 *    difference de casse ne cree pas un doublon.
 * 2. `GIN (name gin_trgm_ops)` : recherche par fragment pour l'etape 6. Sans
 *    cet index, un `name ILIKE '%poul%'` impose un parcours complet de la
 *    table. L'extension `pg_trgm` est activee par la migration initiale.
 *
 * Ni une expression ni une classe d'operateurs ne sont exprimables dans les
 * metadonnees TypeORM ; ces deux index vivent donc dans la migration seule, et
 * `test/schema.e2e-spec.ts` verifie leur presence.
 *
 * ## Contrainte volontairement absente
 *
 * `CHECK (proteins + carbohydrates + fats <= 100)` n'est **pas** pose. Les
 * valeurs d'un referentiel officiel ne somment pas a 100 (eau, cendres,
 * arrondis), et certaines les depassent legerement. La contrainte rendrait des
 * donnees officielles inintegrables, ce qui est un defaut plus grave que
 * l'absence de controle. Coherent avec le §5.8 : les valeurs d'un catalogue ne
 * sont pas universelles.
 */
@Entity({ name: 'food_items' })
@Index('idx_food_items_category', ['categoryId'])
// Plafond a 1000 kcal/100 g : au-dela, seule une huile pure approcherait la
// valeur (environ 900), donc une saisie plus haute est une erreur.
@Check('ck_food_items_calories', 'calories_per_100g >= 0 AND calories_per_100g <= 1000')
// Les macronutriments sont des grammes pour 100 g : ils ne peuvent pas depasser
// 100 individuellement.
@Check('ck_food_items_proteins', 'proteins_per_100g >= 0 AND proteins_per_100g <= 100')
@Check(
  'ck_food_items_carbohydrates',
  'carbohydrates_per_100g >= 0 AND carbohydrates_per_100g <= 100',
)
@Check('ck_food_items_fats', 'fats_per_100g >= 0 AND fats_per_100g <= 100')
@Check('ck_food_items_fiber', 'fiber_per_100g >= 0 AND fiber_per_100g <= 100')
export class FoodItem {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'category_id', type: 'uuid' })
  public categoryId!: string;

  /**
   * `ON DELETE RESTRICT` : PostgreSQL refuse de supprimer une categorie encore
   * utilisee. Le choix est volontairement genant - il force a reclasser les
   * aliments avant de supprimer une categorie, plutot que de les perdre
   * silencieusement.
   */
  @ManyToOne(() => FoodCategory, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'category_id', foreignKeyConstraintName: 'fk_food_items_category' })
  public category!: FoodCategory;

  @Column({ name: 'name', type: 'text' })
  public name!: string;

  @Column({ name: 'description', type: 'text', nullable: true })
  public description!: string | null;

  /** Toutes les valeurs suivantes sont exprimees POUR 100 g et sont des
   *  `NumericString` : aucune arithmetique en TypeScript. Le calcul du §7.6 est
   *  fait par PostgreSQL au moment de la confirmation du repas. */
  @Column({ name: 'calories_per_100g', type: 'numeric', ...PRECISION_PER_100G })
  public caloriesPer100g!: NumericString;

  @Column({ name: 'proteins_per_100g', type: 'numeric', ...PRECISION_PER_100G })
  public proteinsPer100g!: NumericString;

  @Column({ name: 'carbohydrates_per_100g', type: 'numeric', ...PRECISION_PER_100G })
  public carbohydratesPer100g!: NumericString;

  @Column({ name: 'fats_per_100g', type: 'numeric', ...PRECISION_PER_100G })
  public fatsPer100g!: NumericString;

  /**
   * Fibres pour 100 g, **facultatives**.
   *
   * ## POURQUOI `NULL` EST AUTORISE DEPUIS LE 2026-12-11
   *
   * Mesure sur Open Food Facts : 60 % des produits portent les quatre autres
   * valeurs mais pas la fibre. Les deux conduites possibles etaient mauvaises -
   * ecrire 0 inventerait une valeur nutritionnelle, et rejeter la fiche
   * perdrait ses calories, ses macronutriments ET ses allergenes pour une
   * seule valeur manquante.
   *
   * `NULL` signifie « non renseignee », et le client doit l'afficher ainsi.
   * Surtout pas « 0 g » : un fromage sans fibre renseignee n'est pas un fromage
   * sans fibres.
   */
  @Column({ name: 'fiber_per_100g', type: 'numeric', nullable: true, ...PRECISION_PER_100G })
  public fiberPer100g!: NumericString | null;

  /**
   * Provenance de la donnee : `CIQUAL`, `USDA`, `saisie_manuelle`...
   *
   * NOT NULL et partie de la cle d'unicite. Une valeur nutritionnelle sans
   * provenance n'est pas verifiable, et le §5.8 demande explicitement de
   * tracer la source.
   */
  @Column({ name: 'source', type: 'text' })
  public source!: string;

  /**
   * Date a laquelle la composition en allergenes a ete renseignee et verifiee.
   *
   * ## LA COLONNE QUI EMPECHE UNE FAUSSE ASSURANCE
   *
   * `food_item_allergens` ne porte que les allergenes **declares**. Sans cette
   * colonne, deux situations opposees seraient indistinguables :
   *
   * | Lignes dans `food_item_allergens` | `allergens_reviewed_at` | Ce que l'API doit dire |
   * |---|---|---|
   * | aucune | `NULL` | « composition **inconnue** » |
   * | aucune | renseignee | « aucun allergene declare dans cette fiche » |
   * | une ou plusieurs | renseignee | la liste, avec son niveau de presence |
   *
   * Confondre les deux premieres lignes reviendrait a repondre « aucun
   * allergene » pour une fiche dont personne n'a jamais regarde la
   * composition - exactement la fausse assurance que le §9 interdit.
   *
   * Nullable, et `NULL` par defaut : toutes les fiches importees avant la
   * migration « Allergenes » sont donc declarees inconnues, ce qui est la
   * verite.
   */
  @Column({ name: 'allergens_reviewed_at', type: 'timestamptz', nullable: true })
  public allergensReviewedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  public updatedAt!: Date;
}
