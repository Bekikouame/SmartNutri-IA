import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';

import { APP_CONFIG, type AppConfiguration } from '../../config/configuration.js';
import type {
  FoodAnalysisProvider,
  FoodAnalysisResult,
  FoodDetection,
} from './food-analysis.provider.js';

/**
 * Vocabulaire du fournisseur simule.
 *
 * ## POURQUOI CES ETIQUETTES NE VIENNENT PAS DU CATALOGUE
 *
 * Il aurait ete plus simple de tirer les noms de `food_items` : le
 * rapprochement au catalogue reussirait alors toujours, et le code aurait l'air
 * de mieux fonctionner.
 *
 * Ce serait faux. Un vrai moteur de vision a **son propre vocabulaire de
 * classes**, fixe a l'entrainement, qui ne connait rien de notre catalogue : un
 * modele dit « poulet », la fiche CIQUAL s'appelle « Poulet roti ». Rapprocher
 * les deux est le travail du backend, et le §7 le dit ainsi : « Associe les
 * aliments au catalogue **lorsque cela est possible**. »
 *
 * Un vocabulaire independant garde donc ce travail reel, et le rend testable
 * dans ses trois cas : etiquette rapprochee, etiquette ambigue, etiquette sans
 * correspondance. Les trois existent dans cette liste face au catalogue
 * d'exemple.
 */
export const ETIQUETTES_SIMULEES: readonly string[] = [
  'poulet',
  'riz',
  'boeuf',
  'peche',
  'creme fraiche',
  'salade verte',
  'pain complet',
  'oeuf',
  'pommes de terre',
  'haricots verts',
];

/** Bornes des valeurs tirees. Ecrites une fois, et lues par les tests. */
export const SIMULATION_DETECTIONS_MAX = 3;
export const SIMULATION_CONFIANCE_MIN = 0.7;
export const SIMULATION_CONFIANCE_MAX = 0.99;

/**
 * Fournisseur d'analyse **simule**, et qui ne s'en cache pas.
 *
 * ## CE QU'IL EST, ET CE QU'IL N'EST PAS
 *
 * Le §8 impose : « Commence avec un fournisseur simule. N'invente pas un modele
 * YOLO ou une API inexistante. » Et le §13 : « Ne remplace jamais un vrai
 * traitement par une simulation sans le signaler. »
 *
 * Ce fournisseur ne reconnait **rien**. Il ne regarde pas l'image : il en prend
 * l'empreinte et en tire des valeurs. `modelName` vaut `simulation-interne`, ce
 * nom est inscrit dans `ai_analyses.model_name`, et il remonte dans chaque
 * reponse de l'API. Aucun appelant ne peut croire a une analyse reelle.
 *
 * ## POURQUOI IL TELECHARGE VRAIMENT L'IMAGE
 *
 * Il pourrait ignorer l'URL et tirer au hasard. Il la lit, pour deux raisons :
 *
 *  1. **C'est le chemin reel.** Le §8 annonce que « le fournisseur reel pourra
 *     etre un service Python independant » : il recevra une URL et devra la
 *     lire. Simuler sans jamais lire laisserait ce maillon non teste, et on ne
 *     decouvrirait qu'en production qu'une URL pre-signee expire trop vite ou
 *     n'est pas joignable depuis le moteur.
 *  2. **Les octets rendent le resultat reproductible.** Deux analyses de la
 *     meme photo donnent le meme resultat, deux photos differentes donnent des
 *     resultats differents. Un tirage au hasard rendrait tout test instable, et
 *     un resultat constant ne prouverait pas que l'image est bien parvenue au
 *     moteur.
 *
 * ## POURQUOI UNE LATENCE CONFIGURABLE
 *
 * `AI_SIMULATED_LATENCY_MS` vaut 0 par defaut et ne sert pas a « faire vrai ».
 * Elle existe pour que le **timeout** exige par le §8 soit verifiable : une
 * suite de tests peut construire ce fournisseur avec une latence superieure au
 * delai accorde, et observer un vrai depassement. Sans cela, le timeout serait
 * du code jamais execute.
 */
@Injectable()
export class SimulatedFoodAnalysisProvider implements FoodAnalysisProvider {
  private readonly logger = new Logger(SimulatedFoodAnalysisProvider.name);
  private readonly latenceMs: number;

  public readonly modelName = 'simulation-interne';

  /**
   * Version du fournisseur simule.
   *
   * A incrementer des que la facon de tirer les resultats change : les scores
   * de confiance de deux versions ne sont pas comparables, et le §8 demande de
   * tracer la version du modele precisement pour cette raison.
   */
  public readonly modelVersion = '1.0.0';

  constructor(@Inject(APP_CONFIG) config: AppConfiguration) {
    this.latenceMs = config.ai.simulatedLatencyMs;
  }

  /**
   * Produit un resultat d'analyse a partir du contenu de l'image.
   *
   * @param imageUrl URL pre-signee de la photo, lisible sans jeton
   * @returns les detections tirees de l'empreinte de l'image
   * @throws si l'image n'est pas joignable ou si le stockage repond une erreur
   *
   * Aucune reponse vide n'est renvoyee pour masquer un echec : si le
   * telechargement echoue, l'erreur remonte, et l'appelant en fera une analyse
   * `failed` motivee.
   */
  public async analyzeFoodImage(imageUrl: string): Promise<FoodAnalysisResult> {
    if (this.latenceMs > 0) {
      await new Promise((resoudre) => setTimeout(resoudre, this.latenceMs));
    }

    const reponse = await fetch(imageUrl);

    if (!reponse.ok) {
      throw new Error(
        `Image illisible : le stockage a repondu ${String(reponse.status)} ` +
          `${reponse.statusText}. L'analyse ne peut pas se faire sans l'image.`,
      );
    }

    const octets = Buffer.from(await reponse.arrayBuffer());

    if (octets.byteLength === 0) {
      throw new Error('Image vide : 0 octet recu du stockage.');
    }

    // L'empreinte, et non les octets eux-memes : elle repartit uniformement les
    // valeurs tirees, alors que les premiers octets d'un JPEG sont presque
    // toujours les memes - l'en-tete du format.
    const empreinte = createHash('sha256').update(octets).digest();

    const detections = this.tirerDetections(empreinte);

    this.logger.log(
      `Analyse simulee de ${String(octets.byteLength)} octets : ` +
        `${String(detections.length)} detection(s) [${detections.map((d) => d.name).join(', ')}]. ` +
        "Aucune reconnaissance reelle n'a eu lieu.",
    );

    return {
      detectedFoods: detections,
      overallConfidence: this.confianceGlobale(detections),
    };
  }

  /**
   * Tire les detections depuis l'empreinte.
   *
   * @param empreinte 32 octets de SHA-256
   * @returns de 1 a 3 detections, sans etiquette repetee
   *
   * Les doublons sont ecartes : un moteur peut legitimement detecter deux
   * portions du meme aliment, mais deux lignes identiques dans une simulation
   * n'apprendraient rien et compliqueraient la lecture des tests.
   */
  private tirerDetections(empreinte: Buffer): FoodDetection[] {
    const nombre = 1 + (empreinte[0] % SIMULATION_DETECTIONS_MAX);
    const detections: FoodDetection[] = [];
    const dejaVues = new Set<string>();

    for (let rang = 0; rang < nombre; rang += 1) {
      const base = 1 + rang * 3;
      const etiquette = ETIQUETTES_SIMULEES[empreinte[base] % ETIQUETTES_SIMULEES.length];

      if (etiquette === undefined || dejaVues.has(etiquette)) {
        continue;
      }
      dejaVues.add(etiquette);

      // Confiance entre 0,70 et 0,99 : une simulation qui annoncerait 1,00
      // pretendrait a une certitude qu'aucun moteur reel n'atteint.
      const etendue = Math.round((SIMULATION_CONFIANCE_MAX - SIMULATION_CONFIANCE_MIN) * 100);
      const confiance = SIMULATION_CONFIANCE_MIN + (empreinte[base + 1] % (etendue + 1)) / 100;

      // Un quart des detections n'estime aucune quantite : le cas « le moteur
      // reconnait l'aliment mais ne se prononce pas sur le poids » doit exister
      // dans les donnees, sinon le code qui le gere ne serait jamais exerce.
      const sansQuantite = empreinte[base + 2] % 4 === 0;

      detections.push({
        name: etiquette,
        confidence: Number(confiance.toFixed(2)),
        ...(sansQuantite ? {} : { estimatedQuantityGrams: 50 + (empreinte[base + 2] % 26) * 10 }),
      });
    }

    return detections;
  }

  /** Moyenne des confiances, arrondie au centieme. Un tableau vide ne peut pas
   *  survenir ici - `tirerDetections` en rend toujours au moins une. */
  private confianceGlobale(detections: readonly FoodDetection[]): number {
    const somme = detections.reduce((cumul, detection) => cumul + detection.confidence, 0);
    return Number((somme / detections.length).toFixed(2));
  }
}
