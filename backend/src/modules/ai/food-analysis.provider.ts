import { z } from 'zod';

/**
 * Frontiere entre le backend et le moteur d'analyse d'images.
 *
 * ## POURQUOI UNE INTERFACE ICI, ALORS QUE LE STOCKAGE N'EN A PAS
 *
 * A l'etape 7, `StorageService` n'a volontairement PAS d'interface : il n'y a
 * qu'une implementation, S3, et le §10 demande de ne pas multiplier les
 * abstractions. Ici c'est l'inverse, et le cahier des charges le dit lui-meme
 * au §8 : « Cree une interface de service permettant de remplacer facilement un
 * moteur simule par un veritable modele IA. » Deux implementations sont
 * annoncees, dont une qui n'existe pas encore et vivra peut-etre dans un autre
 * langage.
 *
 * La signature reprend celle du cahier des charges :
 *
 *     analyzeFoodImage(imageUrl: string): Promise<FoodAnalysisResult>
 *
 * **Une URL, et non des octets.** Ce n'est pas un detail : le §8 precise que
 * « le fournisseur reel pourra etre un service Python independant ». Un service
 * distinct ne peut pas recevoir un `Buffer` ; il lui faut une adresse qu'il
 * puisse lire lui-meme. Les URL pre-signees de l'etape 7 repondent exactement a
 * ce besoin - le seau reste prive, et l'URL expire.
 *
 * ## CE QUE CETTE INTERFACE N'IMPOSE PAS, ET POURQUOI
 *
 * Elle ne dit rien du delai, des tentatives, ni du journal. Ces trois points
 * sont exiges par le §8, mais ils appartiennent a **l'appelant** : un
 * fournisseur distant ne peut pas garantir son propre delai d'attente - c'est
 * precisement ce qu'on veut lui imposer de l'exterieur. `AiAnalysesService`
 * applique donc le timeout, journalise et valide la reponse, pour n'importe
 * quelle implementation. Un fournisseur qui oublierait de le faire ne pourrait
 * pas affaiblir la garantie.
 */
export interface FoodAnalysisProvider {
  /**
   * Nom du moteur, tel qu'il sera inscrit dans `ai_analyses.model_name`.
   *
   * Lu depuis le fournisseur et non code en dur dans le service : c'est le
   * moteur qui sait ce qu'il est. Le §9 interdit de faire passer une simulation
   * pour un traitement reel ; cette colonne est l'endroit ou le dire.
   */
  readonly modelName: string;

  /** Version du moteur, inscrite dans `ai_analyses.model_version` (§8). */
  readonly modelVersion: string;

  /**
   * Analyse une photo de repas.
   *
   * @param imageUrl URL lisible par le moteur, de duree de vie limitee
   * @returns les aliments reconnus et la confiance globale
   * @throws n'importe quelle erreur ; l'appelant la transforme en analyse
   *   `failed` et conserve le message. Une implementation ne doit JAMAIS
   *   renvoyer un resultat vide pour masquer un echec : « aucun aliment
   *   reconnu » et « le moteur est tombe » ne se soignent pas de la meme facon.
   */
  analyzeFoodImage(imageUrl: string): Promise<FoodAnalysisResult>;
}

/** Jeton d'injection de l'interface. Une interface TypeScript disparait a la
 *  compilation : Nest a besoin d'un jeton a l'execution. */
export const FOOD_ANALYSIS_PROVIDER = Symbol('FOOD_ANALYSIS_PROVIDER');

/**
 * Schema de validation de la reponse d'un moteur d'analyse.
 *
 * Le §8 exige une « validation des reponses ». Elle n'est pas defensive par
 * principe : le fournisseur reel sera un **service exterieur**, possiblement
 * ecrit dans un autre langage, et sa reponse est une entree non fiable au meme
 * titre qu'un corps de requete HTTP. Une reponse mal formee doit produire une
 * analyse `failed` explicite, et jamais des lignes incoherentes dans
 * `detected_foods`.
 *
 * Les bornes reprennent **exactement** celles des CHECK de la base, pour que la
 * validation echoue ici, avec un message lisible, plutot qu'en base avec une
 * 500 :
 *
 *  - `confidence` entre 0 et 1          -> `ck_detected_foods_confidence_score`
 *  - `estimatedQuantityGrams` <= 20 000 -> `ck_detected_foods_estimated_quantity_g`
 */
export const QUANTITE_DETECTEE_MAX = 20_000;
export const DETECTIONS_MAX = 50;

const detectionSchema = z.object({
  /** Ce que le moteur croit avoir reconnu. Non vide : une detection sans nom
   *  n'est pas presentable a l'utilisateur. */
  name: z.string().trim().min(1).max(200),

  /** Confiance de CETTE detection, entre 0 et 1. */
  confidence: z.number().min(0).max(1),

  /**
   * Quantite estimee, en grammes. Facultative, et c'est volontaire : estimer un
   * poids depuis une photo est bien moins fiable que reconnaitre un aliment.
   * Un moteur honnete doit pouvoir s'en abstenir plutot que d'inventer.
   */
  estimatedQuantityGrams: z.number().positive().max(QUANTITE_DETECTEE_MAX).optional(),

  /** Zone de l'image. Forme libre : elle depend du moteur, et le backend ne
   *  calcule pas dessus. */
  boundingBox: z.record(z.string(), z.unknown()).optional(),
});

export const foodAnalysisResultSchema = z.object({
  /**
   * Les aliments reconnus. Un tableau VIDE est valide et signifie « rien de
   * reconnu sur cette photo » - un resultat legitime, pas un echec. Le
   * distinguer d'une panne est tout l'objet du contrat de `analyzeFoodImage`.
   */
  detectedFoods: z.array(detectionSchema).max(DETECTIONS_MAX),

  /**
   * Confiance globale. Facultative : tous les moteurs n'en produisent pas, et
   * `ai_analyses.confidence_score` est nullable pour cette raison.
   */
  overallConfidence: z.number().min(0).max(1).optional(),
});

export type FoodAnalysisResult = z.infer<typeof foodAnalysisResultSchema>;
export type FoodDetection = z.infer<typeof detectionSchema>;
