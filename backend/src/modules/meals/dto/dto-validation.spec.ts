import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { MealStatus, MealType } from '../meals.enums.js';
import { CreateMealDto, DESCRIPTION_MAX, UpdateMealDto } from './meal.dto.js';
import { AddMealItemDto, UpdateMealItemDto } from './meal-item.dto.js';
import { UpdateMealStatusDto } from './meal-status.dto.js';
import { PAGE_TAILLE_MAX, SearchMealsDto } from './search-meals.dto.js';

/**
 * Validation des donnees entrantes des trois ressources de l'etape 7.
 *
 * Les options reproduisent celles du `ValidationPipe` global de `main.ts` :
 * `whitelist` et `forbidNonWhitelisted`. Sans elles, ces tests passeraient
 * alors que la validation reelle, plus stricte, refuserait la requete - ou
 * l'inverse, ce qui est plus grave.
 *
 * `enableImplicitConversion` est necessaire pour `SearchMealsDto` : les
 * parametres d'URL arrivent toujours en chaines, et sans conversion `limit=20`
 * echouerait sur `@IsInt()` alors que la production l'accepte.
 */
describe('Validation des DTO — repas, aliments, photos', () => {
  const OPTIONS = { whitelist: true, forbidNonWhitelisted: true } as const;

  function erreurs<T extends object>(
    classe: new () => T,
    donnees: Record<string, unknown>,
  ): string[] {
    const instance = plainToInstance(classe, donnees, { enableImplicitConversion: true });
    return validateSync(instance, OPTIONS).map((erreur) => erreur.property);
  }

  const UUID = '0193f5d6-1c4a-7000-8000-000000000001';

  // ==========================================================================
  describe('CreateMealDto', () => {
    it('accepte le minimum : un type et une date', () => {
      expect(erreurs(CreateMealDto, { mealType: MealType.Lunch, mealDate: '2026-12-08' })).toEqual(
        [],
      );
    });

    it('accepte une description', () => {
      expect(
        erreurs(CreateMealDto, {
          mealType: MealType.Snack,
          mealDate: '2026-12-08',
          description: 'Une pomme',
        }),
      ).toEqual([]);
    });

    it.each([MealType.Breakfast, MealType.Lunch, MealType.Dinner, MealType.Snack])(
      'accepte le type « %s »',
      (mealType) => {
        expect(erreurs(CreateMealDto, { mealType, mealDate: '2026-12-08' })).toEqual([]);
      },
    );

    it('refuse un type inconnu', () => {
      expect(erreurs(CreateMealDto, { mealType: 'brunch', mealDate: '2026-12-08' })).toEqual([
        'mealType',
      ]);
    });

    it('exige le type ET la date', () => {
      expect(erreurs(CreateMealDto, {}).sort()).toEqual(['mealDate', 'mealType']);
    });

    it.each(['08/12/2026', '2026-12-8', '2026/12/08', 'demain', '20261208'])(
      'refuse la date mal formee « %s »',
      (mealDate) => {
        expect(erreurs(CreateMealDto, { mealType: MealType.Lunch, mealDate })).toEqual([
          'mealDate',
        ]);
      },
    );

    it('accepte un format valide meme si la date n’existe pas', () => {
      // Separation volontaire des responsabilites : l'expression reguliere ne
      // sait pas qu'il n'y a pas de 31 fevrier. La vraisemblance est verifiee
      // par `MealsService`, qui le dit dans un message explicite. Ce test
      // documente la frontiere, pour qu'on ne cherche pas le controle ici.
      expect(erreurs(CreateMealDto, { mealType: MealType.Lunch, mealDate: '2026-02-31' })).toEqual(
        [],
      );
    });

    it(`refuse une description de ${String(DESCRIPTION_MAX + 1)} caracteres`, () => {
      expect(
        erreurs(CreateMealDto, {
          mealType: MealType.Lunch,
          mealDate: '2026-12-08',
          description: 'a'.repeat(DESCRIPTION_MAX + 1),
        }),
      ).toEqual(['description']);
    });

    it('refuse une valeur nutritionnelle fournie par le client', () => {
      // Le test qui compte pour cette etape : les calories sont CALCULEES par
      // PostgreSQL depuis le catalogue. Un client qui tenterait de les
      // declarer doit recevoir un 400, pas un silence.
      expect(
        erreurs(CreateMealDto, {
          mealType: MealType.Lunch,
          mealDate: '2026-12-08',
          calories: 500,
        }),
      ).toEqual(['calories']);
    });

    it('refuse « status » : le statut initial n’est pas negociable', () => {
      expect(
        erreurs(CreateMealDto, {
          mealType: MealType.Lunch,
          mealDate: '2026-12-08',
          status: MealStatus.Confirmed,
        }),
      ).toEqual(['status']);
    });

    it('refuse « userId » : le proprietaire vient du jeton', () => {
      expect(
        erreurs(CreateMealDto, { mealType: MealType.Lunch, mealDate: '2026-12-08', userId: UUID }),
      ).toEqual(['userId']);
    });
  });

  // ==========================================================================
  describe('UpdateMealDto', () => {
    it('accepte un corps VIDE', () => {
      // Un PATCH sans champ est licite : il ne change rien. Le service le
      // traite sans toucher a `updated_at`, pour ne pas faire croire a une
      // modification.
      expect(erreurs(UpdateMealDto, {})).toEqual([]);
    });

    it('accepte un seul champ', () => {
      expect(erreurs(UpdateMealDto, { mealType: MealType.Dinner })).toEqual([]);
    });

    it('accepte une description VIDE, qui signifie « effacer »', () => {
      expect(erreurs(UpdateMealDto, { description: '' })).toEqual([]);
    });

    it('refuse un champ inconnu', () => {
      expect(erreurs(UpdateMealDto, { mealTyp: MealType.Dinner })).toEqual(['mealTyp']);
    });
  });

  // ==========================================================================
  describe('AddMealItemDto', () => {
    it('accepte un aliment et une quantite', () => {
      expect(erreurs(AddMealItemDto, { foodItemId: UUID, quantityG: '150.00' })).toEqual([]);
    });

    it.each(['1', '0.01', '150', '150.5', '150.50', '20000', '99999.99'])(
      'accepte la quantite « %s »',
      (quantityG) => {
        expect(erreurs(AddMealItemDto, { foodItemId: UUID, quantityG })).toEqual([]);
      },
    );

    it.each(['-5', '1e3', '0x10', '10.123', '.5', '1.', '1 000', '', 'beaucoup', '+5'])(
      'refuse la quantite mal formee « %s »',
      (quantityG) => {
        // Le format est contraint ici parce que la colonne est en
        // `numeric(8,2)` : « 1e3 » ou « +5 » feraient echouer la conversion
        // cote base, donc une 500 au lieu d'un 400.
        expect(erreurs(AddMealItemDto, { foodItemId: UUID, quantityG })).toEqual(['quantityG']);
      },
    );

    it('accepte « 99999.99 » au format, bien que la borne metier soit 20000', () => {
      // Frontiere documentee : le format autorise 5 chiffres, la borne metier
      // est verifiee par `MealItemsService` qui rend un message explicite, et
      // le CHECK de la base reste le garde-fou final. Trois niveaux, trois
      // roles distincts.
      expect(erreurs(AddMealItemDto, { foodItemId: UUID, quantityG: '99999.99' })).toEqual([]);
    });

    it('exige les deux champs', () => {
      expect(erreurs(AddMealItemDto, {}).sort()).toEqual(['foodItemId', 'quantityG']);
    });

    it('refuse un identifiant d’aliment mal forme', () => {
      expect(erreurs(AddMealItemDto, { foodItemId: 'pas-un-uuid', quantityG: '10' })).toEqual([
        'foodItemId',
      ]);
    });

    it('refuse des calories fournies par le client', () => {
      expect(
        erreurs(AddMealItemDto, { foodItemId: UUID, quantityG: '10', calories: '9999' }),
      ).toEqual(['calories']);
    });
  });

  // ==========================================================================
  describe('UpdateMealItemDto', () => {
    it('accepte une quantite', () => {
      expect(erreurs(UpdateMealItemDto, { quantityG: '200.00' })).toEqual([]);
    });

    it('exige la quantite', () => {
      expect(erreurs(UpdateMealItemDto, {})).toEqual(['quantityG']);
    });

    it('refuse de changer l’aliment', () => {
      // Changer l'aliment reviendrait a remplacer la ligne : la suppression
      // puis l'ajout expriment cela sans ambiguite.
      expect(erreurs(UpdateMealItemDto, { quantityG: '10', foodItemId: UUID })).toEqual([
        'foodItemId',
      ]);
    });
  });

  // ==========================================================================
  describe('UpdateMealStatusDto', () => {
    it.each([MealStatus.Confirmed, MealStatus.Discarded])('accepte « %s »', (status) => {
      expect(erreurs(UpdateMealStatusDto, { status })).toEqual([]);
    });

    it.each([MealStatus.Draft, MealStatus.Analyzing, MealStatus.PendingConfirmation])(
      'refuse « %s », pose par le serveur et non par le client',
      (status) => {
        // Laisser un client ecrire `analyzing` lui permettrait de faire croire
        // a une analyse qui n'a pas lieu. Le §9 interdit d'alimenter les
        // statistiques definitives avec des detections non validees.
        expect(erreurs(UpdateMealStatusDto, { status })).toEqual(['status']);
      },
    );

    it('exige le statut', () => {
      expect(erreurs(UpdateMealStatusDto, {})).toEqual(['status']);
    });
  });

  // ==========================================================================
  describe('SearchMealsDto', () => {
    it('accepte un corps VIDE', () => {
      expect(erreurs(SearchMealsDto, {})).toEqual([]);
    });

    it('accepte tous les criteres ensemble', () => {
      expect(
        erreurs(SearchMealsDto, {
          from: '2026-12-01',
          to: '2026-12-31',
          mealType: MealType.Lunch,
          status: MealStatus.Confirmed,
          limit: 50,
          offset: 100,
        }),
      ).toEqual([]);
    });

    it('accepte les CINQ statuts en filtre de lecture', () => {
      // Dissymetrie volontaire avec `UpdateMealStatusDto` : lire les repas
      // `analyzing` est legitime, les DEMANDER ne l'est pas.
      for (const status of Object.values(MealStatus)) {
        expect(erreurs(SearchMealsDto, { status })).toEqual([]);
      }
    });

    it('convertit « limit » et « offset » recus en chaines', () => {
      const instance = plainToInstance(
        SearchMealsDto,
        { limit: '20', offset: '40' },
        { enableImplicitConversion: true },
      );

      expect(validateSync(instance, OPTIONS)).toEqual([]);
      expect(instance.limit).toBe(20);
      expect(instance.offset).toBe(40);
    });

    it.each([
      ['limit', 0],
      ['limit', PAGE_TAILLE_MAX + 1],
      ['limit', 1.5],
      ['offset', -1],
      ['offset', 2.5],
    ] as const)('refuse %s=%s', (champ, valeur) => {
      expect(erreurs(SearchMealsDto, { [champ]: valeur })).toEqual([champ]);
    });

    it('refuse une date de borne mal formee', () => {
      expect(erreurs(SearchMealsDto, { from: '01/12/2026' })).toEqual(['from']);
    });

    it('refuse un critere inconnu', () => {
      expect(erreurs(SearchMealsDto, { page: 2 })).toEqual(['page']);
    });

    it('refuse « userId » comme critere', () => {
      // Le point le plus important de ce DTO : il n'existe aucun moyen pour un
      // client de designer un autre proprietaire que lui-meme.
      expect(erreurs(SearchMealsDto, { userId: UUID })).toEqual(['userId']);
    });
  });
});
