import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { compterJours, verifierDateNue } from '../../common/utils/dates.js';
import type { NumericString } from '../../database/numeric.js';
import type { StatisticsDto } from './dto/statistics.dto.js';
import type { StatisticsPeriodDto } from './dto/search-tracking.dto.js';
import { DailySummary } from './entities/daily-summary.entity.js';
import { borneDuJourSql, jourCourantDe, PERIODE_JOURS_MAX } from './jour.js';

/** La periode par defaut : les trente derniers jours, bornes incluses. */
export const PERIODE_DEFAUT_JOURS = 30;

/** Ce que la requete de statistiques renvoie, en une ligne. */
interface LigneStatistiques {
  readonly days_tracked: string;
  readonly meals_total: string;
  readonly calories_consumed_total: NumericString;
  readonly calories_burned_estimated_total: NumericString;
  readonly proteins_total: NumericString;
  readonly carbohydrates_total: NumericString;
  readonly fats_total: NumericString;
  readonly water_ml_total: string;
  readonly activity_minutes_total: string;
  readonly calories_consumed_per_day: NumericString | null;
  readonly calories_burned_per_day: NumericString | null;
  readonly proteins_per_day: NumericString | null;
  readonly carbohydrates_per_day: NumericString | null;
  readonly fats_per_day: NumericString | null;
  readonly water_ml_per_day: NumericString | null;
  readonly activity_minutes_per_day: NumericString | null;
  readonly weight_records_count: string;
  readonly weight_first: NumericString | null;
  readonly weight_last: NumericString | null;
  readonly weight_difference: NumericString | null;
}

/**
 * Statistiques d'une periode.
 *
 * ## LA SOURCE EST `daily_summaries`, ET C'EST UN CHOIX
 *
 * Les totaux pourraient etre calcules directement depuis `meal_items`,
 * `activity_sessions` et `water_intake`. Ils le sont par la table de synthese,
 * pour une raison qui compte : **l'utilisateur doit retrouver dans la
 * statistique les chiffres qu'il a vus jour par jour**. Deux chemins de calcul
 * distincts finiraient par donner deux reponses differentes pour la meme
 * question, et la divergence serait invisible - chaque chemin restant coherent
 * avec lui-meme.
 *
 * La contrepartie est reelle : une periode jamais recalculee rend des totaux
 * incomplets. Elle est assumee, et rendue visible par `daysTracked`, qui dit
 * exactement sur combien de journees la reponse porte.
 *
 * Le poids est la seule exception, et il n'en est pas vraiment une :
 * `weight_records` n'alimente aucune colonne de `daily_summaries` - le §5.19
 * ne l'y a pas mis - donc il n'y a qu'un seul chemin possible.
 *
 * ## LES MOYENNES SONT PAR JOUR SUIVI
 *
 * `sum(...) / nullif(count(*), 0)` sur les lignes de resume existantes, donc
 * par journee **enregistree**. Diviser par les trente jours de la periode
 * ferait apparaitre un deficit chez quiconque n'ouvre pas l'application le
 * week-end : la moyenne ne mesurerait plus l'alimentation mais l'assiduite de
 * la saisie. C'est la lecon de l'etape 10 (D-021 §5).
 *
 * Le `nullif` est ce qui evite une division par zero **et** un faux zero : sans
 * journee suivie, la moyenne est `null`, pas 0 - affirmer 0 kcal serait
 * affirmer que l'utilisateur n'a rien mange.
 *
 * ## AUCUN TEXTE, AUCUN SCORE
 *
 * La reponse ne contient que des nombres. Qualifier une moyenne d'« elevee » ou
 * d'« insuffisante » serait un jugement, et le §5.17 interdit les messages
 * culpabilisants a propos du poids. Les seuls textes de l'application sont les
 * conseils de l'etape 10, qui passent par un controle de vocabulaire.
 */
@Injectable()
export class StatisticsService {
  constructor(
    @InjectRepository(DailySummary)
    private readonly resumes: Repository<DailySummary>,
  ) {}

  /**
   * Calcule les statistiques d'une periode.
   *
   * @param userId proprietaire, issu du jeton
   * @param dto bornes facultatives ; par defaut les trente derniers jours
   * @throws {BadRequestException} dates invalides, inversees, ou periode trop large
   */
  public async compute(userId: string, dto: StatisticsPeriodDto): Promise<StatisticsDto> {
    const to = dto.to ?? (await jourCourantDe(this.resumes.manager, userId));
    const from = dto.from ?? decalerDe(to, -(PERIODE_DEFAUT_JOURS - 1));

    verifierDateNue(from, 'from');
    verifierDateNue(to, 'to');

    if (to < from) {
      throw new BadRequestException(`La borne « to » (${to}) precede « from » (${from}).`);
    }

    const daysInPeriod = compterJours(from, to);
    if (daysInPeriod > PERIODE_JOURS_MAX) {
      throw new BadRequestException(
        `La periode demandee couvre ${String(daysInPeriod)} journees ; le maximum est ` +
          `${String(PERIODE_JOURS_MAX)}.`,
      );
    }

    const lignes = await this.resumes.manager.query<LigneStatistiques[]>(
      `
      WITH resumes AS (
        SELECT d.*
          FROM daily_summaries d
         WHERE d.user_id = $1 AND d.summary_date BETWEEN $2::date AND $3::date
      ), totaux AS (
        SELECT count(*)                                            AS days_tracked,
               coalesce(sum(meals_count), 0)                        AS meals_total,
               -- Le cast en numeric(9,2) n'est pas decoratif. Mesure : sur un
               -- compte vide, « coalesce(sum(...), 0) » rend l'ENTIER 0, donc la
               -- chaine « 0 », alors qu'avec des lignes il rend « 2000.00 ».
               -- L'API livrait donc deux formats pour la meme grandeur, et un
               -- client qui compare ou formate ces chaines se serait trompe
               -- precisement sur le cas vide. Le cast fixe l'echelle sur celle
               -- de la colonne.
               coalesce(sum(calories_consumed), 0)::numeric(9, 2)   AS calories_consumed_total,
               coalesce(sum(calories_burned_estimated), 0)::numeric(9, 2)
                                                                    AS calories_burned_estimated_total,
               coalesce(sum(proteins), 0)::numeric(9, 2)            AS proteins_total,
               coalesce(sum(carbohydrates), 0)::numeric(9, 2)       AS carbohydrates_total,
               coalesce(sum(fats), 0)::numeric(9, 2)                AS fats_total,
               coalesce(sum(water_ml), 0)                           AS water_ml_total,
               coalesce(sum(activity_minutes), 0)                   AS activity_minutes_total,
               -- Le diviseur est le nombre de journees SUIVIES, pas la periode.
               round(sum(calories_consumed)         / nullif(count(*), 0), 2) AS calories_consumed_per_day,
               round(sum(calories_burned_estimated) / nullif(count(*), 0), 2) AS calories_burned_per_day,
               round(sum(proteins)                  / nullif(count(*), 0), 2) AS proteins_per_day,
               round(sum(carbohydrates)             / nullif(count(*), 0), 2) AS carbohydrates_per_day,
               round(sum(fats)                      / nullif(count(*), 0), 2) AS fats_per_day,
               round(sum(water_ml)::numeric         / nullif(count(*), 0), 2) AS water_ml_per_day,
               round(sum(activity_minutes)::numeric / nullif(count(*), 0), 2) AS activity_minutes_per_day
          FROM resumes
      ), poids AS (
        SELECT count(*) AS weight_records_count,
               -- Premier et dernier releve de la periode, par INSTANT DE RELEVE
               -- et non de saisie : l'utilisateur peut noter le soir un poids
               -- mesure le matin, et c'est la mesure qui ordonne.
               (array_agg(w.weight_kg ORDER BY w.recorded_at ASC,  w.id ASC))[1]  AS weight_first,
               (array_agg(w.weight_kg ORDER BY w.recorded_at DESC, w.id DESC))[1] AS weight_last
          FROM weight_records w
         WHERE w.user_id = $1
           AND w.recorded_at >= ${borneDuJourSql('$2', 0)}
           AND w.recorded_at <  ${borneDuJourSql('$3', 1)}
      )
      SELECT t.*, p.weight_records_count, p.weight_first, p.weight_last,
             p.weight_last - p.weight_first AS weight_difference
        FROM totaux t, poids p`,
      [userId, from, to],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      // Inatteignable : les deux CTE sont agregees, donc chacune rend une
      // ligne, meme vide. Present pour que le type soit honnete.
      throw new Error('La requete de statistiques n’a renvoye aucune ligne.');
    }

    return {
      from,
      to,
      daysInPeriod,
      daysTracked: Number(ligne.days_tracked),
      mealsTotal: Number(ligne.meals_total),
      caloriesConsumedTotal: ligne.calories_consumed_total,
      caloriesBurnedEstimatedTotal: ligne.calories_burned_estimated_total,
      proteinsTotal: ligne.proteins_total,
      carbohydratesTotal: ligne.carbohydrates_total,
      fatsTotal: ligne.fats_total,
      waterMlTotal: Number(ligne.water_ml_total),
      activityMinutesTotal: Number(ligne.activity_minutes_total),
      caloriesConsumedPerTrackedDay: ligne.calories_consumed_per_day,
      caloriesBurnedEstimatedPerTrackedDay: ligne.calories_burned_per_day,
      proteinsPerTrackedDay: ligne.proteins_per_day,
      carbohydratesPerTrackedDay: ligne.carbohydrates_per_day,
      fatsPerTrackedDay: ligne.fats_per_day,
      waterMlPerTrackedDay: ligne.water_ml_per_day,
      activityMinutesPerTrackedDay: ligne.activity_minutes_per_day,
      weightRecordsCount: Number(ligne.weight_records_count),
      weightFirst: ligne.weight_first,
      weightLast: ligne.weight_last,
      weightDifference: ligne.weight_difference,
    };
  }
}

/**
 * Decale une date nue d'un nombre de jours, en UTC.
 *
 * Passe par `Date.UTC` plutot que par une arithmetique sur la chaine : les mois
 * n'ont pas tous la meme longueur, et les annees bissextiles existent.
 */
const decalerDe = (date: string, jours: number): string => {
  const base = Date.parse(`${date}T00:00:00Z`);
  return new Date(base + jours * 86_400_000).toISOString().slice(0, 10);
};
