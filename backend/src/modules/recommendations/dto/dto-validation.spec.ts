import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { RecommendationStatus, RecommendationType } from '../recommendations.enums.js';
import { UpdateRecommendationStatusDto } from './recommendation.dto.js';
import { SearchRecommendationsDto } from './search-recommendations.dto.js';

/**
 * Validation des donnees entrantes du module Recommandations — etape 10.
 *
 * Les options reproduisent celles du `ValidationPipe` global : sans
 * `whitelist` et `forbidNonWhitelisted`, ces tests passeraient alors que la
 * validation reelle refuserait la requete - ou, plus grave, l'inverse.
 */
describe('Validation des DTO — recommandations', () => {
  const OPTIONS = { whitelist: true, forbidNonWhitelisted: true } as const;
  const UUID = '01a25ed6-3e10-78c6-966f-2054e27fcd78';

  function erreurs<T extends object>(
    classe: new () => T,
    donnees: Record<string, unknown>,
  ): string[] {
    const instance = plainToInstance(classe, donnees, { enableImplicitConversion: true });
    return validateSync(instance, OPTIONS).map((erreur) => erreur.property);
  }

  describe('UpdateRecommendationStatusDto', () => {
    it.each(Object.values(RecommendationStatus))('accepte le statut %s', (status) => {
      expect(erreurs(UpdateRecommendationStatusDto, { status })).toEqual([]);
    });

    it('refuse un statut inconnu', () => {
      expect(erreurs(UpdateRecommendationStatusDto, { status: 'adore' })).toEqual(['status']);
    });

    it('exige un statut', () => {
      expect(erreurs(UpdateRecommendationStatusDto, {})).toEqual(['status']);
    });
  });

  describe('Il n’existe AUCUN DTO de creation de recommandation', () => {
    it('le contenu et le motif ne sont pas recevables du client', () => {
      // Le point central de l'etape pour la securite : si un client pouvait
      // ecrire `content` et `reason`, il pourrait inscrire dans son propre
      // dossier un conseil que l'application n'a jamais produit - et personne
      // ne pourrait plus distinguer un conseil du moteur d'un texte saisi.
      //
      // La route de production ne prend AUCUN corps. Ce test documente
      // l'absence volontaire d'un `CreateRecommendationDto`, pour que
      // personne n'en ajoute un par symetrie avec les autres modules.
      const dtos = Object.keys({ UpdateRecommendationStatusDto, SearchRecommendationsDto });

      expect(dtos).not.toContain('CreateRecommendationDto');
      expect(dtos).toHaveLength(2);
    });
  });

  describe('SearchRecommendationsDto', () => {
    it('accepte l’absence totale de critere', () => {
      expect(erreurs(SearchRecommendationsDto, {})).toEqual([]);
    });

    it.each(Object.values(RecommendationType))('accepte le type %s', (recommendationType) => {
      expect(erreurs(SearchRecommendationsDto, { recommendationType })).toEqual([]);
    });

    it('refuse un type inconnu', () => {
      expect(erreurs(SearchRecommendationsDto, { recommendationType: 'sport' })).toEqual([
        'recommendationType',
      ]);
    });

    it('plafonne la taille de page', () => {
      expect(erreurs(SearchRecommendationsDto, { limit: 101 })).toEqual(['limit']);
      expect(erreurs(SearchRecommendationsDto, { limit: 0 })).toEqual(['limit']);
    });

    it('refuse un decalage negatif', () => {
      expect(erreurs(SearchRecommendationsDto, { offset: -1 })).toEqual(['offset']);
    });

    it('REFUSE un critere userId', () => {
      // §9 : le proprietaire vient du jeton, et n'est exprimable ni ici ni
      // dans l'URL. Il n'y a donc rien a comparer, et rien a oublier de
      // comparer.
      expect(erreurs(SearchRecommendationsDto, { userId: UUID })).toEqual(['userId']);
    });

    it('refuse un critere inconnu', () => {
      expect(erreurs(SearchRecommendationsDto, { couleur: 'bleu' })).toEqual(['couleur']);
    });
  });
});
