import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import {
  PAGE_TAILLE_MAX,
  RECHERCHE_LONGUEUR_APPROCHANTE,
  RECHERCHE_LONGUEUR_MAX,
  RECHERCHE_LONGUEUR_MIN,
  SearchFoodDto,
} from './search-food.dto.js';

/**
 * Validation des criteres de recherche du catalogue.
 *
 * ## Pourquoi ce fichier existe en plus des tests de bout en bout
 *
 * `test/food.e2e-spec.ts` verifie qu'une requete mal formee recoit un 400, mais
 * un 400 ne dit pas QUEL champ a ete refuse. Si un jour `@Min(1)` disparaissait
 * de `limit` alors que `@IsInt()` resterait, `limit=0` renverrait toujours... un
 * 200, et le test de bout en bout correspondant echouerait sans indiquer la
 * cause. Ici, chaque contrainte est verifiee separement, et l'echec nomme le
 * champ.
 *
 * Les options reproduisent celles du `ValidationPipe` global de `main.ts`.
 * `enableImplicitConversion` est indispensable : les parametres d'URL arrivent
 * toujours en chaines, et sans conversion `limit=20` echouerait sur `@IsInt()`
 * alors que la production l'accepte.
 */
describe('Validation des DTO — catalogue alimentaire', () => {
  const OPTIONS = { whitelist: true, forbidNonWhitelisted: true } as const;

  /** Renvoie les noms des champs refuses, dans l'ordre ou la validation les voit. */
  function erreurs(donnees: Record<string, unknown>): string[] {
    const instance = plainToInstance(SearchFoodDto, donnees, { enableImplicitConversion: true });
    return validateSync(instance, OPTIONS).map((erreur) => erreur.property);
  }

  const UUID_VALIDE = '0193f5d6-1c4a-7000-8000-000000000001';

  // ==========================================================================
  describe('criteres acceptes', () => {
    it('accepte un corps VIDE', () => {
      // Sans aucun critere, la route renvoie le catalogue pagine. C'est le cas
      // d'usage de l'ecran « parcourir », avant toute frappe de l'utilisateur.
      expect(erreurs({})).toEqual([]);
    });

    it('accepte les quatre criteres ensemble', () => {
      expect(
        erreurs({ q: 'creme', categoryId: UUID_VALIDE, source: 'ciqual', limit: 20, offset: 40 }),
      ).toEqual([]);
    });

    it('convertit « limit » et « offset » recus en CHAINES', () => {
      // Le cas reel : dans « ?limit=20&offset=40 », les deux valeurs sont des
      // chaines. Sans conversion implicite, @IsInt() les refuserait.
      const instance = plainToInstance(
        SearchFoodDto,
        { limit: '20', offset: '40' },
        { enableImplicitConversion: true },
      );

      expect(validateSync(instance, OPTIONS)).toEqual([]);
      expect(instance.limit).toBe(20);
      expect(instance.offset).toBe(40);
    });
  });

  // ==========================================================================
  describe('q — terme recherche', () => {
    it.each([RECHERCHE_LONGUEUR_MIN, RECHERCHE_LONGUEUR_APPROCHANTE, RECHERCHE_LONGUEUR_MAX])(
      'accepte un terme de %i caracteres',
      (longueur) => {
        expect(erreurs({ q: 'a'.repeat(longueur) })).toEqual([]);
      },
    );

    it(`refuse un terme de ${String(RECHERCHE_LONGUEUR_MIN - 1)} caractere`, () => {
      // Un trigramme fait trois caracteres : sous deux caracteres, l'index
      // trigramme ne peut pas servir et chaque frappe declencherait un parcours
      // complet de la table.
      expect(erreurs({ q: 'a'.repeat(RECHERCHE_LONGUEUR_MIN - 1) })).toEqual(['q']);
    });

    it('refuse un terme VIDE', () => {
      // Distinct du cas « critere absent » : « ?q= » exprime une intention de
      // recherche sans contenu, et doit etre signale plutot que silencieusement
      // ignore.
      expect(erreurs({ q: '' })).toEqual(['q']);
    });

    it(`refuse un terme de ${String(RECHERCHE_LONGUEUR_MAX + 1)} caracteres`, () => {
      expect(erreurs({ q: 'a'.repeat(RECHERCHE_LONGUEUR_MAX + 1) })).toEqual(['q']);
    });
  });

  // ==========================================================================
  describe('categoryId — filtre par categorie', () => {
    it('accepte un UUID', () => {
      expect(erreurs({ categoryId: UUID_VALIDE })).toEqual([]);
    });

    it('refuse un identifiant mal forme', () => {
      // Sans @IsUUID(), la valeur atteindrait PostgreSQL et produirait une 500
      // (SQLSTATE 22P02) la ou un 400 est la bonne reponse.
      expect(erreurs({ categoryId: 'pas-un-uuid' })).toEqual(['categoryId']);
    });
  });

  // ==========================================================================
  describe('source — filtre par referentiel', () => {
    it('accepte une source de 50 caracteres', () => {
      expect(erreurs({ source: 'a'.repeat(50) })).toEqual([]);
    });

    it('refuse une source de 51 caracteres', () => {
      expect(erreurs({ source: 'a'.repeat(51) })).toEqual(['source']);
    });
  });

  // ==========================================================================
  describe('limit — taille de page', () => {
    it.each([1, PAGE_TAILLE_MAX])('accepte limit=%i', (limit) => {
      expect(erreurs({ limit })).toEqual([]);
    });

    it('refuse limit=0', () => {
      // Une page vide n'est pas une demande exprimable : elle ne distingue pas
      // « aucun resultat » de « je n'en veux aucun ».
      expect(erreurs({ limit: 0 })).toEqual(['limit']);
    });

    it(`refuse limit=${String(PAGE_TAILLE_MAX + 1)}`, () => {
      // Le plafond est la raison d'etre de ce champ : sans lui, un client
      // pourrait demander le catalogue entier en une requete.
      expect(erreurs({ limit: PAGE_TAILLE_MAX + 1 })).toEqual(['limit']);
    });

    it('refuse une limite decimale', () => {
      expect(erreurs({ limit: 1.5 })).toEqual(['limit']);
    });

    it('refuse une limite non numerique', () => {
      expect(erreurs({ limit: 'beaucoup' })).toEqual(['limit']);
    });
  });

  // ==========================================================================
  describe('offset — decalage', () => {
    it('accepte offset=0', () => {
      expect(erreurs({ offset: 0 })).toEqual([]);
    });

    it('refuse un decalage negatif', () => {
      expect(erreurs({ offset: -1 })).toEqual(['offset']);
    });

    it('refuse un decalage decimal', () => {
      expect(erreurs({ offset: 2.5 })).toEqual(['offset']);
    });
  });

  // ==========================================================================
  describe('champs inattendus', () => {
    it('refuse un critere inconnu', () => {
      // `forbidNonWhitelisted` transforme une faute de frappe du client en 400
      // explicite, au lieu d'un filtre silencieusement ignore - le pire des
      // comportements pour une recherche, puisque le client croirait avoir
      // filtre.
      expect(erreurs({ categorie: UUID_VALIDE })).toEqual(['categorie']);
    });

    it('refuse « page », nom plausible mais absent du contrat', () => {
      expect(erreurs({ page: 2 })).toEqual(['page']);
    });
  });
});
