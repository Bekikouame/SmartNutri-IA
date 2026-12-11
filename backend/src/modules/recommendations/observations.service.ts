import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type { NumericString } from '../../database/numeric.js';
import type { GoalType } from '../users/users.enums.js';
import { Recommendation } from './entities/recommendation.entity.js';

/** Largeur de la fenetre d'observation, en jours. */
export const FENETRE_JOURS = 7;

/** Largeur de la fenetre de comparaison, en jours, prise AVANT la fenetre. */
export const HABITUDE_JOURS = 30;

/**
 * Ce que le moteur sait de l'utilisateur a un instant donne.
 *
 * Toutes les valeurs `numeric` sont des **chaines** : elles viennent de
 * PostgreSQL, qui a fait les divisions et les arrondis (D-012). Elles ne sont
 * converties en nombre que pour une comparaison de seuil, jamais pour un
 * calcul reinjecte en base.
 */
export interface Observations {
  /** Nombre de jours DISTINCTS ou un repas confirme existe dans la fenetre. */
  readonly joursAvecRepas: number;
  /** Apport moyen par jour SUIVI, pas par jour de la fenetre. Voir le service. */
  readonly kcalParJourSuivi: NumericString | null;
  readonly premierJourSuivi: string | null;
  readonly dernierJourSuivi: string | null;

  readonly seancesFenetre: number;
  readonly seancesAvantFenetre: number;
  readonly derniereSeance: Date | null;

  readonly joursAvecEauFenetre: number;
  readonly mlParJourFenetre: NumericString | null;
  readonly joursAvecEauHabitude: number;
  readonly mlParJourHabitude: NumericString | null;

  /**
   * Ecart de l'apport moyen a la cible, en pourcentage signe.
   *
   * Calcule par PostgreSQL et non en TypeScript : il finit dans le texte du
   * motif, donc en base. Une division faite en flottant binaire y inscrirait
   * un chiffre legerement faux, et un motif doit pouvoir etre refait a la main
   * par qui le lit (D-012).
   */
  readonly ecartCaloriquePct: NumericString | null;

  /** Hydratation de la fenetre en pourcentage de l'habitude. Calcule en SQL. */
  readonly ratioHydratationPct: NumericString | null;

  readonly objectifId: string | null;
  readonly objectifType: GoalType | null;
  readonly objectifCibleCalories: number | null;
  readonly objectifFin: string | null;

  readonly allergiesDeclarees: number;
  /** Analyses de photo FAITES DANS LA FENETRE, et non depuis toujours : le
   *  rappel sur les allergenes doit cesser quand l'usage cesse. */
  readonly analysesPhotoFenetre: number;

  /** Age du compte en jours : un compte neuf ne doit pas etre sollicite. */
  readonly ageDuCompteJours: number;
}

/** Ligne brute renvoyee par la requete d'observation. */
interface LigneObservations {
  readonly jours_avec_repas: string;
  readonly kcal_par_jour_suivi: NumericString | null;
  readonly premier_jour_suivi: string | null;
  readonly dernier_jour_suivi: string | null;
  readonly seances_fenetre: string;
  readonly seances_avant_fenetre: string;
  readonly derniere_seance: Date | null;
  readonly jours_avec_eau_fenetre: string;
  readonly ml_par_jour_fenetre: NumericString | null;
  readonly jours_avec_eau_habitude: string;
  readonly ml_par_jour_habitude: NumericString | null;
  readonly ecart_calorique_pct: NumericString | null;
  readonly ratio_hydratation_pct: NumericString | null;
  readonly objectif_id: string | null;
  readonly objectif_type: GoalType | null;
  readonly objectif_cible_calories: number | null;
  readonly objectif_fin: string | null;
  readonly allergies_declarees: string;
  readonly analyses_photo_fenetre: string;
  readonly age_du_compte_jours: string;
}

/**
 * Lecture des faits sur lesquels le moteur de recommandations se fonde.
 *
 * ## UNE SEULE REQUETE, ET POURQUOI
 *
 * Les dix-huit chiffres sont lus en une instruction. Les lire en huit requetes
 * successives les prendrait a huit instants differents : un repas confirme
 * entre la troisieme et la cinquieme ferait apparaitre un apport moyen
 * incoherent avec le nombre de jours suivis, et le motif inscrit en base
 * dirait quelque chose de faux. Un conseil doit pouvoir etre explique par les
 * chiffres qu'il porte.
 *
 * ## SEULES LES DONNEES CONFIRMEES SONT LUES
 *
 * Le §9 impose : « Ne pas utiliser les detections IA non validees pour
 * alimenter les statistiques definitives. » Les apports viennent donc de
 * `meal_items` sur des repas au statut `confirmed` **uniquement** - jamais de
 * `detected_foods`, et pas davantage d'un repas `draft` ou
 * `pending_confirmation`, dont le contenu peut encore changer.
 *
 * ## CE SERVICE NE LIT JAMAIS LE NOM D'UN ALIMENT
 *
 * Aucune colonne `food_items.name` n'apparait dans la requete, et c'est
 * volontaire : c'est la garantie structurelle decrite dans `wording.ts`. Un
 * moteur qui ne connait pas le nom des aliments ne peut en suggerer aucun,
 * donc ne peut pas suggerer un allergene a quelqu'un qui l'a declare.
 */
@Injectable()
export class ObservationsService {
  constructor(
    @InjectRepository(Recommendation)
    private readonly recommendations: Repository<Recommendation>,
  ) {}

  /**
   * Lit les observations d'un utilisateur.
   *
   * @param userId proprietaire, issu du jeton
   * @returns les faits de la fenetre courante
   *
   * ## LA MOYENNE EST PAR JOUR **SUIVI**, PAS PAR JOUR DE LA FENETRE
   *
   * C'est la decision la plus importante de ce fichier. Diviser l'apport total
   * par sept donnerait, pour quelqu'un qui n'a enregistre que deux journees,
   * une moyenne effondree - et le moteur annoncerait un ecart enorme a
   * l'objectif, qui ne dirait rien d'autre que « vous n'avez pas tout
   * enregistre ». Sur une application de nutrition, c'est exactement le faux
   * reproche que le §5.16 interdit.
   *
   * La moyenne est donc calculee sur les jours effectivement suivis, et
   * `joursAvecRepas` est renvoye a cote pour que les regles puissent exiger
   * une couverture suffisante avant de conclure quoi que ce soit.
   */
  public async lire(userId: string): Promise<Observations> {
    const lignes = await this.recommendations.manager.query<LigneObservations[]>(
      `WITH p AS (
         SELECT $1::uuid                                      AS uid,
                (current_date - $2::int)                      AS debut_fenetre,
                (current_date - $2::int - $3::int)            AS debut_habitude,
                (now() - make_interval(days => $2::int))      AS debut_fenetre_instant,
                (now() - make_interval(days => $2::int + $3::int)) AS debut_habitude_instant
       ),
       repas AS (
         SELECT count(DISTINCT m.meal_date)                        AS jours,
                sum(mi.calories)                                   AS total_kcal,
                min(m.meal_date)::text                             AS premier,
                max(m.meal_date)::text                             AS dernier
           FROM p
           JOIN meals m      ON m.user_id = p.uid
                            AND m.status = 'confirmed'
                            AND m.meal_date > p.debut_fenetre
           JOIN meal_items mi ON mi.meal_id = m.id
       ),
       eau_fenetre AS (
         SELECT count(DISTINCT date_trunc('day', w.consumed_at)) AS jours,
                sum(w.quantity_ml)                               AS total_ml
           FROM p JOIN water_intake w ON w.user_id = p.uid
                                     AND w.consumed_at > p.debut_fenetre_instant
       ),
       eau_habitude AS (
         SELECT count(DISTINCT date_trunc('day', w.consumed_at)) AS jours,
                sum(w.quantity_ml)                               AS total_ml
           FROM p JOIN water_intake w ON w.user_id = p.uid
                                     AND w.consumed_at > p.debut_habitude_instant
                                     AND w.consumed_at <= p.debut_fenetre_instant
       )
       SELECT
         r.jours::text                                            AS jours_avec_repas,
         -- La division est faite par PostgreSQL sur des numeric (D-012).
         -- « nullif » rend NULL plutot que zero quand aucun jour n'est suivi :
         -- « aucune donnee » et « zero kilocalorie » ne disent pas la meme
         -- chose, et une regle qui les confondrait conclurait sur du vide.
         round(r.total_kcal / nullif(r.jours, 0), 2)              AS kcal_par_jour_suivi,
         r.premier                                                AS premier_jour_suivi,
         r.dernier                                                AS dernier_jour_suivi,
         (SELECT count(*) FROM activity_sessions s, p
           WHERE s.user_id = p.uid
             AND s.performed_at > p.debut_fenetre_instant)::text   AS seances_fenetre,
         (SELECT count(*) FROM activity_sessions s, p
           WHERE s.user_id = p.uid
             AND s.performed_at <= p.debut_fenetre_instant)::text  AS seances_avant_fenetre,
         (SELECT max(s.performed_at) FROM activity_sessions s, p
           WHERE s.user_id = p.uid)                                AS derniere_seance,
         ef.jours::text                                            AS jours_avec_eau_fenetre,
         round(ef.total_ml / nullif(ef.jours, 0)::numeric, 0)       AS ml_par_jour_fenetre,
         eh.jours::text                                            AS jours_avec_eau_habitude,
         round(eh.total_ml / nullif(eh.jours, 0)::numeric, 0)       AS ml_par_jour_habitude,
         -- Les deux ratios sont calcules ICI, par PostgreSQL, parce qu'ils
         -- finissent dans le texte du motif inscrit en base (D-012).
         round((r.total_kcal / nullif(r.jours, 0) - g.target_calories)
               / nullif(g.target_calories, 0)::numeric * 100, 1)        AS ecart_calorique_pct,
         round(ef.total_ml::numeric / nullif(ef.jours, 0)
               / nullif(eh.total_ml::numeric / nullif(eh.jours, 0), 0)
               * 100, 0)                                                AS ratio_hydratation_pct,
         g.id                                                      AS objectif_id,
         g.goal_type                                               AS objectif_type,
         g.target_calories                                         AS objectif_cible_calories,
         g.end_date::text                                          AS objectif_fin,
         (SELECT count(*) FROM user_allergies a, p
           WHERE a.user_id = p.uid)::text                          AS allergies_declarees,
         (SELECT count(*) FROM ai_analyses an
            JOIN meals m2 ON m2.id = an.meal_id, p
           WHERE m2.user_id = p.uid
             AND an.created_at > p.debut_fenetre_instant)::text     AS analyses_photo_fenetre,
         (SELECT extract(day FROM (now() - u.created_at))::int::text
            FROM users u, p WHERE u.id = p.uid)                    AS age_du_compte_jours
       FROM repas r, eau_fenetre ef, eau_habitude eh
       LEFT JOIN p ON true
       LEFT JOIN user_goals g ON g.user_id = p.uid AND g.status = 'active'`,
      [userId, FENETRE_JOURS, HABITUDE_JOURS],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      // Inatteignable : les trois CTE agregees produisent toujours une ligne,
      // meme vide. Present pour que le type soit honnete.
      throw new Error("La requete d'observation n'a renvoye aucune ligne.");
    }

    return {
      joursAvecRepas: Number(ligne.jours_avec_repas),
      kcalParJourSuivi: ligne.kcal_par_jour_suivi,
      premierJourSuivi: ligne.premier_jour_suivi,
      dernierJourSuivi: ligne.dernier_jour_suivi,
      seancesFenetre: Number(ligne.seances_fenetre),
      seancesAvantFenetre: Number(ligne.seances_avant_fenetre),
      derniereSeance: ligne.derniere_seance,
      joursAvecEauFenetre: Number(ligne.jours_avec_eau_fenetre),
      mlParJourFenetre: ligne.ml_par_jour_fenetre,
      joursAvecEauHabitude: Number(ligne.jours_avec_eau_habitude),
      mlParJourHabitude: ligne.ml_par_jour_habitude,
      ecartCaloriquePct: ligne.ecart_calorique_pct,
      ratioHydratationPct: ligne.ratio_hydratation_pct,
      objectifId: ligne.objectif_id,
      objectifType: ligne.objectif_type,
      objectifCibleCalories: ligne.objectif_cible_calories,
      objectifFin: ligne.objectif_fin,
      allergiesDeclarees: Number(ligne.allergies_declarees),
      analysesPhotoFenetre: Number(ligne.analyses_photo_fenetre),
      ageDuCompteJours: Number(ligne.age_du_compte_jours),
    };
  }
}
