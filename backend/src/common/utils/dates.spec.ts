import { BadRequestException } from '@nestjs/common';

import {
  compterJours,
  DATE_MIN,
  jourUtcAujourdHui,
  jourUtcDecale,
  TOLERANCE_FUTUR_MINUTES,
  verifierDateCalendaire,
  verifierDateNue,
  verifierInstant,
} from './dates.js';

/**
 * Les verifications de dates, extraites a l'etape 11.
 *
 * ## CE QUE CES TESTS PROTEGENT
 *
 * Trois copies de ce controle existaient avant l'extraction (etapes 9, 10 et
 * 11). Le savoir qu'elles portaient a ete acquis par la mesure, pas par la
 * relecture, et la premiere version du controle etait **fausse** : elle
 * comparait une date reconstruite a une date recalculee par `Date.UTC`, qui
 * applique le meme report, de sorte que les deux concordaient toujours.
 *
 * Ces tests figent le comportement mesure pour qu'il ne se reperde pas.
 */
describe('Verification des dates et des instants', () => {
  describe('le report silencieux de new Date, mesure sous Node 24', () => {
    it.each([
      ['2026-02-30T06:00:00Z', '2026-03-02'],
      ['2026-02-29T06:00:00Z', '2026-03-01'],
      ['2026-04-31T06:00:00Z', '2026-05-01'],
    ])('new Date(%s) rend %s — le JOUR impossible est REPORTE', (brut, attendu) => {
      // Le fait brut dont tout le reste decoule. Si ce test echoue un jour,
      // c'est que Node a change, et les gardes ci-dessous sont a revoir.
      expect(new Date(brut).toISOString().slice(0, 10)).toBe(attendu);
    });

    it('un MOIS impossible donne Invalid Date, et non un report', () => {
      expect(Number.isNaN(new Date('2026-13-01T06:00:00Z').getTime())).toBe(true);
    });
  });

  describe('verifierDateCalendaire', () => {
    it.each(['2026-02-30', '2026-02-29', '2026-04-31', '2026-06-31', '2027-02-29'])(
      'refuse %s',
      (date) => {
        expect(() => verifierDateCalendaire(date, 'champ')).toThrow(BadRequestException);
      },
    );

    it.each(['2026-02-28', '2024-02-29', '2026-01-31', '2026-12-31'])('accepte %s', (date) => {
      expect(() => verifierDateCalendaire(date, 'champ')).not.toThrow();
    });

    it('dit a quelle date le report aurait conduit', () => {
      // Sans cette indication, l'utilisateur ne comprend pas ce qui est
      // reproche a une date qui lui semble valide.
      expect(() => verifierDateCalendaire('2026-02-30', 'startDate')).toThrow(/2026-03-02/);
    });

    it('nomme le champ en faute', () => {
      expect(() => verifierDateCalendaire('2026-02-30', 'recordedAt')).toThrow(/recordedAt/);
    });

    it('accepte un instant complet, pas seulement une date nue', () => {
      expect(() => verifierDateCalendaire('2026-02-30T06:00:00Z', 'champ')).toThrow();
      expect(() => verifierDateCalendaire('2026-02-28T06:00:00Z', 'champ')).not.toThrow();
    });

    it('laisse passer une chaine qui ne commence pas par une date', () => {
      // Le format est l'affaire du DTO. Cette fonction ne verifie que le
      // calendrier, et ne doit pas rendre deux erreurs pour un meme defaut.
      expect(() => verifierDateCalendaire('pas une date', 'champ')).not.toThrow();
    });
  });

  describe('verifierDateNue', () => {
    it('accepte une date ordinaire', () => {
      expect(() => verifierDateNue('2026-12-10', 'from')).not.toThrow();
    });

    it('refuse une date anterieure a la borne basse', () => {
      expect(() => verifierDateNue('1899-12-31', 'from')).toThrow(new RegExp(DATE_MIN));
    });

    it('accepte exactement la borne basse', () => {
      expect(() => verifierDateNue(DATE_MIN, 'from')).not.toThrow();
    });

    it('refuse un jour inexistant', () => {
      expect(() => verifierDateNue('2026-02-30', 'from')).toThrow(BadRequestException);
    });

    it('refuse un mois inexistant', () => {
      expect(() => verifierDateNue('2026-13-01', 'from')).toThrow(BadRequestException);
    });
  });

  describe('verifierInstant', () => {
    /** Un instant dans le passe, toujours valide quel que soit le moment du test. */
    const passe = (minutes: number): string =>
      new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

    it('accepte un instant passe et rend la Date analysee', () => {
      const brut = passe(60);
      expect(verifierInstant(brut, 'recordedAt').toISOString().slice(0, 16)).toBe(
        brut.slice(0, 16),
      );
    });

    it('refuse un instant franchement futur', () => {
      const futur = new Date(Date.now() + 3_600_000).toISOString();
      expect(() => verifierInstant(futur, 'recordedAt')).toThrow(/futur/);
    });

    it('TOLERE une avance de quelques minutes', () => {
      // L'horloge du telephone et celle du serveur ne sont jamais exactement
      // d'accord. Refuser une avance de dix secondes rejetterait une saisie
      // honnete.
      const legerementFutur = new Date(
        Date.now() + (TOLERANCE_FUTUR_MINUTES - 1) * 60_000,
      ).toISOString();
      expect(() => verifierInstant(legerementFutur, 'recordedAt')).not.toThrow();
    });

    it('accepte le futur quand il est explicitement autorise', () => {
      // Les bornes d'une recherche peuvent legitimement regarder devant.
      const futur = new Date(Date.now() + 86_400_000).toISOString();
      expect(() => verifierInstant(futur, 'to', { futurAutorise: true })).not.toThrow();
    });

    it('reprend le motif fourni dans le message de refus', () => {
      const futur = new Date(Date.now() + 3_600_000).toISOString();
      expect(() =>
        verifierInstant(futur, 'consumedAt', { motifFutur: 'Un verre d’eau ne se planifie pas.' }),
      ).toThrow(/ne se planifie pas/);
    });

    it('refuse un jour inexistant, que le DTO laisse passer', () => {
      // `2026-02-30T06:00:00Z` respecte parfaitement le format ISO attendu par
      // le DTO. C'est bien ici que la faute doit etre vue.
      expect(() => verifierInstant('2026-02-30T06:00:00Z', 'recordedAt')).toThrow(
        BadRequestException,
      );
    });

    it.each(['2026-12-10T25:00:00Z', '2026-12-10T12:99:00Z', '2026-12-10T23:59:60Z'])(
      'refuse l’heure impossible %s',
      (brut) => {
        expect(() => verifierInstant(brut, 'recordedAt')).toThrow(BadRequestException);
      },
    );

    it('refuse un instant anterieur a la borne basse', () => {
      expect(() => verifierInstant('1899-12-31T23:00:00Z', 'recordedAt')).toThrow(
        new RegExp(DATE_MIN),
      );
    });
  });

  describe('jours UTC', () => {
    it('rend le jour en cours au format attendu', () => {
      expect(jourUtcAujourdHui()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('ne depend pas du fuseau de la machine', () => {
      // `toISOString` rend toujours de l'UTC. C'est exactement ce qu'il faut :
      // le decoupage journalier du projet est en UTC, et il ne doit pas
      // dependre du reglage du serveur.
      expect(jourUtcAujourdHui()).toBe(new Date().toISOString().slice(0, 10));
    });

    it('decale correctement, en avant comme en arriere', () => {
      const aujourdHui = jourUtcAujourdHui();
      expect(jourUtcDecale(0)).toBe(aujourdHui);
      expect(compterJours(jourUtcDecale(-6), aujourdHui)).toBe(7);
      expect(compterJours(aujourdHui, jourUtcDecale(29))).toBe(30);
    });
  });

  describe('compterJours', () => {
    it('compte les deux bornes', () => {
      expect(compterJours('2026-12-10', '2026-12-10')).toBe(1);
      expect(compterJours('2026-12-01', '2026-12-10')).toBe(10);
    });

    it('traverse un changement de mois et une annee bissextile', () => {
      expect(compterJours('2026-01-31', '2026-02-01')).toBe(2);
      expect(compterJours('2024-02-28', '2024-03-01')).toBe(3);
      expect(compterJours('2026-02-28', '2026-03-01')).toBe(2);
    });

    it('compte une annee entiere', () => {
      expect(compterJours('2026-01-01', '2026-12-31')).toBe(365);
      expect(compterJours('2024-01-01', '2024-12-31')).toBe(366);
    });

    it('resiste a un changement d’heure', () => {
      // Les instants sont construits a minuit UTC, donc la soustraction ne
      // rencontre aucun passage a l'heure d'ete. Sans cela, la division
      // rendrait 29,958 journees et l'arrondi pourrait basculer.
      expect(compterJours('2026-03-28', '2026-03-30')).toBe(3);
      expect(compterJours('2026-10-24', '2026-10-26')).toBe(3);
    });
  });
});
