import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';

import { FoodCategory } from './entities/food-category.entity.js';

/** Une categorie a importer. */
export interface CategorieAImporter {
  readonly name: string;
  readonly description?: string | null;
}

/** Un allergene declare par une fiche. */
export interface AllergeneAImporter {
  /** Code de la reference : `milk`, `gluten`... Voir la table `allergens`. */
  readonly code: string;
  readonly presence: 'contains' | 'may_contain';
}

/** Un aliment a importer. Les valeurs sont des CHAINES (voir D-012). */
export interface AlimentAImporter {
  readonly name: string;
  readonly categoryName: string;
  readonly source: string;
  readonly caloriesPer100g: string;
  readonly proteinsPer100g: string;
  readonly carbohydratesPer100g: string;
  readonly fatsPer100g: string;
  /**
   * Fibres pour 100 g. **Facultatif** depuis le 2026-12-11.
   *
   * Absent ou `null`, la colonne reste `NULL` en base, et l'API repond « non
   * renseignee ». Mesure : Open Food Facts ne porte pas la fibre pour 60 % des
   * produits, et rejeter ces fiches perdrait leurs calories, leurs
   * macronutriments et surtout leurs ALLERGENES pour une seule valeur
   * manquante.
   */
  readonly fiberPer100g?: string | null;
  readonly description?: string | null;

  /**
   * Les allergenes declares par la fiche. Facultatif.
   *
   * ## TROIS SITUATIONS, ET ELLES NE SE CONFONDENT PAS
   *
   * | Dans le fichier | Effet en base |
   * |---|---|
   * | champ absent | la composition n'est **pas touchee** : une fiche deja renseignee le reste, une fiche inconnue le reste aussi |
   * | `[]` avec `allergensReviewed: true` | la fiche est marquee **verifiee sans allergene declare** |
   * | une liste | les lignes sont remplacees, et la fiche marquee verifiee |
   *
   * La deuxieme ligne est celle qui demande de la rigueur : affirmer
   * « aucun allergene » est une affirmation forte. Elle n'est ecrite que si
   * le fichier la porte explicitement.
   */
  readonly allergens?: readonly AllergeneAImporter[];

  /**
   * Vrai quand la composition a REELLEMENT ete consultee a la source.
   *
   * Sans ce drapeau, une liste vide serait ambigue - « rien a declarer » ou
   * « pas regarde » - et l'API repondrait « aucun allergene » pour une fiche
   * que personne n'a verifiee. C'est exactement la fausse assurance que le §9
   * interdit.
   */
  readonly allergensReviewed?: boolean;
}

/** Contenu attendu du fichier d'import. */
export interface CatalogueAImporter {
  readonly categories: readonly CategorieAImporter[];
  readonly items: readonly AlimentAImporter[];
}

/** Ce que l'import a fait, pour le journal et pour les tests. */
export interface ResultatImport {
  readonly categoriesCreees: number;
  readonly categoriesExistantes: number;
  readonly alimentsCrees: number;
  readonly alimentsMisAJour: number;
  /** Fiches dont la composition en allergenes a ete ecrite. */
  readonly compositionsEcrites: number;
  /** Lignes d'allergene creees, toutes fiches confondues. */
  readonly allergenesLies: number;
}

/**
 * Import du catalogue alimentaire.
 *
 * ## POURQUOI L'ECRITURE NE PASSE PAS PAR L'API
 *
 * `food_categories` et `food_items` sont les premieres tables du projet qui
 * n'appartiennent a personne. Elles sont partagees par TOUS les utilisateurs :
 * la fiche « Riz blanc » est la meme pour chacun.
 *
 * Il n'existe aucun systeme de role dans le projet - `users` n'a pas de colonne
 * de role. Ouvrir une route `POST /food/items` a tout compte authentifie
 * laisserait donc n'importe quel utilisateur modifier les calories d'un aliment
 * pour tout le monde, et fausser silencieusement les resumes nutritionnels de
 * l'etape 11. Entre livrer une route dangereuse et livrer un import en ligne de
 * commande, le second est le seul choix defendable tant que la question du role
 * n'est pas tranchee. Voir D-017.
 *
 * ## LES VALEURS NUTRITIONNELLES NE SONT JAMAIS INVENTEES
 *
 * Ce service n'embarque **aucune donnee**. Il lit un fichier fourni par le
 * responsable du projet - un export CIQUAL, USDA, ou une saisie assumee comme
 * telle. Livrer un catalogue pre-rempli de valeurs plausibles mais inventees
 * serait presenter des donnees fabriquees comme des donnees de reference, dans
 * une application de sante.
 *
 * ## IDEMPOTENCE
 *
 * Relancer l'import avec le meme fichier ne cree pas de doublon et ne change
 * rien d'autre que les valeurs. C'est indispensable : un referentiel se met a
 * jour, et l'import doit pouvoir etre rejoue.
 */
@Injectable()
export class CatalogueImportService {
  private readonly logger = new Logger(CatalogueImportService.name);

  constructor(
    @InjectRepository(FoodCategory)
    private readonly categories: Repository<FoodCategory>,
  ) {}

  /**
   * Importe un catalogue.
   *
   * @param catalogue categories et aliments a importer
   * @returns le detail de ce qui a ete cree ou mis a jour
   * @throws {Error} un aliment reference une categorie absente du fichier et
   *   de la base
   *
   * ## TOUT OU RIEN
   *
   * L'ensemble est fait dans UNE transaction. Un fichier a moitie importe
   * laisserait un catalogue incoherent - des aliments rattaches a des
   * categories creees, d'autres non - et il serait impossible de savoir ou
   * l'import s'est arrete. Mieux vaut un echec net et un fichier a corriger.
   */
  public async importer(catalogue: CatalogueAImporter): Promise<ResultatImport> {
    return this.categories.manager.transaction(async (manager) => {
      // La reference des allergenes est lue UNE SEULE FOIS, et non a chaque
      // ligne de composition. Sans cette carte, un import de mille fiches
      // declarant trois allergenes chacune faisait trois mille requetes de
      // lecture pour quatorze lignes de reference qui ne changent pas.
      const allergenesParCode = await this.lireLaReference(manager);
      let categoriesCreees = 0;
      let categoriesExistantes = 0;

      for (const categorie of catalogue.categories) {
        // `ON CONFLICT DO NOTHING` renvoie zero ligne si elle existait deja :
        // c'est ainsi qu'on distingue creation et existence sans faire une
        // lecture prealable, donc sans fenetre de concurrence.
        const creees = await manager.query<{ id: string }[]>(
          `INSERT INTO food_categories (name, description)
                VALUES ($1, $2)
           ON CONFLICT (name) DO NOTHING
             RETURNING id`,
          [categorie.name, categorie.description ?? null],
        );

        if (creees.length > 0) {
          categoriesCreees += 1;
        } else {
          categoriesExistantes += 1;
        }
      }

      let alimentsCrees = 0;
      let alimentsMisAJour = 0;
      let compositionsEcrites = 0;
      let allergenesLies = 0;

      for (const aliment of catalogue.items) {
        const categorie = await manager.query<{ id: string }[]>(
          `SELECT id FROM food_categories WHERE name = $1`,
          [aliment.categoryName],
        );
        const categoryId = categorie[0]?.id;

        if (categoryId === undefined) {
          // Echec explicite plutot que creation d'une categorie implicite : une
          // faute de frappe dans le fichier creerait sinon une categorie
          // fantome, et l'aliment serait introuvable sous le bon filtre.
          throw new Error(
            `L'aliment « ${aliment.name} » reference la categorie « ${aliment.categoryName} », ` +
              `qui n'existe ni dans le fichier ni en base.`,
          );
        }

        // La cible du conflit est l'INDEX SUR EXPRESSION
        // `(lower(name), lower(source))`, et non des colonnes : c'est pourquoi
        // cette requete est ecrite a la main. `Repository.upsert` de TypeORM ne
        // sait designer que des colonnes, et echouerait ici.
        const resultat = await manager.query<{ cree: boolean }[]>(
          `INSERT INTO food_items
             (category_id, name, description, source,
              calories_per_100g, proteins_per_100g, carbohydrates_per_100g,
              fats_per_100g, fiber_per_100g)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (lower(name), lower(source)) DO UPDATE SET
              category_id            = EXCLUDED.category_id,
              description            = EXCLUDED.description,
              calories_per_100g      = EXCLUDED.calories_per_100g,
              proteins_per_100g      = EXCLUDED.proteins_per_100g,
              carbohydrates_per_100g = EXCLUDED.carbohydrates_per_100g,
              fats_per_100g          = EXCLUDED.fats_per_100g,
              fiber_per_100g         = EXCLUDED.fiber_per_100g,
              updated_at             = now()
           RETURNING (xmax = 0) AS cree`,
          [
            categoryId,
            aliment.name,
            aliment.description ?? null,
            aliment.source,
            aliment.caloriesPer100g,
            aliment.proteinsPer100g,
            aliment.carbohydratesPer100g,
            aliment.fatsPer100g,
            aliment.fiberPer100g ?? null,
          ],
        );

        // `xmax = 0` distingue une insertion d'une mise a jour : PostgreSQL
        // laisse `xmax` a zero sur une ligne nouvellement inseree, et y met
        // l'identifiant de transaction quand la ligne a ete remplacee. C'est le
        // seul moyen de le savoir en une requete.
        if (resultat[0]?.cree === true) {
          alimentsCrees += 1;
        } else {
          alimentsMisAJour += 1;
        }

        if (aliment.allergens !== undefined || aliment.allergensReviewed === true) {
          const lies = await this.ecrireComposition(manager, aliment, allergenesParCode);
          compositionsEcrites += 1;
          allergenesLies += lies;
        }
      }

      const resultat = {
        categoriesCreees,
        categoriesExistantes,
        alimentsCrees,
        alimentsMisAJour,
        compositionsEcrites,
        allergenesLies,
      };
      this.logger.log(
        `Import du catalogue : ${String(categoriesCreees)} categorie(s) creee(s), ` +
          `${String(categoriesExistantes)} deja presente(s), ` +
          `${String(alimentsCrees)} aliment(s) cree(s), ` +
          `${String(alimentsMisAJour)} mis a jour, ` +
          `${String(compositionsEcrites)} composition(s) renseignee(s) ` +
          `pour ${String(allergenesLies)} allergene(s) lie(s).`,
      );
      return resultat;
    });
  }

  /**
   * Lit la reference des allergenes, une fois pour tout l'import.
   *
   * @param manager transaction en cours
   * @returns le code de chaque allergene, vers son identifiant
   *
   * Quatorze lignes, semees par la migration et qui ne changent pas pendant un
   * import : les relire a chaque ligne de composition serait du gaspillage
   * proportionnel a la taille du fichier.
   */
  private async lireLaReference(manager: EntityManager): Promise<Map<string, string>> {
    const lignes = await manager.query<{ id: string; code: string }[]>(
      `SELECT id, code FROM allergens`,
    );

    return new Map(lignes.map((ligne) => [ligne.code, ligne.id]));
  }

  /**
   * Ecrit la composition en allergenes d'une fiche.
   *
   * @param manager transaction en cours - la composition et la fiche doivent
   *   etre ecrites ensemble, ou pas du tout
   * @param aliment la fiche et ses allergenes declares
   * @returns le nombre de lignes d'allergene creees
   * @throws {Error} si un code d'allergene est inconnu de la reference
   *
   * ## REMPLACER, ET NON COMPLETER
   *
   * Les lignes existantes sont supprimees avant d'ecrire les nouvelles. C'est
   * la seule facon de refleter un RETRAIT : si une source corrige une fiche en
   * retirant « fruits a coque », completer laisserait l'allergene en place et
   * l'alerte continuerait a se declencher. Une alerte fausse apprend a
   * l'utilisateur a les ignorer.
   *
   * ## UN CODE INCONNU ARRETE L'IMPORT
   *
   * Et n'est pas ignore en silence. Un fichier qui ecrirait `lactose` au lieu
   * de `milk` passerait sinon sans bruit, et la fiche serait marquee
   * « verifiee » avec un allergene en moins - le pire des deux mondes : une
   * affirmation de verification, sans l'alerte.
   */
  private async ecrireComposition(
    manager: EntityManager,
    aliment: AlimentAImporter,
    allergenesParCode: Map<string, string>,
  ): Promise<number> {
    const fiches = await manager.query<{ id: string }[]>(
      `SELECT id FROM food_items WHERE lower(name) = lower($1) AND lower(source) = lower($2)`,
      [aliment.name, aliment.source],
    );

    const foodItemId = fiches[0]?.id;
    if (foodItemId === undefined) {
      throw new Error(`Fiche « ${aliment.name} » introuvable apres son propre import.`);
    }

    await manager.query(`DELETE FROM food_item_allergens WHERE food_item_id = $1`, [foodItemId]);

    let lies = 0;

    for (const allergene of aliment.allergens ?? []) {
      const allergenId = allergenesParCode.get(allergene.code);

      if (allergenId === undefined) {
        throw new Error(
          `L'aliment « ${aliment.name} » declare l'allergene « ${allergene.code} », ` +
            `qui n'existe pas dans la table de reference. Codes attendus : ceux du ` +
            `reglement (UE) 1169/2011, voir la migration « Allergenes ».`,
        );
      }

      await manager.query(
        `INSERT INTO food_item_allergens (food_item_id, allergen_id, presence, source)
              VALUES ($1, $2, $3::allergen_presence, $4)`,
        [foodItemId, allergenId, allergene.presence, aliment.source],
      );
      lies += 1;
    }

    // La date de verification n'est posee QU'ICI, et seulement si le fichier
    // l'affirme. C'est elle qui autorise l'API a dire « aucun allergene
    // declare » plutot que « composition inconnue ».
    if (aliment.allergensReviewed === true) {
      await manager.query(`UPDATE food_items SET allergens_reviewed_at = now() WHERE id = $1`, [
        foodItemId,
      ]);
    }

    return lies;
  }
}
