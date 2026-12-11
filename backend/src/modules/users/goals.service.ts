import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type { NumericString } from '../../database/numeric.js';
import {
  type CreateGoalDto,
  DEBUT_FUTUR_JOURS_MAX,
  type GoalDto,
  type GoalPageDto,
  OBJECTIF_DATE_MIN,
  type StatutObjectifDemandable,
  type UpdateGoalDto,
} from './dto/goal.dto.js';
import { PAGE_TAILLE_DEFAUT, type SearchGoalsDto } from './dto/search-goals.dto.js';
import { UserGoal } from './entities/user-goal.entity.js';
import { GoalStatus, type GoalType } from './users.enums.js';

/** Une ligne d'objectif telle que la requete de lecture la renvoie. */
interface LigneObjectif {
  readonly id: string;
  readonly goal_type: GoalType;
  readonly target_weight_kg: NumericString | null;
  readonly target_calories: number | null;
  readonly start_date: string;
  readonly end_date: string | null;
  readonly status: GoalStatus;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly total_rows?: string;
}

/**
 * Objectifs personnels de l'utilisateur.
 *
 * ## CE QUE CE SERVICE REFUSE DE FAIRE, ET C'EST LE POINT PRINCIPAL
 *
 * Le §5.3 impose : « Ne transforme pas automatiquement un objectif en
 * prescription medicale ou en restriction alimentaire. » Trois refus en
 * decoulent, tous deliberes :
 *
 *  1. **Le serveur ne calcule aucune cible calorique.** Poids, taille, age et
 *     sexe sont au profil ; en deriver un metabolisme de base puis une cible
 *     serait produire une prescription a partir de donnees corporelles, sans
 *     professionnel de sante. La cible vient de l'utilisateur, ou reste vide.
 *  2. **Le serveur ne cloture aucun objectif automatiquement.** Ni a
 *     l'echeance, ni quand un nouveau est cree. Il ne sait pas si un objectif
 *     a ete atteint ou abandonne, et le deviner inscrirait une information
 *     fausse dans l'historique que le §5.3 demande justement de conserver.
 *  3. **Aucune liste d'aliments, ni interdits ni conseilles.** Un objectif dit
 *     ce que l'utilisateur vise, pas ce qu'il a le droit de manger.
 *
 * ## UN SEUL OBJECTIF ACTIF, ET CREATION EN 409 PLUTOT QU'EN BASCULE
 *
 * L'index unique partiel `user_goals_un_seul_actif` borne a un le nombre
 * d'objectifs simultanement actifs - pas l'historique. Deux conceptions
 * etaient possibles pour la creation :
 *
 *  - **basculer l'ancien automatiquement** : confortable, mais le serveur
 *    devrait choisir entre `achieved` et `abandoned`, donc se tromper une fois
 *    sur deux et polluer l'historique ;
 *  - **refuser avec 409** : retenue. Le client cloture explicitement l'ancien,
 *    en disant s'il a ete atteint ou abandonne. C'est exactement l'information
 *    que seul l'utilisateur detient.
 *
 * ## LE CLOISONNEMENT EST DANS LA FORME DES REQUETES
 *
 * Toutes les clauses `WHERE` portent `user_id = $1`, et l'identifiant vient du
 * jeton verifie. Un objectif d'autrui ne remonte jamais, et la reponse est
 * 404 - pas 403, qui confirmerait au demandeur que l'identifiant existe.
 */
@Injectable()
export class GoalsService {
  private readonly logger = new Logger(GoalsService.name);

  constructor(
    @InjectRepository(UserGoal)
    private readonly goals: Repository<UserGoal>,
  ) {}

  /**
   * Cree un objectif, qui nait `active`.
   *
   * @param userId proprietaire, issu du jeton
   * @param dto type, cibles facultatives, periode
   * @returns l'objectif cree
   * @throws {BadRequestException} dates invalides ou incoherentes
   * @throws {ConflictException} un objectif est deja actif
   */
  public async create(userId: string, dto: CreateGoalDto): Promise<GoalDto> {
    this.verifierDates(dto.startDate, dto.endDate);

    // L'insertion est conditionnee par un `NOT EXISTS` plutot que precedee
    // d'une lecture : entre une lecture et une insertion, un second appel
    // concurrent pourrait inserer, et c'est alors l'index unique partiel qui
    // leverait - en 500, avec un message PostgreSQL. Ici, zero ligne inseree
    // signifie « un objectif est deja actif », et la reponse est un 409 clair.
    const creees = await this.goals.manager.query<{ id: string }[]>(
      `INSERT INTO user_goals
         (user_id, goal_type, target_weight_kg, target_calories, start_date, end_date, status)
       SELECT $1, $2, $3, $4, $5::date, $6::date, 'active'
        WHERE NOT EXISTS (
              SELECT 1 FROM user_goals g
               WHERE g.user_id = $1 AND g.status = 'active')
      RETURNING id`,
      [
        userId,
        dto.goalType,
        dto.targetWeightKg ?? null,
        dto.targetCalories ?? null,
        dto.startDate,
        dto.endDate ?? null,
      ],
    );

    const id = creees[0]?.id;
    if (id === undefined) {
      const actif = await this.lireActifOuNull(userId);
      throw new ConflictException(
        `Un objectif est deja actif${actif === null ? '' : ` (${actif.id})`}. ` +
          `Cloturez-le d'abord — en indiquant s'il a ete atteint ou abandonne — ` +
          `puis creez le nouveau. Le serveur ne choisit pas a votre place.`,
      );
    }

    this.logger.log(`Objectif ${id} cree pour l'utilisateur ${userId}.`);
    return this.read(userId, id);
  }

  /**
   * Historique des objectifs, filtre et pagine.
   *
   * @param userId proprietaire, issu du jeton
   * @param dto statut, type, pagination ; tous facultatifs
   * @returns une page d'objectifs, du plus recent au plus ancien
   */
  public async search(userId: string, dto: SearchGoalsDto): Promise<GoalPageDto> {
    const limit = dto.limit ?? PAGE_TAILLE_DEFAUT;
    const offset = dto.offset ?? 0;

    const conditions = ['g.user_id = $1'];
    const parametres: unknown[] = [userId];

    const ajouter = (condition: string, valeur: unknown): void => {
      parametres.push(valeur);
      conditions.push(condition.replace('$n', `$${String(parametres.length)}`));
    };

    if (dto.status !== undefined) {
      ajouter('g.status = $n', dto.status);
    }
    if (dto.goalType !== undefined) {
      ajouter('g.goal_type = $n', dto.goalType);
    }

    parametres.push(limit, offset);
    const indexLimit = parametres.length - 1;
    const indexOffset = parametres.length;

    const lignes = await this.goals.manager.query<LigneObjectif[]>(
      `${SELECTION_COMMUNE}
        WHERE ${conditions.join(' AND ')}
        ORDER BY g.start_date DESC, g.created_at DESC, g.id DESC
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
   * Lit l'objectif actif.
   *
   * @param userId proprietaire, issu du jeton
   * @returns l'objectif actif
   * @throws {NotFoundException} aucun objectif actif
   *
   * Route distincte de l'historique parce que c'est la lecture la plus
   * frequente : chaque ecran qui affiche une progression en a besoin. La faire
   * passer par `GET ?status=active` obligerait le client a deballer une page
   * pour en extraire zero ou un element.
   */
  public async readActive(userId: string): Promise<GoalDto> {
    const actif = await this.lireActifOuNull(userId);

    if (actif === null) {
      throw new NotFoundException('Aucun objectif actif sur ce compte.');
    }

    return actif;
  }

  /**
   * Lit un objectif.
   *
   * @throws {NotFoundException} inexistant OU appartenant a autrui
   */
  public async read(userId: string, goalId: string): Promise<GoalDto> {
    return versDto(await this.lireLigneOuEchouer(userId, goalId));
  }

  /**
   * Modifie les cibles ou la date de fin d'un objectif ACTIF.
   *
   * @throws {NotFoundException} inexistant ou appartenant a autrui
   * @throws {ConflictException} objectif deja cloture
   * @throws {BadRequestException} date de fin anterieure au debut
   *
   * `goalType` n'est pas modifiable : un changement de nature est un nouvel
   * objectif, pas une correction - sinon l'historique perdrait la trace qu'un
   * objectif a existe puis a ete remplace.
   */
  public async update(userId: string, goalId: string, dto: UpdateGoalDto): Promise<GoalDto> {
    const ligne = await this.lireLigneOuEchouer(userId, goalId);

    if (ligne.status !== GoalStatus.Active) {
      throw new ConflictException(
        `Cet objectif est ${ligne.status} : il appartient a l'historique et n'est plus ` +
          `modifiable.`,
      );
    }

    const finVoulue = dto.endDate ?? ligne.end_date;
    this.verifierDates(ligne.start_date, finVoulue, { debutDejaEnregistre: true });

    const [modifiees] = await this.goals.manager.query<[{ id: string }[], number]>(
      // `coalesce` ne conviendrait pas : il ne distingue pas « champ absent »
      // de « valeur nulle demandee ». Le service a deja resolu les valeurs
      // finales, donc l'UPDATE les ecrit telles quelles.
      `UPDATE user_goals
          SET target_weight_kg = $3,
              target_calories  = $4,
              end_date         = $5::date,
              updated_at       = now()
        WHERE id = $2 AND user_id = $1 AND status = 'active'
      RETURNING id`,
      [
        userId,
        goalId,
        dto.targetWeightKg ?? ligne.target_weight_kg,
        dto.targetCalories ?? ligne.target_calories,
        finVoulue,
      ],
    );

    if (modifiees[0] === undefined) {
      // Le statut a change entre la lecture et l'ecriture : un autre appel a
      // cloture l'objectif entre-temps.
      throw new ConflictException("Cet objectif vient d'etre cloture : il n'est plus modifiable.");
    }

    return this.read(userId, goalId);
  }

  /**
   * Cloture un objectif actif.
   *
   * @param statut `achieved` ou `abandoned` — l'information que seul
   *   l'utilisateur detient
   * @throws {NotFoundException} inexistant ou appartenant a autrui
   * @throws {ConflictException} objectif deja cloture
   *
   * Irreversible. Un objectif clos est de l'historique : le reactiver
   * entrerait de plus en conflit avec l'index unique partiel si un autre
   * objectif a ete cree depuis.
   */
  public async changeStatus(
    userId: string,
    goalId: string,
    statut: StatutObjectifDemandable,
  ): Promise<GoalDto> {
    const ligne = await this.lireLigneOuEchouer(userId, goalId);

    if (ligne.status !== GoalStatus.Active) {
      throw new ConflictException(
        `Cet objectif est deja ${ligne.status} : son statut ne peut plus changer.`,
      );
    }

    const [modifiees] = await this.goals.manager.query<[{ id: string }[], number]>(
      // Conditionne sur `status = 'active'` : si deux appels arrivent
      // ensemble, le second ne modifie rien et recoit un 409, au lieu
      // d'ecraser le premier verdict.
      `UPDATE user_goals SET status = $3, updated_at = now()
        WHERE id = $2 AND user_id = $1 AND status = 'active'
      RETURNING id`,
      [userId, goalId, statut],
    );

    if (modifiees[0] === undefined) {
      throw new ConflictException("Cet objectif vient d'etre cloture par ailleurs.");
    }

    this.logger.log(`Objectif ${goalId} cloture en ${statut}.`);
    return this.read(userId, goalId);
  }

  /**
   * Supprime un objectif.
   *
   * @throws {NotFoundException} inexistant ou appartenant a autrui
   *
   * Suppression REELLE, et distincte de la cloture. `abandoned` signifie
   * « cet objectif a existe, je ne l'ai pas tenu » ; la suppression signifie
   * « cet objectif n'aurait jamais du etre saisi ». Les deux sont legitimes, et
   * la seconde ne peut pas etre refusee a l'utilisateur sur ses propres
   * donnees.
   *
   * Rien ne depend d'un objectif : `recommendations` n'a pas de colonne
   * `goal_id`, donc aucune ligne n'est orpheline. Un conseil deja produit
   * garde son texte et son motif, qui portent les chiffres de l'epoque.
   */
  public async remove(userId: string, goalId: string): Promise<void> {
    const [supprimees] = await this.goals.manager.query<[{ id: string }[], number]>(
      `DELETE FROM user_goals WHERE id = $2 AND user_id = $1 RETURNING id`,
      [userId, goalId],
    );

    if (supprimees[0] === undefined) {
      throw new NotFoundException('Aucun objectif de cet identifiant sur ce compte.');
    }

    this.logger.log(`Objectif ${goalId} supprime.`);
  }

  /** L'objectif actif, ou `null`. Utilise aussi par le moteur de l'etape 10. */
  private async lireActifOuNull(userId: string): Promise<GoalDto | null> {
    const lignes = await this.goals.manager.query<LigneObjectif[]>(
      `${SELECTION_COMMUNE} WHERE g.user_id = $1 AND g.status = 'active'`,
      [userId],
    );

    const ligne = lignes[0];
    return ligne === undefined ? null : versDto(ligne);
  }

  /**
   * Lit une ligne, ou echoue.
   *
   * @throws {NotFoundException} inexistante ou appartenant a autrui - le meme
   *   message dans les deux cas, pour ne rien divulguer
   */
  private async lireLigneOuEchouer(userId: string, goalId: string): Promise<LigneObjectif> {
    const lignes = await this.goals.manager.query<LigneObjectif[]>(
      `${SELECTION_COMMUNE} WHERE g.user_id = $1 AND g.id = $2`,
      [userId, goalId],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      throw new NotFoundException('Aucun objectif de cet identifiant sur ce compte.');
    }

    return ligne;
  }

  /**
   * Verifie la periode d'un objectif.
   *
   * @param options.debutDejaEnregistre la date de debut vient de la base, donc
   *   elle a deja passe ces controles ; seule la coherence est a revoir
   * @throws {BadRequestException} date inexistante, hors bornes, ou periode
   *   inversee
   *
   * Le CHECK `ck_user_goals_periode` refuserait de toute facon une periode
   * inversee, mais par une erreur 500. Le controle est donc fait ici aussi : la
   * contrainte reste le dernier rempart, pas le premier.
   */
  private verifierDates(
    debut: string,
    fin: string | null | undefined,
    options?: { debutDejaEnregistre: boolean },
  ): void {
    if (options?.debutDejaEnregistre !== true) {
      this.verifierUneDate(debut, 'startDate');

      const limite = new Date(Date.now() + DEBUT_FUTUR_JOURS_MAX * 86_400_000)
        .toISOString()
        .slice(0, 10);

      if (debut > limite) {
        // Un objectif qui commence demain a du sens - decider lundi de
        // demarrer le 1er du mois est courant. Dans dix ans, non.
        throw new BadRequestException(
          `La date de debut « ${debut} » est trop loin dans le futur : la limite ` +
            `acceptee est ${limite}.`,
        );
      }
    }

    if (fin === null || fin === undefined) {
      return;
    }

    this.verifierUneDate(fin, 'endDate');

    // Comparaison de chaines volontaire : le format AAAA-MM-JJ est
    // lexicographiquement ordonne, donc exacte, et elle ne construit aucune
    // Date - donc aucun fuseau ne s'en mele.
    if (fin < debut) {
      throw new BadRequestException(
        `La date de fin « ${fin} » est anterieure a la date de debut « ${debut} ».`,
      );
    }
  }

  /** Verifie qu'une date existe et tient dans les bornes. */
  private verifierUneDate(date: string, champ: string): void {
    const analysee = new Date(`${date}T00:00:00Z`);

    if (Number.isNaN(analysee.getTime())) {
      throw new BadRequestException(`${champ} : la date « ${date} » n'existe pas.`);
    }

    // `new Date` REPORTE un jour impossible au lieu d'echouer : le 30 fevrier
    // devient le 2 mars. La comparaison a la date ECRITE est ce qui l'attrape -
    // comparer a une date recalculee appliquerait le meme report, piege
    // rencontre et mesure a l'etape 9.
    if (analysee.toISOString().slice(0, 10) !== date) {
      throw new BadRequestException(
        `${champ} : la date « ${date} » n'existe pas, elle a ete ramenee au ` +
          `${analysee.toISOString().slice(0, 10)}.`,
      );
    }

    if (date < OBJECTIF_DATE_MIN) {
      throw new BadRequestException(
        `${champ} : la date « ${date} » est anterieure au ${OBJECTIF_DATE_MIN}.`,
      );
    }
  }
}

/**
 * Selection commune aux quatre lectures.
 *
 * `start_date::text` et `end_date::text` : sans le cast, le pilote rend un
 * objet `Date` pour une colonne `date`, et le fuseau du serveur peut decaler le
 * jour d'un cran a la serialisation JSON. Le texte traverse intact.
 */
const SELECTION_COMMUNE = `
  SELECT g.id,
         g.goal_type,
         g.target_weight_kg,
         g.target_calories,
         g.start_date::text AS start_date,
         g.end_date::text   AS end_date,
         g.status,
         g.created_at,
         g.updated_at,
         count(*) OVER () AS total_rows
    FROM user_goals g`;

/** Traduit une ligne en DTO. */
function versDto(ligne: LigneObjectif): GoalDto {
  return {
    id: ligne.id,
    goalType: ligne.goal_type,
    targetWeightKg: ligne.target_weight_kg,
    targetCalories: ligne.target_calories,
    startDate: ligne.start_date,
    endDate: ligne.end_date,
    status: ligne.status,
    createdAt: ligne.created_at,
    updatedAt: ligne.updated_at,
  };
}
