import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import {
  type NumericString,
  PRECISION_ABSOLUTE,
  PRECISION_CONFIDENCE,
} from '../../../database/numeric.js';
import { FoodItem } from '../../food/entities/food-item.entity.js';
import { AiAnalysis } from './ai-analysis.entity.js';

/**
 * Un aliment que le moteur d'IA **croit** avoir reconnu sur une photo.
 *
 * ## Resultat brut, non confirme
 *
 * Aucune colonne de cette table n'alimente `daily_summaries`. C'est l'interdit
 * du §5.19, et il est respecte structurellement : le recalcul du resume
 * quotidien lit `meal_items`, pas cette table.
 *
 * Le parcours attendu est : l'utilisateur relit ces detections, les corrige,
 * puis les valide ; la validation cree des lignes dans `meal_items`. Les lignes
 * de `detected_foods` restent telles quelles, comme trace de ce que le moteur
 * avait propose - y compris quand l'utilisateur l'a corrige.
 *
 * ## Pourquoi `food_item_id` est nullable, et en SET NULL
 *
 * La correspondance au catalogue est **facultative** (§5.13) : le moteur peut
 * nommer « gratin dauphinois » sans qu'une fiche existe. Refuser la detection
 * dans ce cas ferait perdre une information utile a l'utilisateur, qui peut
 * toujours la rattacher lui-meme.
 *
 * `ON DELETE SET NULL`, et non `RESTRICT` comme dans `meal_items` :
 * contrairement a une ligne de repas confirmee, une detection n'est pas un fait
 * historique de consommation. Perdre son lien au catalogue est acceptable ;
 * bloquer le nettoyage du catalogue a cause d'une detection jamais validee ne
 * le serait pas.
 */
@Entity({ name: 'detected_foods' })
@Index('idx_detected_foods_analysis', ['analysisId'])
@Check('ck_detected_foods_confidence_score', 'confidence_score >= 0 AND confidence_score <= 1')
@Check(
  'ck_detected_foods_estimated_quantity_g',
  'estimated_quantity_g IS NULL OR (estimated_quantity_g > 0 AND estimated_quantity_g <= 20000)',
)
export class DetectedFood {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'analysis_id', type: 'uuid' })
  public analysisId!: string;

  /** `CASCADE` : une detection sans son analyse n'est pas interpretable - on ne
   *  saurait plus quel modele l'a produite. */
  @ManyToOne(() => AiAnalysis, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'analysis_id', foreignKeyConstraintName: 'fk_detected_foods_analysis' })
  public analysis!: AiAnalysis;

  @Column({ name: 'food_item_id', type: 'uuid', nullable: true })
  public foodItemId!: string | null;

  @ManyToOne(() => FoodItem, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'food_item_id', foreignKeyConstraintName: 'fk_detected_foods_food_item' })
  public foodItem!: FoodItem | null;

  /** Ce que le moteur a nomme, conserve meme sans correspondance au catalogue.
   *  C'est la colonne qui rend une detection non rattachee exploitable. */
  @Column({ name: 'detected_name', type: 'text' })
  public detectedName!: string;

  /** Confiance de cette detection precise, entre 0 et 1. NOT NULL : une
   *  detection sans score ne peut pas etre presentee honnetement a
   *  l'utilisateur, qui doit savoir a quel point elle est sure. */
  @Column({ name: 'confidence_score', type: 'numeric', ...PRECISION_CONFIDENCE })
  public confidenceScore!: NumericString;

  /** Quantite estimee par le moteur, en grammes. Nullable : estimer un poids a
   *  partir d'une photo est bien moins fiable que reconnaitre un aliment, et un
   *  moteur peut legitimement s'en abstenir. */
  @Column({
    name: 'estimated_quantity_g',
    type: 'numeric',
    ...PRECISION_ABSOLUTE,
    nullable: true,
  })
  public estimatedQuantityG!: NumericString | null;

  /** Zone de l'image, `{ x, y, width, height }`. En `jsonb` et non en quatre
   *  colonnes : la forme depend du moteur, et l'application n'a pas a calculer
   *  dessus en base. Nullable, un moteur de classification pure n'en
   *  produisant pas. */
  @Column({ name: 'bounding_box', type: 'jsonb', nullable: true })
  public boundingBox!: Record<string, unknown> | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
