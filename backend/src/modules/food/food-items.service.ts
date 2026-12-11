import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type SelectQueryBuilder } from 'typeorm';

import { echapperMotifLike } from '../../common/like.js';

import type { FoodItemDto, FoodSearchPageDto } from './dto/food-item.dto.js';
import {
  PAGE_TAILLE_DEFAUT,
  RECHERCHE_LONGUEUR_APPROCHANTE,
  type SearchFoodDto,
} from './dto/search-food.dto.js';
import { FoodItem } from './entities/food-item.entity.js';

/** Une ligne brute du catalogue, telle que la requete la renvoie. */
interface LigneBrute {
  id: string;
  name: string;
  description: string | null;
  category_id: string;
  category_name: string;
  source: string;
  calories_per_100g: string;
  proteins_per_100g: string;
  carbohydrates_per_100g: string;
  fats_per_100g: string;
  fiber_per_100g: string | null;
}

/**
 * Catalogue alimentaire : lecture et recherche.
 *
 * ROLE DE CETTE CLASSE
 * Repondre a la question « quel aliment correspond a ce que l'utilisateur
 * tape ? », et renvoyer les valeurs nutritionnelles d'un aliment choisi.
 *
 * ## LA RECHERCHE, EN DETAIL
 *
 * Trois exigences, qui ne se satisfont pas de la meme technique :
 *
 * | Attente de l'utilisateur | Technique |
 * |---|---|
 * | « poulet » trouve « Poulet roti » | `ILIKE '%...%'` |
 * | « creme » trouve « Crème fraiche » | `sans_accent(...)` des deux cotes |
 * | « poullet » trouve « Poulet roti » | operateur `%>` de pg_trgm |
 * | « galete » trouve « Galette de riz souffle » | idem, voir plus bas |
 *
 * ### Pourquoi les accents sont traites par la BASE et non en TypeScript
 *
 * Replier les accents cote serveur obligerait a charger toute la table pour
 * comparer, puisque la base ne saurait pas filtrer. L'index
 * `GIN (sans_accent(name) gin_trgm_ops)` permet au contraire a PostgreSQL de
 * filtrer avant de renvoyer quoi que ce soit. L'expression du filtre doit donc
 * etre EXACTEMENT celle de l'index - `sans_accent(name)` - sinon l'index est
 * ignore et la requete degenere en parcours complet.
 *
 * ### Pourquoi `%>` (word_similarity) et non `%` (similarity)
 *
 * `%` compare le terme au nom ENTIER : plus le nom est long, plus le score est
 * dilue, donc une faute de frappe sur un nom long n'est jamais rattrapee.
 * Mesure faite sur la base de developpement :
 *
 * ```
 *                        similarity  word_similarity
 * « galete » -> « Galette de riz souffle »   0,25 (non)   0,71 (oui)
 * ```
 *
 * `%>` compare le terme a la MEILLEURE SUITE DE MOTS du nom, ce qui neutralise
 * la longueur du reste. Sur les termes essayes, il trouve tout ce que `%`
 * trouvait, et en plus « galete » et « cremme ». Les deux operateurs se servent
 * du meme index `gin_trgm_ops` - verifie par `EXPLAIN` - donc ce choix ne coute
 * rien en performance. Son seuil est `pg_trgm.word_similarity_threshold`
 * (0,6 par defaut), distinct de celui de `%` (0,3).
 *
 * `word_similarity` est ASYMETRIQUE : le terme cherche va en premier argument,
 * le nom en second. L'operateur `%>` place au contraire la colonne a gauche,
 * forme necessaire pour que l'expression corresponde a celle de l'index.
 *
 * ### Pourquoi la recherche approchante n'est activee qu'a partir de 4 lettres
 *
 * La comparaison porte sur des trigrammes. Sur un terme court, la proportion de
 * trigrammes partages devient trompeuse : « ris » serait juge proche de
 * dizaines d'aliments sans rapport. En dessous de quatre caracteres, seule la
 * correspondance par fragment s'applique - plus stricte, et previsible.
 *
 * ### Le tri est fait par la base, en QUATRE RANGS
 *
 * Trier sur le seul `similarity()` donne un resultat trompeur, constate en
 * interrogeant l'API : ce score compare des proportions de trigrammes
 * partages, donc il favorise mecaniquement les noms COURTS. Un aliment dont le
 * nom commence exactement par le terme recherche pouvait ainsi se retrouver
 * derriere un nom plus court qui ne le contenait qu'au milieu.
 *
 * Les resultats sont donc ranges par rang, puis par score :
 *
 * | Rang | Cas | Exemple pour « riz » |
 * |---|---|---|
 * | 0 | le nom EST le terme | « Riz » |
 * | 1 | le nom COMMENCE par le terme | « Riz blanc cuit » |
 * | 2 | le nom CONTIENT le terme | « Galette de riz » |
 * | 3 | approchant seulement | « Ris de veau » |
 *
 * C'est ce qu'un utilisateur attend : ce qu'il a commence a taper d'abord. Le
 * score ne sert plus qu'a ordonner l'interieur d'un rang, et le nom tranche les
 * egalites - sans quoi deux aliments de meme score sortiraient dans un ordre
 * non defini, et la pagination pourrait afficher deux fois la meme ligne ou en
 * sauter une.
 */
/** Ligne rendue par le rapprochement d'etiquette. `score` et `ex_aequo`
 *  arrivent en chaines : PostgreSQL rend `numeric` et `bigint` ainsi. */
interface LigneRapprochement {
  readonly id: string;
  readonly name: string;
  readonly score: string;
  readonly ex_aequo: string;
}

@Injectable()
export class FoodItemsService {
  constructor(
    @InjectRepository(FoodItem)
    private readonly items: Repository<FoodItem>,
  ) {}

  /**
   * Rapproche une etiquette produite par le moteur d'analyse d'une fiche du
   * catalogue (etape 8).
   *
   * @param etiquette ce que le moteur a nomme, dans SON vocabulaire
   * @returns la fiche rapprochee, ou `null` si aucune ou si c'est ambigu
   *
   * ## POURQUOI CE N'EST PAS LA MEME CHOSE QUE `search`
   *
   * `search` sert un humain qui tape : elle propose une liste, et l'humain
   * choisit. Ici personne ne choisit - le resultat est ecrit dans
   * `detected_foods.food_item_id`. Une liste ne convient donc pas : il faut une
   * reponse unique, ou aucune.
   *
   * ## LA REGLE : AMBIGU VAUT « AUCUN »
   *
   * Mesure faite en SQL sur le catalogue d'exemple : `word_similarity` rend
   * **1,000** des que l'etiquette est un mot entier du nom de la fiche. C'est
   * tres bien pour « poulet » -> « Poulet roti », qui est le seul a 1,000.
   *
   * Mais « riz » vaut **1,000 pour « Riz blanc cuit » ET « Riz au lait »**. Les
   * deux ne se valent pas du tout : 130 kcal pour l'un, 120 kcal pour un
   * dessert sucre. Prendre le premier des deux - par ordre alphabetique, ou par
   * ordre d'insertion - rattacherait une detection de riz a un entremets, sans
   * que rien ne signale le choix arbitraire.
   *
   * Quand plusieurs fiches atteignent le meilleur score, aucune n'est retenue.
   * Le §7 demande d'associer au catalogue « lorsque cela est possible » : ce
   * n'est justement pas possible ici, et l'utilisateur tranchera a la
   * confirmation. Le nom detecte, lui, est toujours conserve.
   *
   * ## POURQUOI LE RAPPROCHEMENT APPROCHANT EST ACCEPTABLE ICI
   *
   * Un rapprochement approximatif qui se tromperait de fiche donnerait de
   * fausses calories - sauf que ce lien n'est qu'une **suggestion** : rien
   * n'entre dans `meal_items` sans que l'utilisateur ait confirme un
   * `foodItemId` explicite. C'est cette confirmation obligatoire qui rend la
   * tolerance aux fautes sans danger ici.
   */
  public async rapprocherEtiquette(
    etiquette: string,
  ): Promise<{ id: string; name: string } | null> {
    const normalisee = etiquette.trim();

    if (normalisee.length === 0) {
      return null;
    }

    // Tout se calcule en SQL, y compris la comparaison des scores : comparer
    // deux flottants en JavaScript pour decider d'une egalite serait fragile.
    // `round(...::numeric, 3)` rend la comparaison exacte et deterministe.
    //
    // La forme `sans_accent(f.name) %> sans_accent($1)` compte : l'operateur
    // `%>` attend l'expression INDEXEE a gauche, et vaut
    // `word_similarity($1, name) > seuil`. Ecrite dans l'autre sens, la
    // requete mesure l'inverse et n'utilise plus l'index GIN - verifie par
    // EXPLAIN.
    const lignes = await this.items.manager.query<LigneRapprochement[]>(
      `WITH scores AS (
           SELECT f.id,
                  f.name,
                  round(word_similarity(sans_accent($1), sans_accent(f.name))::numeric, 3) AS score
             FROM food_items f
            WHERE sans_accent(f.name) %> sans_accent($1)
       ), meilleur AS (
           SELECT max(score) AS score FROM scores
       )
       SELECT s.id,
              s.name,
              s.score::text AS score,
              (SELECT count(*) FROM scores WHERE score = (SELECT score FROM meilleur)) AS ex_aequo
         FROM scores s
        WHERE s.score = (SELECT score FROM meilleur)
        ORDER BY s.name
        LIMIT 1`,
      [normalisee],
    );

    const ligne = lignes[0];

    if (ligne === undefined || Number(ligne.ex_aequo) !== 1) {
      return null;
    }

    return { id: ligne.id, name: ligne.name };
  }

  /**
   * Recherche dans le catalogue.
   *
   * @param dto criteres ; tous facultatifs
   * @returns une page de resultats, avec le nombre total
   *
   * Sans aucun critere, renvoie le catalogue par ordre alphabetique. C'est
   * voulu : l'application mobile affiche ainsi une liste parcourable avant que
   * l'utilisateur ait tape quoi que ce soit.
   *
   * Deux requetes sont envoyees : la page et le total. Le total est necessaire
   * au client pour savoir s'il reste des pages, et il ne peut pas etre deduit
   * de la page - une page pleine ne dit pas s'il en reste une autre.
   */
  public async search(dto: SearchFoodDto): Promise<FoodSearchPageDto> {
    const limit = dto.limit ?? PAGE_TAILLE_DEFAUT;
    const offset = dto.offset ?? 0;

    const requete = this.appliquerFiltres(this.baseSelection(), dto);
    this.appliquerTri(requete, dto.q);
    requete.limit(limit).offset(offset);

    const [lignes, total] = await Promise.all([
      requete.getRawMany<LigneBrute>(),
      this.appliquerFiltres(this.items.createQueryBuilder('f'), dto).getCount(),
    ]);

    return { items: lignes.map((ligne) => this.versDto(ligne)), total, limit, offset };
  }

  /**
   * Lit la fiche complete d'un aliment.
   *
   * @param id identifiant de l'aliment
   * @returns la fiche, valeurs nutritionnelles comprises
   * @throws {NotFoundException} aliment inexistant
   */
  public async read(id: string): Promise<FoodItemDto> {
    const ligne = await this.baseSelection().where('f.id = :id', { id }).getRawOne<LigneBrute>();

    if (ligne === undefined || ligne === null) {
      throw new NotFoundException("Cet aliment n'existe pas dans le catalogue.");
    }

    return this.versDto(ligne);
  }

  /**
   * Selection commune : l'aliment et le libelle de sa categorie.
   *
   * La jointure est INTERNE et non externe : `category_id` est `NOT NULL` avec
   * une cle etrangere, donc un aliment sans categorie ne peut pas exister. Une
   * jointure externe laisserait croire le contraire a la lecture du code.
   */
  private baseSelection(): SelectQueryBuilder<FoodItem> {
    return this.items
      .createQueryBuilder('f')
      .innerJoin('food_categories', 'c', 'c.id = f.category_id')
      .select([
        'f.id AS id',
        'f.name AS name',
        'f.description AS description',
        'f.category_id AS category_id',
        'c.name AS category_name',
        'f.source AS source',
        'f.calories_per_100g AS calories_per_100g',
        'f.proteins_per_100g AS proteins_per_100g',
        'f.carbohydrates_per_100g AS carbohydrates_per_100g',
        'f.fats_per_100g AS fats_per_100g',
        'f.fiber_per_100g AS fiber_per_100g',
      ]);
  }

  /**
   * Pose les trois filtres possibles.
   *
   * Appliquee a DEUX requetes - la page et le comptage - pour qu'elles ne
   * puissent pas diverger. Un total calcule avec des filtres differents de la
   * page serait un mensonge difficile a reperer.
   */
  private appliquerFiltres(
    requete: SelectQueryBuilder<FoodItem>,
    dto: SearchFoodDto,
  ): SelectQueryBuilder<FoodItem> {
    if (dto.q !== undefined) {
      const approchante = dto.q.length >= RECHERCHE_LONGUEUR_APPROCHANTE;

      // L'expression est exactement celle de l'index, sans quoi PostgreSQL ne
      // l'utiliserait pas.
      //
      // DEUX PARAMETRES POUR UN SEUL TERME, et ce n'est pas une maladresse :
      //
      //  - `:qMotif` est le terme ECHAPPE, pour `ILIKE`. Sans lui, `q=%%`
      //    renvoyait tout le catalogue - mesure faite sur 5 232 fiches. Un
      //    parametre lie protege de l'injection SQL, pas des metacaracteres
      //    de LIKE ;
      //  - `:q` est le terme BRUT, pour `%>`. Cet operateur compare des
      //    trigrammes : lui passer le motif echappe ferait compter les barres
      //    obliques comme des caracteres du mot.
      const parFragment = `sans_accent(f.name) ILIKE '%' || sans_accent(:qMotif) || '%' ESCAPE '\\'`;
      const parApproximation = `sans_accent(f.name) %> sans_accent(:q)`;

      requete.andWhere(approchante ? `(${parFragment} OR ${parApproximation})` : parFragment, {
        q: dto.q,
        qMotif: echapperMotifLike(dto.q),
      });
    }

    if (dto.categoryId !== undefined) {
      requete.andWhere('f.category_id = :categoryId', { categoryId: dto.categoryId });
    }

    if (dto.source !== undefined) {
      // Insensible a la casse, pour la meme raison que l'index unique l'est
      // devenu a l'etape 6 : « CIQUAL » et « ciqual » designent un seul
      // referentiel.
      requete.andWhere('lower(f.source) = lower(:source)', { source: dto.source });
    }

    return requete;
  }

  /**
   * Tri par rang puis par score quand un terme est fourni, alphabetique sinon.
   *
   * Le detail des quatre rangs est en tete de classe. Les expressions utilisent
   * `sans_accent` des deux cotes, comme le filtre : un rang calcule sur le nom
   * brut classerait « Pêche jaune » au rang 3 pour une recherche de « peche »,
   * alors que le filtre l'a retenu au rang 1.
   */
  private appliquerTri(requete: SelectQueryBuilder<FoodItem>, q: string | undefined): void {
    if (q === undefined) {
      requete.orderBy('f.name', 'ASC');
      return;
    }

    const nom = `lower(sans_accent(f.name))`;
    // Egalite stricte : le terme BRUT, aucun motif n'intervient.
    const terme = `lower(sans_accent(:qTri))`;
    // Les deux rangs suivants reposent sur LIKE : ils exigent le terme
    // ECHAPPE. Sans cela, un « % » dans le terme faisait tomber TOUTES les
    // fiches au rang 1, et l'ordre des resultats ne voulait plus rien dire.
    const motif = `lower(sans_accent(:qTriMotif))`;

    requete
      .orderBy(
        `CASE
           WHEN ${nom} = ${terme} THEN 0
           WHEN ${nom} LIKE ${motif} || '%' ESCAPE '\\' THEN 1
           WHEN ${nom} LIKE '%' || ${motif} || '%' ESCAPE '\\' THEN 2
           ELSE 3
         END`,
        'ASC',
      )
      // `word_similarity` compare des trigrammes : terme BRUT, ici encore.
      .addOrderBy(`word_similarity(sans_accent(:qTri), sans_accent(f.name))`, 'DESC')
      .addOrderBy('f.name', 'ASC')
      .setParameter('qTri', q)
      .setParameter('qTriMotif', echapperMotifLike(q));
  }

  /**
   * Construit la reponse champ par champ.
   *
   * Les cinq valeurs nutritionnelles sont recopiees **telles quelles**, en
   * chaines. Aucune conversion en `number` : c'est l'interdit de la decision
   * D-012, et le seul endroit du projet ou il serait tentant de l'enfreindre.
   */
  private versDto(ligne: LigneBrute): FoodItemDto {
    return {
      id: ligne.id,
      name: ligne.name,
      description: ligne.description,
      categoryId: ligne.category_id,
      categoryName: ligne.category_name,
      source: ligne.source,
      caloriesPer100g: ligne.calories_per_100g,
      proteinsPer100g: ligne.proteins_per_100g,
      carbohydratesPer100g: ligne.carbohydrates_per_100g,
      fatsPer100g: ligne.fats_per_100g,
      fiberPer100g: ligne.fiber_per_100g,
    };
  }
}
