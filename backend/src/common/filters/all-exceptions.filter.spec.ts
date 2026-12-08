import type { ArgumentsHost } from '@nestjs/common';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { jest } from '@jest/globals';
import { AllExceptionsFilter, type ApiErrorResponse } from './all-exceptions.filter.js';

/**
 * Tests du filtre d'exceptions global.
 *
 * ENJEU
 * Ce filtre est une garde de SECURITE : il doit empecher toute fuite
 * d'information technique vers le client. Les tests ci-dessous verifient
 * autant le format de la reponse que l'absence de fuite, car une regression
 * ici exposerait des details internes (requetes SQL, chemins de fichiers,
 * piles d'appels) a n'importe quel appelant.
 */
describe('AllExceptionsFilter', () => {
  let filter: AllExceptionsFilter;
  let capturedStatus: number | undefined;
  let capturedBody: ApiErrorResponse | undefined;

  /** Construit un contexte HTTP factice capturant la reponse produite. */
  const createHost = (method = 'GET', originalUrl = '/api/v1/meals'): ArgumentsHost => {
    const response = {
      status: (code: number) => {
        capturedStatus = code;
        return {
          json: (body: ApiErrorResponse) => {
            capturedBody = body;
          },
        };
      },
    };

    return {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => ({ method, originalUrl }),
      }),
    } as unknown as ArgumentsHost;
  };

  beforeEach(() => {
    filter = new AllExceptionsFilter();
    capturedStatus = undefined;
    capturedBody = undefined;

    // La journalisation est volontairement neutralisee : on teste le
    // comportement du filtre, pas la sortie console.
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('exceptions HTTP volontaires', () => {
    it("transmet le code et le message d'une NotFoundException", () => {
      filter.catch(new NotFoundException('Repas introuvable.'), createHost());

      expect(capturedStatus).toBe(HttpStatus.NOT_FOUND);
      expect(capturedBody).toMatchObject({
        statusCode: 404,
        message: 'Repas introuvable.',
        error: 'Not Found',
        path: '/api/v1/meals',
      });
    });

    it('transmet une ForbiddenException sans la transformer', () => {
      filter.catch(new ForbiddenException(), createHost());

      expect(capturedStatus).toBe(HttpStatus.FORBIDDEN);
      expect(capturedBody?.error).toBe('Forbidden');
    });

    it('conserve le tableau de messages du ValidationPipe', () => {
      // Forme exacte produite par le ValidationPipe de NestJS : un message
      // par champ invalide, que le client mobile affiche champ par champ.
      const exception = new BadRequestException({
        statusCode: 400,
        message: ['email must be an email', 'password is too short'],
        error: 'Bad Request',
      });

      filter.catch(exception, createHost('POST', '/api/v1/auth/register'));

      expect(capturedStatus).toBe(400);
      expect(capturedBody?.message).toEqual(['email must be an email', 'password is too short']);
    });

    it('derive le libelle du code HTTP plutot que du nom de classe', () => {
      filter.catch(new HttpException('Conflit.', HttpStatus.CONFLICT), createHost());

      expect(capturedBody?.error).toBe('Conflict');
      expect(capturedBody?.error).not.toContain('Exception');
    });

    it('renvoie « Error » pour un code HTTP non standard', () => {
      filter.catch(new HttpException('Code exotique.', 499), createHost());

      expect(capturedStatus).toBe(499);
      expect(capturedBody?.error).toBe('Error');
    });

    it('gere une charge utile de type chaine', () => {
      filter.catch(
        new HttpException('Trop de requetes.', HttpStatus.TOO_MANY_REQUESTS),
        createHost(),
      );

      expect(capturedStatus).toBe(429);
      expect(capturedBody?.message).toBe('Trop de requetes.');
    });
  });

  describe('SECURITE — exceptions non prevues', () => {
    it('renvoie 500 et un message generique pour une Error quelconque', () => {
      filter.catch(new Error('connexion PostgreSQL refusee sur 10.0.0.4:5432'), createHost());

      expect(capturedStatus).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
      expect(capturedBody).toMatchObject({
        statusCode: 500,
        message: 'Une erreur interne est survenue.',
        error: 'Internal Server Error',
      });
    });

    it("ne laisse fuir NI le message d'origine NI la pile d'appels", () => {
      const secret = 'SELECT password_hash FROM users WHERE email = $1';
      filter.catch(new Error(secret), createHost());

      const serialized = JSON.stringify(capturedBody);

      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain('password_hash');
      expect(serialized).not.toContain('stack');
      expect(serialized).not.toContain('node_modules');
    });

    it("gere une valeur levee qui n'est pas une Error", () => {
      filter.catch({ code: 'ECONNREFUSED', host: '10.0.0.4' }, createHost());

      expect(capturedStatus).toBe(500);
      expect(JSON.stringify(capturedBody)).not.toContain('10.0.0.4');
    });

    it('gere une chaine levee directement', () => {
      filter.catch('panne du service IA', createHost());

      expect(capturedStatus).toBe(500);
      expect(capturedBody?.message).toBe('Une erreur interne est survenue.');
    });
  });

  describe('format commun', () => {
    it('restitue le chemin COMPLET, prefixe inclus', () => {
      filter.catch(new NotFoundException(), createHost('GET', '/api/v1/foods/42'));

      // Regression : avec `request.url`, le prefixe « /api » etait absent.
      expect(capturedBody?.path).toBe('/api/v1/foods/42');
    });

    it('horodate la reponse au format ISO 8601 en UTC', () => {
      filter.catch(new NotFoundException(), createHost());

      const timestamp = capturedBody?.timestamp ?? '';
      expect(timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(new Date(timestamp).toISOString()).toBe(timestamp);
    });

    it('renvoie toujours les cinq champs du contrat', () => {
      filter.catch(new Error('peu importe'), createHost());

      expect(Object.keys(capturedBody ?? {}).sort()).toEqual([
        'error',
        'message',
        'path',
        'statusCode',
        'timestamp',
      ]);
    });
  });

  describe('journalisation', () => {
    it('journalise en ERROR a partir de 500', () => {
      const errorSpy = jest.spyOn(Logger.prototype, 'error');
      filter.catch(new Error('panne'), createHost());

      expect(errorSpy).toHaveBeenCalledTimes(1);
    });

    it('journalise en WARN pour une erreur imputable au client', () => {
      const warnSpy = jest.spyOn(Logger.prototype, 'warn');
      filter.catch(new NotFoundException(), createHost());

      expect(warnSpy).toHaveBeenCalledTimes(1);
    });
  });
});
