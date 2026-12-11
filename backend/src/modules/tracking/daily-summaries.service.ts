import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { EntityManager } from 'typeorm';

import { compterJours, verifierDateNue } from '../../common/utils/dates.js';
import type { NumericString } from '../../database/numeric.js';
import type {
  DailySummaryDto,
  DailySummaryPageDto,
  RecalculateDto,
  RecalculationResultDto,
} from './dto/daily-summary.dto.js';
import {
  RESUMES_PAGE_TAILLE_DEFAUT,
  type SearchDailySummariesDto,
} from './dto/search-tracking.dto.js';
import { DailySummary } from './entities/daily-summary.entity.js';
import {
  agregationDesJoursSql,
  JOURNEE_AVEC_DONNEES,
  jourCourantDe,
  RECALCUL_JOURS_MAX,
} from './jour.js';

/** Une ligne de resume telle que la requete de lecture la renvoie. */
interface LigneResume {
  readonly id: string;
  readonly summary_date: string;
  readonly meals_count: number;
  readonly calories_consumed: NumericString;
  readonly calories_burned_estimated: NumericString;
  readonly proteins: NumericString;
  readonly carbohydrates: NumericString;
  readonly fats: NumericString;
  readonly water_ml: number;
  readonly activity_minutes: number;
  readonly updated_at: Date;
  readonly total_rows?: string;
}

/**
 * Resumes quotidiens : la table de synthese et sa methode de recalcul.
 *
 * ## LE RECALCUL EST IDEMPOTENT, ET C'EST UNE EXIGENCE ECRITE
 *
 * Le §5.19 demande : « Prevoir une methode de recalcul idempotente. » Elle
 * l'est par construction, en deux instructions et deux proprietes :
 *
 *  1. **Les valeurs sont entierement RECALCULEES depuis les sources, jamais
 *     incrementees.** Un `SET calories_consumed = calories_consumed + $1`
 *     serait faux des le second passage - c'est precisement ce que
 *     l'idempotence interdit.
 *  2. **`INSERT ... ON CONFLICT (user_id, summary_date) DO UPDATE`**, grace a
 *     l'index unique. L'operation est atomique : il n'existe aucun instant ou
 *     la ligne du jour serait absente parce qu'elle vient d'etre supprimee pour
 *     etre recreee.
 *
 * Mesure, trois passages de suite sur une journee reelle : memes valeurs, et
 * surtout **meme identifiant de ligne**. Seul `updated_at` avance.
 *
 * ## UNE JOURNEE SANS DONNEE N'A PAS DE LIGNE
 *
 * Et une ligne dont la journee s'est videe est **supprimee**. Voir
 * `JOURNEE_AVEC_DONNEES` dans `jour.ts` : une ligne a zero affirmerait
 * « 0 kcal consommee », ce qui est faux - l'utilisateur a mange, il n'a
 * simplement rien enregistre. C'est la lecon de l'etape 10 : les moyennes
 * divisent par les journees SUIVIES, et une fausse journee a zero y entrerait
 * comme une vraie.
 *
 * La suppression ne porte que sur des lignes **derivees**, entierement
 * reconstructibles par un nouveau recalcul. Aucune donnee saisie par
 * l'utilisateur n'est touchee.
 *
 * ## CE QU'AUCUNE ROUTE NE PERMET
 *
 * Ecrire une valeur. Il n'existe ni DTO de creation, ni DTO de modification :
 * les huit totaux ne viennent que des sources. Laisser un client en ecrire un
 * seul reviendrait a inscrire dans un dossier de sante un chiffre que rien ne
 * justifie - et les statistiques de la periode s'en nourriraient.
 */
@Injectable()
export class DailySummariesService {
  private readonly logger = new Logger(DailySummariesService.name);

  constructor(
    @InjectRepository(DailySummary)
    private readonly resumes: Repository<DailySummary>,
  ) {}

  /**
   * Recalcule une plage de journees.
   *
   * @param userId proprietaire, issu du jeton
   * @param dto bornes facultatives ; sans elles, la journee en cours CHEZ
   *   L'UTILISATEUR - voir `jourCourantDe`
   * @returns ce qui a ete recalcule
   * @throws {BadRequestException} dates invalides, inversees, ou plage trop large
   */
  public async recalculate(userId: string, dto: RecalculateDto): Promise<RecalculationResultDto> {
    const from = dto.from ?? (await jourCourantDe(this.resumes.manager, userId));
    const to = dto.to ?? from;

    verifierDateNue(from, 'from');
    verifierDateNue(to, 'to');

    if (to < from) {
      throw new BadRequestException(`La borne « to » (${to}) precede « from » (${from}).`);
    }

    const jours = compterJours(from, to);
    if (jours > RECALCUL_JOURS_MAX) {
      // Une borne, et non une pagination : un recalcul n'est pas une lecture,
      // il ecrit. Laisser demander dix ans d'un coup, c'est offrir a n'importe
      // quel client un moyen de tenir une transaction ouverte longtemps.
      throw new BadRequestException(
        `La plage demandee couvre ${String(jours)} journees ; le maximum par appel est ` +
          `${String(RECALCUL_JOURS_MAX)}. Decoupez la periode.`,
      );
    }

    // Les deux instructions dans une transaction : entre l'insertion et la
    // suppression, la table ne doit jamais etre vue a moitie recalculee.
    const { ecrites, supprimees } = await this.resumes.manager.transaction(async (manager) => {
      const ecrites = await this.ecrireJourneesAvecDonnees(manager, userId, from, to);
      const supprimees = await this.effacerJourneesVides(manager, userId, from, to);
      return { ecrites, supprimees };
    });

    this.logger.log(
      `Recalcul ${from} -> ${to} : ${String(ecrites.length)} journee(s) avec donnees, ` +
        `${String(supprimees)} ligne(s) devenue(s) vide(s) supprimee(s).`,
    );

    return {
      from,
      to,
      daysProcessed: jours,
      daysWithData: ecrites.length,
      daysCleared: supprimees,
      summaries: ecrites.map(versDto),
    };
  }

  /**
   * Recalcule une seule journee. Point d'entree des autres modules.
   *
   * Appele apres chaque ecriture qui peut changer une journee : une prise
   * d'eau, un repas confirme, une seance. Sans cela, la table stockee serait
   * une photographie perimee, et le §5.19 ne serait pas tenu.
   *
   * @param userId proprietaire
   * @param jour la journee UTC, au format AAAA-MM-JJ
   */
  public async recalculerJour(userId: string, jour: string): Promise<void> {
    await this.recalculate(userId, { from: jour, to: jour });
  }

  /**
   * Recalcule plusieurs journees, sans se soucier des doublons ni de l'ordre.
   *
   * Utile quand une modification touche deux journees - par exemple le
   * deplacement d'un repas d'un jour a l'autre, qui rend faux les deux resumes.
   */
  public async recalculerJours(userId: string, jours: readonly string[]): Promise<void> {
    for (const jour of new Set(jours)) {
      await this.recalculerJour(userId, jour);
    }
  }

  /**
   * Recalcule des journees sans faire echouer l'ecriture qui vient d'aboutir.
   *
   * @param userId proprietaire
   * @param jours journees UTC a reconstruire ; les doublons sont ignores
   *
   * ## POURQUOI L'ECHEC EST JOURNALISE ET NON PROPAGE
   *
   * Quand cette methode s'execute, l'ecriture de l'appelant est **deja
   * validee** : la prise d'eau est enregistree, le repas est confirme. Propager
   * l'echec du recalcul rendrait un 500 pour une operation reussie. Le client
   * croirait avoir perdu sa saisie et la referait - creant un vrai doublon par
   * peur d'un faux.
   *
   * La consequence assumee est qu'un resume peut rester perime. Elle est
   * visible (`updatedAt` le dit), bornee (une seule journee), et reparable : le
   * recalcul etant idempotent, la prochaine ecriture sur cette journee, ou un
   * appel a la route de recalcul, la remet d'aplomb. L'incident est journalise
   * en erreur pour ne pas passer inapercu.
   *
   * C'est le meme raisonnement qu'a l'etape 7 pour les objets de stockage
   * orphelins : ne pas faire echouer une operation reussie a cause d'un effet
   * de bord reparable.
   */
  public async recalculerJoursSansEchouer(userId: string, jours: readonly string[]): Promise<void> {
    try {
      await this.recalculerJours(userId, jours);
    } catch (erreur: unknown) {
      this.logger.error(
        `Le recalcul des journees ${jours.join(', ')} a echoue apres une ecriture deja ` +
          `validee. La saisie est conservee ; le resume reste perime jusqu'au prochain ` +
          `recalcul de cette journee.`,
        erreur instanceof Error ? erreur.stack : undefined,
      );
    }
  }

  /**
   * Historique des resumes, du plus recent au plus ancien.
   *
   * Sert les lignes **stockees**. Une journee absente signifie « rien
   * d'enregistre ce jour-la », ou « jamais recalculee » : `updatedAt` permet de
   * distinguer les deux.
   */
  public async search(userId: string, dto: SearchDailySummariesDto): Promise<DailySummaryPageDto> {
    const conditions = ['d.user_id = $1'];
    const parametres: unknown[] = [userId];

    if (dto.from !== undefined) {
      verifierDateNue(dto.from, 'from');
      parametres.push(dto.from);
      conditions.push(`d.summary_date >= $${String(parametres.length)}::date`);
    }

    if (dto.to !== undefined) {
      verifierDateNue(dto.to, 'to');
      parametres.push(dto.to);
      conditions.push(`d.summary_date <= $${String(parametres.length)}::date`);
    }

    if (dto.from !== undefined && dto.to !== undefined && dto.to < dto.from) {
      throw new BadRequestException(`La borne « to » (${dto.to}) precede « from » (${dto.from}).`);
    }

    const limit = dto.limit ?? RESUMES_PAGE_TAILLE_DEFAUT;
    const offset = dto.offset ?? 0;

    const lignes = await this.resumes.manager.query<LigneResume[]>(
      `${SELECTION_COMMUNE}
        WHERE ${conditions.join(' AND ')}
        ORDER BY d.summary_date DESC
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

  /**
   * Lit le resume stocke d'une journee.
   *
   * @throws {NotFoundException} aucune ligne : journee sans donnee, ou jamais
   *   recalculee. Le message distingue explicitement les deux, sinon le client
   *   ne peut pas savoir s'il doit lancer un recalcul.
   */
  public async read(userId: string, jour: string): Promise<DailySummaryDto> {
    verifierDateNue(jour, 'date');

    const lignes = await this.resumes.manager.query<LigneResume[]>(
      `${SELECTION_COMMUNE} WHERE d.user_id = $1 AND d.summary_date = $2::date`,
      [userId, jour],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      throw new NotFoundException(
        `Aucun resume pour le ${jour} : soit cette journee n'a aucune donnee enregistree, ` +
          `soit elle n'a jamais ete recalculee. Appelez POST /daily-summaries/recalculate.`,
      );
    }

    return versDto(ligne);
  }

  /** Ecrit, ou met a jour, les journees qui portent au moins une donnee. */
  private async ecrireJourneesAvecDonnees(
    manager: EntityManager,
    userId: string,
    from: string,
    to: string,
  ): Promise<LigneResume[]> {
    const lignes = await manager.query<LigneResume[]>(
      `${agregationDesJoursSql()}
       INSERT INTO daily_summaries
         (user_id, summary_date, meals_count, calories_consumed, proteins, carbohydrates,
          fats, calories_burned_estimated, activity_minutes, water_ml, updated_at)
       SELECT $1, t.jour, t.meals_count, t.calories_consumed, t.proteins, t.carbohydrates,
              t.fats, t.calories_burned_estimated, t.activity_minutes, t.water_ml, now()
         FROM totaux t
        WHERE ${JOURNEE_AVEC_DONNEES}
       ON CONFLICT (user_id, summary_date) DO UPDATE
          SET meals_count               = EXCLUDED.meals_count,
              calories_consumed         = EXCLUDED.calories_consumed,
              proteins                  = EXCLUDED.proteins,
              carbohydrates             = EXCLUDED.carbohydrates,
              fats                      = EXCLUDED.fats,
              calories_burned_estimated = EXCLUDED.calories_burned_estimated,
              activity_minutes          = EXCLUDED.activity_minutes,
              water_ml                  = EXCLUDED.water_ml,
              updated_at                = now()
       RETURNING id, summary_date::text AS summary_date, meals_count, calories_consumed,
                 calories_burned_estimated, proteins, carbohydrates, fats, water_ml,
                 activity_minutes, updated_at`,
      [userId, from, to],
    );

    // `INSERT ... RETURNING` rend bien des lignes, contrairement a
    // `UPDATE`/`DELETE ... RETURNING` qui rendent `[lignes, nombre]`. Forme
    // mesuree et figee par deux tests dans `test/database.e2e-spec.ts`.
    return [...lignes].sort((a, b) => a.summary_date.localeCompare(b.summary_date));
  }

  /** Supprime les lignes des journees qui n'ont plus aucune donnee source. */
  private async effacerJourneesVides(
    manager: EntityManager,
    userId: string,
    from: string,
    to: string,
  ): Promise<number> {
    const [lignes] = await manager.query<[{ id: string }[], number]>(
      `${agregationDesJoursSql()}
       DELETE FROM daily_summaries d
        USING totaux t
        WHERE d.user_id = $1
          AND d.summary_date = t.jour
          AND NOT ${JOURNEE_AVEC_DONNEES}
       RETURNING d.id`,
      [userId, from, to],
    );

    return lignes.length;
  }
}

/**
 * Selection commune aux deux lectures.
 *
 * `summary_date::text` : sans le cast, le pilote rend un objet `Date` pour une
 * colonne `date`, et le fuseau du serveur peut decaler le jour d'un cran a la
 * serialisation JSON. Le texte traverse intact. Meme correction qu'a l'etape 10.
 */
const SELECTION_COMMUNE = `
  SELECT d.id,
         d.summary_date::text AS summary_date,
         d.meals_count,
         d.calories_consumed,
         d.calories_burned_estimated,
         d.proteins,
         d.carbohydrates,
         d.fats,
         d.water_ml,
         d.activity_minutes,
         d.updated_at,
         count(*) OVER () AS total_rows
    FROM daily_summaries d`;

/** Traduit une ligne en DTO. */
function versDto(ligne: LigneResume): DailySummaryDto {
  return {
    id: ligne.id,
    summaryDate: ligne.summary_date,
    // `smallint` et `integer` traversent le pilote en nombres, mais une ligne
    // issue d'un agregat peut arriver en chaine : `Number` est sans effet sur
    // un nombre et indispensable sur une chaine.
    mealsCount: Number(ligne.meals_count),
    caloriesConsumed: ligne.calories_consumed,
    caloriesBurnedEstimated: ligne.calories_burned_estimated,
    proteins: ligne.proteins,
    carbohydrates: ligne.carbohydrates,
    fats: ligne.fats,
    waterMl: Number(ligne.water_ml),
    activityMinutes: Number(ligne.activity_minutes),
    updatedAt: ligne.updated_at,
  };
}
