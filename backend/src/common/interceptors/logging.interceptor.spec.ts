import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { jest } from '@jest/globals';
import { of, throwError } from 'rxjs';
import { firstValueFrom } from 'rxjs';
import { LoggingInterceptor } from './logging.interceptor.js';

/**
 * Tests de l'intercepteur de journalisation.
 *
 * ENJEU DE CONFIDENTIALITE
 * Cet intercepteur voit passer toutes les requetes, y compris celles qui
 * contiennent un mot de passe (etape 4) ou des donnees de sante — allergies,
 * poids (etapes 5 et 11). Les tests verifient qu'il ne journalise QUE la
 * methode, le chemin et la duree, et jamais le corps de la requete.
 */
describe('LoggingInterceptor', () => {
  let interceptor: LoggingInterceptor;
  let loggedMessages: string[];

  /** Contexte d'execution factice, avec un corps de requete sensible. */
  const createContext = (method = 'POST', originalUrl = '/api/v1/auth/login'): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          method,
          originalUrl,
          body: { email: 'test@example.com', password: 'MotDePasseTresSecret123' },
          headers: { authorization: 'Bearer jeton-secret' },
        }),
      }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    interceptor = new LoggingInterceptor();
    loggedMessages = [];

    const capture = (message: unknown): undefined => {
      loggedMessages.push(String(message));
      return undefined;
    };
    jest.spyOn(Logger.prototype, 'log').mockImplementation(capture);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(capture);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('scenario normal', () => {
    it('laisse passer la reponse sans la modifier', async () => {
      const payload = { status: 'ok' };
      const next: CallHandler = { handle: () => of(payload) };

      const result = await firstValueFrom(interceptor.intercept(createContext(), next));

      expect(result).toBe(payload);
    });

    it('journalise la methode, le chemin et une duree', async () => {
      const next: CallHandler = { handle: () => of(null) };

      await firstValueFrom(interceptor.intercept(createContext('GET', '/api/v1/health'), next));

      expect(loggedMessages).toHaveLength(1);
      expect(loggedMessages[0]).toMatch(/^GET \/api\/v1\/health — \d+ ms$/);
    });
  });

  describe('CONFIDENTIALITE', () => {
    it('ne journalise jamais le corps de la requete ni les en-tetes', async () => {
      const next: CallHandler = { handle: () => of({ accessToken: 'jeton' }) };

      await firstValueFrom(interceptor.intercept(createContext(), next));

      const everything = loggedMessages.join(' ');
      for (const forbidden of [
        'MotDePasseTresSecret123',
        'password',
        'test@example.com',
        'Bearer',
        'jeton-secret',
      ]) {
        expect(everything).not.toContain(forbidden);
      }
    });

    it('ne journalise pas le contenu de la reponse', async () => {
      const next: CallHandler = { handle: () => of({ allergies: ['arachide'] }) };

      await firstValueFrom(interceptor.intercept(createContext(), next));

      expect(loggedMessages.join(' ')).not.toContain('arachide');
    });
  });

  describe('requetes en echec', () => {
    it("propage l'erreur sans l'absorber", async () => {
      const failure = new Error('panne du service IA');
      const next: CallHandler = { handle: () => throwError(() => failure) };

      await expect(firstValueFrom(interceptor.intercept(createContext(), next))).rejects.toThrow(
        'panne du service IA',
      );
    });

    it("journalise la duree meme en cas d'echec", async () => {
      const next: CallHandler = { handle: () => throwError(() => new Error('panne')) };

      await firstValueFrom(
        interceptor.intercept(createContext('GET', '/api/v1/meals'), next),
      ).catch(() => undefined);

      expect(loggedMessages).toHaveLength(1);
      expect(loggedMessages[0]).toMatch(/^GET \/api\/v1\/meals — echec apres \d+ ms$/);
    });

    it("ne journalise pas le message d'erreur, laisse au filtre d'exceptions", async () => {
      const next: CallHandler = {
        handle: () => throwError(() => new Error('connexion PostgreSQL refusee')),
      };

      await firstValueFrom(interceptor.intercept(createContext(), next)).catch(() => undefined);

      expect(loggedMessages.join(' ')).not.toContain('PostgreSQL');
    });
  });
});
