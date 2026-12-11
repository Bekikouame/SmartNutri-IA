import { jest } from '@jest/globals';

import type { AppConfiguration } from '../../config/configuration.js';
import { RappelsScheduler } from './rappels.scheduler.js';
import type { RappelsService, ResultatPasse } from './rappels.service.js';

/**
 * La minuterie des rappels : ses garde-fous, et rien d'autre.
 *
 * ## CE QUE CE FICHIER TESTE, ET CE QU'IL NE TESTE PAS
 *
 * Il ne teste **pas** les rappels : ils dependent de PostgreSQL, du fuseau de
 * chaque compte et de ce que l'utilisateur a saisi, et c'est la suite de bout
 * en bout qui les eprouve sur une vraie base.
 *
 * Il teste ce que la minuterie decide **avant** d'appeler quoi que ce soit :
 * demarrer ou non, et ce qui arrive quand une passe echoue ou traine. Ces
 * quatre comportements n'ont besoin d'aucune base, et chacun protege contre un
 * incident precis :
 *
 * | Garde-fou | Incident evite |
 * |---|---|
 * | eteint par defaut | une salve de rappels partie parce qu'on a deploye |
 * | aucune minuterie en test | des notifications ecrites au milieu des assertions d'une autre suite |
 * | erreur avalee | une exception echappee d'un `setInterval` n'a aucun appelant : elle termine le processus |
 * | garde de reentrance | deux passes en parallele quand une passe dure plus que l'intervalle |
 */
describe('RappelsScheduler', () => {
  /** Configuration minimale : seuls `reminders` et `isTest` sont lus. */
  const configuration = (
    reminders: Partial<AppConfiguration['reminders']>,
    isTest = false,
  ): AppConfiguration =>
    ({
      isTest,
      reminders: {
        enabled: true,
        scanIntervalMinutes: 15,
        batchMax: 500,
        hydrationHour: 15,
        mealHour: 20,
        activityHour: 18,
        activityInactiveDays: 3,
        ...reminders,
      },
    }) as AppConfiguration;

  /** Double du service : il compte ses appels, et peut echouer ou traîner. */
  const serviceFactice = (): {
    service: RappelsService;
    appels: () => number;
    faireEchouer: () => void;
    suspendre: () => () => void;
  } => {
    let appels = 0;
    let echoue = false;
    let liberer: (() => void) | null = null;

    const service = {
      passe: async (): Promise<ResultatPasse> => {
        appels += 1;

        if (echoue) {
          throw new Error('panne simulee de la passe');
        }

        if (liberer === null) {
          return { verrouObtenu: true, hydratation: 0, repas: 0, activite: 0 };
        }

        // Une passe qui ne se termine pas avant qu'on la libere : c'est ce qui
        // permet de verifier le garde de reentrance sans dependre du temps.
        await new Promise<void>((resolve) => {
          const precedent = liberer;
          liberer = (): void => {
            precedent?.();
            resolve();
          };
        });

        return { verrouObtenu: true, hydratation: 0, repas: 0, activite: 0 };
      },
    } as unknown as RappelsService;

    return {
      service,
      appels: () => appels,
      faireEchouer: () => {
        echoue = true;
      },
      suspendre: () => {
        liberer = (): void => undefined;
        return () => {
          const f = liberer;
          liberer = null;
          f?.();
        };
      },
    };
  };

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('le demarrage', () => {
    it('ne demarre AUCUNE minuterie quand REMINDERS_ENABLED est faux', () => {
      const { service, appels } = serviceFactice();
      const scheduler = new RappelsScheduler(service, configuration({ enabled: false }));

      scheduler.onModuleInit();
      jest.advanceTimersByTime(60 * 60_000);

      // C'est l'etat par defaut, et le seul sur lequel on puisse se reposer :
      // un traitement de fond qui ECRIT des messages a des utilisateurs ne
      // doit pas s'allumer parce qu'on a deploye.
      expect(appels()).toBe(0);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('ne demarre AUCUNE minuterie en environnement de test', () => {
      const { service, appels } = serviceFactice();
      const scheduler = new RappelsScheduler(service, configuration({ enabled: true }, true));

      scheduler.onModuleInit();
      jest.advanceTimersByTime(60 * 60_000);

      // Sans ce garde-fou, une passe de fond ecrirait des notifications au
      // milieu des assertions d'une autre suite - et le defaut ne serait
      // reproductible qu'une fois sur dix.
      expect(appels()).toBe(0);
    });

    it("n'execute AUCUNE passe au demarrage : la premiere a lieu apres un intervalle", () => {
      const { service, appels } = serviceFactice();
      const scheduler = new RappelsScheduler(service, configuration({ scanIntervalMinutes: 15 }));

      scheduler.onModuleInit();
      expect(appels()).toBe(0);

      // Demarrer par une passe ferait partir une salve a chaque
      // redeploiement, et un redeploiement ne concerne pas l'utilisateur.
      jest.advanceTimersByTime(15 * 60_000 - 1);
      expect(appels()).toBe(0);

      jest.advanceTimersByTime(1);
      expect(appels()).toBe(1);
    });

    it('execute une passe par intervalle, et respecte l’intervalle configure', async () => {
      const { service, appels } = serviceFactice();
      const scheduler = new RappelsScheduler(service, configuration({ scanIntervalMinutes: 5 }));

      scheduler.onModuleInit();

      // Un intervalle a la fois, en laissant la passe se terminer entre deux.
      // Avancer de quatre intervalles d'un coup ne donnerait qu'UN appel, et
      // ce ne serait pas un defaut : le garde de reentrance verrait la passe
      // precedente encore en cours, puisque sa promesse n'a pas eu l'occasion
      // de se resoudre. La boucle reproduit donc ce qui se passe reellement.
      for (let tour = 1; tour <= 4; tour += 1) {
        jest.advanceTimersByTime(5 * 60_000);
        await Promise.resolve();
        expect(appels()).toBe(tour);
      }
    });

    it('arrete la minuterie a l’extinction de l’application', () => {
      const { service, appels } = serviceFactice();
      const scheduler = new RappelsScheduler(service, configuration({}));

      scheduler.onModuleInit();
      scheduler.onApplicationShutdown();
      jest.advanceTimersByTime(60 * 60_000);

      expect(appels()).toBe(0);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('supporte une extinction sans demarrage', () => {
      const { service } = serviceFactice();
      const scheduler = new RappelsScheduler(service, configuration({ enabled: false }));

      // Nest appelle `onApplicationShutdown` meme si `onModuleInit` n'a rien
      // demarre. Sans le garde `!== null`, ce serait une exception a l'arret.
      expect(() => {
        scheduler.onApplicationShutdown();
      }).not.toThrow();
    });
  });

  describe('les pannes', () => {
    it("n'echoue pas quand une passe leve : l'API ne doit pas tomber avec elle", async () => {
      const { service, appels, faireEchouer } = serviceFactice();
      const scheduler = new RappelsScheduler(service, configuration({ scanIntervalMinutes: 1 }));
      faireEchouer();

      scheduler.onModuleInit();
      jest.advanceTimersByTime(60_000);
      await Promise.resolve();

      // Une exception echappee d'un rappel de `setInterval` n'a aucun appelant
      // pour l'attraper : elle terminerait le processus.
      expect(appels()).toBe(1);

      // Et la minuterie continue : une passe qui echoue ne desarme pas le
      // mecanisme, les rappels non ecrits le seront a la passe suivante.
      jest.advanceTimersByTime(60_000);
      await Promise.resolve();
      expect(appels()).toBe(2);
    });

    it('ne lance pas une seconde passe tant que la precedente dure encore', async () => {
      const { service, appels, suspendre } = serviceFactice();
      const scheduler = new RappelsScheduler(service, configuration({ scanIntervalMinutes: 1 }));
      const liberer = suspendre();

      scheduler.onModuleInit();

      jest.advanceTimersByTime(60_000);
      await Promise.resolve();
      expect(appels()).toBe(1);

      // Trois intervalles pendant que la premiere passe traine : aucune
      // seconde passe. Sans ce garde, elles se chevaucheraient, et la seconde
      // trouverait le verrou de la base pris - donc ne ferait rien, mais
      // tiendrait une connexion pour le decouvrir.
      jest.advanceTimersByTime(3 * 60_000);
      await Promise.resolve();
      expect(appels()).toBe(1);

      liberer();
      await Promise.resolve();
      await Promise.resolve();

      jest.advanceTimersByTime(60_000);
      await Promise.resolve();
      expect(appels()).toBe(2);
    });
  });
});
