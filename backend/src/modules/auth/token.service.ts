import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';

import { APP_CONFIG, type AppConfiguration } from '../../config/configuration.js';
import { RefreshTokenRevocationReason } from './auth.enums.js';
import { REFRESH_TOKEN_BYTES } from './auth.constants.js';
import { RefreshToken } from './entities/refresh-token.entity.js';
import type { AccessTokenClaims, AccessTokenPayload } from './types/jwt-payload.js';

/** Couple de jetons remis au client. */
export interface IssuedTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accessTokenExpiresInSeconds: number;
}

/**
 * Erreur INTERNE, jamais exposee au client.
 *
 * Elle signale qu'un jeton a ete consomme par une autre requete entre sa
 * lecture et son ecriture. Une classe dediee plutot qu'un booleen de retour :
 * elle doit interrompre la transaction pour que le nouveau jeton deja insere
 * soit annule, ce que seule une exception permet.
 */
class ConsommationConcurrente extends Error {}

/**
 * Emission, verification, rotation et revocation des jetons.
 *
 * ROLE DE CETTE CLASSE
 * Elle est le seul endroit du projet qui signe un jeton, qui en verifie un, ou
 * qui ecrit dans `refresh_tokens`. `AuthService` decide **quand** emettre des
 * jetons ; cette classe sait **comment**.
 *
 * ## Deux natures de jetons, pour deux besoins opposes
 *
 * | | Jeton d'acces | Jeton de rafraichissement |
 * |---|---|---|
 * | Forme | JWT signe (HS256) | 32 octets aleatoires, opaques |
 * | Etat serveur | aucun | une ligne de `refresh_tokens` |
 * | Verification | signature, sans acces base | lecture par index |
 * | Revocable | **non** | **oui** |
 * | Duree de vie | courte (15 min par defaut) | longue (30 jours par defaut) |
 *
 * Le jeton d'acces est autoporte parce qu'il est verifie a chaque requete : y
 * ajouter une lecture en base couterait a tout l'API. Il n'est donc pas
 * revocable, et c'est precisement pour cela que sa duree de vie est courte.
 *
 * Le jeton de rafraichissement est opaque parce que sa validite doit dependre
 * du serveur, et de lui seul. Un JWT de rafraichissement resterait valable
 * apres une deconnexion : il n'y a aucun moyen de retirer une signature deja
 * emise.
 */
@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);

  constructor(
    private readonly jwtService: JwtService,
    @Inject(APP_CONFIG) private readonly config: AppConfiguration,
    @InjectRepository(RefreshToken)
    private readonly refreshTokens: Repository<RefreshToken>,
  ) {}

  /**
   * Emet un couple de jetons pour une NOUVELLE session.
   *
   * @param userId identifiant de l'utilisateur authentifie
   * @returns le jeton d'acces, le jeton de rafraichissement en clair, et la
   *   duree de vie du premier
   *
   * Une nouvelle lignee (`family_id`) est creee : c'est une connexion
   * distincte, qui pourra etre revoquee sans toucher aux autres appareils de
   * l'utilisateur.
   *
   * Le jeton de rafraichissement en clair est renvoye **une seule fois**, ici.
   * La base n'en conserve que l'empreinte : il est donc impossible de le relire
   * ensuite, y compris pour l'administrateur de la base.
   */
  public async issueForNewSession(userId: string): Promise<IssuedTokens> {
    return this.issue(userId, randomUUID());
  }

  /**
   * Echange un jeton de rafraichissement contre un couple neuf.
   *
   * @param presentedToken jeton de rafraichissement presente par le client
   * @returns un nouveau couple de jetons
   * @throws {UnauthorizedException} jeton inconnu, expire ou deja revoque
   *
   * ## Rotation
   *
   * Le jeton presente est consomme : sa ligne passe a `revoked_at = now()`,
   * raison `rotated`. Un jeton ne sert donc qu'une fois. L'interet est qu'un
   * jeton intercepte mais deja utilise par le client legitime est inutilisable.
   *
   * ## Detection de reutilisation
   *
   * Si le jeton presente est **deja revoque**, deux lectures sont possibles :
   * soit le client a rejoue une requete, soit un tiers detient une copie. Rien
   * ne permet de distinguer les deux - et la seconde hypothese est la seule
   * dangereuse.
   *
   * Toute la lignee est donc revoquee, raison `reuse_detected`. L'eventuel
   * voleur ET l'utilisateur legitime sont deconnectes ; celui-ci devra se
   * reconnecter avec son mot de passe, que le voleur n'a pas. C'est genant, et
   * c'est voulu : l'alternative serait de laisser l'un des deux conserver un
   * acces, sans savoir lequel.
   *
   * ## Transaction
   *
   * La revocation de l'ancien jeton et l'insertion du nouveau sont dans la
   * MEME transaction. Sinon une panne entre les deux laisserait la session sans
   * aucun jeton valable, ou avec deux - selon l'ordre des operations.
   */
  public async rotate(presentedToken: string): Promise<IssuedTokens> {
    const tokenHash = this.hashRefreshToken(presentedToken);
    const existant = await this.refreshTokens.findOne({ where: { tokenHash } });

    if (existant === null) {
      // Jeton inconnu : ni une erreur serveur, ni une information a donner.
      throw new UnauthorizedException('Jeton de rafraichissement invalide.');
    }

    if (existant.revokedAt !== null) {
      await this.revokeFamilyForReuse(existant.familyId);
      throw new UnauthorizedException('Jeton de rafraichissement invalide.');
    }

    if (existant.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('Jeton de rafraichissement expire.');
    }

    try {
      return await this.refreshTokens.manager.transaction(async (manager) => {
        const depot = manager.getRepository(RefreshToken);

        // Consommation CONDITIONNELLE : la clause `revokedAt: IsNull()` fait
        // arbitrer PostgreSQL. Si deux rafraichissements concurrents
        // presentent le meme jeton, un seul voit `affected = 1` ; l'autre voit
        // 0 et sait, sans avoir rien a verrouiller lui-meme, que le jeton a
        // ete consomme entre sa lecture et son ecriture.
        const resultat = await depot.update(
          { id: existant.id, revokedAt: IsNull() },
          { revokedAt: new Date(), revokedReason: RefreshTokenRevocationReason.Rotated },
        );

        if ((resultat.affected ?? 0) === 0) {
          throw new ConsommationConcurrente();
        }

        return this.issue(existant.userId, existant.familyId, depot);
      });
    } catch (erreur: unknown) {
      if (erreur instanceof ConsommationConcurrente) {
        await this.revokeFamilyForReuse(existant.familyId);
        throw new UnauthorizedException('Jeton de rafraichissement invalide.');
      }
      throw erreur;
    }
  }

  /**
   * Revoque toute une lignee pour reutilisation detectee.
   *
   * @param familyId lignee a fermer
   *
   * DEFAUT CORRIGE A L'ETAPE 4 — pourquoi cette methode est SEPAREE
   *
   * La revocation etait d'abord faite a l'interieur de la transaction de
   * `rotate`, juste avant le `throw`. Le `throw` provoquait l'annulation de
   * cette transaction : **la revocation s'annulait elle-meme**. Le journal
   * affichait « lignee revoquee », le client recevait bien un 401, et pourtant
   * le jeton le plus recent restait parfaitement valable - c'est-a-dire que le
   * voleur conservait son acces.
   *
   * Le defaut a ete trouve en interrogeant l'API reelle : apres une
   * reutilisation detectee, un rafraichissement avec le jeton courant
   * repondait encore 200.
   *
   * La revocation est donc faite hors de toute transaction appelante, et donc
   * validee, AVANT que l'exception ne soit levee. `contraintes` et
   * `auth.e2e-spec.ts` verifient desormais le resultat en base, et non le
   * message d'erreur.
   */
  private async revokeFamilyForReuse(familyId: string): Promise<void> {
    this.logger.warn(
      `Reutilisation d'un jeton de rafraichissement deja consomme detectee : ` +
        `lignee ${familyId} revoquee integralement.`,
    );

    await this.refreshTokens.update(
      { familyId, revokedAt: IsNull() },
      { revokedAt: new Date(), revokedReason: RefreshTokenRevocationReason.ReuseDetected },
    );
  }

  /**
   * Revoque la lignee a laquelle appartient le jeton presente : c'est la
   * deconnexion.
   *
   * @param presentedToken jeton de rafraichissement presente par le client
   * @returns true si une lignee a effectivement ete revoquee
   *
   * Toute la lignee, et non le seul jeton presente : sinon le dernier jeton
   * emis - celui que le client detient reellement - resterait valable, et la
   * deconnexion ne deconnecterait rien.
   *
   * Un jeton inconnu ou deja revoque ne provoque **aucune erreur**. Se
   * deconnecter deux fois, ou avec un jeton perime, doit reussir : l'etat
   * voulu par l'appelant est atteint. Et repondre « ce jeton n'existe pas »
   * renseignerait un attaquant sur la validite d'un jeton qu'il teste.
   */
  public async revokeSession(presentedToken: string): Promise<boolean> {
    const tokenHash = this.hashRefreshToken(presentedToken);
    const existant = await this.refreshTokens.findOne({ where: { tokenHash } });

    if (existant === null) {
      return false;
    }

    const resultat = await this.refreshTokens.update(
      { familyId: existant.familyId, revokedAt: IsNull() },
      { revokedAt: new Date(), revokedReason: RefreshTokenRevocationReason.Logout },
    );

    return (resultat.affected ?? 0) > 0;
  }

  /**
   * Verifie un jeton d'acces et renvoie son contenu.
   *
   * @param token jeton extrait de l'en-tete Authorization
   * @returns les claims verifies
   * @throws {UnauthorizedException} signature, emetteur, destinataire ou
   *   expiration invalides, ou type de jeton inattendu
   *
   * `issuer` et `audience` sont verifies, pas seulement la signature : un jeton
   * signe avec le meme secret mais destine a un autre service serait sinon
   * accepte ici.
   */
  public async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
    let claims: AccessTokenClaims;
    try {
      claims = await this.jwtService.verifyAsync<AccessTokenClaims>(token, {
        secret: this.config.auth.secret,
        issuer: this.config.auth.issuer,
        audience: this.config.auth.audience,
        algorithms: ['HS256'],
      });
    } catch {
      // Le detail - expire, signature invalide, emetteur inattendu - n'est pas
      // transmis au client : il ne l'aiderait qu'a sonder le systeme.
      throw new UnauthorizedException("Jeton d'acces invalide ou expire.");
    }

    if (claims.typ !== 'access') {
      throw new UnauthorizedException("Jeton d'acces invalide ou expire.");
    }

    return claims;
  }

  /**
   * Empreinte SHA-256 d'un jeton de rafraichissement, en hexadecimal.
   *
   * Deterministe, donc recherchable par index unique - contrairement a une
   * empreinte argon2id, qui est salee. Voir `refresh-token.entity.ts` pour la
   * justification complete de ce choix.
   */
  private hashRefreshToken(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }

  /**
   * Signe un jeton d'acces et enregistre un jeton de rafraichissement neuf.
   *
   * @param userId proprietaire des jetons
   * @param familyId lignee de rattachement : nouvelle a la connexion,
   *   conservee a chaque rotation
   * @param depot depot a utiliser, pour rester dans la transaction appelante
   */
  private async issue(
    userId: string,
    familyId: string,
    depot: Repository<RefreshToken> = this.refreshTokens,
  ): Promise<IssuedTokens> {
    const payload: AccessTokenPayload = { sub: userId, typ: 'access' };

    const accessToken = await this.jwtService.signAsync(payload, {
      secret: this.config.auth.secret,
      issuer: this.config.auth.issuer,
      audience: this.config.auth.audience,
      algorithm: 'HS256',
      expiresIn: this.config.auth.accessTtlSeconds,
    });

    // `randomBytes` et non `Math.random` : seul le generateur du systeme offre
    // une imprevisibilite utilisable en cryptographie. base64url evite les
    // caracteres a echapper dans une URL ou un en-tete.
    const refreshToken = randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');

    await depot.insert({
      userId,
      familyId,
      tokenHash: this.hashRefreshToken(refreshToken),
      expiresAt: new Date(Date.now() + this.config.auth.refreshTtlSeconds * 1000),
    });

    return {
      accessToken,
      refreshToken,
      accessTokenExpiresInSeconds: this.config.auth.accessTtlSeconds,
    };
  }
}
