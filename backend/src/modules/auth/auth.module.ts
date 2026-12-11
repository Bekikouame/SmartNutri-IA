import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AppConfigModule } from '../../config/config.module.js';
import { User } from '../users/entities/user.entity.js';
import { UserConsent } from '../users/entities/user-consent.entity.js';
import { UserSettings } from '../users/entities/user-settings.entity.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { EmailVerificationService } from './email-verification.service.js';
import { LoggedMailProvider } from './logged-mail.provider.js';
import { MAIL_PROVIDER } from './mail.provider.js';
import { RefreshToken } from './entities/refresh-token.entity.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { PasswordService } from './password.service.js';
import { TokenService } from './token.service.js';

/**
 * Module d'authentification.
 *
 * ## Le garde est enregistre ICI, et il est GLOBAL
 *
 * `APP_GUARD` applique `JwtAuthGuard` a **toutes** les routes de
 * l'application, y compris celles des modules qui n'existent pas encore.
 *
 * L'enregistrement est fait dans ce module et non dans `AppModule`, parce que
 * le garde a besoin de `TokenService` et du depot `User` : declare dans
 * `AppModule`, il ne pourrait pas les resoudre. Nest autorise `APP_GUARD`
 * depuis n'importe quel module et le resout dans le contexte de celui-ci.
 *
 * Consequence a retenir pour les etapes suivantes : **toute route creee est
 * protegee par defaut**. Pour en ouvrir une, il faut poser `@Public()`
 * explicitement. Voir `decorators/public.decorator.ts` pour la justification
 * de ce sens de defaut.
 *
 * ## JwtModule sans secret
 *
 * `JwtModule.register({})` est deliberement vide : le secret, l'emetteur et le
 * destinataire sont passes a chaque appel de `signAsync` et `verifyAsync`
 * depuis `APP_CONFIG`. Les configurer ici obligerait a un `registerAsync`
 * supplementaire et creerait une seconde source de verite pour des valeurs
 * deja validees au demarrage.
 */
@Module({
  imports: [
    AppConfigModule,
    JwtModule.register({}),
    TypeOrmModule.forFeature([User, UserSettings, UserConsent, RefreshToken]),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    TokenService,
    PasswordService,
    JwtAuthGuard,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    EmailVerificationService,
    /**
     * LE SEUL ENDROIT OU LE FOURNISSEUR D'E-MAIL EST CHOISI.
     *
     * Meme motif qu'a l'etape 8 pour le moteur d'analyse d'images : le jour ou
     * un vrai fournisseur existera - SMTP, Postmark, SES -, une classe sera
     * ecrite et **cette ligne** changera. Aucun service, aucun controleur,
     * aucun test de comportement n'aura a bouger.
     *
     * `LoggedMailProvider` n'envoie RIEN : il journalise le lien et renvoie
     * `envoye: false`. La reponse de l'API le dit, parce que le §13 interdit
     * de faire passer une simulation pour un vrai traitement.
     */
    LoggedMailProvider,
    { provide: MAIL_PROVIDER, useClass: LoggedMailProvider },
  ],
  exports: [TokenService, PasswordService],
})
export class AuthModule {}
