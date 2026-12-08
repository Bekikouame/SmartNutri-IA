import { Check, Column, Entity, Index, JoinColumn, ManyToOne, Unique } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { IMAGE_PROCESSING_STATUS_ENUM_NAME, ImageProcessingStatus } from '../meals.enums.js';
import { Meal } from './meal.entity.js';

/** Taille maximale acceptee pour une photo de repas : 15 Mio. Au-dela, une
 *  photo de telephone a ete envoyee sans compression ; le refus est preferable
 *  a un stockage qui grossit sans limite. */
export const MEAL_IMAGE_MAX_FILE_SIZE = 15_728_640;

/** Types MIME acceptes. `image/heic` est inclus parce que c'est le format par
 *  defaut des iPhone recents. */
export const MEAL_IMAGE_ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
] as const;

/**
 * Photo rattachee a un repas.
 *
 * ## Aucune image en base
 *
 * Le §9 du cahier des charges l'interdit : « Les images ne doivent pas etre
 * stockees directement dans PostgreSQL. » Cette table ne contient donc que
 * `storage_key`, la cle de l'objet dans un stockage compatible S3. Il n'y a
 * aucune colonne `bytea`, et il ne doit jamais y en avoir.
 *
 * Consequence a traiter a l'etape 7 : la suppression d'un compte efface les
 * lignes par cascade, mais **la base ne peut pas supprimer les objets S3**.
 * L'effacement devra supprimer les objets dans la meme operation logique.
 *
 * ## Le CHECK sur `mime_type` ne remplace pas la verification des octets
 *
 * Un en-tete `Content-Type` est declare par le client, donc falsifiable. Le
 * CHECK empeche d'enregistrer une ligne annoncant un type non supporte ; il ne
 * dit rien du contenu reel du fichier. L'etape 7 devra inspecter les premiers
 * octets du fichier recu.
 */
@Entity({ name: 'meal_images' })
@Index('idx_meal_images_meal', ['mealId'])
/**
 * Cle candidate **indispensable** a la cle etrangere composite de
 * `ai_analyses`.
 *
 * PostgreSQL exige qu'une cle etrangere reference un ensemble de colonnes
 * couvert par une contrainte d'unicite. Sans ce `UNIQUE (id, meal_id)`, la
 * contrainte qui garantit qu'une analyse porte bien sur une image du bon repas
 * ne peut pas etre creee. Voir `ai-analysis.entity.ts`.
 *
 * L'unicite est par ailleurs deja impliquee par la cle primaire `id` seule ;
 * cette contrainte n'ajoute donc aucune restriction sur les donnees.
 */
@Unique('meal_images_id_meal_unique', ['id', 'mealId'])
@Unique('meal_images_storage_key_unique', ['storageKey'])
@Check(
  'ck_meal_images_mime_type',
  "mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/heic')",
)
@Check('ck_meal_images_file_size', 'file_size > 0 AND file_size <= 15728640')
export class MealImage {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'meal_id', type: 'uuid' })
  public mealId!: string;

  @ManyToOne(() => Meal, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'meal_id', foreignKeyConstraintName: 'fk_meal_images_meal' })
  public meal!: Meal;

  /**
   * Cle de l'objet dans le stockage compatible S3.
   *
   * `UNIQUE` : deux lignes ne peuvent pas designer le meme objet. Sans cette
   * contrainte, supprimer une ligne et son objet S3 casserait silencieusement
   * l'autre ligne.
   */
  @Column({ name: 'storage_key', type: 'text' })
  public storageKey!: string;

  @Column({ name: 'mime_type', type: 'text' })
  public mimeType!: string;

  /** Taille en octets, telle que mesuree a la reception - jamais telle que
   *  declaree par le client. */
  @Column({ name: 'file_size', type: 'integer' })
  public fileSize!: number;

  /**
   * Etat de traitement de la photo.
   *
   * Distinct de `ai_analyses.status` : une image peut etre stockee
   * (`uploaded`) sans qu'aucune analyse n'ait ete demandee. Les deux colonnes
   * repondent a deux questions differentes - « ou en est cette photo » et « ou
   * en est cette analyse ».
   */
  @Column({
    name: 'processing_status',
    type: 'enum',
    enum: ImageProcessingStatus,
    enumName: IMAGE_PROCESSING_STATUS_ENUM_NAME,
    default: ImageProcessingStatus.Uploaded,
  })
  public processingStatus!: ImageProcessingStatus;

  /** Le cahier des charges §5.11 liste `uploaded_at` et non `created_at` : le
   *  nom est conserve tel quel. */
  @Column({ name: 'uploaded_at', type: 'timestamptz', default: () => 'now()' })
  public uploadedAt!: Date;
}
