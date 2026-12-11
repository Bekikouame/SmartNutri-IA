import { Logger } from '@nestjs/common';
import { jest } from '@jest/globals';
import type { ExecutionContext } from '@nestjs/common';

import type { AppConfiguration } from '../config/configuration.js';
import { RateLimitGuard } from './rate-limit.guard.js';
import { CLE_LIMITE_STRICTE, CLE_SANS_LIMITE } from './rate-limit.js';

/**
 * Le garde de limitation de debit — etape 13.
 *
 * ## CE QUI EST VERIFIE ICI, ET CE QUI L'EST PAR HTTP
 *
 * Ici : le choix de la limite selon le marqueur de la route, la separation des
 * compteurs, l'en-tete `Retry-After`, et le comportement sans adresse. Le
 * tout sans serveur, ce qui permet d'epuiser une limite en quelques lignes.
 *
 * Par HTTP, dans `test/rate-limit.e2e-spec.ts` : que le garde soit bien
 * GLOBAL, que le code 429 arrive reellement au client, et que les sondes de
 * supervision restent joignables.
 */
describe('RateLimitGuard', () => {
  const CONFIG = {
    rateLimit: { ttlSeconds: 60, max: 3, authMax: 2 },
  } as AppConfiguration;

  /** En-tetes poses sur la reponse par le garde. */
  let entetes: Record<string, string>;
  let avertissements: string[];

  /**
   * Fabrique un contexte d'execution minimal.
   *
   * @param options.ip adresse vue par Express, `undefined` pour l'absence
   * @param options.marqueur metadonnee portee par la route
   */
  function contexte(
    options: { ip?: string; marqueur?: 'stricte' | 'exemptee' } = {},
  ): ExecutionContext {
    const gestionnaire = (): void => undefined;

    if (options.marqueur === 'stricte') {
      Reflect.defineMetadata(CLE_LIMITE_STRICTE, true, gestionnaire);
    }
    if (options.marqueur === 'exemptee') {
      Reflect.defineMetadata(CLE_SANS_LIMITE, true, gestionnaire);
    }

    return {
      getHandler: () => gestionnaire,
      getClass: () => class Controleur {},
      switchToHttp: () => ({
        getRequest: () => ({ ip: options.ip ?? '10.0.0.1' }),
        getResponse: () => ({
          setHeader: (nom: string, valeur: string) => {
            entetes[nom] = valeur;
          },
        }),
      }),
    } as unknown as ExecutionContext;
  }

  beforeEach(() => {
    entetes = {};
    avertissements = [];
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown): void => {
      avertissements.push(String(message));
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('la limite generale', () => {
    it('laisse passer jusqu’a la limite', () => {
      const garde = new RateLimitGuard(CONFIG);

      expect(garde.canActivate(contexte())).toBe(true);
      expect(garde.canActivate(contexte())).toBe(true);
      expect(garde.canActivate(contexte())).toBe(true);
    });

    it('repond 429 au-dela', () => {
      const garde = new RateLimitGuard(CONFIG);
      for (let i = 0; i < 3; i += 1) {
        garde.canActivate(contexte());
      }

      try {
        garde.canActivate(contexte());
        throw new Error('le garde aurait du refuser');
      } catch (erreur) {
        expect((erreur as { status?: number }).status).toBe(429);
      }
    });

    it('pose `Retry-After` en secondes', () => {
      // Sans cet en-tete, un client bien ecrit ne peut que deviner, et un
      // client mal ecrit reessaie en boucle - la protection devient alors un
      // amplificateur de charge.
      const garde = new RateLimitGuard(CONFIG);
      for (let i = 0; i < 3; i += 1) {
        garde.canActivate(contexte());
      }

      expect(() => garde.canActivate(contexte())).toThrow();
      expect(Number(entetes['Retry-After'])).toBeGreaterThan(0);
      expect(Number(entetes['Retry-After'])).toBeLessThanOrEqual(60);
    });

    it('journalise en AVERTISSEMENT, pas en erreur', () => {
      // Un 429 est le fonctionnement normal de la protection, pas une panne.
      const garde = new RateLimitGuard(CONFIG);
      for (let i = 0; i < 3; i += 1) {
        garde.canActivate(contexte());
      }

      expect(() => garde.canActivate(contexte())).toThrow();
      expect(avertissements[0]).toContain('Debit depasse');
      expect(avertissements[0]).toContain('api:10.0.0.1');
    });
  });

  describe('la limite des routes sensibles', () => {
    it('est plus severe que la limite generale', () => {
      const garde = new RateLimitGuard(CONFIG);

      expect(garde.canActivate(contexte({ marqueur: 'stricte' }))).toBe(true);
      expect(garde.canActivate(contexte({ marqueur: 'stricte' }))).toBe(true);
      expect(() => garde.canActivate(contexte({ marqueur: 'stricte' }))).toThrow();
    });

    it('a un compteur SEPARE de la limite generale', () => {
      // Le point essentiel : un attaquant qui epuise la limite
      // d'authentification ne doit pas priver l'utilisateur de la
      // consultation de ses donnees.
      const garde = new RateLimitGuard(CONFIG);
      garde.canActivate(contexte({ marqueur: 'stricte' }));
      garde.canActivate(contexte({ marqueur: 'stricte' }));
      expect(() => garde.canActivate(contexte({ marqueur: 'stricte' }))).toThrow();

      expect(garde.canActivate(contexte())).toBe(true);
    });

    it('nomme le groupe « auth » dans le journal', () => {
      const garde = new RateLimitGuard(CONFIG);
      for (let i = 0; i < 2; i += 1) {
        garde.canActivate(contexte({ marqueur: 'stricte' }));
      }

      expect(() => garde.canActivate(contexte({ marqueur: 'stricte' }))).toThrow();
      expect(avertissements[0]).toContain('auth:');
    });
  });

  describe('les routes exemptees', () => {
    it('ne sont jamais limitees', () => {
      // Une sonde d'orchestrateur limitee recevrait 429, l'orchestrateur en
      // conclurait que le service est mort, et le redemarrerait.
      const garde = new RateLimitGuard(CONFIG);

      for (let i = 0; i < 50; i += 1) {
        expect(garde.canActivate(contexte({ marqueur: 'exemptee' }))).toBe(true);
      }
    });

    it('ne consomment pas le budget des autres routes', () => {
      const garde = new RateLimitGuard(CONFIG);
      for (let i = 0; i < 50; i += 1) {
        garde.canActivate(contexte({ marqueur: 'exemptee' }));
      }

      expect(garde.canActivate(contexte())).toBe(true);
    });
  });

  describe('les adresses', () => {
    it('comptent separement deux adresses differentes', () => {
      const garde = new RateLimitGuard(CONFIG);
      for (let i = 0; i < 3; i += 1) {
        garde.canActivate(contexte({ ip: '10.0.0.1' }));
      }

      expect(garde.canActivate(contexte({ ip: '10.0.0.2' }))).toBe(true);
    });

    it('regroupent les requetes SANS adresse sous une meme cle', () => {
      // L'absence d'adresse ne doit pas ouvrir une porte : sans cle commune,
      // chaque requete anonyme aurait son propre budget, donc aucune limite.
      const garde = new RateLimitGuard(CONFIG);
      const sansIp = (): ExecutionContext =>
        ({
          getHandler: () => (): void => undefined,
          getClass: () => class C {},
          switchToHttp: () => ({
            getRequest: () => ({}),
            getResponse: () => ({ setHeader: () => undefined }),
          }),
        }) as unknown as ExecutionContext;

      for (let i = 0; i < 3; i += 1) {
        garde.canActivate(sansIp());
      }

      expect(() => garde.canActivate(sansIp())).toThrow();
    });
  });
});
