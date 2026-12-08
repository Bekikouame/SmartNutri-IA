import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

/**
 * Seuil a partir duquel une erreur est imputable au serveur et non au client.
 * Declare comme nombre simple : comparer une valeur numerique a un membre de
 * l'enumeration `HttpStatus` melange deux types et masque les erreurs.
 */
const SERVER_ERROR_THRESHOLD = 500;

/**
 * Traduit un code HTTP en libelle standard, par exemple 404 en « Not Found ».
 *
 * @param statusCode code HTTP de la reponse
 * @returns le libelle standard, ou « Error » si le code est inconnu
 *
 * POURQUOI CETTE FONCTION
 * Lorsqu'une HttpException est levee sans message explicite
 * (`new ForbiddenException()`), NestJS place le libelle dans `message` et
 * n'alimente pas le champ `error`. Se replier sur `exception.name` donnerait
 * « ForbiddenException » : le nom d'une classe interne, qui varie au gre des
 * refontes et n'a aucun sens pour le client mobile. On reconstruit donc le
 * libelle depuis le code HTTP, qui est stable et normalise.
 *
 * `HttpStatus` est une enumeration numerique : TypeScript genere une table
 * inverse, d'ou la lecture `HttpStatus[403]` qui renvoie « FORBIDDEN ».
 */
function reasonPhraseFor(statusCode: number): string {
  const enumKey = (HttpStatus as unknown as Record<number, string | undefined>)[statusCode];

  if (enumKey === undefined) {
    return 'Error';
  }

  return enumKey
    .toLowerCase()
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** Forme normalisee de toute reponse d'erreur de l'API. */
export interface ApiErrorResponse {
  readonly statusCode: number;
  readonly message: string | string[];
  readonly error: string;
  readonly path: string;
  readonly timestamp: string;
}

/**
 * Filtre d'exceptions global.
 *
 * ROLE
 * Donner une forme unique a toutes les erreurs renvoyees par l'API, et
 * surtout empecher la fuite d'informations internes vers le client mobile.
 *
 * REGLE DE SECURITE CENTRALE
 * Une exception non prevue (erreur SQL, acces a une propriete nulle, panne
 * reseau vers le service IA) contient souvent des details exploitables par un
 * attaquant : requete SQL complete, nom des colonnes, chemins de fichiers,
 * pile d'appels. Ce filtre journalise ces details cote serveur mais ne
 * renvoie au client qu'un message generique. Seules les `HttpException`,
 * levees volontairement par notre code, voient leur message transmis tel quel.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  /**
   * Transforme une exception en reponse HTTP normalisee.
   *
   * @param exception exception interceptee, de type inconnu par nature
   * @param host contexte d'execution donnant acces a la requete et a la reponse
   */
  public catch(exception: unknown, host: ArgumentsHost): void {
    const httpContext = host.switchToHttp();
    const response = httpContext.getResponse<Response>();
    const request = httpContext.getRequest<Request>();

    const isHttpException = exception instanceof HttpException;

    const statusCode = isHttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;

    const { message, error } = isHttpException
      ? this.describeHttpException(exception, statusCode)
      : { message: 'Une erreur interne est survenue.', error: 'Internal Server Error' };

    // Journalisation complete cote serveur : c'est le seul endroit ou les
    // details techniques doivent apparaitre.
    if (statusCode >= SERVER_ERROR_THRESHOLD) {
      this.logger.error(
        `${request.method} ${request.originalUrl} -> ${statusCode}`,
        exception instanceof Error ? exception.stack : JSON.stringify(exception),
      );
    } else {
      this.logger.warn(
        `${request.method} ${request.originalUrl} -> ${statusCode} : ${String(message)}`,
      );
    }

    const body: ApiErrorResponse = {
      statusCode,
      message,
      error,
      // `originalUrl` et non `url` : Express retire le prefixe consomme par
      // le routeur, si bien que `url` vaudrait « /v1/health » au lieu de
      // « /api/v1/health ». Un chemin tronque rend les erreurs journalisees
      // difficiles a rapprocher des appels reels du client mobile.
      path: request.originalUrl,
      timestamp: new Date().toISOString(),
    };

    response.status(statusCode).json(body);
  }

  /**
   * Extrait message et libelle d'une `HttpException`.
   *
   * NestJS stocke la reponse d'une `HttpException` soit sous forme de chaine,
   * soit sous forme d'objet — c'est le cas du `ValidationPipe`, qui renvoie un
   * tableau de messages, un par champ invalide. Les deux formes sont gerees
   * afin que le client mobile puisse afficher les erreurs champ par champ.
   */
  private describeHttpException(
    exception: HttpException,
    statusCode: number,
  ): { message: string | string[]; error: string } {
    const payload = exception.getResponse();

    if (typeof payload === 'string') {
      return { message: payload, error: reasonPhraseFor(statusCode) };
    }

    const record = payload as Record<string, unknown>;
    const message = record.message as string | string[] | undefined;
    const error = record.error as string | undefined;

    return {
      message: message ?? exception.message,
      // Jamais `exception.name` : ce serait exposer un nom de classe interne.
      error: error ?? reasonPhraseFor(statusCode),
    };
  }
}
