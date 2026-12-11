import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { Intensity } from '../activities.enums.js';
import {
  CreateActivitySessionDto,
  DUREE_MINUTES_MAX,
  DUREE_MINUTES_MIN,
  FORMAT_INSTANT,
  NOTES_MAX,
  UpdateActivitySessionDto,
} from './activity-session.dto.js';
import { SearchActivitiesDto } from './search-activities.dto.js';
import { SearchActivitySessionsDto } from './search-activity-sessions.dto.js';

/**
 * Validation des donnees entrantes de l'etape 9.
 *
 * Les options reproduisent celles du `ValidationPipe` global : sans
 * `whitelist` et `forbidNonWhitelisted`, ces tests passeraient alors que la
 * validation reelle refuserait la requete - ou, plus grave, l'inverse.
 */
describe('Validation des DTO — activites', () => {
  const OPTIONS = { whitelist: true, forbidNonWhitelisted: true } as const;
  const UUID = '01a25cb3-dfb6-72a6-bfa6-437f53e29f2a';
  const INSTANT = '2026-12-09T18:30:00Z';

  /** Renvoie les noms des proprietes en faute. */
  function erreurs<T extends object>(
    classe: new () => T,
    donnees: Record<string, unknown>,
  ): string[] {
    const instance = plainToInstance(classe, donnees, { enableImplicitConversion: true });
    return validateSync(instance, OPTIONS).map((erreur) => erreur.property);
  }

  describe('CreateActivitySessionDto', () => {
    const VALIDE = { activityId: UUID, durationMinutes: 45, performedAt: INSTANT };

    it('accepte une seance complete', () => {
      expect(erreurs(CreateActivitySessionDto, { ...VALIDE, notes: 'Bord de lagune.' })).toEqual(
        [],
      );
    });

    it('accepte une seance sans notes', () => {
      expect(erreurs(CreateActivitySessionDto, VALIDE)).toEqual([]);
    });

    it('REFUSE que le client fournisse les calories', () => {
      // Le coeur du §5.15 pour cette etape. Un chiffre venu du client serait
      // invérifiable et permettrait de gonfler son propre bilan energetique.
      // Ce test existe pour que personne n'ajoute le champ par commodite.
      expect(
        erreurs(CreateActivitySessionDto, { ...VALIDE, caloriesBurnedEstimated: '99999.00' }),
      ).toEqual(['caloriesBurnedEstimated']);
    });

    it('REFUSE que le client fournisse le poids servant au calcul', () => {
      // Meme raison : le poids est une entree du calcul. L'accepter depuis la
      // requete reviendrait a accepter le resultat.
      expect(erreurs(CreateActivitySessionDto, { ...VALIDE, weightKg: '40.00' })).toEqual([
        'weightKg',
      ]);
    });

    it('REFUSE que le client impose la methode d’estimation', () => {
      expect(
        erreurs(CreateActivitySessionDto, { ...VALIDE, estimationMethod: 'maison/9.9.9' }),
      ).toEqual(['estimationMethod']);
    });

    it('REFUSE un identifiant de seance impose par le client', () => {
      expect(erreurs(CreateActivitySessionDto, { ...VALIDE, id: UUID })).toEqual(['id']);
    });

    it('REFUSE un userId, qui ne vient que du jeton', () => {
      // §9 : « Ne laisse jamais un utilisateur consulter les donnees d'un autre
      // utilisateur. » Un `userId` accepte ici permettrait d'ecrire chez autrui.
      expect(erreurs(CreateActivitySessionDto, { ...VALIDE, userId: UUID })).toEqual(['userId']);
    });

    it('exige une activite', () => {
      expect(
        erreurs(CreateActivitySessionDto, { durationMinutes: 45, performedAt: INSTANT }),
      ).toEqual(['activityId']);
    });

    it('refuse une activite mal formee', () => {
      expect(erreurs(CreateActivitySessionDto, { ...VALIDE, activityId: 'pas-un-uuid' })).toEqual([
        'activityId',
      ]);
    });

    it(`refuse une duree inferieure a ${String(DUREE_MINUTES_MIN)}`, () => {
      expect(
        erreurs(CreateActivitySessionDto, { ...VALIDE, durationMinutes: DUREE_MINUTES_MIN - 1 }),
      ).toEqual(['durationMinutes']);
    });

    it(`refuse une duree superieure a ${String(DUREE_MINUTES_MAX)}`, () => {
      expect(
        erreurs(CreateActivitySessionDto, { ...VALIDE, durationMinutes: DUREE_MINUTES_MAX + 1 }),
      ).toEqual(['durationMinutes']);
    });

    it('accepte exactement les deux bornes de duree', () => {
      // Les bornes elles-memes doivent passer : une erreur d'inegalite stricte
      // interdirait une seance d'une minute ou de 24 heures, toutes deux
      // autorisees par le CHECK de la base.
      expect(
        erreurs(CreateActivitySessionDto, { ...VALIDE, durationMinutes: DUREE_MINUTES_MIN }),
      ).toEqual([]);
      expect(
        erreurs(CreateActivitySessionDto, { ...VALIDE, durationMinutes: DUREE_MINUTES_MAX }),
      ).toEqual([]);
    });

    it('refuse une duree fractionnaire', () => {
      // La colonne est un `smallint` : 45,5 minutes serait tronque en silence.
      expect(erreurs(CreateActivitySessionDto, { ...VALIDE, durationMinutes: 45.5 })).toEqual([
        'durationMinutes',
      ]);
    });

    it('exige un instant', () => {
      expect(erreurs(CreateActivitySessionDto, { activityId: UUID, durationMinutes: 45 })).toEqual([
        'performedAt',
      ]);
    });

    it(`refuse des notes de plus de ${String(NOTES_MAX)} caracteres`, () => {
      expect(
        erreurs(CreateActivitySessionDto, { ...VALIDE, notes: 'a'.repeat(NOTES_MAX + 1) }),
      ).toEqual(['notes']);
    });
  });

  describe('Format de l’instant', () => {
    it.each([
      ['2026-12-09T18:30:00Z', 'UTC, secondes'],
      ['2026-12-09T18:30Z', 'UTC, sans secondes'],
      ['2026-12-09T19:30:00+01:00', 'decalage positif'],
      ['2026-12-09T13:30:00-05:00', 'decalage negatif'],
      ['2026-12-09T18:30:00.123Z', 'millisecondes'],
      ['2026-12-09T18:30:00.123456Z', 'microsecondes'],
    ])('accepte %s (%s)', (valeur) => {
      expect(FORMAT_INSTANT.test(valeur)).toBe(true);
    });

    it('REFUSE un instant sans decalage', () => {
      // Sans decalage l'instant est ambigu : le serveur l'interpreterait en
      // UTC, et une seance faite a 19 h a Abidjan ressortirait a 19 h UTC.
      expect(FORMAT_INSTANT.test('2026-12-09T18:30:00')).toBe(false);
    });

    it.each([
      ['2026-12-09', 'une date seule'],
      ['2026-12-09 18:30:00Z', 'un espace au lieu du T'],
      ['2026-12-09T18:30:00+0100', 'un decalage sans deux-points'],
      ['09/12/2026T18:30:00Z', 'un format francais'],
      ['', 'une chaine vide'],
    ])('refuse %s (%s)', (valeur) => {
      expect(FORMAT_INSTANT.test(valeur)).toBe(false);
    });

    it('ne garantit PAS que la date existe, et c’est attendu', () => {
      // Le format est syntaxique. Le 30 fevrier le respecte, et c'est le
      // service qui le refuse - voir `verifierDateCalendaire`.
      expect(FORMAT_INSTANT.test('2026-02-30T18:30:00Z')).toBe(true);
    });
  });

  describe('UpdateActivitySessionDto', () => {
    it('accepte un corps vide : rien a changer n’est pas une erreur', () => {
      expect(erreurs(UpdateActivitySessionDto, {})).toEqual([]);
    });

    it('accepte une chaine vide dans notes, qui les efface', () => {
      expect(erreurs(UpdateActivitySessionDto, { notes: '' })).toEqual([]);
    });

    it('REFUSE aussi les calories en modification', () => {
      // Interdire le champ a la creation ne suffirait pas : une route de
      // modification qui l'accepterait rouvrirait exactement la meme porte.
      expect(erreurs(UpdateActivitySessionDto, { caloriesBurnedEstimated: '99999.00' })).toEqual([
        'caloriesBurnedEstimated',
      ]);
    });

    it('applique les memes bornes de duree qu’a la creation', () => {
      expect(erreurs(UpdateActivitySessionDto, { durationMinutes: 0 })).toEqual([
        'durationMinutes',
      ]);
      expect(erreurs(UpdateActivitySessionDto, { durationMinutes: DUREE_MINUTES_MAX + 1 })).toEqual(
        ['durationMinutes'],
      );
    });
  });

  describe('SearchActivitiesDto', () => {
    it('accepte l’absence totale de critere', () => {
      expect(erreurs(SearchActivitiesDto, {})).toEqual([]);
    });

    it('refuse un terme d’un seul caractere', () => {
      expect(erreurs(SearchActivitiesDto, { q: 'a' })).toEqual(['q']);
    });

    it('accepte les trois intensites', () => {
      for (const intensity of Object.values(Intensity)) {
        expect(erreurs(SearchActivitiesDto, { intensity })).toEqual([]);
      }
    });

    it('refuse une intensite inconnue', () => {
      expect(erreurs(SearchActivitiesDto, { intensity: 'extreme' })).toEqual(['intensity']);
    });

    it('plafonne la taille de page', () => {
      // Sans plafond, un client pourrait demander le catalogue entier en une
      // requete.
      expect(erreurs(SearchActivitiesDto, { limit: 101 })).toEqual(['limit']);
      expect(erreurs(SearchActivitiesDto, { limit: 0 })).toEqual(['limit']);
    });

    it('refuse un decalage negatif', () => {
      expect(erreurs(SearchActivitiesDto, { offset: -1 })).toEqual(['offset']);
    });

    it('refuse un critere inconnu', () => {
      expect(erreurs(SearchActivitiesDto, { couleur: 'bleu' })).toEqual(['couleur']);
    });
  });

  describe('SearchActivitySessionsDto', () => {
    it('accepte l’absence totale de critere', () => {
      expect(erreurs(SearchActivitySessionsDto, {})).toEqual([]);
    });

    it('accepte des bornes au format instant', () => {
      expect(
        erreurs(SearchActivitySessionsDto, {
          from: '2026-12-01T00:00:00Z',
          to: '2026-12-31T23:59:59Z',
        }),
      ).toEqual([]);
    });

    it('refuse une borne donnee comme date seule', () => {
      // L'heure d'une seance a un sens : accepter « 2026-12-09 » obligerait le
      // serveur a choisir un fuseau pour decider ce qu'est cette journee.
      expect(erreurs(SearchActivitySessionsDto, { from: '2026-12-01' })).toEqual(['from']);
    });

    it('REFUSE un critere userId', () => {
      // §9 : le proprietaire vient du jeton, et n'est exprimable ni ici ni dans
      // l'URL. Il n'y a donc rien a comparer, et rien a oublier de comparer.
      expect(erreurs(SearchActivitySessionsDto, { userId: UUID })).toEqual(['userId']);
    });

    it('refuse une activite mal formee', () => {
      expect(erreurs(SearchActivitySessionsDto, { activityId: 'pas-un-uuid' })).toEqual([
        'activityId',
      ]);
    });
  });
});
