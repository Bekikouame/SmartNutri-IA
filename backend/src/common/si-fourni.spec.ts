import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { UpdateActivitySessionDto } from '../modules/activities/dto/activity-session.dto.js';
import { UpdateMealItemDto } from '../modules/meals/dto/meal-item.dto.js';
import { UpdateMealDto } from '../modules/meals/dto/meal.dto.js';
import { UpdateWaterIntakeDto } from '../modules/tracking/dto/water-intake.dto.js';
import { UpdateWeightRecordDto } from '../modules/tracking/dto/weight-record.dto.js';
import { UpdateAllergyDto } from '../modules/users/dto/allergy.dto.js';
import { UpdateGoalDto } from '../modules/users/dto/goal.dto.js';
import { UpdateSettingsDto } from '../modules/users/dto/settings.dto.js';

/**
 * `null` sur un champ de `PATCH` : un 400, jamais un 500.
 *
 * ## CE QUE CES TESTS VERROUILLENT
 *
 * `@IsOptional()` ignore les validations pour `undefined` **et** pour `null`.
 * Chaque champ facultatif d'un `PATCH` laissait donc passer `null` jusqu'au
 * service, qui l'ecrivait dans une colonne `NOT NULL` ou le donnait a une
 * fonction de verification attendant une chaine. Mesure sur
 * `PATCH /users/me/settings { "timezone": null }` : **500**.
 *
 * `@SiFourni()` ne saute la validation que pour `undefined`. Les tests ci-
 * dessous sont ecrits champ par champ et non par boucle generique : une boucle
 * sur `Object.keys` ne verrait que les champs d'une instance deja construite,
 * donc aucun - les proprietes facultatives n'existent pas avant d'etre
 * remplies.
 *
 * Les options reproduisent celles du `ValidationPipe` global de `main.ts`.
 */
describe('Un champ fourni a `null` est refuse (@SiFourni)', () => {
  const OPTIONS = { whitelist: true, forbidNonWhitelisted: true } as const;

  function erreurs<T extends object>(
    classe: new () => T,
    donnees: Record<string, unknown>,
  ): string[] {
    const instance = plainToInstance(classe, donnees, { enableImplicitConversion: true });
    return validateSync(instance, OPTIONS).map((erreur) => erreur.property);
  }

  /** `[classe, nom lisible, champs dont `null` doit etre refuse]` */
  const CAS: readonly [new () => object, string, readonly string[]][] = [
    [
      UpdateSettingsDto,
      'UpdateSettingsDto',
      ['language', 'theme', 'notificationsEnabled', 'timezone'],
    ],
    [
      UpdateActivitySessionDto,
      'UpdateActivitySessionDto',
      ['activityId', 'durationMinutes', 'performedAt', 'notes'],
    ],
    [UpdateMealDto, 'UpdateMealDto', ['mealType', 'mealDate', 'description']],
    [UpdateWaterIntakeDto, 'UpdateWaterIntakeDto', ['quantityMl', 'consumedAt']],
    [UpdateWeightRecordDto, 'UpdateWeightRecordDto', ['weightKg', 'recordedAt']],
    [UpdateAllergyDto, 'UpdateAllergyDto', ['allergyName', 'severity']],
    [UpdateGoalDto, 'UpdateGoalDto', ['targetWeightKg', 'targetCalories', 'endDate']],
  ];

  for (const [classe, nom, champs] of CAS) {
    describe(nom, () => {
      it.each(champs)('refuse « %s » a null', (champ) => {
        expect(erreurs(classe, { [champ]: null })).toContain(champ);
      });

      it('accepte un corps vide : l absence reste l absence', () => {
        // La correction ne devait PAS rendre les champs obligatoires. Sans ce
        // test, remplacer `@SiFourni()` par `@IsNotEmpty()` passerait tous les
        // tests ci-dessus tout en cassant chaque `PATCH` partiel du projet.
        expect(erreurs(classe, {})).toEqual([]);
      });
    });
  }

  describe('les champs OBLIGATOIRES n avaient pas le defaut', () => {
    it('UpdateMealItemDto.quantityG : ni absent, ni null', () => {
      // Il n'est pas facultatif : `PATCH` d'une ligne de repas sans quantite
      // ne voudrait rien dire. Un champ obligatoire n'a jamais eu besoin de
      // `@SiFourni()` - ses validateurs s'appliquent toujours.
      expect(erreurs(UpdateMealItemDto, {})).toContain('quantityG');
      expect(erreurs(UpdateMealItemDto, { quantityG: null })).toContain('quantityG');
    });
  });

  describe('les champs qui ACCEPTENT null gardent @IsOptional', () => {
    it('UpdateAllergyDto.notes : `null` efface la note', () => {
      // Son type le declare - `notes?: string | null` - et le service ecrit
      // bien NULL dans une colonne nullable. C'est le seul critere retenu :
      // le type declare porte-t-il `| null` ?
      expect(erreurs(UpdateAllergyDto, { notes: null })).toEqual([]);
    });
  });
});
