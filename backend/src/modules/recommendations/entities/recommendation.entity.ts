import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';
import { Meal } from '../../meals/entities/meal.entity.js';
import { User } from '../../users/entities/user.entity.js';
import {
  RECOMMENDATION_STATUS_ENUM_NAME,
  RECOMMENDATION_TYPE_ENUM_NAME,
  RecommendationStatus,
  RecommendationType,
} from '../recommendations.enums.js';

/**
 * Conseil produit pour un utilisateur.
 *
 * ## `reason` est NOT NULL, et c'est un choix
 *
 * Le cahier des charges ne l'imposait pas. La colonne porte **pourquoi** le
 * conseil a ete produit (« apport en proteines inferieur de 30 % a l'objectif
 * sur les 7 derniers jours »), separement de `content`, qui porte le texte
 * affiche.
 *
 * Raison : un conseil sans motif n'est pas verifiable. Ni l'utilisateur, ni un
 * support, ni un test ne peut dire si une recommandation est justifiee ou si
 * elle vient d'un defaut de calcul. Rendre la colonne facultative revenait a
 * autoriser des conseils opaques sur des donnees de sante.
 *
 * ## Allergies : alerter, jamais rassurer
 *
 * Le §9 impose qu'une allergie declaree soit prise en compte ici. Le moteur de
 * l'etape 10 devra donc lire `user_allergies`. La meme regle y vaudra : cette
 * table peut porter une alerte, elle ne doit jamais porter une affirmation
 * d'absence d'allergene, « une simple detection visuelle ne suffi[sant] jamais
 * a confirmer l'absence d'allergenes ».
 *
 * ## Sources autorisees
 *
 * Les recommandations sont produites a partir des donnees **confirmees** :
 * `meal_items`, `activity_sessions`, `water_intake`, `weight_records`,
 * `daily_summaries`. Jamais a partir de `detected_foods` (§5.19).
 */
@Entity({ name: 'recommendations' })
// Liste des conseils d'un utilisateur, du plus recent au plus ancien.
@Index('idx_recommendations_user_date', ['userId', 'createdAt'])
// Index PARTIEL : le badge « nouveaux conseils » est la requete la plus
// frequente, et les conseils deja vus - la majorite a terme - n'ont pas a
// alourdir l'index.
@Index('idx_recommendations_nouvelles', ['userId'], { where: "status = 'new'" })
export class Recommendation {
  @PrimaryUuidColumn()
  public id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  public userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_recommendations_user' })
  public user!: User;

  /** Rattachement facultatif a un repas : un conseil d'hydratation n'en
   *  concerne aucun. */
  @Column({ name: 'meal_id', type: 'uuid', nullable: true })
  public mealId!: string | null;

  /** `ON DELETE SET NULL` : supprimer un repas ne doit pas effacer un conseil
   *  qui lui etait rattache incidemment. Le conseil garde son sens sans lui -
   *  contrairement a une ligne de repas, qui n'en a aucun. */
  @ManyToOne(() => Meal, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'meal_id', foreignKeyConstraintName: 'fk_recommendations_meal' })
  public meal!: Meal | null;

  @Column({
    name: 'recommendation_type',
    type: 'enum',
    enum: RecommendationType,
    enumName: RECOMMENDATION_TYPE_ENUM_NAME,
  })
  public recommendationType!: RecommendationType;

  /** Le texte affiche a l'utilisateur. */
  @Column({ name: 'content', type: 'text' })
  public content!: string;

  /** La justification. Voir le commentaire de classe : non facultative. */
  @Column({ name: 'reason', type: 'text' })
  public reason!: string;

  @Column({
    name: 'status',
    type: 'enum',
    enum: RecommendationStatus,
    enumName: RECOMMENDATION_STATUS_ENUM_NAME,
    default: RecommendationStatus.New,
  })
  public status!: RecommendationStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
