import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager } from 'typeorm';
import { Repository } from 'typeorm';

import type { NumericString } from '../../database/numeric.js';
import {
  type AddMealItemDto,
  type MealItemDto,
  QUANTITE_G_MAX,
  type UpdateMealItemDto,
} from './dto/meal-item.dto.js';
import { MealItem } from './entities/meal-item.entity.js';
import { AllergenAlertsService } from '../food/allergen-alerts.service.js';
import { MealsService } from './meals.service.js';

/** Une ligne d'aliment telle que la requete de lecture la renvoie. */
interface LigneAliment {
  readonly id: string;
  readonly food_item_id: string;
  readonly food_item_name: string;
  readonly source: string;
  readonly quantity_g: NumericString;
  readonly calories: NumericString;
  readonly proteins: NumericString;
  readonly carbohydrates: NumericString;
  readonly fats: NumericString;
  readonly fiber: NumericString | null;
}

/**
 * Les cinq colonnes nutritionnelles, et la colonne du catalogue dont chacune
 * derive.
 *
 * Ecrire cette correspondance une seule fois evite le defaut le plus probable
 * de ce fichier : une formule recopiee cinq fois, dont l'une finit par viser la
 * mauvaise colonne source - par exemple les lipides calcules depuis les
 * glucides. L'erreur serait invisible a la relecture et fausserait toutes les
 * statistiques de l'etape 11.
 */
const COLONNES_NUTRITION = [
  ['calories', 'calories_per_100g'],
  ['proteins', 'proteins_per_100g'],
  ['carbohydrates', 'carbohydrates_per_100g'],
  ['fats', 'fats_per_100g'],
  ['fiber', 'fiber_per_100g'],
] as const;

/**
 * Aliments composant un repas : ajout, quantite, retrait.
 *
 * ## LE CALCUL NUTRITIONNEL EST FAIT PAR POSTGRESQL — C'EST LE COEUR DU FICHIER
 *
 * Le §7 du cahier des charges demande « Calcul nutritionnel ». La formule est
 * simple :
 *
 *     valeur = round(quantity_g / 100 * valeur_pour_100g, 2)
 *
 * Ce qui compte est **ou** elle est executee. Decision D-012 : dans la requete,
 * sur des `numeric`, jamais en TypeScript. Trois raisons, par ordre
 * d'importance :
 *
 *  1. **l'exactitude.** `numeric` est decimal, le `number` de JavaScript est un
 *     flottant binaire : `0.1 + 0.2 !== 0.3`. Ces valeurs sont ensuite
 *     cumulees par repas, puis par jour (etape 11) : une erreur d'arrondi
 *     introduite ici se propage a toutes les statistiques ;
 *  2. **l'atomicite.** L'INSERT lit la fiche du catalogue et ecrit la ligne
 *     dans la MEME requete. Lire la fiche, calculer en TypeScript, puis ecrire
 *     laisserait une fenetre pendant laquelle un import de catalogue (etape 6)
 *     pourrait changer la fiche : la ligne enregistree ne correspondrait alors
 *     ni a l'ancienne valeur ni a la nouvelle ;
 *  3. **l'absence de valeurs fournies par le client.** La route ne demande que
 *     l'identifiant de l'aliment et la quantite. Un client ne peut donc pas
 *     declarer 20 kcal pour 200 g de beurre.
 *
 * ## POURQUOI LES VALEURS SONT RECOPIEES, ET NON RECALCULEES A LA LECTURE
 *
 * On pourrait ne stocker que `quantity_g` et recalculer a chaque lecture depuis
 * le catalogue. Ce serait une erreur : le catalogue est **mutable** - l'import
 * de l'etape 6 met a jour les fiches. Un repas enregistre en janvier verrait
 * alors ses calories changer en mars parce qu'un referentiel a ete corrige.
 *
 * Les colonnes de `meal_items` figent donc ce qui a ete consomme, au moment ou
 * ce l'a ete. C'est la raison d'etre de ces cinq colonnes, posees a l'etape 3.
 */
@Injectable()
export class MealItemsService {
  constructor(
    @InjectRepository(MealItem)
    private readonly items: Repository<MealItem>,
    private readonly meals: MealsService,
    private readonly alertes: AllergenAlertsService,
  ) {}

  /**
   * Liste les aliments d'un repas.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @returns les aliments, du plus anciennement ajoute au plus recent
   * @throws {NotFoundException} si le repas n'existe pas ou appartient a autrui
   */
  public async list(userId: string, mealId: string): Promise<MealItemDto[]> {
    await this.meals.exigerRepasAccessible(userId, mealId);

    const lignes = await this.items.manager.query<LigneAliment[]>(
      `${this.selectionCommune()}
        WHERE mi.meal_id = $1
        ORDER BY mi.created_at, mi.id`,
      [mealId],
    );

    return this.avecAlertes(userId, lignes);
  }

  /**
   * Ajoute un aliment du catalogue au repas, avec sa quantite.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @param dto identifiant de l'aliment et quantite en grammes
   * @returns la ligne creee, valeurs nutritionnelles calculees comprises
   * @throws {NotFoundException} si le repas ou l'aliment n'existe pas
   * @throws {ConflictException} si le repas est fige
   * @throws {BadRequestException} si la quantite depasse la borne
   *
   * ## LE MEME ALIMENT PEUT ETRE AJOUTE DEUX FOIS, ET C'EST VOULU
   *
   * Aucune contrainte d'unicite sur `(meal_id, food_item_id)` - ni a l'etape 3,
   * ni ici. Ce n'est pas un oubli : deux portions distinctes du meme aliment
   * dans un repas sont une saisie legitime, et les fusionner d'office
   * empecherait l'utilisateur de corriger l'une sans l'autre. Un test
   * documente ce comportement pour qu'on ne le « corrige » pas plus tard.
   */
  public async add(userId: string, mealId: string, dto: AddMealItemDto): Promise<MealItemDto> {
    await this.meals.exigerRepasModifiable(userId, mealId);
    this.verifierQuantite(dto.quantityG);

    // L'INSERT ... SELECT lit la fiche du catalogue et ecrit la ligne en une
    // seule requete. Si l'aliment n'existe pas, le SELECT ne rend aucune ligne,
    // donc rien n'est insere et `RETURNING` est vide : c'est ainsi qu'on
    // distingue « aliment inconnu » sans lecture prealable.
    const calculs = COLONNES_NUTRITION.map(
      ([, source]) => `round($3::numeric / 100 * f.${source}, 2)`,
    ).join(',\n             ');

    const cibles = COLONNES_NUTRITION.map(([cible]) => cible).join(', ');

    const creees = await this.items.manager.query<{ id: string }[]>(
      `INSERT INTO meal_items
              (meal_id, food_item_id, quantity_g, ${cibles})
       SELECT $1, f.id, $3::numeric,
              ${calculs}
         FROM food_items f
        WHERE f.id = $2
      RETURNING id`,
      [mealId, dto.foodItemId, dto.quantityG],
    );

    const id = creees[0]?.id;
    if (id === undefined) {
      throw new NotFoundException(
        `Aucun aliment ${dto.foodItemId} dans le catalogue. Cherchez-le par ` +
          'GET /api/v1/food/items avant de l’ajouter.',
      );
    }

    return this.lireOuEchouer(userId, mealId, id);
  }

  /**
   * Insere plusieurs aliments d'un coup, dans une transaction fournie par
   * l'appelant (etape 8).
   *
   * @param manager gestionnaire de la transaction EN COURS, fourni par l'appelant
   * @param mealId repas destinataire
   * @param lignes couples (fiche du catalogue, quantite en grammes)
   * @returns le nombre de lignes creees
   * @throws {BadRequestException} si une quantite sort des bornes
   * @throws {NotFoundException} si une fiche du catalogue est inconnue
   *
   * ## POURQUOI CETTE METHODE PREND UN `EntityManager`
   *
   * Elle sert la confirmation d'une analyse IA, qui doit faire deux choses de
   * facon indivisible : ecrire les lignes confirmees, et figer le repas en
   * `confirmed`. Si les lignes etaient ecrites puis le statut echouait, le
   * repas resterait modifiable avec des lignes deja comptees ; dans l'autre
   * sens, un repas serait confirme et vide.
   *
   * La transaction appartient donc a l'appelant, et cette methode s'y inscrit.
   * Faire l'inverse - ouvrir la transaction ici - obligerait a y faire entrer
   * le changement de statut, c'est-a-dire a ramener dans ce fichier une
   * responsabilite qui n'est pas la sienne.
   *
   * ## POURQUOI PAS UNE BOUCLE SUR `add`
   *
   * `add` verifie les droits a chaque appel et fait un aller-retour par ligne.
   * Pour cinquante lignes confirmees d'un coup, cela ferait cent requetes et
   * cinquante verifications du meme repas. La verification est faite une fois
   * par l'appelant, et l'insertion tient en une requete.
   *
   * La formule nutritionnelle reste celle de `COLONNES_NUTRITION`, la meme
   * qu'ailleurs dans ce fichier : elle n'est ecrite qu'une fois, pour qu'aucune
   * copie ne puisse viser la mauvaise colonne source.
   */
  public async addManyInTransaction(
    manager: EntityManager,
    mealId: string,
    lignes: readonly { readonly foodItemId: string; readonly quantityG: string }[],
  ): Promise<number> {
    for (const ligne of lignes) {
      this.verifierQuantite(ligne.quantityG);
    }

    const calculs = COLONNES_NUTRITION.map(
      ([, source]) => `round(d.quantite::numeric / 100 * f.${source}, 2)`,
    ).join(',\n             ');

    const cibles = COLONNES_NUTRITION.map(([cible]) => cible).join(', ');

    // `unnest` de deux tableaux paralleles plutot qu'un VALUES construit par
    // concatenation : le nombre de parametres reste de deux quelle que soit la
    // longueur de la liste, et aucune valeur ne traverse le SQL en clair.
    const creees = await manager.query<{ id: string }[]>(
      `INSERT INTO meal_items
              (meal_id, food_item_id, quantity_g, ${cibles})
       SELECT $1, f.id, d.quantite::numeric,
              ${calculs}
         FROM unnest($2::uuid[], $3::text[]) AS d(aliment, quantite)
         JOIN food_items f ON f.id = d.aliment
      RETURNING id`,
      [mealId, lignes.map((l) => l.foodItemId), lignes.map((l) => l.quantityG)],
    );

    // Moins de lignes inserees que demandees : au moins une fiche du catalogue
    // n'existe pas. La jointure l'a silencieusement ecartee, et sans ce
    // controle le repas serait confirme avec des aliments manquants.
    if (creees.length !== lignes.length) {
      throw new NotFoundException(
        `Sur ${String(lignes.length)} aliment(s) confirme(s), ${String(creees.length)} ` +
          'seulement existent dans le catalogue. Aucun n’a ete enregistre.',
      );
    }

    return creees.length;
  }

  /**
   * Change la quantite d'un aliment deja present, et recalcule ses valeurs.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @param itemId identifiant de la ligne a modifier
   * @param dto nouvelle quantite
   * @returns la ligne modifiee
   * @throws {NotFoundException} si le repas ou la ligne n'existe pas
   * @throws {ConflictException} si le repas est fige
   * @throws {BadRequestException} si la quantite depasse la borne
   *
   * Le recalcul repart de la fiche du catalogue, PAS de l'ancienne valeur
   * ajustee proportionnellement. Un ajustement repete derive ; un recalcul
   * depuis la source, non. Et le `WHERE` porte sur `(id, meal_id)` : une ligne
   * d'un autre repas ne peut pas etre atteinte en changeant l'identifiant dans
   * l'URL.
   */
  public async updateQuantity(
    userId: string,
    mealId: string,
    itemId: string,
    dto: UpdateMealItemDto,
  ): Promise<MealItemDto> {
    await this.meals.exigerRepasModifiable(userId, mealId);
    this.verifierQuantite(dto.quantityG);

    const affectations = COLONNES_NUTRITION.map(
      ([cible, source]) => `${cible} = round($3::numeric / 100 * f.${source}, 2)`,
    ).join(',\n              ');

    // LA FORME DU RETOUR N'EST PAS LA MEME SELON LE VERBE SQL
    //
    // Mesuree sur le pilote PostgreSQL de TypeORM, et non supposee :
    //
    //   SELECT ...                    ->  [{ id }, ...]
    //   INSERT ... RETURNING          ->  [{ id }, ...]
    //   UPDATE/DELETE ... RETURNING   ->  [[{ id }, ...], nombreAffecte]
    //
    // C'est une compatibilite ascendante de TypeORM, pas une regularite dont
    // on peut deduire le cas suivant. La premiere version de cette methode
    // lisait `modifiees[0]` sans le detour ci-dessous : la garde etait donc
    // TOUJOURS fausse, puisque `[]` n'est pas `undefined`, et ne servait a
    // rien. Le defaut ne se voyait pas de l'exterieur - `lireOuEchouer`
    // finissait par lever la meme 404 - mais au prix d'une requete inutile et
    // d'un code qui ne faisait pas ce qu'il annoncait. Un test verrouille les
    // deux formes dans `database.e2e-spec.ts`.
    const [modifiees] = await this.items.manager.query<[{ id: string }[], number]>(
      `UPDATE meal_items mi
          SET quantity_g = $3::numeric,
              ${affectations},
              updated_at = now()
         FROM food_items f
        WHERE mi.id = $2
          AND mi.meal_id = $1
          AND mi.food_item_id = f.id
      RETURNING mi.id`,
      [mealId, itemId, dto.quantityG],
    );

    if (modifiees[0] === undefined) {
      throw new NotFoundException(`Aucun aliment ${itemId} dans le repas ${mealId}.`);
    }

    return this.lireOuEchouer(userId, mealId, itemId);
  }

  /**
   * Retire un aliment du repas.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @param itemId identifiant de la ligne a retirer
   * @throws {NotFoundException} si le repas ou la ligne n'existe pas
   * @throws {ConflictException} si le repas est fige
   *
   * Suppression reelle : une ligne d'aliment retiree par erreur se rajoute en
   * un appel, et conserver un marqueur d'effacement obligerait toutes les
   * requetes de cumul a l'exclure - une occasion d'oubli pour un benefice nul.
   */
  public async remove(userId: string, mealId: string, itemId: string): Promise<void> {
    await this.meals.exigerRepasModifiable(userId, mealId);

    const resultat = await this.items.delete({ id: itemId, mealId });

    if ((resultat.affected ?? 0) === 0) {
      throw new NotFoundException(`Aucun aliment ${itemId} dans le repas ${mealId}.`);
    }
  }

  /**
   * Refuse une quantite hors des bornes du CHECK de la base.
   *
   * @param quantite chaine deja validee au format par le DTO
   * @throws {BadRequestException} si la quantite est nulle ou trop grande
   *
   * ## POURQUOI CE CONTROLE EXISTE EN PLUS DU CHECK
   *
   * Le CHECK `ck_meal_items_quantity_g` est le garde-fou final, et il reste la
   * reference. Mais une violation de CHECK remonte en SQLSTATE 23514, que
   * l'application traduirait en 500 : l'utilisateur recevrait une erreur de
   * serveur pour une simple faute de saisie. Le controle est donc fait ici pour
   * rendre un 400 explicite, et le CHECK reste en base pour que la regle tienne
   * meme si une future ecriture oublie ce passage.
   *
   * ## POURQUOI UNE COMPARAISON NUMERIQUE EST ACCEPTABLE ICI
   *
   * La regle D-012 interdit l'arithmetique sur ces valeurs en JavaScript. Une
   * COMPARAISON unique d'une valeur bornee a deux decimales n'en est pas : le
   * danger du flottant binaire est l'accumulation, et 20000 comme 0.01 sont
   * representables exactement. Aucune valeur n'est calculee ni stockee a partir
   * de ce `Number` - la chaine d'origine est ce qui part vers PostgreSQL.
   */
  private verifierQuantite(quantite: string): void {
    const valeur = Number(quantite);

    if (valeur <= 0) {
      throw new BadRequestException(`La quantite « ${quantite} » doit etre strictement positive.`);
    }

    if (valeur > QUANTITE_G_MAX) {
      throw new BadRequestException(
        `La quantite « ${quantite} » g depasse la limite de ${String(QUANTITE_G_MAX)} g.`,
      );
    }
  }

  /**
   * Relit une ligne apres ecriture, ou echoue.
   *
   * @param mealId repas auquel la ligne appartient
   * @param itemId identifiant de la ligne
   * @returns le DTO complet, avec le libelle et la provenance de l'aliment
   *
   * L'INSERT et l'UPDATE ne renvoient que l'identifiant : le libelle et la
   * provenance viennent de `food_items`, et les faire remonter par `RETURNING`
   * demanderait de rejoindre le catalogue dans la clause - possible, mais
   * illisible. Une relecture de la ligne qu'on vient d'ecrire garantit en plus
   * que la reponse montre ce que la base contient reellement.
   */
  private async lireOuEchouer(
    userId: string,
    mealId: string,
    itemId: string,
  ): Promise<MealItemDto> {
    const lignes = await this.items.manager.query<LigneAliment[]>(
      `${this.selectionCommune()} WHERE mi.meal_id = $1 AND mi.id = $2`,
      [mealId, itemId],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      throw new NotFoundException(`Aucun aliment ${itemId} dans le repas ${mealId}.`);
    }

    // Le proprietaire est exige pour calculer les alertes : elles dependent de
    // SES allergies declarees. Le passer explicitement plutot que de relire la
    // ligne du repas evite une requete, et rend la dependance visible.
    const [avecAlertes] = await this.avecAlertes(userId, [ligne]);

    if (avecAlertes === undefined) {
      throw new NotFoundException(`Aucun aliment ${itemId} dans le repas ${mealId}.`);
    }

    return avecAlertes;
  }

  /** `SELECT ... FROM` commun, sans clause `WHERE`. */
  private selectionCommune(): string {
    return `
      SELECT mi.id,
             mi.food_item_id,
             f.name   AS food_item_name,
             f.source AS source,
             mi.quantity_g,
             mi.calories,
             mi.proteins,
             mi.carbohydrates,
             mi.fats,
             mi.fiber
        FROM meal_items mi
        JOIN food_items f ON f.id = mi.food_item_id`;
  }

  /**
   * Traduit une ligne de base en DTO.
   *
   * Les six valeurs `numeric` restent des CHAINES : regle D-012.
   */
  /**
   * Ajoute les alertes d'allergie a des lignes deja traduites.
   *
   * @param userId proprietaire, dont on lit les allergies declarees
   * @param lignes les aliments du repas
   * @returns les memes lignes, chacune avec ses alertes
   *
   * UNE SEULE requete pour tout le repas, et non une par aliment : afficher un
   * repas de six aliments ne doit pas faire six requetes de plus.
   *
   * Les alertes sont calculees par `AllergenAlertsService`, le meme service
   * que la lecture d'une fiche et que les detections d'IA. Un calcul recopie
   * ici finirait par divergir des deux autres.
   */
  private async avecAlertes(userId: string, lignes: LigneAliment[]): Promise<MealItemDto[]> {
    const base = lignes.map((ligne) => this.versDto(ligne));

    const alertes = await this.alertes.pourAliments(
      userId,
      lignes.map((ligne) => ({ foodItemId: ligne.food_item_id, nom: ligne.food_item_name })),
    );

    return base.map((dto, index) => ({
      ...dto,
      allergenAlerts: alertes[index]?.alerts ?? [],
      allergenCompositionStatus: alertes[index]?.compositionStatus ?? 'unknown',
    }));
  }

  private versDto(ligne: LigneAliment): MealItemDto {
    return {
      id: ligne.id,
      // Remplaces par `avecAlertes`. Les valeurs par defaut disent la verite :
      // sans calcul, aucune alerte n'est connue et la composition est inconnue.
      allergenAlerts: [],
      allergenCompositionStatus: 'unknown',
      foodItemId: ligne.food_item_id,
      foodItemName: ligne.food_item_name,
      source: ligne.source,
      quantityG: ligne.quantity_g,
      calories: ligne.calories,
      proteins: ligne.proteins,
      carbohydrates: ligne.carbohydrates,
      fats: ligne.fats,
      fiber: ligne.fiber,
    };
  }
}
