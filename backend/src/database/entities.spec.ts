import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { getMetadataArgsStorage } from 'typeorm';

import { ENTITIES } from './entities.js';
import { MIGRATIONS } from './migrations.js';

/**
 * Garde-fous sur les listes explicites d'entites et de migrations.
 *
 * ROLE
 * Une liste ecrite a la main peut etre incomplete. Ces tests remplacent la
 * seule chose qu'un chemin avec jokers apportait : la certitude qu'aucun
 * fichier n'est oublie. Ils comparent la liste au contenu REEL du repertoire
 * des modules.
 */
describe('Liste des entites', () => {
  /** Table declaree par chaque entite, lue dans les metadonnees TypeORM. */
  function tablesDeclarees(): string[] {
    const cibles = new Set<unknown>(ENTITIES);
    return getMetadataArgsStorage()
      .tables.filter((table) => cibles.has(table.target))
      .map((table) => table.name ?? '')
      .sort();
  }

  it('contient les 20 tables du cahier des charges, plus trois ajoutees', () => {
    // 20 tables imposees par le §5, et trois ajoutees, chacune avec l'accord
    // du proprietaire du projet :
    //   - refresh_tokens        (etape 4, D-015)
    //   - allergens             (correction des allergenes, D-025)
    //   - food_item_allergens   (idem)
    //
    // Ce test fait du nombre total une decision visible : ajouter une table le
    // fait echouer, ce qui force a documenter l'ajout.
    expect(ENTITIES).toHaveLength(23);
  });

  it('ne contient aucun doublon', () => {
    expect(new Set(ENTITIES).size).toBe(ENTITIES.length);
  });

  it('declare 23 noms de table distincts', () => {
    const tables = tablesDeclarees();

    expect(tables).toHaveLength(23);
    expect(new Set(tables).size).toBe(23);
  });

  it('declare exactement les 20 tables officielles et les trois ajoutees', () => {
    expect(tablesDeclarees()).toEqual(
      [
        'activities',
        'activity_sessions',
        'ai_analyses',
        'allergens',
        'daily_summaries',
        'detected_foods',
        'food_categories',
        'food_item_allergens',
        'food_items',
        'meal_images',
        'meal_items',
        'meals',
        'notifications',
        'recommendations',
        'refresh_tokens',
        'user_allergies',
        'user_consents',
        'user_goals',
        'user_profiles',
        'user_settings',
        'users',
        'water_intake',
        'weight_records',
      ].sort(),
    );
  });

  it("n'oublie aucun fichier .entity.ts du repertoire des modules", async () => {
    // C'est LE test qui protege contre une entite ecrite mais jamais
    // enregistree : elle existerait dans les sources, compilerait, et serait
    // simplement inconnue de TypeORM. Le defaut ne se verrait qu'au premier
    // appel de repository.
    const racine = fileURLToPath(new URL('../modules', import.meta.url));
    const entrees = await readdir(racine, { recursive: true, withFileTypes: true });
    const fichiers = entrees
      .filter((entree) => entree.isFile() && entree.name.endsWith('.entity.ts'))
      .map((entree) => entree.name)
      .sort();

    expect(fichiers).toHaveLength(ENTITIES.length);
  });
});

describe('Liste des migrations', () => {
  it('contient les six migrations attendues', () => {
    // Ecrit avec 2 a l'etape 4. L'etape 6 ajoute `CatalogueRecherche`, qui
    // corrige l'unicite de la source et rend la recherche insensible aux
    // accents. La correction des allergenes ajoute `Allergenes`. Le compte est
    // etendu explicitement, de sorte qu'une migration ajoutee sans etre
    // declaree dans `MIGRATIONS` fasse toujours echouer ce test - c'est tout
    // son objet. `FibreFacultative` l'a porte de quatre a cinq.
    expect(MIGRATIONS).toHaveLength(6);
  });

  it("le nom de classe de chaque migration porte l'horodatage du fichier", () => {
    // TypeORM deduit l'ordre d'application de l'horodatage present dans le nom
    // de la classe. Un nom sans horodatage casse l'ordonnancement.
    for (const migration of MIGRATIONS) {
      expect(migration.name).toMatch(/\d{13}$/);
    }
  });
});
