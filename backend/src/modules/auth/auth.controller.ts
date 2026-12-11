import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { AuthService } from './auth.service.js';
import { EmailVerificationService } from './email-verification.service.js';
import {
  EmailVerifiedDto,
  ResendVerificationDto,
  VerificationRequestedDto,
  VerifyEmailDto,
} from './dto/email-verification.dto.js';
import { CurrentUser } from './decorators/current-user.decorator.js';
import { LimiteStricte } from '../../common/rate-limit.js';
import { Public } from './decorators/public.decorator.js';
import { AuthTokensDto } from './dto/auth-response.dto.js';
import { CurrentUserDto } from './dto/current-user.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { RefreshTokenDto } from './dto/refresh.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import type { AuthenticatedUser } from './types/jwt-payload.js';

/**
 * Points d'entree de l'authentification, sous `/api/v1/auth`.
 *
 * Quatre routes sur cinq sont `@Public()`, par necessite : on ne peut pas
 * exiger un jeton pour en obtenir un. Chaque exemption est posee
 * individuellement, jamais sur la classe entiere, pour que `GET /auth/me`
 * reste protege meme si une route publique est ajoutee plus tard.
 *
 * LES JETONS NE CIRCULENT JAMAIS DANS UNE URL. Ni en parametre de chemin, ni
 * en parametre de requete : une URL se retrouve dans les journaux du serveur,
 * dans l'historique du client et dans l'en-tete `Referer`. Le jeton d'acces
 * voyage dans `Authorization`, celui de rafraichissement dans le corps.
 */
@ApiTags('Authentification')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly verification: EmailVerificationService,
  ) {}

  /**
   * Cree un compte et ouvre une session.
   *
   * 201 et non 200 : une ressource est creee. Le corps renvoie les jetons,
   * pour eviter au client d'enchainer immediatement une connexion.
   */
  @Public()
  @LimiteStricte()
  @Post('register')
  @ApiOperation({
    summary: 'Inscription',
    description:
      'Cree le compte, ses preferences par defaut et les deux consentements obligatoires, ' +
      'dans une seule transaction. Ouvre immediatement une session. ' +
      "AUCUN e-mail de verification n'est envoye a ce stade : le service de messagerie " +
      "n'existe pas encore, et le compte reste donc utilisable en l'etat.",
  })
  @ApiCreatedResponse({ description: 'Compte cree, session ouverte.', type: AuthTokensDto })
  @ApiConflictResponse({ description: 'Adresse e-mail deja utilisee.' })
  public async register(@Body() dto: RegisterDto): Promise<AuthTokensDto> {
    return this.authService.register(dto);
  }

  /** Authentifie un utilisateur et ouvre une session. */
  @Public()
  @LimiteStricte()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Connexion',
    description:
      'Renvoie le meme message et consomme le meme temps de calcul que l’adresse ' +
      'soit inconnue ou le mot de passe incorrect : le temps de reponse ne doit pas ' +
      'reveler si une adresse possede un compte.',
  })
  @ApiOkResponse({ description: 'Session ouverte.', type: AuthTokensDto })
  @ApiUnauthorizedResponse({ description: 'Identifiants invalides, ou compte non autorise.' })
  public async login(@Body() dto: LoginDto): Promise<AuthTokensDto> {
    return this.authService.login(dto);
  }

  /** Echange un jeton de rafraichissement contre un couple neuf. */
  @Public()
  @LimiteStricte()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rafraichissement',
    description:
      'Le jeton presente est CONSOMME et remplace : il ne sert qu’une fois. ' +
      'Presenter un jeton deja consomme revoque toute la lignee, le detenteur ' +
      'legitime comme l’eventuel voleur.',
  })
  @ApiOkResponse({ description: 'Nouveau couple de jetons.', type: AuthTokensDto })
  @ApiUnauthorizedResponse({ description: 'Jeton inconnu, expire ou deja consomme.' })
  public async refresh(@Body() dto: RefreshTokenDto): Promise<AuthTokensDto> {
    return this.authService.refresh(dto.refreshToken);
  }

  /**
   * Deconnecte la session.
   *
   * 204 sans corps : il n'y a rien a renvoyer. Et la route reussit meme avec
   * un jeton inconnu ou deja revoque — voir `AuthService.logout`.
   */
  @Public()
  @LimiteStricte()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Deconnexion',
    description:
      'Revoque toute la lignee du jeton presente. Reussit aussi avec un jeton ' +
      'inconnu ou deja revoque : l’etat voulu est atteint, et repondre autrement ' +
      'permettrait de tester la validite d’un jeton sans etre authentifie.',
  })
  public async logout(@Body() dto: RefreshTokenDto): Promise<void> {
    await this.authService.logout(dto.refreshToken);
  }

  /**
   * Renvoie l'identite de l'utilisateur authentifie.
   *
   * Seule route protegee de ce controleur. Elle sert aussi de demonstration du
   * fonctionnement de la protection : son identifiant vient du jeton verifie,
   * jamais d'un parametre fourni par le client.
   */
  /**
   * Confirme une adresse e-mail et active le compte.
   *
   * ## PUBLIQUE PAR NECESSITE
   *
   * Le lien est cliquE depuis une boite aux lettres, sans session ouverte.
   * Exiger un jeton d'acces reviendrait a demander a l'utilisateur de se
   * connecter pour prouver qu'il peut se connecter.
   *
   * Le jeton du lien est sa seule preuve, et il porte une **audience dediee** :
   * un jeton d'acces presente ici est refuse.
   */
  @Public()
  @LimiteStricte()
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirmer son adresse e-mail',
    description:
      'Active le compte si le jeton est valide. ' +
      'Rejouer le meme lien repond 200 avec `activated: false` : un double clic sur le ' +
      'lien d’un e-mail n’est pas une erreur de l’utilisateur. ' +
      'Un jeton invalide, expire ou d’une autre audience donne le MEME message : ' +
      'distinguer apprendrait a un attaquant si un jeton forge a la bonne forme.',
  })
  @ApiOkResponse({ type: EmailVerifiedDto })
  @ApiBadRequestResponse({ description: 'Lien invalide ou expire.' })
  public async verifyEmail(@Body() dto: VerifyEmailDto): Promise<EmailVerifiedDto> {
    const resultat = await this.verification.verifier(dto.token);

    return { activated: resultat.active };
  }

  /**
   * Redemande un lien de verification.
   *
   * ## LA REPONSE NE DIT PAS SI LE COMPTE EXISTE
   *
   * Sinon cette route serait un oracle : un attaquant y testerait des adresses
   * pour savoir lesquelles sont inscrites. Le message est donc identique dans
   * tous les cas - adresse inconnue, compte deja verifie, lien reellement
   * produit.
   */
  @Public()
  @LimiteStricte()
  @Post('resend-verification')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Redemander un lien de verification',
    description:
      'Reponse IDENTIQUE que l’adresse existe ou non, et que le compte soit deja verifie ' +
      'ou non : cette route ne doit pas reveler quelles adresses sont inscrites. ' +
      '**Attention** : le projet n’a aucun fournisseur d’e-mail. L’implementation livree, ' +
      '`journal-interne`, ecrit le lien dans les journaux du serveur et ne l’envoie PAS — ' +
      'c’est pourquoi `sent` vaut faux.',
  })
  @ApiOkResponse({ type: VerificationRequestedDto })
  public async resendVerification(
    @Body() dto: ResendVerificationDto,
  ): Promise<VerificationRequestedDto> {
    const resultat = await this.verification.demander(dto.email);

    return {
      provider: resultat.fournisseur,
      sent: resultat.envoye,
      message:
        'Si cette adresse correspond a un compte en attente de verification, un lien vient ' +
        'de lui etre adresse.',
    };
  }

  @Get('me')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Utilisateur courant',
    description:
      "L'identifiant est lu dans le jeton verifie, jamais dans la requete : " +
      "il n'existe aucun moyen de demander les informations d'un autre compte.",
  })
  @ApiOkResponse({ description: 'Utilisateur authentifie.', type: CurrentUserDto })
  @ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
  public me(@CurrentUser() utilisateur: AuthenticatedUser): CurrentUserDto {
    return {
      id: utilisateur.id,
      email: utilisateur.email,
      status: utilisateur.status as CurrentUserDto['status'],
    };
  }
}
