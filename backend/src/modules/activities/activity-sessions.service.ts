import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type { NumericString } from '../../database/numeric.js';
import type { Intensity } from './activities.enums.js';
import {
  METHODE_ESTIMATION,
  expressionEstimationSql,
  expressionMetSql,
  sousRequetePoidsSql,
} from './calories-estimation.js';
import {
  type ActivitySessionDto,
  type ActivitySessionPageDto,
  type CreateActivitySessionDto,
  SEANCE_DATE_MIN,
  TOLERANCE_FUTUR_MINUTES,
  type UpdateActivitySessionDto,
} from './dto/activity-session.dto.js';
import {
  PAGE_TAILLE_DEFAUT,
  type SearchActivitySessionsDto,
} from './dto/search-activity-sessions.dto.js';
import { ActivitySession } from './entities/activity-session.entity.js';
import { DailySummariesService } from '../tracking/daily-summaries.service.js';
import { joursDesInstants } from '../tracking/jour.js';

/** Une ligne de seance telle que la requete de lecture la renvoie. */
interface LigneSeance {
  readonly id: string;
  readonly duration_minutes: number;
  readonly calories_burned_estimated: NumericString | null;
  readonly weight_kg_used: NumericString | null;
  readonly performed_at: Date;
  readonly notes: string | null;
  readonly created_at: Date;
  readonly activity_id: string;
  readonly activity_name: string;
  readonly activity_category: string;
  readonly activity_intensity: Intensity;
  readonly total_rows?: string;
}

/**
 * Seances d'activite de l'utilisateur : creation, historique, modification,
 * suppression.
 *
 * ## LE CLOISONNEMENT EST DANS LA FORME DES REQUETES
 *
 * Meme regle qu'aux etapes 5, 7 et 8. Toutes les requetes portent
 * `user_id = $1` dans leur `WHERE`, et l'identifiant vient du jeton verifie.
 * Il n'y a aucun endroit ou l'on lit d'abord la ligne puis ou l'on compare son
 * proprietaire : la seance d'autrui ne remonte jamais, et la reponse est 404 -
 * pas 403, qui confirmerait au demandeur que l'identifiant existe.
 *
 * ## L'ESTIMATION EST CALCULEE ICI, JAMAIS RECUE
 *
 * Voir `calories-estimation.ts` pour la methode et ses limites, et
 * `CreateActivitySessionDto` pour la raison du refus d'un chiffre client.
 *
 * ## L'ESTIMATION EST UN INSTANTANE, PAS UNE VUE
 *
 * Elle est **stockee** a la creation, et non recalculee a chaque lecture.
 * C'est un choix, pas une facilite : recalculer a la lecture ferait changer
 * l'historique de l'utilisateur chaque fois qu'il se pese. Une seance de mars
 * verrait son estimation bouger en decembre, et les resumes quotidiens de
 * l'etape 11 ne seraient plus reproductibles.
 *
 * Consequence assumee : une seance creee alors qu'aucun poids n'etait connu
 * garde `null`, meme apres le premier releve de poids. Un `PATCH` sur cette
 * seance relance l'estimation et la comble. Il n'y a pas de rattrapage
 * automatique, qui demanderait un traitement declenche par l'ecriture d'un
 * releve de poids - donc l'etape 11.
 */
@Injectable()
export class ActivitySessionsService {
  private readonly logger = new Logger(ActivitySessionsService.name);

  constructor(
    @InjectRepository(ActivitySession)
    private readonly sessions: Repository<ActivitySession>,
    // Etape 11 : le resume d'une journee doit suivre les seances (§5.19). La
    // dependance ne va que dans ce sens - le module de suivi lit
    // `activity_sessions` en SQL et ne connait pas celui-ci.
    private readonly resumes: DailySummariesService,
  ) {}

  /**
   * Enregistre une seance realisee.
   *
   * @param userId proprietaire, issu du jeton
   * @param dto activite, duree, instant, notes facultatives
   * @returns la seance creee, estimation comprise
   * @throws {BadRequestException} instant invalide, ou dans le futur
   * @throws {NotFoundException} activite absente du catalogue
   *
   * ## UNE SEULE REQUETE, ET POURQUOI
   *
   * L'insertion lit l'intensite de l'activite, le poids le plus proche, calcule
   * l'estimation et ecrit la ligne **en une instruction**. Enchainer trois
   * requetes - lire l'activite, lire le poids, inserer - laisserait une fenetre
   * pendant laquelle l'activite peut disparaitre du catalogue, et produirait
   * alors une violation de cle etrangere (erreur 500) la ou un 404 est la
   * bonne reponse.
   *
   * `INSERT ... SELECT ... FROM activities WHERE id = $2` n'insere rien si
   * l'activite n'existe pas : zero ligne retournee, donc 404, sans transaction
   * ni verrou.
   *
   * ## POURQUOI LA DUREE PORTE UN CAST EXPLICITE
   *
   * `$3` apparait DEUX fois : comme valeur de la colonne `duration_minutes`
   * (un `smallint`) et comme operande du calcul (un `numeric`). PostgreSQL
   * deduit le type de chaque parametre une seule fois pour toute
   * l'instruction, et refusait la requete par
   * « inconsistent types deduced for parameter $3 ». Les deux usages portent
   * donc leur cast : `$3::smallint` pour la colonne, `$3::numeric` dans la
   * formule. Mesure en base, et non devine - c'est la meme ambiguite dans
   * `update`.
   */
  public async create(userId: string, dto: CreateActivitySessionDto): Promise<ActivitySessionDto> {
    const instant = this.verifierInstant(dto.performedAt);

    const creees = await this.sessions.manager.query<{ id: string }[]>(
      `INSERT INTO activity_sessions
         (user_id, activity_id, duration_minutes, calories_burned_estimated,
          weight_kg_used, performed_at, notes)
       SELECT $1, a.id, $3::smallint,
              ${expressionEstimationSql(
                sousRequetePoidsSql('$1', '$4::timestamptz'),
                '$3',
                expressionMetSql('a.met', 'a.intensity'),
              )},
              ${sousRequetePoidsSql('$1', '$4::timestamptz')},
              $4::timestamptz, $5
         FROM activities a
        WHERE a.id = $2
      RETURNING id`,
      [userId, dto.activityId, dto.durationMinutes, instant.toISOString(), dto.notes ?? null],
    );

    const id = creees[0]?.id;
    if (id === undefined) {
      throw new NotFoundException("Cette activite n'existe pas dans le catalogue.");
    }

    // ETAPE 11 : la journee de la seance change de totaux. Le jour est deduit
    // par la MEME expression SQL que le decoupage des resumes, donc dans le
    // fuseau de l'utilisateur - si les deux divergeaient, une saisie
    // recalculerait une journee et en remplirait une autre.
    await this.resumes.recalculerJoursSansEchouer(
      userId,
      await joursDesInstants(this.sessions.manager, userId, [instant]),
    );

    return this.read(userId, id);
  }

  /**
   * Historique d'activite, filtre et pagine.
   *
   * @param userId proprietaire, issu du jeton
   * @param dto bornes d'instants, activite, pagination ; tous facultatifs
   * @returns une page de seances, de la plus recente a la plus ancienne
   * @throws {BadRequestException} si `from` est posterieur a `to`
   *
   * Le tri `performed_at DESC` est servi par l'index
   * `idx_activity_sessions_user_date`, declare croissant : PostgreSQL le
   * parcourt en sens inverse.
   */
  public async search(
    userId: string,
    dto: SearchActivitySessionsDto,
  ): Promise<ActivitySessionPageDto> {
    // Chaque borne est verifiee SEPAREMENT, et pas seulement quand les deux
    // sont fournies : `from=2026-02-30T10:00:00Z` respecte le format du DTO
    // mais ne designe aucun instant. Sans cette verification il atteindrait
    // PostgreSQL, qui repondrait par une erreur 22008 - soit un 500 la ou un
    // 400 est la bonne reponse. Le futur est autorise sur une borne de
    // recherche : demander « jusqu'a fin 2027 » est legitime.
    const debut =
      dto.from === undefined ? undefined : this.verifierInstant(dto.from, { futurAutorise: true });
    const fin =
      dto.to === undefined ? undefined : this.verifierInstant(dto.to, { futurAutorise: true });

    if (debut !== undefined && fin !== undefined && debut.getTime() > fin.getTime()) {
      // Comparaison d'INSTANTS et non de chaines : contrairement aux dates
      // AAAA-MM-JJ de l'etape 7, deux instants ISO-8601 portant des decalages
      // differents ne sont pas ordonnes lexicographiquement.
      // `2026-12-01T00:00:00+02:00` est ANTERIEUR a `2026-11-30T23:00:00Z`
      // alors que sa chaine est « plus grande ».
      throw new BadRequestException(
        `L'intervalle demande est vide : « from » (${dto.from ?? ''}) est posterieur a ` +
          `« to » (${dto.to ?? ''}).`,
      );
    }

    const limit = dto.limit ?? PAGE_TAILLE_DEFAUT;
    const offset = dto.offset ?? 0;

    const conditions = ['s.user_id = $1'];
    const parametres: unknown[] = [userId];

    const ajouter = (condition: string, valeur: unknown): void => {
      parametres.push(valeur);
      conditions.push(condition.replace('$n', `$${String(parametres.length)}`));
    };

    if (dto.from !== undefined) {
      ajouter('s.performed_at >= $n::timestamptz', dto.from);
    }
    if (dto.to !== undefined) {
      ajouter('s.performed_at <= $n::timestamptz', dto.to);
    }
    if (dto.activityId !== undefined) {
      ajouter('s.activity_id = $n', dto.activityId);
    }

    parametres.push(limit, offset);
    const indexLimit = parametres.length - 1;
    const indexOffset = parametres.length;

    const lignes = await this.sessions.manager.query<LigneSeance[]>(
      `${this.selectionCommune()}
        WHERE ${conditions.join(' AND ')}
        ORDER BY s.performed_at DESC, s.created_at DESC, s.id DESC
        LIMIT $${String(indexLimit)} OFFSET $${String(indexOffset)}`,
      parametres,
    );

    return {
      items: lignes.map((ligne) => this.versDto(ligne)),
      // `count(*) OVER ()` compte APRES le filtre et AVANT la limite : c'est
      // le total exact, sans seconde requete. Aucune ligne pour le porter
      // signifie bien zero.
      total: Number(lignes[0]?.total_rows ?? 0),
      limit,
      offset,
    };
  }

  /**
   * Lit une seance.
   *
   * @param userId proprietaire, issu du jeton
   * @param sessionId identifiant de la seance
   * @returns la seance, activite incluse
   * @throws {NotFoundException} si elle n'existe pas OU appartient a autrui
   */
  public async read(userId: string, sessionId: string): Promise<ActivitySessionDto> {
    return this.versDto(await this.lireLigneOuEchouer(userId, sessionId));
  }

  /**
   * Modifie une seance.
   *
   * @param userId proprietaire, issu du jeton
   * @param sessionId identifiant de la seance
   * @param dto champs a changer ; les absents sont conserves
   * @returns la seance modifiee, estimation relancee si besoin
   * @throws {NotFoundException} seance ou activite inexistante
   * @throws {BadRequestException} instant invalide ou futur
   *
   * ## L'ESTIMATION EST SYSTEMATIQUEMENT RELANCEE
   *
   * Elle est recalculee des que l'activite, la duree ou l'instant change -
   * c'est-a-dire a chaque fois qu'une de ses trois entrees bouge. Conserver
   * l'ancien chiffre apres avoir double la duree laisserait en base une valeur
   * qui ne correspond a rien, et qui alimenterait quand meme les resumes
   * quotidiens de l'etape 11.
   *
   * Une modification des seules `notes` ne la relance pas : les notes ne sont
   * pas une entree du calcul, et relancer ferait alors bouger le chiffre d'une
   * seance ancienne simplement parce que l'utilisateur a corrige une faute de
   * frappe.
   */
  public async update(
    userId: string,
    sessionId: string,
    dto: UpdateActivitySessionDto,
  ): Promise<ActivitySessionDto> {
    const ligne = await this.lireLigneOuEchouer(userId, sessionId);

    const instant =
      dto.performedAt === undefined ? ligne.performed_at : this.verifierInstant(dto.performedAt);
    const activityId = dto.activityId ?? ligne.activity_id;
    const duree = dto.durationMinutes ?? ligne.duration_minutes;

    const notes =
      dto.notes === undefined
        ? ligne.notes
        : // Chaine vide = effacement explicite. Sans cette traduction, la
          // colonne porterait une chaine vide, indistinguable de « vide » a
          // l'affichage mais distincte dans tout `IS NULL`.
          dto.notes === ''
          ? null
          : dto.notes;

    const estimationARelancer =
      dto.activityId !== undefined ||
      dto.durationMinutes !== undefined ||
      dto.performedAt !== undefined;

    // Le `FROM activities` sert a deux choses : lire l'intensite pour le
    // recalcul, ET verifier que la nouvelle activite existe. Si elle n'existe
    // pas, la jointure ne produit aucune ligne, donc aucune mise a jour, donc
    // 404 - au lieu d'une violation de cle etrangere en 500.
    const [modifiees] = await this.sessions.manager.query<[{ id: string }[], number]>(
      `UPDATE activity_sessions s
          SET activity_id      = a.id,
              duration_minutes = $4::smallint,
              performed_at     = $5::timestamptz,
              notes            = $6,
              calories_burned_estimated = CASE WHEN $7 THEN ${expressionEstimationSql(
                sousRequetePoidsSql('$1', '$5::timestamptz'),
                '$4',
                expressionMetSql('a.met', 'a.intensity'),
              )} ELSE s.calories_burned_estimated END,
              -- Le poids retenu suit l'estimation : les deux colonnes decrivent
              -- le MEME calcul. Mettre l'un a jour sans l'autre rendrait
              -- l'explication fausse, ce qui est pire que de ne rien expliquer.
              weight_kg_used = CASE WHEN $7 THEN ${sousRequetePoidsSql(
                '$1',
                '$5::timestamptz',
              )} ELSE s.weight_kg_used END
         FROM activities a
        WHERE s.id = $2 AND s.user_id = $1 AND a.id = $3
      RETURNING s.id`,
      [userId, sessionId, activityId, duree, instant.toISOString(), notes, estimationARelancer],
    );

    if (modifiees[0] === undefined) {
      throw new NotFoundException("Cette activite n'existe pas dans le catalogue.");
    }

    // ETAPE 11 : DEUX journees peuvent etre fausses - celle qu'on quitte et
    // celle qu'on rejoint. Ne recalculer que la nouvelle laisserait un cumul
    // perime derriere soi, et c'est le genre d'erreur qu'aucune lecture ne
    // signale.
    await this.resumes.recalculerJoursSansEchouer(
      userId,
      await joursDesInstants(this.sessions.manager, userId, [ligne.performed_at, instant]),
    );

    return this.read(userId, sessionId);
  }

  /**
   * Supprime une seance.
   *
   * @param userId proprietaire, issu du jeton
   * @param sessionId identifiant de la seance
   * @throws {NotFoundException} si elle n'existe pas OU appartient a autrui
   *
   * Suppression REELLE : une seance n'a pas de cycle de vie comme un repas, et
   * rien ne depend d'elle. Il n'y a donc rien a conserver - contrairement a un
   * repas `discarded`, dont l'etape 8 a besoin pour l'historique des analyses.
   *
   * `DELETE ... RETURNING` renvoie `[lignes, nombreAffecte]` et non `lignes` :
   * la forme du retour de `query` depend du verbe SQL. Mesure a l'etape 7 et
   * verrouillee par deux tests dans `test/database.e2e-spec.ts`.
   */
  public async remove(userId: string, sessionId: string): Promise<void> {
    // `performed_at` est rendu par le RETURNING parce que l'etape 11 en a
    // besoin pour savoir quelle journee recalculer : apres le DELETE, la ligne
    // n'existe plus pour le dire.
    const [supprimees] = await this.sessions.manager.query<
      [{ id: string; performed_at: Date }[], number]
    >(
      `DELETE FROM activity_sessions
             WHERE id = $2 AND user_id = $1
         RETURNING id, performed_at`,
      [userId, sessionId],
    );

    const supprimee = supprimees[0];
    if (supprimee === undefined) {
      throw new NotFoundException('Aucune seance de cet identifiant sur ce compte.');
    }

    await this.resumes.recalculerJoursSansEchouer(
      userId,
      await joursDesInstants(this.sessions.manager, userId, [supprimee.performed_at]),
    );

    this.logger.log(`Seance d'activite ${sessionId} supprimee.`);
  }

  /**
   * Lit une ligne de seance, ou echoue.
   *
   * @throws {NotFoundException} inexistante ou appartenant a autrui - le meme
   *   message dans les deux cas, pour ne rien divulguer
   */
  private async lireLigneOuEchouer(userId: string, sessionId: string): Promise<LigneSeance> {
    const lignes = await this.sessions.manager.query<LigneSeance[]>(
      `${this.selectionCommune()} WHERE s.user_id = $1 AND s.id = $2`,
      [userId, sessionId],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      throw new NotFoundException('Aucune seance de cet identifiant sur ce compte.');
    }

    return ligne;
  }

  /**
   * Selection commune aux trois lectures.
   *
   * @param indexUtilisateur numero du parametre portant l'identifiant
   *
   * Une seule definition plutot que trois requetes jumelles : la jointure sur
   * le catalogue changera au meme endroit pour les trois routes.
   *
   * ## LE POIDS EST LU DANS LA COLONNE, JAMAIS RECALCULE
   *
   * `s.weight_kg_used` et non une sous-requete sur `weight_records`. La
   * difference n'est pas un detail : relu a la lecture, le poids le plus proche
   * peut avoir change depuis - un nouveau releve, ou un releve corrige - et
   * l'explication d'un chiffre ancien deviendrait fausse sans que le chiffre
   * bouge.
   *
   * C'est ce que l'etape 9 ne pouvait pas faire, faute de colonne : elle avait
   * donc choisi de n'exposer aucun poids, ce qui etait honnete mais rendait
   * l'estimation invérifiable. La colonne tranche : le poids affiche est celui
   * qui a produit le chiffre, par construction.
   *
   * `sousRequetePoidsSql` reste utilise par `create` et `update`, ou il est a
   * sa place : c'est le moment ou le poids sert effectivement au calcul.
   */
  private selectionCommune(): string {
    return `SELECT s.id, s.duration_minutes, s.calories_burned_estimated,
                   s.weight_kg_used, s.performed_at, s.notes, s.created_at,
                   a.id AS activity_id, a.name AS activity_name,
                   a.category AS activity_category, a.intensity AS activity_intensity,
                   count(*) OVER () AS total_rows
              FROM activity_sessions s
              JOIN activities a ON a.id = s.activity_id`;
  }

  /**
   * Verifie un instant recu du client.
   *
   * @param brut la chaine, deja validee au format par le DTO
   * @param options `futurAutorise` pour les bornes de recherche
   * @returns l'instant analyse
   * @throws {BadRequestException} date inexistante, trop ancienne, ou future
   */
  private verifierInstant(brut: string, options?: { futurAutorise: boolean }): Date {
    this.verifierDateCalendaire(brut);

    const analyse = new Date(brut);

    if (Number.isNaN(analyse.getTime())) {
      throw new BadRequestException(`L'instant « ${brut} » n'existe pas.`);
    }

    if (analyse.getTime() < Date.parse(`${SEANCE_DATE_MIN}T00:00:00Z`)) {
      throw new BadRequestException(`L'instant « ${brut} » est anterieur au ${SEANCE_DATE_MIN}.`);
    }

    if (options?.futurAutorise !== true) {
      const limite = Date.now() + TOLERANCE_FUTUR_MINUTES * 60_000;

      if (analyse.getTime() > limite) {
        throw new BadRequestException(
          `L'instant « ${brut} » est dans le futur. Une seance est un releve de ce qui a ` +
            `ete fait, pas une planification.`,
        );
      }
    }

    return analyse;
  }

  /**
   * Verifie que la date ECRITE dans la chaine existe au calendrier.
   *
   * @throws {BadRequestException} si le jour n'existe pas dans ce mois
   *
   * ## POURQUOI CETTE VERIFICATION NE PEUT PAS PASSER PAR `new Date`
   *
   * `new Date` REPORTE silencieusement une date impossible, meme au format
   * ISO-8601. Mesure sous Node 24 :
   *
   *     new Date('2026-02-30T06:00:00Z')  ->  2026-03-02T06:00:00.000Z
   *     new Date('2026-02-29T06:00:00Z')  ->  2026-03-01T06:00:00.000Z
   *     new Date('2026-13-01T06:00:00Z')  ->  Invalid Date
   *
   * Un mois inexistant est refuse, un JOUR inexistant est reporte. Une seance
   * saisie au 29 fevrier d'une annee non bissextile serait donc enregistree au
   * 1er mars sans que personne ne le voie.
   *
   * La premiere version de ce controle comparait la date reconstruite a une
   * date recalculee par `Date.UTC`, qui applique EXACTEMENT le meme report :
   * les deux valeurs concordaient toujours, et le controle ne detectait rien.
   * Il a fallu l'essai reel pour s'en apercevoir, le DTO acceptant
   * `2026-02-30T06:00:00Z` avec un code 201.
   *
   * La comparaison porte donc sur les nombres **ecrits dans la chaine**, et
   * non sur une date derivee : c'est le seul terme de comparaison que le
   * report ne contamine pas.
   */
  private verifierDateCalendaire(brut: string): void {
    const parties = /^(\d{4})-(\d{2})-(\d{2})T/.exec(brut);

    if (parties === null) {
      // Inatteignable depuis les DTO, qui imposent deja le format. Present
      // pour que la methode reste correcte si elle est appelee ailleurs.
      return;
    }

    const [, annee, mois, jour] = parties;
    const reconstruite = new Date(Date.UTC(Number(annee), Number(mois) - 1, Number(jour)));

    if (
      reconstruite.getUTCFullYear() !== Number(annee) ||
      reconstruite.getUTCMonth() !== Number(mois) - 1 ||
      reconstruite.getUTCDate() !== Number(jour)
    ) {
      throw new BadRequestException(
        `La date « ${annee}-${mois}-${jour} » n'existe pas : elle a ete ramenee au ` +
          `${reconstruite.toISOString().slice(0, 10)}.`,
      );
    }
  }

  /** Traduit une ligne en DTO. */
  private versDto(ligne: LigneSeance): ActivitySessionDto {
    return {
      id: ligne.id,
      activity: {
        id: ligne.activity_id,
        name: ligne.activity_name,
        category: ligne.activity_category,
        intensity: ligne.activity_intensity,
      },
      durationMinutes: ligne.duration_minutes,
      caloriesBurnedEstimated: ligne.calories_burned_estimated,
      weightKgUsed: ligne.weight_kg_used,
      // La methode n'est nommee que s'il y a un chiffre a expliquer. Renvoyer
      // une methode a cote d'une estimation absente laisserait croire qu'un
      // calcul a eu lieu.
      estimationMethod: ligne.calories_burned_estimated === null ? null : METHODE_ESTIMATION,
      performedAt: ligne.performed_at,
      notes: ligne.notes,
      createdAt: ligne.created_at,
    };
  }
}
