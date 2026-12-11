import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { APP_CONFIG, type AppConfiguration } from '../../config/configuration.js';
import { User } from '../users/entities/user.entity.js';
import { UserStatus } from '../users/users.enums.js';
import { MAIL_PROVIDER, type MailProvider } from './mail.provider.js';

/**
 * Audience réservée aux jetons de vérification d'adresse.
 *
 * ## POURQUOI UNE AUDIENCE DIFFERENTE DE CELLE DES JETONS D'ACCES
 *
 * Le secret de signature est le même. Sans audience distincte, **un jeton
 * d'accès vaudrait lien de vérification**, et un lien de vérification vaudrait
 * jeton d'accès — un utilisateur pourrait activer son compte avec son propre
 * jeton d'accès, et surtout un lien intercepté dans une boîte aux lettres
 * donnerait accès à l'API.
 *
 * L'audience est vérifiée à la lecture, pas seulement la signature. Un test
 * présente un vrai jeton d'accès à la route de vérification et exige un refus.
 */
export const AUDIENCE_VERIFICATION = 'smartnutri-email-verification';

/** Ce que porte un jeton de vérification. */
interface ChargeVerification {
  readonly sub: string;
  readonly typ: 'email_verification';
}

/** Ce qu'une demande de vérification rapporte. */
export interface ResultatDemande {
  /** Nom du fournisseur d'e-mail ayant traité la demande. */
  readonly fournisseur: string;
  /** Faux avec le fournisseur simulé : rien n'a quitté le serveur. */
  readonly envoye: boolean;
}

/** Ce qu'une vérification rapporte. */
export interface ResultatVerification {
  /** Vrai si cet appel a fait la transition ; faux si elle était déjà faite. */
  readonly active: boolean;
}

/**
 * Vérification des adresses e-mail.
 *
 * ## LE DEFAUT CORRIGE
 *
 * L'inscription posait `status = pending_verification` depuis l'étape 4, et
 * **rien ne faisait jamais passer à `active`** : les comptes y restaient
 * indéfiniment. Un compte non vérifié avait par ailleurs tous les droits, donc
 * n'importe qui pouvait s'inscrire avec l'adresse d'un autre.
 *
 * ## LE JETON EST UN JWT, ET IL N'Y A PAS DE TABLE
 *
 * Un jeton de vérification doit expirer et ne servir qu'une fois. Les deux sont
 * obtenus sans stockage :
 *
 *  - **l'expiration** est dans le jeton, signée ;
 *  - **l'usage unique** vient de la transition elle-même : elle ne part que de
 *    `pending_verification`. Rejouer le lien ne fait donc rien, et la réponse
 *    le dit par `active: false`.
 *
 * Une table `email_verification_tokens` serait plus orthodoxe et permettrait de
 * **révoquer** un lien — utile si une boîte aux lettres est compromise. Elle
 * coûte une table et une migration ; c'est une décision du propriétaire du
 * projet, signalée dans D-028 plutôt que prise en silence.
 *
 * ## CE QUI N'EST PAS BLOQUE, ET POURQUOI
 *
 * Un compte non vérifié garde tous ses droits. Deux raisons :
 *
 *  1. avec le fournisseur **simulé**, personne ne reçoit de lien : bloquer
 *    rendrait l'application inutilisable ;
 *  2. **ce qu'il faut bloquer** est une décision produit — tout ? le dépôt de
 *    photos seulement ? après un délai de grâce ?
 *
 * La transition est donc réelle et éprouvée, ce qui est le préalable à tout
 * blocage, et `emailVerified` est rendu à la connexion pour que le client
 * puisse relancer son utilisateur.
 */
@Injectable()
export class EmailVerificationService {
  private readonly logger = new Logger(EmailVerificationService.name);

  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
    private readonly jwtService: JwtService,
    @Inject(APP_CONFIG) private readonly config: AppConfiguration,
    @Inject(MAIL_PROVIDER) private readonly courrier: MailProvider,
  ) {}

  /**
   * Envoie — ou simule — un lien de vérification à l'adresse d'un compte.
   *
   * @param email l'adresse concernée
   * @returns le fournisseur utilisé, et si quelque chose est réellement parti
   *
   * ## LA REPONSE EST LA MEME, QUE LE COMPTE EXISTE OU NON
   *
   * Répondre « cette adresse est inconnue » transformerait cette route en
   * oracle : un attaquant y testerait des adresses pour savoir lesquelles sont
   * inscrites. Même raisonnement que la connexion, et même conséquence —
   * aucune exception n'est levée pour un compte inexistant.
   *
   * Un compte **déjà vérifié** ne reçoit rien non plus : il n'a rien à
   * vérifier, et renvoyer un lien valide pour un compte actif offrirait un
   * jeton inutile dans une boîte aux lettres.
   */
  public async demander(email: string): Promise<ResultatDemande> {
    const compte = await this.users.findOne({
      where: { email: email.trim().toLowerCase() },
    });

    if (compte === null || compte.status !== UserStatus.PendingVerification) {
      // Journalisé en « log » et non en avertissement : une demande pour une
      // adresse inconnue est le cas normal d'un formulaire public.
      this.logger.log(
        'Demande de verification sans objet : adresse inconnue ou compte deja verifie. ' +
          'Reponse identique au cas normal, pour ne pas reveler si un compte existe.',
      );
      return { fournisseur: this.courrier.nom, envoye: false };
    }

    const lien = await this.construireLien(compte.id);

    const resultat = await this.courrier.envoyer({
      to: compte.email,
      subject: 'Confirmez votre adresse e-mail — SmartNutri AI',
      text:
        `Pour confirmer votre adresse et activer votre compte, ouvrez ce lien :\n\n${lien}\n\n` +
        `Ce lien est valable ${String(
          Math.round(this.config.auth.emailVerificationTtlSeconds / 3600),
        )} heure(s). ` +
        'Si vous n’avez pas cree de compte sur SmartNutri AI, ignorez ce message.',
    });

    return { fournisseur: resultat.fournisseur, envoye: resultat.envoye };
  }

  /**
   * Vérifie un jeton et active le compte.
   *
   * @param jeton le jeton reçu dans le lien
   * @returns `active: true` si cet appel a fait la transition
   * @throws {BadRequestException} jeton invalide, expiré, ou d'une autre audience
   *
   * ## UN JETON REJOUE N'EST PAS UNE ERREUR
   *
   * La transition ne part que de `pending_verification` : le deuxième appel ne
   * change rien et répond `active: false`. Lever une erreur ferait échouer un
   * double clic sur le lien d'un e-mail — ce qui arrive constamment, et n'est
   * pas une faute de l'utilisateur.
   *
   * ## UN JETON INVALIDE NE DIT PAS POURQUOI
   *
   * Expiré, mal signé, d'une autre audience : un seul message. Distinguer
   * apprendrait à un attaquant si un jeton forgé a la bonne forme.
   */
  public async verifier(jeton: string): Promise<ResultatVerification> {
    let charge: ChargeVerification;

    try {
      charge = await this.jwtService.verifyAsync<ChargeVerification>(jeton, {
        secret: this.config.auth.secret,
        issuer: this.config.auth.issuer,
        // L'audience dediee : un jeton d'ACCES presente ici est refuse.
        audience: AUDIENCE_VERIFICATION,
        algorithms: ['HS256'],
      });
    } catch {
      throw new BadRequestException('Ce lien de verification est invalide ou expire.');
    }

    if (charge.typ !== 'email_verification') {
      throw new BadRequestException('Ce lien de verification est invalide ou expire.');
    }

    // La transition est conditionnelle DANS la requete, et non apres une
    // lecture : deux clics simultanes sur le lien ne peuvent pas activer deux
    // fois, et aucune lecture intermediaire n'est a protegee.
    const [modifies] = await this.users.manager.query<[{ id: string }[], number]>(
      `UPDATE users
          SET status = $2, updated_at = now()
        WHERE id = $1 AND status = $3
      RETURNING id`,
      [charge.sub, UserStatus.Active, UserStatus.PendingVerification],
    );

    const active = modifies[0] !== undefined;

    if (active) {
      this.logger.log(`Compte ${charge.sub} active : adresse e-mail verifiee.`);
    }

    return { active };
  }

  /**
   * Construit le lien à placer dans l'e-mail.
   *
   * Il pointe vers le **client**, et non vers l'API : un lien d'e-mail doit
   * ouvrir une page, pas répondre du JSON. C'est au client d'appeler ensuite
   * `POST /auth/verify-email` avec le jeton.
   */
  private async construireLien(userId: string): Promise<string> {
    const charge: ChargeVerification = { sub: userId, typ: 'email_verification' };

    const jeton = await this.jwtService.signAsync(charge, {
      secret: this.config.auth.secret,
      issuer: this.config.auth.issuer,
      audience: AUDIENCE_VERIFICATION,
      algorithm: 'HS256',
      expiresIn: this.config.auth.emailVerificationTtlSeconds,
    });

    const base = this.config.mail.publicBaseUrl.replace(/\/+$/, '');

    return `${base}/verifier-email?token=${encodeURIComponent(jeton)}`;
  }
}
