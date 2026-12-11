import { ConflictException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';

import { User } from '../users/entities/user.entity.js';
import { UserConsent } from '../users/entities/user-consent.entity.js';
import { UserSettings } from '../users/entities/user-settings.entity.js';
import { ConsentType, UserStatus } from '../users/users.enums.js';
import type { AuthTokensDto } from './dto/auth-response.dto.js';
import type { LoginDto } from './dto/login.dto.js';
import type { RegisterDto } from './dto/register.dto.js';
import { EmailVerificationService } from './email-verification.service.js';
import { PasswordService } from './password.service.js';
import { TokenService } from './token.service.js';

/** Code SQLSTATE de PostgreSQL pour une violation d'unicite. */
const SQLSTATE_UNIQUE_VIOLATION = '23505';

/**
 * Regles metier de l'inscription, de la connexion et de la deconnexion.
 *
 * ROLE DE CETTE CLASSE
 * Decider **quand** des jetons sont emis et sous quelles conditions.
 * `TokenService` sait comment les fabriquer, `PasswordService` comment traiter
 * un mot de passe ; cette classe porte les regles.
 *
 * REGLES DE SECURITE PORTEES PAR CETTE CLASSE
 *
 * 1. `password_hash` n'est lu que par un `addSelect` explicite, et jamais
 *    renvoye. Les reponses sont construites champ par champ.
 * 2. Un echec de connexion renvoie toujours le **meme** message, quelle que
 *    soit sa cause, et consomme le **meme temps** de calcul.
 * 3. L'inscription est atomique : un compte ne peut pas exister sans ses
 *    consentements.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly passwordService: PasswordService,
    private readonly tokenService: TokenService,
    private readonly verification: EmailVerificationService,
  ) {}

  /**
   * Cree un compte et ouvre immediatement une session.
   *
   * @param dto adresse, mot de passe et acceptation des deux textes obligatoires
   * @returns les jetons de la session ouverte
   * @throws {ConflictException} si l'adresse est deja utilisee
   *
   * ## Ce qui est ecrit, et pourquoi en une seule transaction
   *
   * Trois tables sont renseignees :
   *
   *  - `users` : le compte, avec l'empreinte du mot de passe ;
   *  - `user_settings` : les preferences par defaut, car l'application en a
   *    besoin des le premier ecran ;
   *  - `user_consents` : **deux lignes**, pour les conditions d'utilisation et
   *    la politique de confidentialite.
   *
   * Les consentements sont dans la meme transaction que le compte, et ce n'est
   * pas un detail d'implementation : un compte existant sans trace du
   * consentement qui a permis sa creation serait un compte dont le traitement
   * des donnees n'est pas justifie. Si l'ecriture des consentements echoue, le
   * compte ne doit pas exister.
   *
   * Le profil (`user_profiles`) n'est volontairement PAS cree : le §5.2 veut
   * qu'il soit renseigne par choix de l'utilisateur, et une ligne vide creee
   * d'office ne distinguerait plus « jamais renseigne » de « vide volontaire ».
   *
   * ## Etat initial du compte
   *
   * `pending_verification`, valeur par defaut de la colonne. **Aucun e-mail
   * n'est envoye a cette etape** : il n'existe pas de service de messagerie
   * dans la pile, et simuler un envoi serait un faux traitement. Le compte est
   * donc utilisable en l'etat ; la verification d'adresse conditionnera des
   * fonctionnalites precises lorsqu'elle existera.
   *
   * ## Enumeration des comptes : limite assumee
   *
   * Une adresse deja prise provoque une 409. Cela permet a un tiers de savoir
   * si une adresse possede un compte. La reponse qui l'eviterait - repondre
   * « succes » et n'envoyer qu'un e-mail - suppose un envoi d'e-mail, qui
   * n'existe pas encore. Entre une enumeration possible et un utilisateur
   * incapable de comprendre pourquoi son inscription echoue, le second defaut
   * est plus grave aujourd'hui. A revoir des que la verification d'adresse
   * sera implementee.
   */
  public async register(dto: RegisterDto): Promise<AuthTokensDto> {
    const passwordHash = await this.passwordService.hashPassword(dto.password);

    const userId = await this.dataSource.transaction(async (manager) => {
      const identifiant = await this.insererUtilisateur(manager, dto.email, passwordHash);

      await manager.getRepository(UserSettings).insert({ userId: identifiant });

      // `insert` avec un tableau : une seule instruction pour les deux lignes.
      await manager.getRepository(UserConsent).insert([
        { userId: identifiant, consentType: ConsentType.TermsOfService, isGranted: true },
        { userId: identifiant, consentType: ConsentType.PrivacyPolicy, isGranted: true },
      ]);

      return identifiant;
    });

    this.logger.log(`Compte cree : ${userId}`);

    // Le lien de verification part APRES la transaction, et son echec ne fait
    // pas echouer l'inscription : le compte existe, et l'utilisateur pourra
    // toujours redemander un lien. Faire l'inverse perdrait un compte cree
    // pour une panne d'e-mail.
    //
    // Rappel : le fournisseur livre est `journal-interne`, qui n'envoie RIEN.
    try {
      const envoi = await this.verification.demander(dto.email);
      this.logger.log(
        `Verification d'adresse pour ${userId} : fournisseur ${envoi.fournisseur}, ` +
          `envoi reel = ${String(envoi.envoye)}.`,
      );
    } catch (erreur) {
      this.logger.error(
        `Lien de verification non produit pour ${userId} : ` +
          `${erreur instanceof Error ? erreur.message : String(erreur)}. ` +
          'Le compte existe ; une nouvelle demande est possible.',
      );
    }

    const jetons = await this.tokenService.issueForNewSession(userId);

    // Faux par construction : le compte vient de naitre en
    // `pending_verification`.
    return { ...jetons, userId, emailVerified: false };
  }

  /**
   * Authentifie un utilisateur et ouvre une session.
   *
   * @param dto adresse et mot de passe
   * @returns les jetons de la session ouverte
   * @throws {UnauthorizedException} adresse inconnue, mot de passe incorrect,
   *   ou compte suspendu ou supprime
   *
   * ## Un seul message, pour trois causes differentes
   *
   * « Identifiants invalides. » est renvoye que l'adresse soit inconnue ou que
   * le mot de passe soit faux. Distinguer les deux transformerait ce point
   * d'entree en outil de verification d'adresses : il suffirait d'essayer une
   * liste pour savoir lesquelles ont un compte sur une application de sante.
   *
   * ## Le temps de reponse ne doit pas trahir non plus
   *
   * Le message identique ne suffit pas : si l'adresse est inconnue, aucune
   * verification argon2id n'a lieu et la reponse arrive bien plus vite. L'ecart
   * est mesurable depuis l'exterieur. `consumeEquivalentTime` verifie donc le
   * mot de passe presente contre une empreinte factice, pour que les deux
   * chemins coutent le meme temps.
   *
   * ## Pourquoi l'adresse est cherchee avec `lower()`
   *
   * L'unicite en base porte sur `lower(email)`. Chercher avec `=` sur la
   * colonne brute ne trouverait pas le compte d'un utilisateur ayant saisi son
   * adresse avec une autre casse qu'a l'inscription - il serait alors
   * incapable de se connecter, sans comprendre pourquoi. La comparaison
   * `lower(email) = lower($1)` utilise par ailleurs l'index fonctionnel.
   */
  public async login(dto: LoginDto): Promise<AuthTokensDto> {
    const utilisateur = await this.dataSource
      .getRepository(User)
      .createQueryBuilder('u')
      // `password_hash` est `select: false` : il faut le demander. Cet appel
      // est l'un des deux seuls endroits du projet ou la colonne est lue.
      .addSelect('u.passwordHash')
      .where('lower(u.email) = lower(:email)', { email: dto.email })
      .getOne();

    if (utilisateur === null) {
      await this.passwordService.consumeEquivalentTime(dto.password);
      throw new UnauthorizedException('Identifiants invalides.');
    }

    const motDePasseValide = await this.passwordService.verifyPassword(
      utilisateur.passwordHash,
      dto.password,
    );

    if (!motDePasseValide) {
      throw new UnauthorizedException('Identifiants invalides.');
    }

    // Verifie APRES le mot de passe, volontairement : annoncer « compte
    // suspendu » avant d'avoir verifie le mot de passe reviendrait a confirmer
    // l'existence du compte a quiconque devine l'adresse.
    if (utilisateur.status === UserStatus.Suspended || utilisateur.status === UserStatus.Deleted) {
      throw new UnauthorizedException("Ce compte n'est pas autorise a utiliser l'application.");
    }

    const jetons = await this.tokenService.issueForNewSession(utilisateur.id);

    // Lu sur le compte, et non suppose : c'est la connexion qui dit au client
    // si une verification est encore en attente.
    return {
      ...jetons,
      userId: utilisateur.id,
      emailVerified: utilisateur.status === UserStatus.Active,
    };
  }

  /**
   * Echange un jeton de rafraichissement contre un couple neuf.
   *
   * @param refreshToken jeton presente par le client
   * @returns un nouveau couple de jetons
   * @throws {UnauthorizedException} jeton inconnu, expire ou deja consomme
   *
   * La rotation et la detection de reutilisation sont dans `TokenService`.
   */
  public async refresh(refreshToken: string): Promise<AuthTokensDto> {
    const jetons = await this.tokenService.rotate(refreshToken);
    const claims = await this.tokenService.verifyAccessToken(jetons.accessToken);

    // L'etat est relu en base plutot que deduit du jeton : un compte verifie
    // entre deux rafraichissements doit etre vu comme verifie, et le jeton
    // d'acces ne porte pas cette information.
    const statut = await this.dataSource
      .getRepository(User)
      .findOne({ where: { id: claims.sub }, select: { status: true } });

    return {
      ...jetons,
      userId: claims.sub,
      emailVerified: statut?.status === UserStatus.Active,
    };
  }

  /**
   * Deconnecte la session a laquelle appartient le jeton presente.
   *
   * @param refreshToken jeton presente par le client
   *
   * Ne leve jamais. Un jeton inconnu, deja revoque ou expire donne le meme
   * resultat qu'une deconnexion reussie : l'etat voulu par l'appelant est
   * atteint dans tous les cas. Repondre « ce jeton n'existe pas » offrirait de
   * surcroit un moyen de tester la validite d'un jeton sans authentification.
   */
  public async logout(refreshToken: string): Promise<void> {
    const revoquee = await this.tokenService.revokeSession(refreshToken);

    if (!revoquee) {
      this.logger.debug(
        'Deconnexion demandee avec un jeton inconnu ou deja revoque : traitee comme un succes.',
      );
    }
  }

  /**
   * Insere la ligne `users` et traduit la violation d'unicite en 409.
   *
   * @throws {ConflictException} si `users_email_lower_unique` est violee
   *
   * Aucune verification d'existence prealable : un `SELECT` puis un `INSERT`
   * laisse une fenetre pendant laquelle deux inscriptions simultanees avec la
   * meme adresse passent toutes les deux le controle. C'est la contrainte
   * d'unicite de PostgreSQL qui arbitre, et elle, elle est atomique. On traduit
   * donc son refus plutot que d'essayer de le prevoir.
   */
  private async insererUtilisateur(
    manager: EntityManager,
    email: string,
    passwordHash: string,
  ): Promise<string> {
    try {
      const resultat = await manager
        .getRepository(User)
        .insert({ email, passwordHash, status: UserStatus.PendingVerification });

      const identifiant = resultat.identifiers[0]?.['id'] as string | undefined;
      if (identifiant === undefined) {
        throw new Error("L'insertion du compte n'a renvoye aucun identifiant.");
      }
      return identifiant;
    } catch (erreur: unknown) {
      const details = (erreur as { driverError?: { code?: string; constraint?: string } })
        .driverError;

      if (details?.code === SQLSTATE_UNIQUE_VIOLATION) {
        // L'adresse n'est PAS reprise dans le message : elle serait alors
        // renvoyee telle quelle au client, et se retrouverait dans les
        // journaux d'erreur.
        throw new ConflictException('Cette adresse e-mail est deja utilisee.');
      }

      throw erreur;
    }
  }
}
