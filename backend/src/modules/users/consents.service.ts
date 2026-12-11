import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type { ConsentRecordDto, ConsentStateDto, RecordConsentDto } from './dto/consent.dto.js';
import { UserConsent } from './entities/user-consent.entity.js';
import { ConsentType } from './users.enums.js';

/**
 * Journal des consentements de l'utilisateur.
 *
 * ROLE DE CETTE CLASSE
 * Ajouter des actes de consentement, et calculer l'etat courant a partir du
 * journal. Elle ne modifie et ne supprime **jamais** rien.
 *
 * ## « CRUD » n'a ici que deux lettres, et la base y veille
 *
 * `user_consents` est en ajout seul. Un declencheur PostgreSQL leve une
 * exception sur tout `UPDATE` et tout `DELETE`, y compris lances a la main en
 * production. Il n'existe donc ni `PATCH` ni `DELETE` sur cette ressource : ce
 * ne sont pas des routes oubliees, ce sont des operations que la base
 * refuserait de toute facon.
 *
 * La raison est juridique autant que technique. Un journal de consentement
 * reecrivable ne prouve rien : si une ligne « accorde » peut devenir
 * « refuse », ou disparaitre, plus aucune des deux ne temoigne de quoi que ce
 * soit. Retirer un consentement **ajoute** donc une ligne, et l'accord
 * precedent reste visible dans l'historique.
 *
 * ## L'etat courant est un calcul, pas une colonne
 *
 * Pour chaque type, l'etat courant est la ligne la plus recente :
 *
 *     SELECT is_granted FROM user_consents
 *      WHERE user_id = $1 AND consent_type = $2
 *      ORDER BY granted_at DESC LIMIT 1;
 *
 * Aucune colonne ne le stocke, et c'est volontaire : une colonne « etat
 * courant » devrait etre mise a jour, ce que la table interdit - et elle
 * pourrait contredire le journal, qui est la seule source de verite.
 */
@Injectable()
export class ConsentsService {
  constructor(
    @InjectRepository(UserConsent)
    private readonly consents: Repository<UserConsent>,
  ) {}

  /**
   * Donne l'etat courant de CHAQUE type de consentement.
   *
   * @param userId identifiant issu du jeton verifie
   * @returns un etat par type existant, dans l'ordre du type enum
   *
   * ## Tous les types sont renvoyes, meme ceux jamais repondus
   *
   * Un type jamais repondu a `isGranted: null`, a distinguer de `false` qui
   * signifie « refuse explicitement ». Sans cette distinction, le client ne
   * saurait pas quels consentements il reste a demander, et devrait soit
   * harceler l'utilisateur sur des choix deja faits, soit ne jamais demander
   * ceux qui manquent.
   *
   * Cela suppose de renvoyer la liste complete des types et non les seules
   * lignes du journal : c'est pour cela que la boucle part de l'enumeration.
   *
   * ## Pourquoi `DISTINCT ON` et non une lecture complete
   *
   * `DISTINCT ON (consent_type)` combine a `ORDER BY consent_type, granted_at
   * DESC` renvoie exactement une ligne - la plus recente - par type, en une
   * seule requete et en utilisant l'index `idx_user_consents_etat_courant`.
   * Lire tout le journal et ne garder que le dernier de chaque type cote
   * serveur donnerait le meme resultat, mais le cout grandirait avec le nombre
   * d'actes de l'utilisateur, alors que le resultat, lui, a toujours au plus
   * sept lignes.
   */
  public async currentState(userId: string): Promise<ConsentStateDto[]> {
    const derniers = await this.consents
      .createQueryBuilder('c')
      .select(['c.consentType AS consent_type', 'c.isGranted AS is_granted'])
      .addSelect('c.grantedAt', 'granted_at')
      .distinctOn(['c.consentType'])
      .where('c.userId = :userId', { userId })
      .orderBy('c.consentType', 'ASC')
      .addOrderBy('c.grantedAt', 'DESC')
      .getRawMany<{ consent_type: ConsentType; is_granted: boolean; granted_at: Date }>();

    const parType = new Map(derniers.map((ligne) => [ligne.consent_type, ligne]));

    return Object.values(ConsentType).map((type) => {
      const dernier = parType.get(type);

      return {
        consentType: type,
        isGranted: dernier?.is_granted ?? null,
        decidedAt: dernier?.granted_at ?? null,
      };
    });
  }

  /**
   * Dit si un consentement est ACCORDE a cet instant.
   *
   * @param userId identifiant issu du jeton verifie
   * @param type le type de consentement
   * @returns vrai seulement si le dernier acte de ce type est un accord
   *
   * ## « JAMAIS DECIDE » N'EST PAS « ACCORDE »
   *
   * Un consentement absent du journal rend **faux**. C'est le seul choix
   * defendable : traiter l'absence comme un accord reviendrait a consentir a la
   * place de l'utilisateur, et c'est exactement ce que le §9 interdit. Seuls
   * `terms_of_service` et `privacy_policy` sont inscrits a l'inscription, parce
   * que l'inscription les exige explicitement.
   *
   * La requete lit la ligne la PLUS RECENTE, pas une colonne d'etat : le
   * journal est la seule source de verite, et un etat duplique ailleurs
   * pourrait le contredire.
   */
  public async estAccorde(userId: string, type: ConsentType): Promise<boolean> {
    const lignes = await this.consents.manager.query<{ is_granted: boolean }[]>(
      `SELECT c.is_granted
         FROM user_consents c
        WHERE c.user_id = $1 AND c.consent_type = $2::consent_type
        ORDER BY c.granted_at DESC, c.id DESC
        LIMIT 1`,
      [userId, type],
    );

    return lignes[0]?.is_granted === true;
  }

  /**
   * Exige un consentement, ou refuse l'operation.
   *
   * @param userId identifiant issu du jeton verifie
   * @param type le consentement sans lequel l'operation n'a pas lieu
   * @param operation ce que l'utilisateur essayait de faire, pour le message
   * @throws {ForbiddenException} le consentement n'est pas accorde
   *
   * ## 403 ET NON 401
   *
   * L'utilisateur est bien authentifie : ce n'est pas son identite qui manque,
   * c'est son autorisation. Un 401 l'enverrait se reconnecter, ce qui ne
   * changerait rien et le laisserait sans explication.
   *
   * Le message nomme le consentement ET la route qui permet de l'accorder :
   * un refus que le client ne sait pas reparer est un cul-de-sac.
   */
  public async exigerAccord(userId: string, type: ConsentType, operation: string): Promise<void> {
    if (await this.estAccorde(userId, type)) {
      return;
    }

    throw new ForbiddenException(
      `${operation} exige le consentement « ${type} », qui n'est pas accorde sur ce compte. ` +
        `Accordez-le par POST /api/v1/users/me/consents, puis recommencez. ` +
        `Tant qu'il est retire, cette fonctionnalite reste indisponible - les donnees ` +
        `deja enregistrees, elles, ne sont pas supprimees par ce refus.`,
    );
  }

  /**
   * Donne le journal complet, du plus recent au plus ancien.
   *
   * @param userId identifiant issu du jeton verifie
   * @returns tous les actes de consentement de l'utilisateur
   *
   * Cette route existe parce que l'utilisateur a le droit de savoir ce qu'il a
   * accepte et quand. Elle n'est pas paginee : le nombre d'actes reste de
   * l'ordre de quelques dizaines par compte, sept types etant les seuls
   * possibles. Si cela devait changer, la pagination serait a ajouter - mais
   * l'ajouter maintenant serait une complexite sans objet.
   */
  public async history(userId: string): Promise<ConsentRecordDto[]> {
    const lignes = await this.consents.find({
      where: { userId },
      order: { grantedAt: 'DESC' },
    });

    return lignes.map((ligne) => ({
      id: ligne.id,
      consentType: ligne.consentType,
      isGranted: ligne.isGranted,
      grantedAt: ligne.grantedAt,
    }));
  }

  /**
   * Enregistre un nouvel acte de consentement.
   *
   * @param userId identifiant issu du jeton verifie
   * @param dto le type concerne et la decision
   * @returns l'etat courant de tous les types apres cet acte
   *
   * ## Un acte identique au precedent est quand meme enregistre
   *
   * Reaccorder un consentement deja accorde ajoute une ligne. Ce n'est pas un
   * doublon a eviter : c'est un acte reel de l'utilisateur, a une date reelle,
   * et c'est precisement ce qu'un journal doit retenir. Le dedoublonner
   * reviendrait a decider que certains de ses actes ne comptent pas.
   *
   * ## AUCUN RETRAIT N'EST REFUSE
   *
   * Retirer `terms_of_service` ou `privacy_policy` est accepte et enregistre.
   * Refuser l'enregistrement serait pire : l'utilisateur a le droit de retirer
   * son consentement, et un journal qui refuse un acte ne reflete plus la
   * realite.
   *
   * ## CE QU'UN RETRAIT PRODUIT, DESORMAIS
   *
   * | Consentement | Consequence du retrait |
   * |---|---|
   * | `ai_photo_analysis` | lancer une analyse sur une photo est refuse (403) |
   * | `photo_storage` | envoyer une photo de repas est refuse (403) |
   * | `push_notifications` | aucun envoi push n'existe encore ; le reglage `notificationsEnabled` reste la preference |
   * | `analytics` | aucune mesure d'usage n'est collectee par ce serveur |
   * | `health_data_processing` | **rien**, et c'est ouvert |
   * | `terms_of_service`, `privacy_policy` | **rien**, et c'est ouvert |
   *
   * Les deux derniers restent sans consequence pour la meme raison : ce qui
   * devrait se produire - blocage de l'acces, declenchement de l'effacement, ou
   * relance de l'utilisateur - est une decision du proprietaire du projet, pas
   * un choix technique. La trancher ici en silence serait decider a sa place
   * que son application devient inutilisable, ou qu'un retrait ne vaut rien.
   *
   * Un retrait ne supprime AUCUNE donnee deja enregistree. L'effacement est
   * une operation distincte et explicite - `DELETE /api/v1/users/me` - parce
   * que « je ne veux plus que vous analysiez mes photos » et « supprimez tout
   * ce que vous savez de moi » ne sont pas la meme demande.
   */
  public async record(userId: string, dto: RecordConsentDto): Promise<ConsentStateDto[]> {
    await this.consents.insert({
      userId,
      consentType: dto.consentType,
      isGranted: dto.isGranted,
    });

    // L'etat courant complet plutot que la seule ligne creee : c'est ce dont
    // le client a besoin pour reafficher l'ecran de confidentialite, et cela
    // evite un second appel immediat.
    return this.currentState(userId);
  }
}
