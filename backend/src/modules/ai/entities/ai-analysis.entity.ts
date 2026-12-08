import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { type NumericString, PRECISION_CONFIDENCE } from '../../../database/numeric.js';
import { Meal } from '../../meals/entities/meal.entity.js';
import { MealImage } from '../../meals/entities/meal-image.entity.js';
import { ANALYSIS_STATUS_ENUM_NAME, AnalysisStatus } from '../ai.enums.js';

/**
 * Une execution du moteur d'analyse d'image sur une photo de repas.
 *
 * Une ligne par **tentative** : une reanalyse cree une nouvelle ligne et
 * conserve la precedente, ce qui rend l'historique des traitements lisible
 * (§5.12).
 *
 * ## Coherence image / repas : garantie par la base
 *
 * La table porte deux references, `meal_image_id` (la reference principale) et
 * `meal_id` (une reference de confort, qui evite une jointure a chaque
 * lecture). Rien n'empeche a priori qu'elles designent deux repas differents.
 *
 * La migration initiale pose donc une **cle etrangere composite** :
 *
 *     FOREIGN KEY (meal_image_id, meal_id)
 *       REFERENCES meal_images (id, meal_id) ON DELETE CASCADE
 *
 * Verifie a l'etape 3 : une insertion coherente est acceptee, une insertion
 * incoherente est **refusee par PostgreSQL**, avec le couple fautif en detail.
 *
 * C'est plus solide qu'une validation faite dans une transaction applicative :
 * la garantie tient aussi pour une requete ecrite a la main, un script d'import
 * ou une migration future. Aucun chemin d'ecriture ne la contourne.
 *
 * TypeORM ne sait pas declarer une cle etrangere composite ; les deux relations
 * ci-dessous sont donc marquees `createForeignKeyConstraints: false` - elles
 * servent uniquement a la navigation - et la contrainte reelle vit dans la
 * migration. `test/schema.e2e-spec.ts` verifie sa presence.
 *
 * ## Protection contre les traitements en double
 *
 * Le §8 du cahier des charges l'exige. Elle est obtenue par un index unique
 * **partiel** cree par la migration :
 *
 *     CREATE UNIQUE INDEX ai_analyses_une_seule_en_cours
 *       ON ai_analyses (meal_image_id)
 *       WHERE status IN ('pending', 'processing');
 *
 * Une seule analyse *en cours* par image. Une fois l'analyse `completed` ou
 * `failed`, elle quitte l'index et une nouvelle ligne devient possible : la
 * reanalyse reste donc permise, et seul le double traitement simultane est
 * bloque.
 */
@Entity({ name: 'ai_analyses' })
@Index('idx_ai_analyses_meal_image', ['mealImageId'])
@Index('idx_ai_analyses_meal', ['mealId'])
@Index('ai_analyses_une_seule_en_cours', ['mealImageId'], {
  unique: true,
  where: "status IN ('pending', 'processing')",
})
/**
 * Coherence du cycle de vie, verifiee par la base :
 *  - un etat non terminal n'a pas de date de fin ;
 *  - un etat terminal en a forcement une ;
 *  - un echec est forcement motive.
 *
 * Sans ce CHECK, une analyse `failed` sans `error_message` serait un echec
 * muet, impossible a diagnostiquer, et une analyse `completed` sans date
 * rendrait tout suivi de duree faux.
 */
@Check(
  'ck_ai_analyses_cycle_de_vie',
  `(status IN ('pending', 'processing') AND analyzed_at IS NULL)
   OR (status = 'completed' AND analyzed_at IS NOT NULL)
   OR (status = 'failed' AND analyzed_at IS NOT NULL AND error_message IS NOT NULL)`,
)
@Check(
  'ck_ai_analyses_confidence_score',
  'confidence_score IS NULL OR (confidence_score >= 0 AND confidence_score <= 1)',
)
export class AiAnalysis {
  @PrimaryUuidColumn()
  public id!: string;

  /** Reference de confort vers le repas. Contrainte par la cle etrangere
   *  composite : voir le commentaire de classe. */
  @Column({ name: 'meal_id', type: 'uuid' })
  public mealId!: string;

  @ManyToOne(() => Meal, { nullable: false, createForeignKeyConstraints: false })
  @JoinColumn({ name: 'meal_id' })
  public meal!: Meal;

  /** Reference principale : l'image analysee. */
  @Column({ name: 'meal_image_id', type: 'uuid' })
  public mealImageId!: string;

  @ManyToOne(() => MealImage, { nullable: false, createForeignKeyConstraints: false })
  @JoinColumn({ name: 'meal_image_id' })
  public mealImage!: MealImage;

  /**
   * Identite du moteur ayant produit le resultat.
   *
   * `model_name` et `model_version` sont NOT NULL et separes pour une raison de
   * tracabilite exigee au §8 : quand le moteur change, les scores de confiance
   * ne sont plus comparables. Sans ces deux colonnes, il serait impossible de
   * savoir qu'une baisse de qualite vient d'un changement de modele.
   *
   * A l'etape 8, le fournisseur simule remplira ces colonnes avec son propre
   * nom - il ne doit jamais se faire passer pour un moteur reel.
   */
  @Column({ name: 'model_name', type: 'text' })
  public modelName!: string;

  @Column({ name: 'model_version', type: 'text' })
  public modelVersion!: string;

  @Column({
    name: 'status',
    type: 'enum',
    enum: AnalysisStatus,
    enumName: ANALYSIS_STATUS_ENUM_NAME,
    default: AnalysisStatus.Pending,
  })
  public status!: AnalysisStatus;

  /** Confiance globale du moteur, entre 0 et 1 au milli pres. Nulle tant que
   *  l'analyse n'est pas terminee - d'ou la colonne nullable. */
  @Column({
    name: 'confidence_score',
    type: 'numeric',
    ...PRECISION_CONFIDENCE,
    nullable: true,
  })
  public confidenceScore!: NumericString | null;

  /**
   * Reponse structuree du moteur, telle que recue, en `jsonb`.
   *
   * `jsonb` et non `json` : la forme binaire est normalisee, deduplique les
   * cles et permet d'indexer le contenu si un besoin apparait. Conserver la
   * reponse brute permet de rejouer une interpretation sans redemander
   * l'analyse, et de diagnostiquer un ecart entre ce que le moteur a renvoye et
   * ce que l'application en a tire.
   *
   * Cette colonne n'est **pas** une source de statistiques : seules les lignes
   * de `meal_items`, confirmees, le sont.
   */
  @Column({ name: 'result_summary', type: 'jsonb', nullable: true })
  public resultSummary!: Record<string, unknown> | null;

  /** Renseigne si et seulement si `status = 'failed'` - impose par le CHECK de
   *  cycle de vie. */
  @Column({ name: 'error_message', type: 'text', nullable: true })
  public errorMessage!: string | null;

  /** Date de fin de traitement, succes ou echec. Nulle tant que l'analyse
   *  n'est pas terminee - impose par le CHECK de cycle de vie. */
  @Column({ name: 'analyzed_at', type: 'timestamptz', nullable: true })
  public analyzedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
