import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, Matches, MaxLength } from 'class-validator';

import type { NumericString } from '../../../database/numeric.js';
import { MealStatus, MealType } from '../meals.enums.js';
import { MealImageDto } from './meal-image.dto.js';
import { MealItemDto } from './meal-item.dto.js';
import { SiFourni } from '../../../common/si-fourni.js';

/** Format d'une date sans heure, tel que la colonne `date` l'attend. */
export const FORMAT_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Tolerance sur une date de repas future, en jours.
 *
 * Un repas est un releve de ce qui a ete mange : une date future n'a pas de
 * sens pour le calcul des resumes quotidiens de l'etape 11. Mais le serveur
 * raisonne en UTC et l'utilisateur dans son fuseau : a Abidjan comme a Noumea,
 * « aujourd'hui » peut etre en avance d'un jour sur la date du serveur.
 * Refuser strictement `> aujourd'hui` rejetterait donc des releves
 * parfaitement legitimes, le soir, pour une partie des utilisateurs.
 *
 * Un jour de marge couvre tous les fuseaux (-12 a +14) sans ouvrir la porte a
 * une saisie de planification, qui n'est pas ce que cette table enregistre.
 */
export const TOLERANCE_JOURS_FUTUR = 1;

/** Date la plus ancienne acceptee, par coherence avec le profil (etape 5). */
export const DATE_REPAS_MIN = '1900-01-01';

export const DESCRIPTION_MAX = 2000;

/**
 * Cumul nutritionnel d'un repas.
 *
 * ## POURQUOI CES VALEURS SONT DES CHAINES
 *
 * Meme raison qu'au catalogue (D-012) : les colonnes sont en `numeric`, et
 * **la somme est faite par PostgreSQL**, pas en JavaScript. Un cumul de
 * calories additionne en flottant binaire derive ; additionne par la base,
 * non. Le JSON transporte donc `"412.50"` et non `412.5`.
 *
 * C'est ici que la regle compte le plus de tout le projet : ce total alimente
 * les resumes quotidiens de l'etape 11, donc une derive se propagerait a
 * toutes les statistiques.
 */
export class NutritionTotalsDto {
  @ApiProperty({ type: String, example: '412.50', description: 'kcal' })
  public calories!: NumericString;

  @ApiProperty({ type: String, example: '31.20', description: 'grammes' })
  public proteins!: NumericString;

  @ApiProperty({ type: String, example: '48.00', description: 'grammes' })
  public carbohydrates!: NumericString;

  @ApiProperty({ type: String, example: '12.40', description: 'grammes' })
  public fats!: NumericString;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '5.10',
    description:
      'Grammes. **null** des qu’un seul aliment du repas a une fibre non renseignee : ' +
      'la somme des autres serait une sous-estimation presentee comme un total.',
  })
  public fiber!: NumericString | null;
}

/** Un repas, sans son contenu detaille. Forme renvoyee par la liste. */
export class MealDto {
  @ApiProperty()
  public id!: string;

  @ApiProperty({ enum: MealType, enumName: 'MealType' })
  public mealType!: MealType;

  @ApiProperty({ example: '2026-12-08', description: 'Date du repas, sans heure.' })
  public mealDate!: string;

  @ApiProperty({ nullable: true, type: String })
  public description!: string | null;

  @ApiProperty({ enum: MealStatus, enumName: 'MealStatus' })
  public status!: MealStatus;

  @ApiProperty({
    description:
      'true si le repas peut encore etre modifie. Un repas confirme ou ecarte est ' +
      'en lecture seule : son contenu alimente les resumes quotidiens.',
  })
  public editable!: boolean;

  @ApiProperty({ description: 'Nombre d’aliments composant le repas.' })
  public itemCount!: number;

  @ApiProperty({ description: 'Nombre de photos attachees.' })
  public imageCount!: number;

  @ApiProperty({ type: NutritionTotalsDto })
  public totals!: NutritionTotalsDto;

  @ApiProperty()
  public createdAt!: string;

  @ApiProperty()
  public updatedAt!: string;
}

/**
 * Un repas AVEC son contenu : aliments et photos.
 *
 * Forme renvoyee par la lecture unitaire, et pas par la liste. Charger les
 * aliments et les photos de vingt repas pour un ecran d'historique qui n'en
 * affiche que les totaux serait du travail jete : la liste porte `itemCount`,
 * `imageCount` et `totals`, qui suffisent a l'affichage.
 */
export class MealDetailDto extends MealDto {
  @ApiProperty({ type: [MealItemDto] })
  public items!: MealItemDto[];

  @ApiProperty({ type: [MealImageDto] })
  public images!: MealImageDto[];
}

/** Page de repas. Pagination par decalage, comme au catalogue (D-017). */
export class MealPageDto {
  @ApiProperty({ type: [MealDto] })
  public items!: MealDto[];

  @ApiProperty()
  public total!: number;

  @ApiProperty()
  public limit!: number;

  @ApiProperty()
  public offset!: number;
}

/**
 * Creation d'un repas.
 *
 * Le repas nait **vide** et au statut `draft`. Les aliments et les photos
 * s'ajoutent ensuite, par leurs propres routes.
 *
 * POURQUOI PAS DE CREATION EN UN SEUL APPEL, AVEC LES ALIMENTS
 *
 * Ce serait tentant pour economiser des requetes. Mais le flux central du
 * cahier des charges est : repas -> photo -> analyse -> aliments detectes ->
 * confirmation. Dans ce flux, les aliments n'existent PAS au moment ou le
 * repas est cree : ils viennent de l'analyse. Un point d'entree qui les
 * exigerait ne servirait que la saisie manuelle, et il faudrait quand meme les
 * routes separees pour l'autre chemin.
 */
export class CreateMealDto {
  @ApiProperty({ enum: MealType, enumName: 'MealType' })
  @IsEnum(MealType)
  public mealType!: MealType;

  @ApiProperty({
    example: '2026-12-08',
    description: `Format AAAA-MM-JJ. Entre ${DATE_REPAS_MIN} et demain.`,
  })
  // Le format est verifie ici, la vraisemblance de la date dans le service :
  // une expression reguliere ne sait pas qu'il n'y a pas de 31 fevrier.
  @Matches(FORMAT_DATE, { message: 'mealDate doit etre au format AAAA-MM-JJ.' })
  public mealDate!: string;

  @ApiPropertyOptional({ maxLength: DESCRIPTION_MAX })
  @IsOptional()
  @MaxLength(DESCRIPTION_MAX)
  public description?: string;
}

/**
 * Modification d'un repas.
 *
 * `PATCH` et non `PUT` : les champs absents sont **conserves**. C'est
 * l'inverse du profil de l'etape 5, et la difference est volontaire.
 *
 * Le profil est un formulaire : l'utilisateur voit tous les champs a l'ecran,
 * et le corps envoye EST le profil, donc un champ absent signifie « effacé ».
 * Un repas se corrige par touches - on change le type d'un repas enregistre
 * comme dejeuner alors que c'etait un gouter - sans vouloir toucher a sa date
 * ni a sa description.
 */
export class UpdateMealDto {
  @ApiPropertyOptional({ enum: MealType, enumName: 'MealType' })
  @SiFourni()
  @IsEnum(MealType)
  public mealType?: MealType;

  @ApiPropertyOptional({ example: '2026-12-08' })
  @SiFourni()
  @Matches(FORMAT_DATE, { message: 'mealDate doit etre au format AAAA-MM-JJ.' })
  public mealDate?: string;

  @ApiPropertyOptional({
    maxLength: DESCRIPTION_MAX,
    description: 'Chaine vide pour effacer la description.',
  })
  @SiFourni()
  @MaxLength(DESCRIPTION_MAX)
  public description?: string;
}
