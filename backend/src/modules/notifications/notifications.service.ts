import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { chercherTermeInterdit } from '../recommendations/wording.js';
import { fenetreDeJours } from '../tracking/jour.js';
import type {
  MarkAllReadResultDto,
  NotificationDto,
  NotificationPageDto,
  UnreadCountDto,
} from './dto/notification.dto.js';
import { PAGE_TAILLE_DEFAUT, type SearchNotificationsDto } from './dto/search-notifications.dto.js';
import { Notification } from './entities/notification.entity.js';
import type { NotificationType } from './notifications.enums.js';
import { TITRE_LONGUEUR_MAX, type GabaritNotification } from './templates.js';

/** Motifs pour lesquels une notification n'est PAS ecrite. */
export const MOTIF_PREFERENCE_DESACTIVEE = 'notifications desactivees dans les reglages';
export const MOTIF_REGLAGES_INTROUVABLES = 'reglages du compte introuvables';
export const MOTIF_FORMULATION_REFUSEE = 'formulation refusee';
export const MOTIF_TITRE_HORS_BORNES = 'titre hors bornes';

/**
 * Ce qu'une demande de notification produit.
 *
 * Un `null` avec un motif plutot qu'une exception : une notification ignoree
 * est un cas NORMAL - l'utilisateur a pu desactiver la preference - et
 * l'appelant, qui est en train d'enregistrer autre chose, n'a rien a rattraper.
 */
export interface ResultatNotification {
  readonly notification: NotificationDto | null;
  readonly motifIgnore: string | null;
}

/** Une ligne de notification telle que la requete de lecture la renvoie. */
interface LigneNotification {
  readonly id: string;
  readonly notification_type: NotificationType;
  readonly title: string;
  readonly message: string;
  readonly is_read: boolean;
  readonly created_at: Date;
  readonly read_at: Date | null;
  readonly total_rows?: string;
}

/**
 * Notifications internes : creation, consultation, lecture, historique.
 *
 * ## AUCUNE ROUTE NE CREE DE NOTIFICATION, ET C'EST DELIBERE
 *
 * La creation est une methode de service, appelee par les modules qui savent
 * qu'un evenement s'est produit. Il n'y a pas de `POST /notifications`, pour
 * deux raisons qui se cumulent :
 *
 *  1. `users` n'a **pas de colonne de role** - constat de l'etape 6, repris a
 *     l'etape 9. Une route d'ecriture serait donc ouverte a n'importe quel
 *     compte authentifie, et il faudrait l'empecher d'ecrire chez autrui par
 *     une regle applicative plutot que par l'absence de route ;
 *  2. une notification que son destinataire a redigee lui-meme n'est pas une
 *     notification. Elle n'informe de rien : son contenu est deja connu de la
 *     seule personne qui la lira.
 *
 * Un rappel programme - « boire de l'eau a 15 heures » - serait un besoin
 * legitime, mais il demande un ordonnanceur, qui n'existe pas dans le projet.
 * Voir D-023 : ce manque est nomme, pas contourne.
 *
 * ## UN SEUL VERROU AUJOURD'HUI, ET PAS DEUX
 *
 * Le commentaire de l'entite, ecrit a l'etape 3, annoncait deux verrous :
 * `user_settings.notifications_enabled` **et** le consentement
 * `push_notifications`. A l'implementation, le second a ete ecarte, et le
 * commentaire de l'entite a ete corrige en consequence.
 *
 * La raison : ce consentement porte, par son nom meme, sur l'envoi **push**
 * vers un appareil - un traitement qui sort de l'application. Une notification
 * interne, affichee dans l'ecran de notifications quand l'utilisateur l'ouvre,
 * est une partie du service rendu, consequence directe d'une action qu'il a
 * lui-meme declenchee. L'exiger aurait une consequence concrete et mauvaise :
 * un compte neuf, qui ne possede que les deux consentements de l'inscription,
 * ne recevrait **aucune** notification - pas meme « votre analyse est
 * terminee » - sans que rien le lui dise.
 *
 * Le consentement `push_notifications` reste donc ce qu'il est : le verrou de
 * l'envoi push, le jour ou l'envoi push existera. C'est une decision de
 * confidentialite, et elle est signalee au proprietaire du projet dans le
 * rapport de l'etape plutot que tranchee en silence.
 *
 * ## LA PREFERENCE EST RESPECTEE EN N'ECRIVANT PAS
 *
 * `notifications_enabled = false` n'empeche pas l'affichage : elle empeche la
 * **creation**. Ecrire quand meme, pour montrer plus tard, contredirait le
 * reglage - l'utilisateur retrouverait a l'ouverture la pile de ce qu'il avait
 * refuse de recevoir.
 *
 * Rien n'est perdu pour autant : la notification est l'alerte, pas
 * l'information. L'analyse, la recommandation, le resume restent dans leurs
 * tables, consultables par leurs routes.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectRepository(Notification)
    private readonly notifications: Repository<Notification>,
  ) {}

  /**
   * Cree une notification, ou explique pourquoi elle ne l'a pas ete.
   *
   * @param userId destinataire ; jamais fourni par un client
   * @param gabarit le texte, pris dans `templates.ts`
   * @returns la notification creee, ou `null` et le motif
   *
   * ## L'ORDRE DES CONTROLES N'EST PAS INDIFFERENT
   *
   * La formulation est verifiee AVANT la preference, alors que c'est le
   * controle le plus couteux a corriger et le moins couteux a executer. Si la
   * preference passait d'abord, un gabarit fautif resterait invisible pour
   * tous les comptes qui ont desactive les notifications : le defaut
   * n'apparaitrait qu'un jour, chez un autre utilisateur.
   */
  public async create(userId: string, gabarit: GabaritNotification): Promise<ResultatNotification> {
    const faute = chercherTermeInterdit(gabarit.title) ?? chercherTermeInterdit(gabarit.message);

    if (faute !== null) {
      // Journalise en erreur et abandonne, jamais corrige automatiquement :
      // meme discipline qu'a l'etape 10. Reecrire le texte reviendrait a
      // livrer autre chose que ce que le code dit livrer.
      this.logger.error(
        `Notification ${gabarit.notificationType} ecartee : terme « ${faute.terme} » ` +
          `de la famille ${faute.famille}. Le gabarit doit etre corrige.`,
      );
      return { notification: null, motifIgnore: MOTIF_FORMULATION_REFUSEE };
    }

    if (gabarit.title.length < 1 || gabarit.title.length > TITRE_LONGUEUR_MAX) {
      this.logger.error(
        `Notification ${gabarit.notificationType} ecartee : titre de ` +
          `${String(gabarit.title.length)} caracteres, hors des bornes 1-${String(TITRE_LONGUEUR_MAX)}.`,
      );
      return { notification: null, motifIgnore: MOTIF_TITRE_HORS_BORNES };
    }

    const autorisee = await this.preferenceActive(userId);
    if (autorisee !== true) {
      return { notification: null, motifIgnore: autorisee };
    }

    const lignes = await this.notifications.manager.query<LigneNotification[]>(
      `INSERT INTO notifications (user_id, notification_type, title, message)
            VALUES ($1, $2, $3, $4)
         RETURNING id, notification_type, title, message, is_read, created_at, read_at`,
      [userId, gabarit.notificationType, gabarit.title, gabarit.message],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      // Un INSERT ... RETURNING sans ligne n'arrive pas ; le dire quand meme
      // plutot que de renvoyer un DTO incomplet.
      throw new Error('L’insertion de la notification n’a rien renvoye.');
    }

    return { notification: versDto(ligne), motifIgnore: null };
  }

  /**
   * Cree une notification sans jamais faire echouer l'appelant.
   *
   * @param userId destinataire
   * @param gabarit le texte
   *
   * ## POURQUOI L'ECHEC EST AVALE ICI
   *
   * Meme raisonnement qu'au recalcul des resumes de l'etape 11, et meme
   * conclusion : l'ecriture utile est celle de l'appelant - une analyse, un
   * repas, une seance. Laisser une panne de notification annuler une analyse
   * reussie rendrait l'alerte plus importante que l'information qu'elle
   * annonce.
   *
   * Une notification perdue se constate et se renvoie ; l'analyse perdue,
   * elle, obligerait l'utilisateur a rephotographier son repas - lequel sera
   * mange.
   */
  public async notifierSansEchouer(userId: string, gabarit: GabaritNotification): Promise<void> {
    try {
      const resultat = await this.create(userId, gabarit);

      if (resultat.motifIgnore !== null) {
        this.logger.log(
          `Notification ${gabarit.notificationType} non creee pour ${userId} : ` +
            `${resultat.motifIgnore}.`,
        );
      }
    } catch (erreur) {
      this.logger.error(
        `Notification ${gabarit.notificationType} impossible pour ${userId} : ` +
          `${erreur instanceof Error ? erreur.message : String(erreur)}`,
      );
    }
  }

  /**
   * Historique des notifications, la plus recente d'abord.
   *
   * @param userId proprietaire, issu du jeton
   * @param dto criteres et pagination
   * @returns la page demandee et le total repondant aux criteres
   * @throws {BadRequestException} date invalide ou bornes inversees
   *
   * `n.user_id = $1` est la **premiere** condition et n'est jamais facultative.
   * Un critere ne peut ni l'elargir ni la remplacer : les criteres s'ajoutent
   * par `AND`.
   */
  public async search(userId: string, dto: SearchNotificationsDto): Promise<NotificationPageDto> {
    const limit = dto.limit ?? PAGE_TAILLE_DEFAUT;
    const offset = dto.offset ?? 0;

    const conditions = ['n.user_id = $1'];
    let parametres: unknown[] = [userId];

    const ajouter = (condition: string, valeur: unknown): void => {
      parametres.push(valeur);
      conditions.push(condition.replace('$n', `$${String(parametres.length)}`));
    };

    if (dto.notificationType !== undefined) {
      ajouter('n.notification_type = $n', dto.notificationType);
    }
    if (dto.isRead !== undefined) {
      ajouter('n.is_read = $n', dto.isRead);
    }

    const fenetre = fenetreDeJours('n.created_at', dto, parametres);
    conditions.push(...fenetre.conditions);
    parametres = fenetre.parametres;

    parametres.push(limit, offset);
    const indexLimit = parametres.length - 1;
    const indexOffset = parametres.length;

    const lignes = await this.notifications.manager.query<LigneNotification[]>(
      `${SELECTION_COMMUNE}
        WHERE ${conditions.join(' AND ')}
        ORDER BY n.created_at DESC, n.id DESC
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
   * Compte les notifications non lues.
   *
   * @param userId proprietaire, issu du jeton
   * @returns le nombre de non-lues, zero comprise
   *
   * Aucun critere : un compteur filtre ne serait plus le compteur affiche a
   * cote de l'icone. La requete utilise l'index partiel
   * `idx_notifications_non_lues`, qui ne contient que les lignes non lues et
   * reste donc petit quelle que soit la taille de l'historique.
   */
  public async unreadCount(userId: string): Promise<UnreadCountDto> {
    const lignes = await this.notifications.manager.query<{ non_lues: string }[]>(
      `SELECT count(*) AS non_lues
         FROM notifications
        WHERE user_id = $1 AND is_read = false`,
      [userId],
    );

    return { unread: Number(lignes[0]?.non_lues ?? 0) };
  }

  /**
   * Lit une notification. **Ne la marque pas lue.**
   *
   * @param userId proprietaire, issu du jeton
   * @param id notification visee
   * @returns la notification
   * @throws {NotFoundException} inexistante OU appartenant a autrui
   *
   * Consulter et marquer lu sont deux operations distinctes, et volontairement.
   * Un `GET` qui modifierait l'etat serait un `GET` non idempotent : un
   * rafraichissement d'ecran, un prefetch du client ou un passage de robot
   * videraient le compteur de non-lues sans que personne ait rien lu.
   */
  public async read(userId: string, id: string): Promise<NotificationDto> {
    const lignes = await this.notifications.manager.query<LigneNotification[]>(
      `${SELECTION_COMMUNE} WHERE n.user_id = $1 AND n.id = $2`,
      [userId, id],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      throw new NotFoundException('Aucune notification de cet identifiant sur ce compte.');
    }

    return versDto(ligne);
  }

  /**
   * Marque une notification lue.
   *
   * @param userId proprietaire, issu du jeton
   * @param id notification visee
   * @returns la notification apres marquage
   * @throws {NotFoundException} inexistante ou appartenant a autrui
   *
   * ## IDEMPOTENT, ET `read_at` GARDE LA PREMIERE FOIS
   *
   * `read_at = coalesce(read_at, now())` : relire une notification deja lue
   * renvoie 200 et ne deplace pas la date. La seule information que cette
   * colonne porte est **quand l'utilisateur a su** ; la remplacer a chaque
   * ouverture d'ecran la remplacerait par « quand il a regarde pour la
   * derniere fois », qui n'interesse personne et qui detruirait la premiere.
   *
   * L'appartenance est dans le `WHERE`, pas dans une verification prealable :
   * une notification d'autrui n'est donc pas modifiee, meme un instant, meme
   * si deux requetes arrivent ensemble.
   */
  public async markRead(userId: string, id: string): Promise<NotificationDto> {
    const [modifiees] = await this.notifications.manager.query<[{ id: string }[], number]>(
      `UPDATE notifications
          SET is_read = true,
              read_at = coalesce(read_at, now())
        WHERE id = $2 AND user_id = $1
      RETURNING id`,
      [userId, id],
    );

    if (modifiees[0] === undefined) {
      throw new NotFoundException('Aucune notification de cet identifiant sur ce compte.');
    }

    return this.read(userId, id);
  }

  /**
   * Marque lues toutes les notifications non lues du compte.
   *
   * @param userId proprietaire, issu du jeton
   * @returns le nombre de notifications qui ont reellement change d'etat
   *
   * `WHERE is_read = false` n'est pas une optimisation : sans lui, un second
   * appel reecrirait `read_at` sur tout l'historique, et le nombre renvoye
   * dirait « 40 notifications marquees » alors que rien n'aurait change.
   */
  public async markAllRead(userId: string): Promise<MarkAllReadResultDto> {
    const [modifiees] = await this.notifications.manager.query<[{ id: string }[], number]>(
      `UPDATE notifications
          SET is_read = true,
              read_at = now()
        WHERE user_id = $1 AND is_read = false
      RETURNING id`,
      [userId],
    );

    return { marked: modifiees.length };
  }

  /**
   * Dit si la preference autorise l'ecriture, ou donne le motif du refus.
   *
   * @returns `true`, ou le motif a rendre a l'appelant
   *
   * La lecture se fait en SQL plutot que par `SettingsService`, pour deux
   * raisons : ce service-la leve une 500 quand la ligne manque, ce qui est la
   * bonne reponse a une requete HTTP mais pas a une notification interne ; et
   * dependre du module des utilisateurs pour lire un booleen creerait un lien
   * entre deux modules que rien d'autre ne relie. Meme choix qu'aux etapes 9
   * et 10 : on observe la table des autres, on ne declare pas leur entite.
   */
  private async preferenceActive(userId: string): Promise<true | string> {
    const lignes = await this.notifications.manager.query<{ notifications_enabled: boolean }[]>(
      `SELECT notifications_enabled FROM user_settings WHERE user_id = $1`,
      [userId],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      // Tout compte a une ligne de reglages, creee dans la transaction
      // d'inscription. Son absence est une incoherence de la base : elle est
      // signalee, et la notification n'est pas ecrite - sans supposer que
      // l'utilisateur serait d'accord.
      this.logger.error(
        `Reglages introuvables pour ${userId} : notification non creee. ` +
          'Tout compte doit avoir une ligne de user_settings.',
      );
      return MOTIF_REGLAGES_INTROUVABLES;
    }

    return ligne.notifications_enabled ? true : MOTIF_PREFERENCE_DESACTIVEE;
  }
}

/** Selection commune aux lectures. */
const SELECTION_COMMUNE = `
  SELECT n.id,
         n.notification_type,
         n.title,
         n.message,
         n.is_read,
         n.created_at,
         n.read_at,
         count(*) OVER () AS total_rows
    FROM notifications n`;

/** Traduit une ligne en DTO. */
function versDto(ligne: LigneNotification): NotificationDto {
  return {
    id: ligne.id,
    notificationType: ligne.notification_type,
    title: ligne.title,
    message: ligne.message,
    isRead: ligne.is_read,
    createdAt: ligne.created_at,
    readAt: ligne.read_at,
  };
}
