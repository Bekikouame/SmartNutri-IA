import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { APP_CONFIG, type AppConfiguration } from '../../config/configuration.js';
import { heureLocaleSql, jourDeLInstantSql } from '../tracking/jour.js';
import { UserStatus } from '../users/users.enums.js';
import { Notification } from './entities/notification.entity.js';
import { NotificationType } from './notifications.enums.js';
import { NotificationsService } from './notifications.service.js';
import {
  gabaritRappelActivite,
  gabaritRappelHydratation,
  gabaritRappelRepas,
} from './templates.js';

/** Ce qu'une passe a fait, par type. Renvoye pour le journal et pour les tests. */
export interface ResultatPasse {
  readonly verrouObtenu: boolean;
  readonly hydratation: number;
  readonly repas: number;
  readonly activite: number;
}

/**
 * Clef du verrou consultatif PostgreSQL.
 *
 * Un entier arbitraire mais FIXE : deux processus qui demandent la meme clef
 * s'excluent, et aucun autre verrou du projet n'utilise ce mecanisme. Choisi
 * loin des petits entiers pour qu'une collision avec un futur usage soit
 * improbable.
 */
export const VERROU_RAPPELS = 7_720_112_001;

/**
 * L'ordre dans lequel un lot est servi.
 *
 * ## POURQUOI UN ORDRE, ALORS QUE LE RESULTAT EST LE MEME
 *
 * Sans `ORDER BY`, PostgreSQL rend les lignes dans l'ordre qui l'arrange, et
 * cet ordre peut changer avec le plan d'execution. Quand le lot est PLEIN, ce
 * sont donc des comptes arbitraires qui sont servis, et d'autres arbitraires
 * qui attendent - sans qu'on puisse dire lesquels ni pourquoi.
 *
 * Mesure qui a rendu le probleme concret : la base de test porte **17 462
 * comptes** accumules par les suites, dont 17 251 eligibles a un rappel
 * d'hydratation. Avec un lot de 500 et aucun ordre, un compte cree a l'instant
 * n'etait pas servi - et rien dans le code ne disait quand il le serait.
 *
 * Trier par identifiant ne « favorise » personne : l'identifiant est un UUIDv7,
 * donc l'ordre suit la date de creation du compte. Et surtout, le predicat
 * anti-doublon fait tourner la file toute seule : un compte servi sort du
 * vivier pour le reste de sa journee locale, donc la passe suivante commence
 * la ou celle-ci s'est arretee. Avec 96 passes par jour et un lot de 500,
 * 48 000 comptes sont servis quotidiennement sans qu'aucun ne soit oublie.
 */
const ORDRE_DU_LOT = 'ORDER BY c.user_id';

/** Une ligne de candidat telle que les requetes de selection la renvoient. */
interface LigneCandidat {
  readonly user_id: string;
  readonly jours_sans_seance?: string;
}

/**
 * Rappels programmes : repas, hydratation, activite — correction, priorite 7.
 *
 * ## CE QUE L'ETAPE 12 NE POUVAIT PAS FAIRE, ET POURQUOI ELLE LE PEUT MAINTENANT
 *
 * D-023 avait nomme trois obstacles, et refuse de les contourner par un faux
 * declencheur :
 *
 * | Obstacle | Reponse ici |
 * |---|---|
 * | « il faudrait une dependance supplementaire » | aucune : une minuterie, comme le limiteur de debit l'a fait pour `@nestjs/throttler` |
 * | « un verrou pour que deux instances n'envoient pas le meme rappel deux fois » | `pg_try_advisory_lock`, plus une idempotence par journee locale |
 * | « et surtout le fuseau horaire de l'utilisateur » | `user_settings.timezone` existe depuis la migration `SuiviEtActivites` (D-030) |
 *
 * Le troisieme etait le vrai verrou : « un rappel de diner envoye a 19 heures
 * UTC tombe a 6 heures du matin a Noumea. »
 *
 * ## LE DECLENCHEUR EST UNE HORLOGE, PAS UNE REQUETE DE L'UTILISATEUR
 *
 * D-023 avait ecarte l'idee d'un rappel declenche « a la premiere requete du
 * jour », et elle avait raison : « l'utilisateur qui ouvre l'application n'a
 * pas besoin qu'on lui rappelle de l'ouvrir. » La passe est donc declenchee par
 * le temps, et `passe()` recoit l'instant plutot que de lire l'horloge -
 * c'est ce qui la rend verifiable par un test a une heure choisie.
 *
 * ## LA CONDITION DE CHAQUE RAPPEL EST UNE OBSERVATION, PAS UNE PREFERENCE
 *
 * Le projet n'a pas de table d'horaires par utilisateur, et en inventer une
 * demanderait une migration - donc un accord. Chaque rappel repose donc sur
 * deux choses seulement : l'heure locale, et **l'absence de saisie** que la
 * base constate.
 *
 * | Rappel | Condition |
 * |---|---|
 * | `hydration_reminder` | heure locale >= `REMINDER_HYDRATION_HOUR` et AUCUNE prise d'eau dans la journee locale |
 * | `meal_reminder` | heure locale >= `REMINDER_MEAL_HOUR` et AUCUN repas **confirme** dans la journee locale |
 * | `activity_reminder` | heure locale >= `REMINDER_ACTIVITY_HOUR` et aucune seance depuis `REMINDER_ACTIVITY_INACTIVE_DAYS` jours |
 *
 * Les seuils sont dans l'environnement : ce sont les seules decisions de
 * PRODUIT du mecanisme, et elles n'ont pas a etre figees par moi dans du code.
 *
 * ## LES TEXTES PARLENT DE SAISIE, JAMAIS DE SANTE
 *
 * Le serveur ne sait pas si l'utilisateur a bu ou mange : il sait s'il l'a
 * **note**. « Pensez a boire » affirmerait un fait que la base ne porte pas, et
 * donnerait un ordre de sante que le §5.3 interdit. Voir `templates.ts`, et le
 * controle de `wording.ts` que `NotificationsService.create` applique a chaque
 * texte avant insertion.
 *
 * ## CE QUI N'EST PAS ICI
 *
 * Aucun **envoi push**. Ces rappels ecrivent des lignes de `notifications`,
 * que l'utilisateur voit en ouvrant son ecran. Un push demande une table
 * `device_tokens` et un fournisseur reel, et le consentement
 * `push_notifications` serait alors son verrou (D-023 §2). Rien de tout cela
 * n'est simule ici.
 *
 * Aucun `goal_progress` non plus : decider qu'un objectif est atteint
 * inscrirait une conclusion sur la sante de quelqu'un, ce que l'etape 10 refuse
 * explicitement (D-021).
 */
@Injectable()
export class RappelsService {
  private readonly logger = new Logger(RappelsService.name);

  constructor(
    @InjectRepository(Notification)
    private readonly notificationsRepo: Repository<Notification>,
    private readonly notifications: NotificationsService,
    @Inject(APP_CONFIG) private readonly config: AppConfiguration,
  ) {}

  /**
   * Execute une passe de rappels.
   *
   * @param maintenant l'instant de reference ; fourni par l'appelant pour que
   *   les tests puissent choisir une heure sans toucher a l'horloge systeme
   * @returns ce qui a ete cree, par type, et si le verrou a ete obtenu
   *
   * ## POURQUOI UNE TRANSACTION, ET UN VERROU DEDANS
   *
   * `pg_try_advisory_xact_lock` et non `pg_try_advisory_lock` : le verrou de
   * transaction est relache par la fin de la transaction, meme si le processus
   * tombe entre-temps. La version non transactionnelle survivrait au plantage
   * et bloquerait toutes les passes suivantes - un interblocage silencieux que
   * seul un redemarrage de la base leverait.
   *
   * `try` et non une attente : une instance qui trouve le verrou pris n'a rien
   * a faire. Attendre son tour pour decouvrir que le travail est deja fait ne
   * sert qu'a tenir deux connexions ouvertes.
   */
  public async passe(maintenant: Date = new Date()): Promise<ResultatPasse> {
    return this.notificationsRepo.manager.transaction(async (manager) => {
      const verrou = await manager.query<{ obtenu: boolean }[]>(
        `SELECT pg_try_advisory_xact_lock($1) AS obtenu`,
        [VERROU_RAPPELS],
      );

      if (verrou[0]?.obtenu !== true) {
        // Une autre instance - ou une autre passe - est en cours. Journalise en
        // information et non en avertissement : c'est le fonctionnement normal
        // du verrou, pas un incident.
        this.logger.log('Passe de rappels ignoree : une autre instance la tient.');
        return { verrouObtenu: false, hydratation: 0, repas: 0, activite: 0 };
      }

      const hydratation = await this.rappelerHydratation(manager, maintenant);
      const repas = await this.rappelerRepas(manager, maintenant);
      const activite = await this.rappelerActivite(manager, maintenant);

      if (hydratation + repas + activite > 0) {
        this.logger.log(
          `Passe de rappels : ${String(hydratation)} hydratation, ${String(repas)} repas, ` +
            `${String(activite)} activite.`,
        );
      }

      return { verrouObtenu: true, hydratation, repas, activite };
    });
  }

  /**
   * Aucune prise d'eau notee dans la journee locale.
   *
   * @returns le nombre de rappels ecrits
   */
  private async rappelerHydratation(
    manager: { query: <T>(sql: string, parametres?: unknown[]) => Promise<T> },
    maintenant: Date,
  ): Promise<number> {
    const candidats = await manager.query<LigneCandidat[]>(
      `${this.comptesEligiblesSql('$2')}
       SELECT c.user_id
         FROM comptes c
        WHERE NOT EXISTS (
                SELECT 1 FROM water_intake w
                 WHERE w.user_id = c.user_id
                   AND ${jourDeLInstantSql('w.consumed_at', 'c.timezone')} = c.jour_local)
          AND ${this.pasDejaRappeleSql('$3')}
        ${ORDRE_DU_LOT}
        LIMIT $4`,
      [
        maintenant.toISOString(),
        this.config.reminders.hydrationHour,
        NotificationType.HydrationReminder,
        this.config.reminders.batchMax,
      ],
    );

    return this.envoyer(candidats, () => gabaritRappelHydratation());
  }

  /**
   * Aucun repas CONFIRME dans la journee locale.
   *
   * `status = 'confirmed'` : un brouillon ou un repas en attente de
   * confirmation ne compte dans aucun total (frontiere du §9). Le rappel doit
   * donc se taire des qu'un repas est confirme, et parler tant qu'il n'y en a
   * aucun - meme si l'utilisateur a commence une saisie. Le texte du gabarit
   * dit precisement cela, pour qu'un rappel recu en pleine saisie ne paraisse
   * pas absurde.
   *
   * `meals.meal_date` est une date NUE, choisie par le client : aucun fuseau
   * n'intervient dans sa comparaison, et c'est voulu (D-022). Elle est donc
   * comparee directement a la journee locale du compte.
   */
  private async rappelerRepas(
    manager: { query: <T>(sql: string, parametres?: unknown[]) => Promise<T> },
    maintenant: Date,
  ): Promise<number> {
    const candidats = await manager.query<LigneCandidat[]>(
      `${this.comptesEligiblesSql('$2')}
       SELECT c.user_id
         FROM comptes c
        WHERE NOT EXISTS (
                SELECT 1 FROM meals m
                 WHERE m.user_id = c.user_id
                   AND m.meal_date = c.jour_local
                   AND m.status = 'confirmed')
          AND ${this.pasDejaRappeleSql('$3')}
        ${ORDRE_DU_LOT}
        LIMIT $4`,
      [
        maintenant.toISOString(),
        this.config.reminders.mealHour,
        NotificationType.MealReminder,
        this.config.reminders.batchMax,
      ],
    );

    return this.envoyer(candidats, () => gabaritRappelRepas());
  }

  /**
   * Aucune seance depuis N jours.
   *
   * ## LE NOMBRE ANNONCE EST MESURE, PAS CONFIGURE
   *
   * La requete rend `jours_sans_seance`, l'ecart reel entre la derniere seance
   * et la journee locale. Annoncer le seuil a la place dirait « 3 jours » a
   * quelqu'un qui n'a rien note depuis trois semaines.
   *
   * ## UN COMPTE SANS AUCUNE SEANCE N'EST PAS RAPPELE
   *
   * `max(performed_at)` rend `NULL`, et la comparaison rend `NULL`, donc le
   * `WHERE` est faux. C'est volontaire : quelqu'un qui n'a jamais enregistre
   * de seance n'utilise peut-etre pas cette partie de l'application, et lui
   * rappeler tous les trois jours une fonctionnalite qu'il n'a jamais ouverte
   * serait du harcelement, pas un service. Le §5.17 interdit d'imposer une
   * saisie.
   */
  private async rappelerActivite(
    manager: { query: <T>(sql: string, parametres?: unknown[]) => Promise<T> },
    maintenant: Date,
  ): Promise<number> {
    const candidats = await manager.query<LigneCandidat[]>(
      `${this.comptesEligiblesSql('$2')}, derniere AS (
         SELECT c.user_id,
                c.jour_local
                  - max(${jourDeLInstantSql('s.performed_at', 'c.timezone')}) AS jours
           FROM comptes c
           JOIN activity_sessions s ON s.user_id = c.user_id
          GROUP BY c.user_id, c.jour_local
       )
       SELECT c.user_id, d.jours AS jours_sans_seance
         FROM comptes c
         JOIN derniere d ON d.user_id = c.user_id
        WHERE d.jours >= $3
          AND ${this.pasDejaRappeleSql('$4')}
        ${ORDRE_DU_LOT}
        LIMIT $5`,
      [
        maintenant.toISOString(),
        this.config.reminders.activityHour,
        this.config.reminders.activityInactiveDays,
        NotificationType.ActivityReminder,
        this.config.reminders.batchMax,
      ],
    );

    return this.envoyer(candidats, (ligne) =>
      gabaritRappelActivite(Number(ligne.jours_sans_seance ?? 0)),
    );
  }

  /**
   * L'expression de table commune : qui est eligible, et quelle heure il est
   * chez lui.
   *
   * @param indexHeure le `$n` portant l'heure locale minimale
   *
   * ## POURQUOI `pending_verification` EST INCLUS
   *
   * Ne garder que les comptes `active` aurait rendu le mecanisme muet : la
   * verification d'adresse ne bloque rien aujourd'hui (D-028), et la quasi
   * totalite des comptes existants sont restes `pending_verification`. Le
   * critere retenu exclut donc ce qui doit l'etre - `suspended` et `deleted` -
   * plutot que de n'inclure qu'un seul statut, qui aurait silencieusement
   * desactive la fonctionnalite.
   *
   * ## LA PREFERENCE EST FILTREE ICI **ET** VERIFIEE ENSUITE
   *
   * `notifications_enabled = true` dans la requete evite de demander des
   * milliers d'ecritures que le service refuserait une par une. Mais
   * `NotificationsService.create` refait le controle : il reste la seule
   * autorite, et un futur appelant qui oublierait ce filtre ne pourrait pas
   * passer outre.
   */
  private comptesEligiblesSql(indexHeure: string): string {
    const statutsNotifiables = [UserStatus.Active, UserStatus.PendingVerification]
      .map((statut) => `'${statut}'`)
      .join(', ');

    return `WITH comptes AS (
      SELECT u.id                                                   AS user_id,
             reglages.timezone                                      AS timezone,
             ${jourDeLInstantSql('$1::timestamptz', 'reglages.timezone')} AS jour_local
        FROM users u
        JOIN user_settings reglages ON reglages.user_id = u.id
       WHERE u.status IN (${statutsNotifiables})
         AND reglages.notifications_enabled = true
         AND ${heureLocaleSql('$1::timestamptz', 'reglages.timezone')} >= ${indexHeure}::int
    )`;
  }

  /**
   * « Ce compte n'a pas deja recu ce rappel dans sa journee locale. »
   *
   * @param indexType le `$n` portant le type de notification
   *
   * ## C'EST L'IDEMPOTENCE, ET ELLE NE COUTE AUCUNE COLONNE
   *
   * La table `notifications` porte deja `notification_type` et `created_at` :
   * l'absence d'une ligne de ce type dans la journee locale suffit a savoir que
   * le rappel n'a pas encore ete envoye. Une colonne « dernier rappel » aurait
   * demande une migration et aurait pu contredire la table elle-meme.
   *
   * Consequence utile : le verrou consultatif protege contre deux passes
   * SIMULTANEES, et ce predicat contre deux passes successives. Meme si le
   * verrou cedait - deux bases, un cas que rien ne produit ici -, l'utilisateur
   * ne recevrait pas deux fois le meme rappel le meme jour.
   *
   * L'index `idx_notifications_user_date (user_id, created_at DESC)` sert ce
   * predicat ; le `AT TIME ZONE` porte sur la colonne, donc le filtre par
   * journee ne peut pas l'utiliser pleinement. Acceptable : la condition est
   * evaluee par compte, apres le filtre `user_id`, sur l'historique d'un seul
   * utilisateur.
   */
  private pasDejaRappeleSql(indexType: string): string {
    return `NOT EXISTS (
      SELECT 1 FROM notifications n
       WHERE n.user_id = c.user_id
         AND n.notification_type = ${indexType}::notification_type
         AND ${jourDeLInstantSql('n.created_at', 'c.timezone')} = c.jour_local)`;
  }

  /**
   * Ecrit les rappels d'une liste de candidats.
   *
   * @returns le nombre de notifications effectivement creees
   *
   * Passe par `NotificationsService.create` et non par un `INSERT` groupe :
   * c'est ce service qui porte le controle de formulation, la borne du titre et
   * la preference. Un `INSERT ... SELECT` aurait ecrit mille lignes d'un coup
   * en contournant les trois.
   *
   * Un echec sur un compte n'arrete pas les autres : la boucle est la, et pas
   * un `Promise.all`, pour que les ecritures restent sequentielles et que le
   * journal reste lisible. Mille rappels par passe ne sont pas un chemin
   * chaud.
   */
  private async envoyer(
    candidats: readonly LigneCandidat[],
    gabaritDe: (ligne: LigneCandidat) => ReturnType<typeof gabaritRappelHydratation>,
  ): Promise<number> {
    let ecrits = 0;

    for (const ligne of candidats) {
      const resultat = await this.notifications.create(ligne.user_id, gabaritDe(ligne));

      if (resultat.notification !== null) {
        ecrits += 1;
      }
    }

    if (candidats.length === this.config.reminders.batchMax) {
      this.logger.warn(
        `Lot plein (${String(this.config.reminders.batchMax)} comptes) : les comptes restants ` +
          `seront vus a la passe suivante.`,
      );
    }

    return ecrits;
  }
}
