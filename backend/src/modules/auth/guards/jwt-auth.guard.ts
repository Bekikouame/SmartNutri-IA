import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { Repository } from 'typeorm';

import { User } from '../../users/entities/user.entity.js';
import { UserStatus } from '../../users/users.enums.js';
import { BEARER_PREFIX, IS_PUBLIC_ROUTE } from '../auth.constants.js';
import { TokenService } from '../token.service.js';
import type { AuthenticatedUser } from '../types/jwt-payload.js';

interface RequeteAuthentifiee extends Request {
  authenticatedUser?: AuthenticatedUser;
}

/**
 * Garde d'authentification, enregistre GLOBALEMENT.
 *
 * ROLE DE CETTE CLASSE
 * Refuser toute requete qui ne presente pas un jeton d'acces valide, sauf sur
 * les routes explicitement marquees `@Public()`, et attacher a la requete
 * l'utilisateur authentifie.
 *
 * ## Pourquoi pas Passport
 *
 * `@nestjs/passport` et `passport-jwt` sont la solution habituelle. Elle est
 * ecartee ici : une « stratégie » Passport ne fait rien de plus que ce garde -
 * extraire un jeton, le verifier, charger l'utilisateur - au prix de deux
 * dependances supplementaires, d'une couche d'abstraction a traverser pour
 * comprendre ce qui est verifie, et d'un typage plus faible (`request.user` en
 * `any`). Le cahier des charges demande de ne pas multiplier les abstractions
 * inutiles ; sur une piece de securite, voir le code exact qui autorise ou
 * refuse vaut mieux qu'une configuration.
 *
 * ## Pourquoi l'utilisateur est RELU EN BASE a chaque requete
 *
 * Le jeton suffirait a connaitre l'identifiant : c'est son role. Mais il est
 * autoporte, donc non revocable, et il reste valable jusqu'a son expiration.
 *
 * Sans relecture, un compte **suspendu** ou **supprime** conserverait un acces
 * complet pendant toute la duree de vie de son jeton. Sur une application de
 * donnees de sante, quinze minutes d'acces pour un compte ferme n'est pas
 * acceptable.
 *
 * Le cout est une lecture par cle primaire a chaque requete, c'est-a-dire une
 * recherche dans un index en memoire. C'est le prix d'une suspension qui prend
 * effet immediatement, et il est assume.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  /** Etats autorises a utiliser l'API. */
  private static readonly ETATS_AUTORISES: ReadonlySet<UserStatus> = new Set([
    UserStatus.Active,
    // `pending_verification` est accepte : aucun envoi d'e-mail n'existe
    // encore (etape 4), donc aucun utilisateur ne peut verifier son adresse.
    // Refuser cet etat fermerait l'application a tout le monde. Lorsque la
    // verification sera implementee, ce sont des fonctionnalites precises qui
    // l'exigeront, pas l'acces entier.
    UserStatus.PendingVerification,
  ]);

  constructor(
    private readonly reflector: Reflector,
    private readonly tokenService: TokenService,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  /**
   * @param context contexte d'execution de la requete
   * @returns true si la requete peut poursuivre
   * @throws {UnauthorizedException} en-tete absent ou mal forme, jeton
   *   invalide ou expire, compte inconnu, suspendu ou supprime
   */
  public async canActivate(context: ExecutionContext): Promise<boolean> {
    // `getAllAndOverride` : le decorateur pose sur la methode prime sur celui
    // pose sur la classe. Un controleur public peut ainsi contenir une route
    // protegee, et inversement.
    const estPublique = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (estPublique === true) {
      return true;
    }

    const requete = context.switchToHttp().getRequest<RequeteAuthentifiee>();
    const jeton = this.extraireJeton(requete);
    const claims = await this.tokenService.verifyAccessToken(jeton);

    const utilisateur = await this.users.findOne({
      where: { id: claims.sub },
      select: { id: true, email: true, status: true },
    });

    if (utilisateur === null) {
      // Compte supprime alors que son jeton etait encore valide : c'est
      // exactement le cas que la relecture en base sert a couvrir.
      throw new UnauthorizedException("Jeton d'acces invalide ou expire.");
    }

    if (!JwtAuthGuard.ETATS_AUTORISES.has(utilisateur.status)) {
      // Message distinct : contrairement a un jeton invalide, l'utilisateur a
      // besoin de savoir que c'est son COMPTE qui est en cause, sinon il
      // essaiera indefiniment de se reconnecter.
      throw new UnauthorizedException("Ce compte n'est pas autorise a utiliser l'application.");
    }

    requete.authenticatedUser = {
      id: utilisateur.id,
      email: utilisateur.email,
      status: utilisateur.status,
    };

    return true;
  }

  /**
   * Extrait le jeton de l'en-tete `Authorization`.
   *
   * @throws {UnauthorizedException} en-tete absent, multiple ou sans prefixe
   *   `Bearer `
   *
   * Un en-tete `Authorization` fourni plusieurs fois arrive sous forme de
   * tableau. Le refuser plutot que d'en choisir un : deux jetons presentes
   * simultanement n'ont pas de signification, et prendre le premier serait un
   * choix arbitraire exploitable.
   */
  private extraireJeton(requete: Request): string {
    const enTete: unknown = requete.headers.authorization;

    if (typeof enTete !== 'string' || !enTete.startsWith(BEARER_PREFIX)) {
      throw new UnauthorizedException(
        'En-tete Authorization absent ou mal forme. Attendu : « Authorization: Bearer <jeton> ».',
      );
    }

    const jeton = enTete.slice(BEARER_PREFIX.length).trim();

    if (jeton.length === 0) {
      throw new UnauthorizedException(
        'En-tete Authorization absent ou mal forme. Attendu : « Authorization: Bearer <jeton> ».',
      );
    }

    return jeton;
  }
}
