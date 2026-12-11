import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { NotificationType } from '../notifications.enums.js';
import {
  booleenDeRequete,
  PAGE_TAILLE_MAX,
  SearchNotificationsDto,
} from './search-notifications.dto.js';

/**
 * Validation des donnees entrantes du module Notifications — etape 12.
 *
 * Les options reproduisent celles du `ValidationPipe` global, y compris
 * `enableImplicitConversion` : une chaine de requete n'apporte jamais autre
 * chose que du texte, et c'est cette conversion qui transforme `isRead=false`
 * en booleen. La tester ici evite de decouvrir en production que le filtre
 * portait sur la chaine « false », qui est vraie.
 */
describe('Validation des DTO — notifications', () => {
  const OPTIONS = { whitelist: true, forbidNonWhitelisted: true } as const;

  function erreurs(donnees: Record<string, unknown>): string[] {
    const instance = plainToInstance(SearchNotificationsDto, donnees, {
      enableImplicitConversion: true,
    });
    return validateSync(instance, OPTIONS).map((erreur) => erreur.property);
  }

  function instance(donnees: Record<string, unknown>): SearchNotificationsDto {
    return plainToInstance(SearchNotificationsDto, donnees, { enableImplicitConversion: true });
  }

  describe('SearchNotificationsDto', () => {
    it('accepte une requete sans aucun critere', () => {
      expect(erreurs({})).toEqual([]);
    });

    it('accepte les quatre criteres ensemble', () => {
      expect(
        erreurs({
          notificationType: NotificationType.AnalysisReady,
          isRead: 'false',
          from: '2026-12-01',
          to: '2026-12-10',
          limit: 50,
          offset: 10,
        }),
      ).toEqual([]);
    });

    it('refuse un critere inconnu', () => {
      // `forbidNonWhitelisted` : une faute de frappe sur un filtre doit etre
      // dite, pas ignoree en renvoyant tout.
      expect(erreurs({ unread: true })).toEqual(['unread']);
    });

    it('refuse un `userId` : le proprietaire ne s’exprime pas en parametre', () => {
      expect(erreurs({ userId: '01a25ed6-3e10-78c6-966f-2054e27fcd78' })).toEqual(['userId']);
    });

    it.each(['analysis_ready', 'meal_reminder', 'system'])('accepte le type %s', (type) => {
      expect(erreurs({ notificationType: type })).toEqual([]);
    });

    it('refuse un type inconnu', () => {
      expect(erreurs({ notificationType: 'push_marketing' })).toEqual(['notificationType']);
    });

    describe('isRead, converti depuis la chaine de requete', () => {
      it.each([
        ['true', true],
        ['false', false],
      ])('« %s » devient le booleen %s', (brut, attendu) => {
        // Le point sensible : sans conversion, « false » serait une chaine non
        // vide, donc vraie, et `isRead=false` renverrait les notifications
        // DEJA lues.
        expect(erreurs({ isRead: brut })).toEqual([]);
        expect(instance({ isRead: brut }).isRead).toBe(attendu);
      });

      it('refuse une valeur qui n’est ni vraie ni fausse', () => {
        expect(erreurs({ isRead: 'oui' })).toEqual(['isRead']);
      });

      it.each([true, false])('laisse passer le booleen %s deja converti', (brut) => {
        // Une chaine de requete ne porte que du texte, mais la fonction est
        // aussi appelee quand la valeur est DEJA un booleen - par un client
        // qui enverrait du JSON, ou par un appel direct. Elle doit alors la
        // rendre telle quelle, et non la retransformer.
        expect(booleenDeRequete(brut)).toBe(brut);
      });
    });

    describe('les bornes de dates', () => {
      it.each(['2026-12-01', '1900-01-01', '2026-02-28'])('accepte la date %s', (from) => {
        expect(erreurs({ from })).toEqual([]);
      });

      it.each(['2026-12', '10/12/2026', '2026-12-01T08:00:00Z', 'hier'])(
        'refuse le format %s',
        (from) => {
          expect(erreurs({ from })).toEqual(['from']);
        },
      );

      it('refuse un `to` mal forme', () => {
        expect(erreurs({ to: '2026-13' })).toEqual(['to']);
      });

      it('laisse passer une date au bon FORMAT mais inexistante', () => {
        // 2026-02-30 respecte le motif ; c'est le service qui la refuse, par
        // `verifierDateNue`. Deux tests de bout en bout le verrouillent.
        expect(erreurs({ from: '2026-02-30' })).toEqual([]);
      });
    });

    describe('la pagination', () => {
      it.each([1, PAGE_TAILLE_MAX])('accepte limit=%s', (limit) => {
        expect(erreurs({ limit })).toEqual([]);
      });

      it.each([0, -1, PAGE_TAILLE_MAX + 1, 1.5])('refuse limit=%s', (limit) => {
        expect(erreurs({ limit })).toEqual(['limit']);
      });

      it('refuse un offset negatif', () => {
        expect(erreurs({ offset: -1 })).toEqual(['offset']);
      });

      it('accepte un offset nul', () => {
        expect(erreurs({ offset: 0 })).toEqual([]);
      });
    });
  });
});
