import { ApiProperty } from '@nestjs/swagger';

import type { NumericString } from '../../../database/numeric.js';
import { AllergenAlertDto, FoodAllergensDto } from './allergen.dto.js';

/**
 * Valeurs nutritionnelles **pour 100 g**, telles que la base les stocke.
 *
 * ## POURQUOI CE SONT DES CHAINES, ET NON DES NOMBRES
 *
 * Les colonnes sont en `numeric`, et ces champs sont des `NumericString`. Les
 * convertir en `number` ici reintroduirait exactement le defaut que le type
 * `numeric` existe pour eviter : en binaire, `0.1 + 0.2 !== 0.3`. Un cumul de
 * valeurs nutritionnelles sur une journee accumulerait l'erreur.
 *
 * La regle du projet est que **toute arithmetique est faite par PostgreSQL**
 * (decision D-012). Le JSON transporte donc `"12.50"` et non `12.5`, et le
 * client affiche la chaine telle quelle. C'est volontairement visible dans la
 * reponse pour que personne ne prenne l'habitude de calculer cote serveur.
 */
export class NutritionPer100gDto {
  @ApiProperty({ type: String, example: '165.00', description: 'kcal pour 100 g' })
  public caloriesPer100g!: NumericString;

  @ApiProperty({ type: String, example: '31.00', description: 'grammes pour 100 g' })
  public proteinsPer100g!: NumericString;

  @ApiProperty({ type: String, example: '0.00', description: 'grammes pour 100 g' })
  public carbohydratesPer100g!: NumericString;

  @ApiProperty({ type: String, example: '3.60', description: 'grammes pour 100 g' })
  public fatsPer100g!: NumericString;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '0.00',
    description:
      'Grammes pour 100 g, ou **null** quand la source ne la renseigne pas. ' +
      'A afficher « non renseignee », et surtout pas « 0 g » : un aliment dont la fibre ' +
      'est inconnue n’est pas un aliment sans fibres.',
  })
  public fiberPer100g!: NumericString | null;
}

/** Fiche complete d'un aliment. */
export class FoodItemDto extends NutritionPer100gDto {
  @ApiProperty()
  public id!: string;

  @ApiProperty({ example: 'Poulet roti' })
  public name!: string;

  @ApiProperty({ nullable: true, type: String })
  public description!: string | null;

  @ApiProperty({ description: 'Identifiant de la categorie.' })
  public categoryId!: string;

  @ApiProperty({ example: 'Viandes', description: 'Libelle de la categorie, pour l’affichage.' })
  public categoryName!: string;

  @ApiProperty({
    example: 'ciqual',
    description:
      'Provenance de la donnee. Une valeur nutritionnelle sans provenance n’est pas ' +
      'verifiable (§5.8). Deux referentiels peuvent donner des valeurs differentes pour ' +
      'le meme aliment : ce sont alors deux fiches distinctes.',
  })
  public source!: string;
}

/**
 * Page de resultats de recherche.
 *
 * ## Pourquoi une pagination par decalage, et non par curseur
 *
 * Le projet utilise `uuidv7()` partout, justement parce que ces identifiants
 * sont ordonnables dans le temps et permettent une pagination par curseur
 * (D-012). Elle est inapplicable ici : les resultats sont tries par
 * **pertinence**, qui depend du terme recherche. Un curseur ne saurait pas
 * exprimer « la suite, par pertinence decroissante » - deux requetes avec des
 * termes differents n'ont pas le meme ordre.
 *
 * Le decalage a un defaut connu - il devient couteux sur des pages tres
 * lointaines - mais une recherche d'aliment n'a aucune raison d'aller au-dela
 * de quelques pages, et `limit` est plafonne.
 */
export class FoodSearchPageDto {
  @ApiProperty({ type: [FoodItemDto] })
  public items!: FoodItemDto[];

  @ApiProperty({ description: 'Nombre total de resultats, tous decalages confondus.' })
  public total!: number;

  @ApiProperty()
  public limit!: number;

  @ApiProperty()
  public offset!: number;
}

/**
 * Fiche d'un aliment, **avec** sa composition en allergenes et les alertes
 * propres au demandeur.
 *
 * ## POURQUOI CE N'EST PAS UNE ROUTE SEPAREE
 *
 * Une route `GET /food/items/:id/allergens` aurait laisse le client libre de
 * ne pas l'appeler. Or c'est l'ecran ou l'utilisateur decide d'ajouter un
 * aliment a son repas : l'information doit arriver avec la fiche, sans etre
 * demandee.
 *
 * Le champ est ajoute, aucun n'est retire : un client ecrit avant cette
 * correction continue de fonctionner.
 */
export class FoodItemWithAllergensDto extends FoodItemDto {
  @ApiProperty({
    type: FoodAllergensDto,
    description:
      'Composition declaree par la fiche. `compositionStatus: "unknown"` signifie que ' +
      'personne ne l’a renseignee — ce n’est PAS une absence d’allergene.',
  })
  public allergens!: FoodAllergensDto;

  @ApiProperty({
    type: [AllergenAlertDto],
    description:
      'Alertes pour VOS allergies declarees. Un tableau vide avec ' +
      '`compositionStatus: "unknown"` ne garantit rien.',
  })
  public allergenAlerts!: AllergenAlertDto[];
}
