import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { AVERTISSEMENT_ALLERGIES, StartAnalysisDto } from './analysis.dto.js';
import { CONFIRMATION_LIGNES_MAX, ConfirmAnalysisDto } from './confirm-analysis.dto.js';

/**
 * Validation des donnees entrantes de l'etape 8.
 *
 * Les options reproduisent celles du `ValidationPipe` global : sans
 * `whitelist` et `forbidNonWhitelisted`, ces tests passeraient alors que la
 * validation reelle refuserait la requete - ou, plus grave, l'inverse.
 */
describe('Validation des DTO — analyses IA', () => {
  const OPTIONS = { whitelist: true, forbidNonWhitelisted: true } as const;
  const UUID = '01a25c8e-ebcc-788d-a19d-b0c2868932e8';

  /** Renvoie les noms des proprietes en faute, recursivement. */
  function erreurs<T extends object>(
    classe: new () => T,
    donnees: Record<string, unknown>,
  ): string[] {
    const instance = plainToInstance(classe, donnees, { enableImplicitConversion: true });
    return validateSync(instance, OPTIONS).map((erreur) => erreur.property);
  }

  describe('StartAnalysisDto', () => {
    it('accepte un identifiant de photo valide', () => {
      expect(erreurs(StartAnalysisDto, { mealImageId: UUID })).toEqual([]);
    });

    it('refuse un identifiant mal forme', () => {
      expect(erreurs(StartAnalysisDto, { mealImageId: 'pas-un-uuid' })).toEqual(['mealImageId']);
    });

    it('refuse une photo absente', () => {
      expect(erreurs(StartAnalysisDto, {})).toEqual(['mealImageId']);
    });

    it('REFUSE que le client impose le moteur ou sa version', () => {
      // Le coeur du §9 pour cette etape : un client qui pourrait ecrire
      // `modelName` ferait passer une simulation pour un moteur reel dans
      // l'historique. `forbidNonWhitelisted` rend la requete invalide, et ce
      // test existe pour que personne n'ajoute ces champs par commodite.
      expect(
        erreurs(StartAnalysisDto, {
          mealImageId: UUID,
          modelName: 'yolo-v11',
          modelVersion: '9.9.9',
        }),
      ).toEqual(expect.arrayContaining(['modelName', 'modelVersion']));
    });

    it('refuse un statut impose par le client', () => {
      expect(erreurs(StartAnalysisDto, { mealImageId: UUID, status: 'completed' })).toEqual([
        'status',
      ]);
    });
  });

  describe('ConfirmAnalysisDto', () => {
    const ligne = { foodItemId: UUID, quantityG: '150.00' };

    it('accepte une ligne bien formee', () => {
      expect(erreurs(ConfirmAnalysisDto, { items: [ligne] })).toEqual([]);
    });

    it('accepte plusieurs lignes, y compris deux fois le meme aliment', () => {
      // Deux portions distinctes du meme aliment sont une saisie legitime :
      // c'est le comportement deja documente a l'etape 7 pour `meal_items`.
      expect(erreurs(ConfirmAnalysisDto, { items: [ligne, ligne] })).toEqual([]);
    });

    it('REFUSE une liste vide', () => {
      // « Rien de tout cela n'est juste » n'est pas une confirmation : le repas
      // passerait a `confirmed` sans aucun aliment, donc compterait comme mange
      // avec zero calorie dans les resumes de l'etape 11.
      expect(erreurs(ConfirmAnalysisDto, { items: [] })).toEqual(['items']);
    });

    it('refuse une liste absente', () => {
      expect(erreurs(ConfirmAnalysisDto, {})).toEqual(['items']);
    });

    it(`refuse plus de ${String(CONFIRMATION_LIGNES_MAX)} lignes`, () => {
      const trop = Array.from({ length: CONFIRMATION_LIGNES_MAX + 1 }, () => ligne);
      expect(erreurs(ConfirmAnalysisDto, { items: trop })).toEqual(['items']);
    });

    it(`accepte exactement ${String(CONFIRMATION_LIGNES_MAX)} lignes`, () => {
      const pile = Array.from({ length: CONFIRMATION_LIGNES_MAX }, () => ligne);
      expect(erreurs(ConfirmAnalysisDto, { items: pile })).toEqual([]);
    });

    it('refuse une ligne sans fiche du catalogue', () => {
      // Une detection sans correspondance ne peut pas etre confirmee telle
      // quelle : les valeurs nutritionnelles viennent du catalogue.
      expect(erreurs(ConfirmAnalysisDto, { items: [{ quantityG: '10.00' }] })).toEqual(['items']);
    });

    it('refuse une ligne sans quantite', () => {
      expect(erreurs(ConfirmAnalysisDto, { items: [{ foodItemId: UUID }] })).toEqual(['items']);
    });

    it.each([
      ['-5.00'],
      ['1e3'],
      ['abc'],
      ['150.123'],
      ['150,00'], // virgule decimale : PostgreSQL attend un point
      ['999999.00'], // plus de 5 chiffres avant la virgule
    ])('refuse la quantite %s', (quantite) => {
      expect(
        erreurs(ConfirmAnalysisDto, { items: [{ foodItemId: UUID, quantityG: quantite }] }),
      ).toEqual(['items']);
    });

    it.each([['0.01'], ['1'], ['20000'], ['150.5'], ['150.50']])(
      'accepte la quantite %s',
      (quantite) => {
        expect(
          erreurs(ConfirmAnalysisDto, { items: [{ foodItemId: UUID, quantityG: quantite }] }),
        ).toEqual([]);
      },
    );

    it('refuse un champ inattendu dans une ligne', () => {
      // `detectedFoodId` est le champ qu'on serait tente d'ajouter. Il n'existe
      // pas, parce que `meal_items` n'a pas de colonne pour le conserver :
      // l'accepter sans l'enregistrer ferait croire a une tracabilite absente.
      expect(
        erreurs(ConfirmAnalysisDto, {
          items: [{ ...ligne, detectedFoodId: UUID }],
        }),
      ).toEqual(['items']);
    });

    it('refuse un champ inattendu a la racine', () => {
      expect(erreurs(ConfirmAnalysisDto, { items: [ligne], mealStatus: 'confirmed' })).toEqual([
        'mealStatus',
      ]);
    });
  });

  describe("L'avertissement sur les allergies", () => {
    it('dit explicitement que l’absence d’alerte ne prouve rien', () => {
      // Le §9 : « Une simple detection visuelle ne suffit jamais a confirmer
      // l'absence d'allergenes. » Ce test verifie que le texte porte bien cette
      // phrase, et pas seulement un avertissement vague - c'est la partie que
      // l'on serait tente d'alleger en reecrivant le message.
      expect(AVERTISSEMENT_ALLERGIES).toMatch(/absence d’alerte ne garantit EN AUCUN CAS/);
      expect(AVERTISSEMENT_ALLERGIES).toMatch(/allergene/);
      expect(AVERTISSEMENT_ALLERGIES).toMatch(/pas un avis medical/);
    });
  });
});
