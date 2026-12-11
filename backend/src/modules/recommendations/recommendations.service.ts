import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager } from 'typeorm';
import { Repository } from 'typeorm';

import type {
  GenerationResultDto,
  RecommendationDto,
  RecommendationPageDto,
} from './dto/recommendation.dto.js';
import {
  PAGE_TAILLE_DEFAUT,
  type SearchRecommendationsDto,
} from './dto/search-recommendations.dto.js';
import { Recommendation } from './entities/recommendation.entity.js';
import { ObservationsService, type Observations } from './observations.service.js';
import { RecommendationStatus, type RecommendationType } from './recommendations.enums.js';
import { REGLES, type ConseilPropose, type Regle } from './rules.js';
import { verifierFormulation } from './wording.js';

/** Fenetre d'anti-repetition : un conseil par type au plus, par tranche. */
export const ANTI_REPETITION_HEURES = 24;

/**
 * Motif rendu quand une autre generation est en cours pour le meme
 * utilisateur.
 *
 * Ce n'est pas une erreur : c'est le cas normal d'un double appui sur un
 * bouton. La reponse reste un 201 avec une liste vide, parce que l'etat final
 * est bien celui que le client demandait.
 */
export const MOTIF_GENERATION_CONCURRENTE = 'generation : une autre est deja en cours';

/**
 * Le strict necessaire de ce que `evaluerAvecGardes` fait d'un journal.
 *
 * Reduit a cette seule methode, un test peut lui passer un enregistreur et
 * verifier qu'un incident a bien ete SIGNALE - une regle defectueuse ecartee
 * en silence serait pire qu'une regle defectueuse.
 */
export interface Journal {
  error: (message: string, pile?: string) => void;
}

/** Une ligne de recommandation telle que la requete de lecture la renvoie. */
interface LigneConseil {
  readonly id: string;
  readonly meal_id: string | null;
  readonly recommendation_type: RecommendationType;
  readonly content: string;
  readonly reason: string;
  readonly status: RecommendationStatus;
  readonly created_at: Date;
  readonly total_rows?: string;
}

/**
 * Recommandations : production, consultation, suivi.
 *
 * ## LA PRODUCTION EST DECLENCHEE, PAS AUTOMATIQUE
 *
 * `POST /recommendations/generate` execute les regles. Deux autres conceptions
 * ont ete ecartees :
 *
 *  - **a la confirmation d'un repas** : le moteur se declencherait dans le
 *    service des repas, donc une ecriture de l'etape 7 pourrait echouer a
 *    cause d'une regle de l'etape 10. Coupler un conseil a l'enregistrement
 *    d'un repas rend le second fragile ;
 *  - **par une tache planifiee** : il n'y a ni ordonnanceur ni file dans le
 *    projet, et en introduire un n'est pas demande.
 *
 * Le client appelle donc la generation quand l'utilisateur ouvre son ecran de
 * conseils. C'est explicite, testable, et cela laisse la question du
 * declencheur ouverte pour l'etape 12.
 *
 * ## PROTECTION CONTRE LES DOUBLONS, EN DEUX TEMPS
 *
 * Le §5.19 demande une methode de recalcul idempotente pour les resumes ; la
 * meme discipline s'applique ici, car un ecran de conseils qui accumule cinq
 * fois le meme message est inutilisable.
 *
 * 1. **Un conseil `new` par type et par tranche de 24 heures.** Teste par un
 *    `NOT EXISTS` sur la fenetre glissante. Fenetre glissante et non journee
 *    calendaire : `date_trunc('day', now())` dependrait du fuseau du serveur,
 *    et la journee d'un utilisateur a Noumea n'est pas celle du serveur. La
 *    question du fuseau revient a l'etape 11 pour les resumes quotidiens ; ici
 *    elle est contournee, pas tranchee.
 * 2. **Un verrou consultatif par utilisateur**, pris pour la duree de la
 *    transaction. Sans lui, deux appels simultanes passeraient tous deux le
 *    `NOT EXISTS` avant que l'un ait insere. Un index unique partiel serait
 *    plus solide, mais demanderait une migration - voir D-021.
 *
 * ## CE QUE LE MOTEUR NE FAIT JAMAIS
 *
 * Il ne lit aucun nom d'aliment, donc il n'en suggere aucun. C'est la
 * garantie structurelle qui tient a la fois le §9 sur les allergies et le §5.3
 * sur les restrictions alimentaires. Voir `wording.ts`.
 */
/**
 * Evalue une regle sans laisser son echec emporter les autres.
 *
 * Fonction de module, et non methode privee, pour une raison precise : ses
 * deux branches de garde ne sont atteignables qu'avec une regle DEFECTUEUSE,
 * donc jamais depuis l'API. Les laisser dans une methode privee revenait a
 * promettre un filet de securite sans jamais l'avoir eprouve.
 *
 * Une regle qui leve est un defaut de programmation, pas une situation
 * normale. Mais laisser l'exception remonter priverait l'utilisateur de
 * **tous** ses conseils a cause d'un seul. L'incident est donc journalise en
 * erreur, avec le code de la regle, et la generation continue.
 */
export function evaluerAvecGardes(
  regle: Regle,
  faits: Observations,
  ignorees: string[],
  journal: Journal,
): ConseilPropose | null {
  let propose;
  try {
    propose = regle.evaluer(faits);
  } catch (erreur: unknown) {
    journal.error(
      `La regle « ${regle.code} » a leve une exception et a ete ignoree.`,
      erreur instanceof Error ? erreur.stack : undefined,
    );
    ignorees.push(`${regle.code} : erreur d'evaluation`);
    return null;
  }

  if (propose === null) {
    return null;
  }

  // LE CONTROLE DE FORMULATION, decrit dans `wording.ts`. Un texte en faute
  // est ecarte, pas corrige : corriger automatiquement un texte
  // culpabilisant produirait une phrase que personne n'a relue.
  const faute = verifierFormulation(propose.content, propose.reason);
  if (faute !== null) {
    journal.error(
      `La regle « ${regle.code} » a produit un texte ${faute.famille} ` +
        `(terme « ${faute.terme} ») et a ete ecartee. C'est un defaut a corriger dans ` +
        `rules.ts, pas une situation normale.`,
    );
    ignorees.push(`${regle.code} : formulation ${faute.famille} refusee`);
    return null;
  }

  return propose;
}

@Injectable()
export class RecommendationsService {
  private readonly logger = new Logger(RecommendationsService.name);

  constructor(
    @InjectRepository(Recommendation)
    private readonly recommendations: Repository<Recommendation>,
    private readonly observations: ObservationsService,
  ) {}

  /**
   * Execute les regles et inscrit les conseils retenus.
   *
   * @param userId proprietaire, issu du jeton
   * @returns ce qui a ete cree, et ce qui a ete ecarte
   *
   * Appeler deux fois de suite ne cree rien la seconde fois : les conseils du
   * premier appel sont encore `new` et dans la fenetre d'anti-repetition.
   */
  public async generate(userId: string): Promise<GenerationResultDto> {
    return this.recommendations.manager.transaction(async (manager) => {
      // Le verrou est pris AVANT la lecture des observations : il protege
      // toute la generation pour cet utilisateur, lecture comprise. Il se
      // libere au commit, verifie en base.
      //
      // POURQUOI « TRY » ET NON L'ATTENTE
      //
      // La premiere version attendait le verrou. Mesure : six appels
      // simultanes sur un pool de cinq connexions donnaient un 500
      // (« timeout exceeded when trying to connect »), parce que chaque appel
      // en attente garde sa connexion pendant toute la file. Un utilisateur
      // qui tape deux fois sur un bouton pouvait donc assecher le pool pour
      // tout le monde.
      //
      // Attendre n'avait de toute facon aucun interet : l'appel en attente
      // aurait trouve, a son tour, le conseil que le premier vient d'inscrire,
      // et n'aurait rien cree. Echouer tout de suite dit la meme chose, plus
      // vite, et sans garder de connexion.
      const verrou = await manager.query<{ pris: boolean }[]>(
        `SELECT pg_try_advisory_xact_lock(hashtextextended($1::text, 0)) AS pris`,
        [userId],
      );

      if (verrou[0]?.pris !== true) {
        return { created: [], skipped: [MOTIF_GENERATION_CONCURRENTE] };
      }

      const faits = await this.observations.lire(userId);

      const creees: RecommendationDto[] = [];
      const ignorees: string[] = [];
      const typesServis = new Set<RecommendationType>();

      for (const regle of REGLES) {
        if (typesServis.has(regle.type)) {
          // Un seul conseil par type et par generation : l'ordre de `REGLES`
          // decide laquelle passe. Voir le commentaire de `REGLES`.
          continue;
        }

        const propose = evaluerAvecGardes(regle, faits, ignorees, this.logger);
        if (propose === null) {
          continue;
        }

        const creee = await this.inscrire(manager, userId, regle, propose.content, propose.reason);
        if (creee === null) {
          ignorees.push(`${regle.code} : un conseil « ${regle.type} » est deja recent`);
          typesServis.add(regle.type);
          continue;
        }

        creees.push(creee);
        typesServis.add(regle.type);
      }

      this.logger.log(
        `Generation pour ${userId} : ${String(creees.length)} conseil(s) cree(s), ` +
          `${String(ignorees.length)} ecarte(s).`,
      );

      return { created: creees, skipped: ignorees };
    });
  }

  /**
   * Inscrit un conseil, sauf si un conseil du meme type est deja recent.
   *
   * @returns le conseil cree, ou `null` s'il a ete ecarte comme doublon
   *
   * `meal_id` reste `null` : aucune des regles actuelles ne porte sur un repas
   * precis - elles raisonnent toutes sur une fenetre de plusieurs jours. La
   * colonne est renseignable, et le restera pour une regle future qui
   * commenterait un repas donne.
   */
  private async inscrire(
    manager: EntityManager,
    userId: string,
    regle: Regle,
    content: string,
    reason: string,
  ): Promise<RecommendationDto | null> {
    const creees = await manager.query<LigneConseil[]>(
      `INSERT INTO recommendations
         (user_id, meal_id, recommendation_type, content, reason, status)
       SELECT $1, NULL, $2, $3, $4, 'new'
        WHERE NOT EXISTS (
              SELECT 1 FROM recommendations r
               WHERE r.user_id = $1
                 AND r.recommendation_type = $2
                 AND r.status = 'new'
                 AND r.created_at > now() - make_interval(hours => $5::int))
      RETURNING id, meal_id, recommendation_type, content, reason, status, created_at`,
      [userId, regle.type, content, reason, ANTI_REPETITION_HEURES],
    );

    const ligne = creees[0];
    return ligne === undefined ? null : versDto(ligne);
  }

  /**
   * Historique des recommandations, filtre et pagine.
   *
   * @param userId proprietaire, issu du jeton
   * @param dto type, statut, pagination ; tous facultatifs
   * @returns une page de conseils, du plus recent au plus ancien
   *
   * Le §10 demande « l'historique des recommandations si necessaire ». Il l'est :
   * un conseil ecarte doit rester lisible, sinon l'utilisateur ne peut pas
   * revenir sur une decision, et personne ne peut verifier apres coup ce que
   * l'application a conseille.
   */
  public async search(
    userId: string,
    dto: SearchRecommendationsDto,
  ): Promise<RecommendationPageDto> {
    const limit = dto.limit ?? PAGE_TAILLE_DEFAUT;
    const offset = dto.offset ?? 0;

    const conditions = ['r.user_id = $1'];
    const parametres: unknown[] = [userId];

    const ajouter = (condition: string, valeur: unknown): void => {
      parametres.push(valeur);
      conditions.push(condition.replace('$n', `$${String(parametres.length)}`));
    };

    if (dto.recommendationType !== undefined) {
      ajouter('r.recommendation_type = $n', dto.recommendationType);
    }
    if (dto.status !== undefined) {
      ajouter('r.status = $n', dto.status);
    }

    parametres.push(limit, offset);
    const indexLimit = parametres.length - 1;
    const indexOffset = parametres.length;

    const lignes = await this.recommendations.manager.query<LigneConseil[]>(
      `${SELECTION_COMMUNE}
        WHERE ${conditions.join(' AND ')}
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT $${String(indexLimit)} OFFSET $${String(indexOffset)}`,
      parametres,
    );

    return {
      items: lignes.map((ligne) => versDto(ligne)),
      total: Number(lignes[0]?.total_rows ?? 0),
      limit,
      offset,
    };
  }

  /**
   * Lit un conseil.
   *
   * @throws {NotFoundException} inexistant OU appartenant a autrui
   */
  public async read(userId: string, id: string): Promise<RecommendationDto> {
    const lignes = await this.recommendations.manager.query<LigneConseil[]>(
      `${SELECTION_COMMUNE} WHERE r.user_id = $1 AND r.id = $2`,
      [userId, id],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      throw new NotFoundException('Aucune recommandation de cet identifiant sur ce compte.');
    }

    return versDto(ligne);
  }

  /**
   * Change le statut d'un conseil.
   *
   * @throws {NotFoundException} inexistant ou appartenant a autrui
   *
   * ## TOUTES LES TRANSITIONS SONT PERMISES, ET C'EST VOLONTAIRE
   *
   * Contrairement a un repas ou a un objectif, il n'y a pas d'etat fige. Un
   * conseil ecarte puis repris, ou accepte puis ecarte, decrit un changement
   * d'avis de l'utilisateur sur un conseil - ce qui est legitime et n'invalide
   * aucun calcul : aucune statistique ne depend de ce statut.
   *
   * Passer a `dismissed` libere de plus la place pour un nouveau conseil du
   * meme type, puisque l'anti-repetition ne regarde que les conseils `new`.
   * C'est le comportement voulu : ecarter un conseil signifie « celui-ci ne
   * m'interesse pas », pas « ne me parlez plus de nutrition ».
   */
  public async changeStatus(
    userId: string,
    id: string,
    statut: RecommendationStatus,
  ): Promise<RecommendationDto> {
    const [modifiees] = await this.recommendations.manager.query<[{ id: string }[], number]>(
      `UPDATE recommendations SET status = $3
        WHERE id = $2 AND user_id = $1
      RETURNING id`,
      [userId, id, statut],
    );

    if (modifiees[0] === undefined) {
      throw new NotFoundException('Aucune recommandation de cet identifiant sur ce compte.');
    }

    return this.read(userId, id);
  }
}

/** Selection commune aux lectures. */
const SELECTION_COMMUNE = `
  SELECT r.id,
         r.meal_id,
         r.recommendation_type,
         r.content,
         r.reason,
         r.status,
         r.created_at,
         count(*) OVER () AS total_rows
    FROM recommendations r`;

/** Traduit une ligne en DTO. */
function versDto(ligne: LigneConseil): RecommendationDto {
  return {
    id: ligne.id,
    mealId: ligne.meal_id,
    recommendationType: ligne.recommendation_type,
    content: ligne.content,
    reason: ligne.reason,
    status: ligne.status,
    createdAt: ligne.created_at,
  };
}
