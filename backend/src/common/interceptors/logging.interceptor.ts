import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import type { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';

/**
 * Intercepteur de journalisation des requetes HTTP.
 *
 * ROLE
 * Mesurer la duree de chaque requete et en conserver une trace. Utile des
 * maintenant pour le suivi, et indispensable a l'etape 8 : l'analyse d'une
 * photo par le service IA est l'operation la plus lente du systeme, et c'est
 * par ces mesures qu'on reglera les delais d'attente.
 *
 * CONFIDENTIALITE
 * On journalise la methode, le chemin et la duree. Jamais le corps de la
 * requete : il contient des mots de passe a l'etape 4, et des donnees de
 * sante (allergies, poids) a l'etape 5. Jamais non plus l'identifiant de
 * l'utilisateur en clair.
 */
@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  /**
   * @param context contexte de la requete en cours
   * @param next maillon suivant de la chaine de traitement
   * @returns le flux de la reponse, enrichi d'une mesure de duree
   */
  public intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    // `originalUrl` conserve le prefixe global, contrairement a `url`.
    const { method, originalUrl: url } = request;
    const startedAt = Date.now();

    return next.handle().pipe(
      tap({
        next: () => {
          this.logger.log(`${method} ${url} — ${Date.now() - startedAt} ms`);
        },
        // Les erreurs sont tracees par AllExceptionsFilter : on n'ajoute ici
        // que la duree, pour mesurer aussi le cout des requetes en echec.
        error: () => {
          this.logger.warn(`${method} ${url} — echec apres ${Date.now() - startedAt} ms`);
        },
      }),
    );
  }
}
