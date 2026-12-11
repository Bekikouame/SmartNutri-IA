import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { RecalculateDto } from './daily-summary.dto.js';
import {
  PAGE_TAILLE_MAX,
  RESUMES_PAGE_TAILLE_MAX,
  SearchDailySummariesDto,
  SearchTrackingDto,
  StatisticsPeriodDto,
} from './search-tracking.dto.js';
import {
  CreateWaterIntakeDto,
  QUANTITE_ML_MAX,
  QUANTITE_ML_MIN,
  UpdateWaterIntakeDto,
} from './water-intake.dto.js';
import {
  CreateWeightRecordDto,
  POIDS_KG_MAX,
  POIDS_KG_MIN,
  UpdateWeightRecordDto,
} from './weight-record.dto.js';

/**
 * Validation des donnees entrantes du module Suivi — etape 11.
 *
 * Les options reproduisent celles du `ValidationPipe` global : sans
 * `whitelist` et `forbidNonWhitelisted`, ces tests passeraient alors que la
 * validation reelle refuserait la requete - ou, plus grave, l'inverse.
 */
describe('Validation des DTO — suivi', () => {
  const OPTIONS = { whitelist: true, forbidNonWhitelisted: true } as const;
  const INSTANT = '2026-12-10T07:15:00Z';

  function erreurs<T extends object>(
    classe: new () => T,
    donnees: Record<string, unknown>,
  ): string[] {
    const instance = plainToInstance(classe, donnees, { enableImplicitConversion: true });
    return validateSync(instance, OPTIONS).map((erreur) => erreur.property);
  }

  describe('CreateWeightRecordDto', () => {
    it('accepte un releve ordinaire', () => {
      expect(erreurs(CreateWeightRecordDto, { weightKg: 72.4, recordedAt: INSTANT })).toEqual([]);
    });

    it('exige les deux champs', () => {
      expect(erreurs(CreateWeightRecordDto, {}).sort()).toEqual(['recordedAt', 'weightKg']);
    });

    it.each([POIDS_KG_MIN, POIDS_KG_MAX, 70, 70.5, 70.55])('accepte le poids %s', (weightKg) => {
      expect(erreurs(CreateWeightRecordDto, { weightKg, recordedAt: INSTANT })).toEqual([]);
    });

    it.each([POIDS_KG_MIN - 1, POIDS_KG_MAX + 1, 0, -70])('refuse le poids %s', (weightKg) => {
      expect(erreurs(CreateWeightRecordDto, { weightKg, recordedAt: INSTANT })).toEqual([
        'weightKg',
      ]);
    });

    it('refuse plus de deux decimales', () => {
      // La colonne est `numeric(5,2)` : une troisieme decimale serait arrondie
      // en silence, et la valeur relue ne serait pas celle envoyee.
      expect(erreurs(CreateWeightRecordDto, { weightKg: 70.123, recordedAt: INSTANT })).toEqual([
        'weightKg',
      ]);
    });

    it.each(['2026-12-10', '2026-12-10T07:15', '2026-12-10T07:15:00', '10/12/2026', 'maintenant'])(
      'refuse l’instant %s, sans decalage explicite',
      (recordedAt) => {
        // Un instant sans decalage serait interprete selon le fuseau du
        // serveur : le jour du releve pourrait glisser d'un cran.
        expect(erreurs(CreateWeightRecordDto, { weightKg: 70, recordedAt })).toEqual([
          'recordedAt',
        ]);
      },
    );

    it.each(['2026-12-10T07:15:00Z', '2026-12-10T08:15:00+01:00', '2026-12-10T07:15:00.123Z'])(
      'accepte l’instant %s',
      (recordedAt) => {
        expect(erreurs(CreateWeightRecordDto, { weightKg: 70, recordedAt })).toEqual([]);
      },
    );

    it('refuse un champ inattendu', () => {
      expect(
        erreurs(CreateWeightRecordDto, { weightKg: 70, recordedAt: INSTANT, variation: -2 }),
      ).toEqual(['variation']);
    });

    it('n’expose AUCUN champ de variation, de tendance ou d’objectif', () => {
      // §5.17 : « Ne pas generer [...] d'objectifs de variation automatique. »
      // L'absence est verifiee par le refus du champ, pas seulement promise.
      for (const champ of ['variation', 'trend', 'tendance', 'goalId', 'targetWeightKg']) {
        expect(
          erreurs(CreateWeightRecordDto, { weightKg: 70, recordedAt: INSTANT, [champ]: 1 }),
        ).toEqual([champ]);
      }
    });
  });

  describe('UpdateWeightRecordDto', () => {
    it('accepte un corps vide au niveau du DTO', () => {
      // Le refus d'un PATCH vide est une regle de SERVICE, pas de format : le
      // DTO ne peut pas exprimer « au moins un de ces champs ». Ce test fige
      // la repartition, pour qu'on ne cherche pas le refus au mauvais endroit.
      expect(erreurs(UpdateWeightRecordDto, {})).toEqual([]);
    });

    it('accepte un seul champ', () => {
      expect(erreurs(UpdateWeightRecordDto, { weightKg: 71.8 })).toEqual([]);
      expect(erreurs(UpdateWeightRecordDto, { recordedAt: INSTANT })).toEqual([]);
    });

    it('applique les memes bornes qu’a la creation', () => {
      expect(erreurs(UpdateWeightRecordDto, { weightKg: 501 })).toEqual(['weightKg']);
    });
  });

  describe('CreateWaterIntakeDto', () => {
    it('accepte une prise ordinaire', () => {
      expect(erreurs(CreateWaterIntakeDto, { quantityMl: 250, consumedAt: INSTANT })).toEqual([]);
    });

    it.each([QUANTITE_ML_MIN, QUANTITE_ML_MAX, 250, 1500])('accepte %s ml', (quantityMl) => {
      expect(erreurs(CreateWaterIntakeDto, { quantityMl, consumedAt: INSTANT })).toEqual([]);
    });

    it.each([0, -250, QUANTITE_ML_MAX + 1, 50_000])('refuse %s ml', (quantityMl) => {
      expect(erreurs(CreateWaterIntakeDto, { quantityMl, consumedAt: INSTANT })).toEqual([
        'quantityMl',
      ]);
    });

    it('refuse une quantite fractionnaire', () => {
      // La colonne est `integer` : le millilitre est deja l'unite la plus fine
      // utile, et personne ne boit 250,37 ml.
      expect(erreurs(CreateWaterIntakeDto, { quantityMl: 250.5, consumedAt: INSTANT })).toEqual([
        'quantityMl',
      ]);
    });

    it('n’expose aucune cible ni pourcentage d’atteinte', () => {
      // Fixer une quantite a boire serait un conseil medical.
      for (const champ of ['targetMl', 'goalMl', 'percentage']) {
        expect(
          erreurs(CreateWaterIntakeDto, { quantityMl: 250, consumedAt: INSTANT, [champ]: 2000 }),
        ).toEqual([champ]);
      }
    });
  });

  describe('UpdateWaterIntakeDto', () => {
    it('accepte un corps vide au niveau du DTO', () => {
      expect(erreurs(UpdateWaterIntakeDto, {})).toEqual([]);
    });

    it('accepte un seul champ', () => {
      expect(erreurs(UpdateWaterIntakeDto, { quantityMl: 330 })).toEqual([]);
    });
  });

  describe('RecalculateDto', () => {
    it('accepte un corps vide : la journee en cours est le cas courant', () => {
      expect(erreurs(RecalculateDto, {})).toEqual([]);
    });

    it('accepte une seule borne', () => {
      expect(erreurs(RecalculateDto, { from: '2026-12-01' })).toEqual([]);
    });

    it.each(['2026-12-10T00:00:00Z', '10/12/2026', '2026-12', 'hier'])(
      'refuse le format %s',
      (from) => {
        expect(erreurs(RecalculateDto, { from })).toEqual(['from']);
      },
    );

    it('refuse une date inexistante SEULEMENT au niveau du service', () => {
      // `2026-02-30` respecte le format AAAA-MM-JJ : le DTO l'accepte, et
      // c'est `verifierDateNue` qui l'arrete. Ce test dit ou chercher.
      expect(erreurs(RecalculateDto, { from: '2026-02-30' })).toEqual([]);
    });

    it('N’EXPOSE AUCUNE VALEUR A ECRIRE', () => {
      // Le point essentiel de la ressource : le recalcul reconstruit depuis
      // les sources, il n'accepte pas de chiffre. Un client qui pourrait
      // ecrire `caloriesConsumed` inscrirait dans son dossier de sante une
      // valeur que rien ne justifie - et les statistiques s'en nourriraient.
      for (const champ of [
        'caloriesConsumed',
        'mealsCount',
        'waterMl',
        'proteins',
        'activityMinutes',
      ]) {
        expect(erreurs(RecalculateDto, { from: '2026-12-01', [champ]: 9999 })).toEqual([champ]);
      }
    });
  });

  describe('SearchTrackingDto', () => {
    it('accepte une recherche sans critere', () => {
      expect(erreurs(SearchTrackingDto, {})).toEqual([]);
    });

    it('accepte une fenetre complete et une pagination', () => {
      expect(
        erreurs(SearchTrackingDto, { from: '2026-12-01', to: '2026-12-10', limit: 50, offset: 20 }),
      ).toEqual([]);
    });

    it('refuse une page trop grande', () => {
      expect(erreurs(SearchTrackingDto, { limit: PAGE_TAILLE_MAX + 1 })).toEqual(['limit']);
    });

    it('refuse un decalage negatif', () => {
      expect(erreurs(SearchTrackingDto, { offset: -1 })).toEqual(['offset']);
    });

    it('n’accepte AUCUN critere d’utilisateur', () => {
      // Le proprietaire vient du jeton verifie, et n'est exprimable ni ici ni
      // dans l'URL. Meme regle qu'aux etapes 5, 7, 8, 9 et 10.
      expect(
        erreurs(SearchTrackingDto, { userId: '01a25ed6-3e10-78c6-966f-2054e27fcd78' }),
      ).toEqual(['userId']);
    });
  });

  describe('SearchDailySummariesDto', () => {
    it('accepte une page d’un mois', () => {
      expect(erreurs(SearchDailySummariesDto, { limit: 31 })).toEqual([]);
    });

    it('accepte une page d’une annee, mais pas plus', () => {
      expect(erreurs(SearchDailySummariesDto, { limit: RESUMES_PAGE_TAILLE_MAX })).toEqual([]);
      expect(erreurs(SearchDailySummariesDto, { limit: RESUMES_PAGE_TAILLE_MAX + 1 })).toEqual([
        'limit',
      ]);
    });
  });

  describe('StatisticsPeriodDto', () => {
    it('accepte une periode absente : les trente derniers jours par defaut', () => {
      expect(erreurs(StatisticsPeriodDto, {})).toEqual([]);
    });

    it('n’expose ni pagination ni tri', () => {
      // Une statistique rend UNE ligne : il n'y a rien a paginer.
      for (const champ of ['limit', 'offset', 'sort']) {
        expect(erreurs(StatisticsPeriodDto, { [champ]: 10 })).toEqual([champ]);
      }
    });
  });
});
