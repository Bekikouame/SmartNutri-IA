import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { verifierInstant } from '../../common/utils/dates.js';
import type { NumericString } from '../../database/numeric.js';
import type {
  CreateWeightRecordDto,
  UpdateWeightRecordDto,
  WeightRecordDto,
  WeightRecordPageDto,
} from './dto/weight-record.dto.js';
import { PAGE_TAILLE_DEFAUT, type SearchTrackingDto } from './dto/search-tracking.dto.js';
import { WeightRecord } from './entities/weight-record.entity.js';
import { fenetreDeJours, joursDesInstants, RECALCUL_JOURS_MAX } from './jour.js';
import { DailySummariesService } from './daily-summaries.service.js';
import {
  expressionEstimationSql,
  expressionMetSql,
  sousRequetePoidsSql,
} from '../activities/calories-estimation.js';

/** Une ligne de releve telle que la requete de lecture la renvoie. */
interface LigneReleve {
  readonly id: string;
  readonly weight_kg: NumericString;
  readonly recorded_at: Date;
  readonly created_at: Date;
  readonly total_rows?: string;
}

/**
 * Releves de poids.
 *
 * ## CE QUE CE SERVICE NE FAIT PAS, ET C'EST L'ESSENTIEL
 *
 * Le §5.17 impose : « Ne pas imposer de saisie de poids. Ne pas generer de
 * messages culpabilisants ou d'objectifs de variation automatique. » Quatre
 * refus en decoulent, tous deliberes :
 *
 *  1. **Aucune variation calculee a l'ecriture.** Un releve est stocke tel
 *     quel. La difference entre deux releves est une soustraction que les
 *     statistiques exposent, sans adjectif.
 *  2. **Aucun objectif touche.** Creer, modifier ou supprimer un releve ne
 *     cree, ne modifie et ne cloture aucune ligne de `user_goals` - pas meme
 *     lorsque le poids atteint exactement `target_weight_kg`. Le serveur ne
 *     sait pas si un objectif est atteint ; le deviner inscrirait une
 *     conclusion sur la sante de quelqu'un.
 *  3. **Aucun texte.** Les reponses de cette ressource ne contiennent que des
 *     nombres et des dates.
 *  4. **Aucune frequence attendue.** Pas d'unicite sur la date : se peser trois
 *     fois le meme jour, ou pas du tout pendant un mois, sont deux usages
 *     egalement valides. Le schema le dit deja en ne contenant rien pour
 *     l'empecher.
 *
 * ## LE POIDS SERT AILLEURS, ET C'EST MAINTENANT SEULEMENT POSSIBLE
 *
 * L'estimation des calories brulees de l'etape 9 lit `weight_records` pour
 * trouver le poids le plus proche dans le temps d'une seance. Jusqu'ici la
 * table n'avait aucune route d'ecriture, donc aucun utilisateur reel ne pouvait
 * obtenir d'estimation : la colonne restait vide en production. Cette etape
 * ouvre l'ecriture, et l'etape 9 devient utilisable.
 *
 * ## LE RATTRAPAGE DES ESTIMATIONS ABSENTES
 *
 * L'etape 9 laissait un trou visible : une seance enregistree avant le premier
 * releve de poids gardait `calories_burned_estimated = NULL` pour toujours,
 * puisqu'elle est une photographie et non une vue (D-020). Or le cas est le
 * plus courant de tous - on cree son compte, on saisit ses seances, on se pese
 * ensuite.
 *
 * L'ecriture d'un releve declenche donc un rattrapage, et il est
 * **volontairement etroit** :
 *
 *  - il ne touche QUE les seances dont l'estimation est absente. Une estimation
 *    deja calculee n'est jamais reecrite : elle a ete produite avec le poids
 *    connu a ce moment-la, et la reecrire changerait l'historique de
 *    l'utilisateur chaque fois qu'il se pese - exactement ce que D-020 refuse ;
 *  - il n'invente rien : il applique la meme formule, le meme choix de poids et
 *    le meme MET que la creation d'une seance, par les memes fragments SQL ;
 *  - il n'a lieu qu'a la CREATION d'un releve. Modifier ou supprimer un releve
 *    ne recalcule rien : une estimation existante reste la photographie de son
 *    calcul.
 *
 * Consequence assumee : une seance restee sans estimation parce qu'aucun poids
 * n'existait sera comblee avec le poids le plus proche d'elle - qui peut avoir
 * ete mesure des mois plus tard. C'est ce que `sousRequetePoidsSql` documente
 * deja, et c'est mieux qu'un trou definitif : `weight_kg_used` dit desormais
 * avec quel poids le chiffre a ete produit, donc l'utilisateur peut en juger.
 */
@Injectable()
export class WeightRecordsService {
  private readonly logger = new Logger(WeightRecordsService.name);

  constructor(
    @InjectRepository(WeightRecord)
    private readonly releves: Repository<WeightRecord>,
    // Le rattrapage change des estimations de calories, donc des totaux
    // journaliers deja stockes. Les laisser perimes serait pire que de ne rien
    // rattraper : un resume affirmerait un chiffre que la seance ne porte plus.
    private readonly resumes: DailySummariesService,
  ) {}

  /**
   * Enregistre un releve.
   *
   * @param userId proprietaire, issu du jeton
   * @param dto poids et instant du releve
   * @returns le releve cree
   * @throws {BadRequestException} instant invalide ou dans le futur
   */
  public async create(userId: string, dto: CreateWeightRecordDto): Promise<WeightRecordDto> {
    verifierInstant(dto.recordedAt, 'recordedAt', {
      motifFutur: 'Un releve constate un poids mesure, il ne le planifie pas.',
    });

    const creees = await this.releves.manager.query<LigneReleve[]>(
      `INSERT INTO weight_records (user_id, weight_kg, recorded_at)
            VALUES ($1, $2, $3::timestamptz)
         RETURNING id, weight_kg, recorded_at, created_at`,
      [userId, dto.weightKg, dto.recordedAt],
    );

    const creee = creees[0];
    if (creee === undefined) {
      // Inatteignable : une insertion sans condition rend toujours sa ligne.
      // Present pour que le type soit honnete.
      throw new Error("L'insertion du releve n'a renvoye aucune ligne.");
    }

    this.logger.log(`Releve de poids ${creee.id} enregistre.`);

    await this.rattraperEstimationsAbsentes(userId);

    return versDto(creee);
  }

  /**
   * Historique des releves, du plus recent au plus ancien.
   *
   * @param userId proprietaire, issu du jeton
   * @param dto fenetre de dates et pagination
   */
  public async search(userId: string, dto: SearchTrackingDto): Promise<WeightRecordPageDto> {
    const fenetre = fenetreDeJours('w.recorded_at', dto, [userId]);
    const conditions = ['w.user_id = $1', ...fenetre.conditions];
    const parametres = fenetre.parametres;
    const limit = dto.limit ?? PAGE_TAILLE_DEFAUT;
    const offset = dto.offset ?? 0;

    const lignes = await this.releves.manager.query<LigneReleve[]>(
      `SELECT w.id, w.weight_kg, w.recorded_at, w.created_at, count(*) OVER () AS total_rows
         FROM weight_records w
        WHERE ${conditions.join(' AND ')}
        ORDER BY w.recorded_at DESC, w.id DESC
        LIMIT $${String(parametres.length + 1)} OFFSET $${String(parametres.length + 2)}`,
      [...parametres, limit, offset],
    );

    return {
      items: lignes.map(versDto),
      total: Number(lignes[0]?.total_rows ?? 0),
      limit,
      offset,
    };
  }

  /** Lit un releve. 404 s'il n'existe pas ou appartient a un autre compte. */
  public async read(userId: string, recordId: string): Promise<WeightRecordDto> {
    return versDto(await this.lireLigneOuEchouer(userId, recordId));
  }

  /**
   * Modifie un releve.
   *
   * @throws {BadRequestException} aucun champ fourni, ou instant invalide
   * @throws {NotFoundException} releve inconnu ou appartenant a un autre compte
   */
  public async update(
    userId: string,
    recordId: string,
    dto: UpdateWeightRecordDto,
  ): Promise<WeightRecordDto> {
    if (dto.weightKg === undefined && dto.recordedAt === undefined) {
      throw new BadRequestException(
        'Aucun champ a modifier : fournissez weightKg, recordedAt, ou les deux.',
      );
    }

    if (dto.recordedAt !== undefined) {
      verifierInstant(dto.recordedAt, 'recordedAt', {
        motifFutur: 'Un releve constate un poids mesure, il ne le planifie pas.',
      });
    }

    const ligne = await this.lireLigneOuEchouer(userId, recordId);

    // `coalesce` sur le parametre : un champ absent garde sa valeur, sans
    // seconde requete ni construction de SQL variable.
    const [rendues] = await this.releves.manager.query<[LigneReleve[], number]>(
      `UPDATE weight_records w
          SET weight_kg = coalesce($3::numeric, w.weight_kg),
              recorded_at = coalesce($4::timestamptz, w.recorded_at)
        WHERE w.id = $2 AND w.user_id = $1
     RETURNING w.id, w.weight_kg, w.recorded_at, w.created_at`,
      [userId, recordId, dto.weightKg ?? null, dto.recordedAt ?? null],
    );

    // `UPDATE ... RETURNING` rend `[lignes, nombre]` et non des lignes : forme
    // mesuree a l'etape 7 et figee par deux tests dans
    // `test/database.e2e-spec.ts`. Le type est declare sur `query`, et non
    // obtenu par une conversion : une conversion fait taire le verificateur
    // sans rien garantir.
    const modifiee = rendues[0];

    if (modifiee === undefined) {
      // Inatteignable : la ligne vient d'etre lue dans la meme requete HTTP.
      throw new NotFoundException(`Releve ${ligne.id} introuvable.`);
    }

    return versDto(modifiee);
  }

  /** Supprime un releve. Suppression reelle, comme partout dans le projet (D-014). */
  public async remove(userId: string, recordId: string): Promise<void> {
    await this.lireLigneOuEchouer(userId, recordId);

    await this.releves.manager.query(`DELETE FROM weight_records WHERE id = $2 AND user_id = $1`, [
      userId,
      recordId,
    ]);

    this.logger.log(`Releve de poids ${recordId} supprime.`);
  }

  /**
   * Comble les estimations de calories restees absentes faute de poids connu.
   *
   * @param userId proprietaire, issu du jeton
   *
   * ## POURQUOI CETTE REQUETE EST ECRITE ICI ET NON DANS LE MODULE ACTIVITES
   *
   * Le module Activites depend DEJA de celui-ci (`DailySummariesService`).
   * Lui demander en retour un service de ce module fermerait le cercle, et
   * NestJS ne resout pas une dependance circulaire sans `forwardRef` - une
   * complication pour une seule requete.
   *
   * Ce module lit deja `activity_sessions` en SQL pour les resumes : une
   * ecriture de plus sur la meme table n'ajoute aucune dependance. Et les
   * fragments du calcul sont importes de `calories-estimation.ts`, qui est un
   * module de fonctions pures sans injection - il n'y a donc toujours qu'une
   * seule definition de la formule.
   *
   * ## POURQUOI L'ECHEC EST AVALE
   *
   * Meme raison que `recalculerJoursSansEchouer` : quand cette methode
   * s'execute, le releve est **deja enregistre**. Faire echouer la requete HTTP
   * rendrait un 500 pour une saisie reussie, et l'utilisateur la referait -
   * creant un vrai doublon par peur d'un faux. Le rattrapage est de plus
   * idempotent : la prochaine ecriture de releve le retentera.
   */
  private async rattraperEstimationsAbsentes(userId: string): Promise<void> {
    try {
      // `FROM activities a` : le MET de l'activite, avec repli sur sa bande.
      // La jointure ne peut pas perdre de ligne - `activity_id` est NOT NULL et
      // porte une cle etrangere.
      const [comblees] = await this.releves.manager.query<[{ performed_at: Date }[], number]>(
        `UPDATE activity_sessions s
            SET calories_burned_estimated = ${expressionEstimationSql(
              sousRequetePoidsSql('$1', 's.performed_at'),
              's.duration_minutes',
              expressionMetSql('a.met', 'a.intensity'),
            )},
                weight_kg_used = ${sousRequetePoidsSql('$1', 's.performed_at')}
           FROM activities a
          WHERE s.activity_id = a.id
            AND s.user_id = $1
            AND s.calories_burned_estimated IS NULL
      RETURNING s.performed_at`,
        [userId],
      );

      if (comblees.length === 0) {
        return;
      }

      const jours = await joursDesInstants(
        this.releves.manager,
        userId,
        comblees.map((ligne) => ligne.performed_at),
      );

      this.logger.log(
        `Premier releve utile : ${String(comblees.length)} estimation(s) de calories ` +
          `comblee(s) sur ${String(jours.length)} journee(s).`,
      );

      if (jours.length > RECALCUL_JOURS_MAX) {
        // Les estimations sont ecrites ; seuls les resumes restent perimes, et
        // ils sont reparables par la route de recalcul. Recalculer des
        // centaines de journees dans une requete HTTP serait pire.
        this.logger.warn(
          `${String(jours.length)} journees touchees, au-dela du maximum de ` +
            `${String(RECALCUL_JOURS_MAX)} par appel : les resumes ne sont pas recalcules ` +
            `automatiquement. Utilisez la route de recalcul par tranches.`,
        );
        return;
      }

      await this.resumes.recalculerJours(userId, jours);
    } catch (erreur: unknown) {
      this.logger.error(
        `Le rattrapage des estimations de calories a echoue apres l'enregistrement du ` +
          `releve. Le releve est conserve ; les seances sans estimation le restent ` +
          `jusqu'au prochain releve ou a une modification de la seance.`,
        erreur instanceof Error ? erreur.stack : undefined,
      );
    }
  }

  /** Lit une ligne, ou leve 404. */
  private async lireLigneOuEchouer(userId: string, recordId: string): Promise<LigneReleve> {
    const lignes = await this.releves.manager.query<LigneReleve[]>(
      `SELECT w.id, w.weight_kg, w.recorded_at, w.created_at
         FROM weight_records w
        WHERE w.id = $2 AND w.user_id = $1`,
      [userId, recordId],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      // 404 et non 403 : un 403 confirmerait au demandeur que l'identifiant
      // existe sur un autre compte.
      throw new NotFoundException(`Releve ${recordId} introuvable.`);
    }

    return ligne;
  }
}

/** Traduit une ligne en DTO. */
function versDto(ligne: LigneReleve): WeightRecordDto {
  return {
    id: ligne.id,
    weightKg: ligne.weight_kg,
    recordedAt: ligne.recorded_at,
    createdAt: ligne.created_at,
  };
}
