import { Logger } from '@nestjs/common';
import { jest } from '@jest/globals';
import type { Repository } from 'typeorm';

import type { Notification } from './entities/notification.entity.js';
import { NotificationType } from './notifications.enums.js';
import {
  MOTIF_FORMULATION_REFUSEE,
  MOTIF_PREFERENCE_DESACTIVEE,
  MOTIF_REGLAGES_INTROUVABLES,
  MOTIF_TITRE_HORS_BORNES,
  NotificationsService,
} from './notifications.service.js';
import { gabaritAnalysePrete, TITRE_LONGUEUR_MAX } from './templates.js';

/**
 * Les refus de creation — etape 12.
 *
 * ## POURQUOI CES CAS NE SONT PAS TESTABLES DE BOUT EN BOUT
 *
 * Aucune route ne cree de notification : la creation est interne. Les trois
 * motifs de refus ne sont donc pas atteignables par une requete HTTP, et le
 * quatrieme - un gabarit fautif - ne peut l'etre qu'en rendant le code
 * defectueux.
 *
 * Or ce sont exactement les branches qui protegent l'utilisateur : la
 * preference qu'il a exprimee, et le controle de formulation. Les laisser sans
 * test reviendrait a promettre deux garanties sans les avoir eprouvees - le
 * constat de l'etape 10 sur les gardes des regles, et de l'etape 11 sur le
 * recalcul tolerant.
 */
describe('NotificationsService — ce qui empeche une notification', () => {
  const UTILISATEUR = '01a25ed6-3e10-78c6-966f-2054e27fcd78';
  const GABARIT = gabaritAnalysePrete(2);

  /** Les requetes SQL recues, pour verifier ce qui a ete execute - et surtout
   *  ce qui ne l'a pas ete. */
  let requetes: string[];
  let incidents: string[];
  let journal: string[];

  /**
   * Un faux depot dont seules les deux requetes utilisees sont servies.
   *
   * @param reglages la ligne de `user_settings`, ou `undefined` si absente
   * @param insertion ce que l'INSERT renvoie
   */
  function depot(
    reglages: { notifications_enabled: boolean } | undefined,
    insertion: Record<string, unknown>[] = [
      {
        id: '01a2600f-96a5-7b3a-8b0e-29a1a3a3c111',
        notification_type: NotificationType.AnalysisReady,
        title: GABARIT.title,
        message: GABARIT.message,
        is_read: false,
        created_at: new Date('2026-12-10T08:00:00Z'),
        read_at: null,
      },
    ],
  ): Repository<Notification> {
    return {
      manager: {
        query: (sql: string): Promise<unknown> => {
          requetes.push(sql);

          if (sql.includes('user_settings')) {
            return Promise.resolve(reglages === undefined ? [] : [reglages]);
          }

          return Promise.resolve(insertion);
        },
      },
    } as unknown as Repository<Notification>;
  }

  beforeEach(() => {
    requetes = [];
    incidents = [];
    journal = [];

    jest.spyOn(Logger.prototype, 'error').mockImplementation((message: unknown): void => {
      incidents.push(String(message));
    });
    jest.spyOn(Logger.prototype, 'log').mockImplementation((message: unknown): void => {
      journal.push(String(message));
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('la preference de l’utilisateur', () => {
    it('cree la notification quand les notifications sont activees', async () => {
      const service = new NotificationsService(depot({ notifications_enabled: true }));

      const resultat = await service.create(UTILISATEUR, GABARIT);

      expect(resultat.motifIgnore).toBeNull();
      expect(resultat.notification?.title).toBe(GABARIT.title);
      expect(resultat.notification?.isRead).toBe(false);
      expect(resultat.notification?.readAt).toBeNull();
    });

    it('N’ECRIT RIEN quand elles sont desactivees', async () => {
      // Respecter la preference en ecrivant quand meme « pour montrer plus
      // tard » contredirait le reglage : l'utilisateur retrouverait a
      // l'ouverture la pile de ce qu'il avait refuse de recevoir.
      const service = new NotificationsService(depot({ notifications_enabled: false }));

      const resultat = await service.create(UTILISATEUR, GABARIT);

      expect(resultat.notification).toBeNull();
      expect(resultat.motifIgnore).toBe(MOTIF_PREFERENCE_DESACTIVEE);
      expect(requetes.some((sql) => sql.includes('INSERT INTO notifications'))).toBe(false);
    });

    it('n’ecrit rien et SIGNALE quand la ligne de reglages manque', async () => {
      // Tout compte en a une, creee dans la transaction d'inscription. Son
      // absence est une incoherence de la base : elle ne doit pas etre
      // interpretee comme un accord.
      const service = new NotificationsService(depot(undefined));

      const resultat = await service.create(UTILISATEUR, GABARIT);

      expect(resultat.motifIgnore).toBe(MOTIF_REGLAGES_INTROUVABLES);
      expect(incidents[0]).toContain('Reglages introuvables');
      expect(requetes.some((sql) => sql.includes('INSERT INTO notifications'))).toBe(false);
    });
  });

  describe('le controle de formulation', () => {
    const FAUTIF = {
      notificationType: NotificationType.System,
      title: 'Vous devez manger moins',
      message: 'Un texte quelconque.',
    };

    it('ecarte un gabarit dont le TITRE est fautif', async () => {
      const service = new NotificationsService(depot({ notifications_enabled: true }));

      const resultat = await service.create(UTILISATEUR, FAUTIF);

      expect(resultat.notification).toBeNull();
      expect(resultat.motifIgnore).toBe(MOTIF_FORMULATION_REFUSEE);
    });

    it('ecarte un gabarit dont le MESSAGE est fautif', async () => {
      const service = new NotificationsService(depot({ notifications_enabled: true }));

      const resultat = await service.create(UTILISATEUR, {
        notificationType: NotificationType.System,
        title: 'Un titre acceptable',
        message: 'Vos apports sont insuffisants ces derniers jours.',
      });

      expect(resultat.motifIgnore).toBe(MOTIF_FORMULATION_REFUSEE);
    });

    it('journalise le terme ET sa famille, et ne corrige JAMAIS le texte', async () => {
      // Corriger automatiquement livrerait autre chose que ce que le code dit
      // livrer. Meme discipline qu'a l'etape 10.
      const service = new NotificationsService(depot({ notifications_enabled: true }));

      await service.create(UTILISATEUR, FAUTIF);

      expect(incidents[0]).toContain('vous devez');
      expect(incidents[0]).toContain('culpabilisant');
      expect(incidents[0]).toContain('corrige');
    });

    it('verifie la formulation AVANT la preference', async () => {
      // Si la preference passait d'abord, un gabarit fautif resterait
      // invisible pour tous les comptes ayant desactive les notifications : le
      // defaut n'apparaitrait qu'un jour, chez un autre utilisateur.
      const service = new NotificationsService(depot({ notifications_enabled: false }));

      const resultat = await service.create(UTILISATEUR, FAUTIF);

      expect(resultat.motifIgnore).toBe(MOTIF_FORMULATION_REFUSEE);
      expect(requetes).toHaveLength(0);
    });
  });

  describe('les bornes du titre', () => {
    it.each([0, TITRE_LONGUEUR_MAX + 1])('refuse un titre de %s caracteres', async (longueur) => {
      // Le CHECK `ck_notifications_title` refuserait de toute facon, mais par
      // une violation de contrainte - donc une 500 chez l'appelant, au lieu
      // d'un motif lisible.
      const service = new NotificationsService(depot({ notifications_enabled: true }));

      const resultat = await service.create(UTILISATEUR, {
        notificationType: NotificationType.System,
        title: 'a'.repeat(longueur),
        message: 'Un message quelconque.',
      });

      expect(resultat.motifIgnore).toBe(MOTIF_TITRE_HORS_BORNES);
      expect(incidents[0]).toContain('hors des bornes');
    });

    it('accepte un titre de 150 caracteres exactement', async () => {
      const service = new NotificationsService(depot({ notifications_enabled: true }));

      const resultat = await service.create(UTILISATEUR, {
        notificationType: NotificationType.System,
        title: 'a'.repeat(TITRE_LONGUEUR_MAX),
        message: 'Un message quelconque.',
      });

      expect(resultat.motifIgnore).toBeNull();
    });
  });

  describe('l’insertion muette', () => {
    it('est signalee plutot que de rendre un DTO incomplet', async () => {
      // Un INSERT ... RETURNING sans ligne n'arrive pas. Le dire quand meme :
      // un DTO a moitie rempli se propagerait sans bruit.
      const service = new NotificationsService(depot({ notifications_enabled: true }, []));

      await expect(service.create(UTILISATEUR, GABARIT)).rejects.toThrow('rien renvoye');
    });
  });

  describe('le compteur de non-lues', () => {
    it('vaut zero si la requete ne rend aucune ligne', async () => {
      // `count(*)` rend toujours une ligne : cette valeur par defaut ne sert
      // qu'a ne jamais renvoyer `NaN` au client si cela changeait un jour.
      const muet = {
        manager: { query: (): Promise<unknown> => Promise.resolve([]) },
      } as unknown as Repository<Notification>;

      await expect(new NotificationsService(muet).unreadCount(UTILISATEUR)).resolves.toEqual({
        unread: 0,
      });
    });
  });

  describe('notifierSansEchouer', () => {
    it('AVALE une panne : l’ecriture de l’appelant est deja validee', async () => {
      // Laisser une panne de notification annuler une analyse reussie rendrait
      // l'alerte plus importante que l'information qu'elle annonce.
      const enPanne = {
        manager: { query: (): Promise<never> => Promise.reject(new Error('base indisponible')) },
      } as unknown as Repository<Notification>;

      await expect(
        new NotificationsService(enPanne).notifierSansEchouer(UTILISATEUR, GABARIT),
      ).resolves.toBeUndefined();
      expect(incidents[0]).toContain('base indisponible');
    });

    it('tient meme si la panne n’est pas une Error', async () => {
      const enPanne = {
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        manager: { query: (): Promise<never> => Promise.reject('une chaine nue') },
      } as unknown as Repository<Notification>;

      await expect(
        new NotificationsService(enPanne).notifierSansEchouer(UTILISATEUR, GABARIT),
      ).resolves.toBeUndefined();
      expect(incidents[0]).toContain('une chaine nue');
    });

    it('journalise le motif quand la notification est simplement ignoree', async () => {
      // Une preference desactivee n'est pas un incident : journal normal, pas
      // d'erreur.
      const service = new NotificationsService(depot({ notifications_enabled: false }));

      await service.notifierSansEchouer(UTILISATEUR, GABARIT);

      expect(incidents).toHaveLength(0);
      expect(journal[0]).toContain(MOTIF_PREFERENCE_DESACTIVEE);
    });

    it('ne journalise rien quand la notification est creee', async () => {
      const service = new NotificationsService(depot({ notifications_enabled: true }));

      await service.notifierSansEchouer(UTILISATEUR, GABARIT);

      expect(incidents).toHaveLength(0);
      expect(journal).toHaveLength(0);
    });
  });
});
