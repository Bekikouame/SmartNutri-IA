import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, Max, MaxLength, Min, MinLength } from 'class-validator';

import { Intensity } from '../activities.enums.js';

export const RECHERCHE_LONGUEUR_MIN = 2;
export const RECHERCHE_LONGUEUR_MAX = 100;

export const PAGE_TAILLE_DEFAUT = 20;
export const PAGE_TAILLE_MAX = 100;

/**
 * Criteres de recherche d'une activite du catalogue.
 *
 * ## PAS DE RECHERCHE APPROCHANTE ICI, CONTRAIREMENT AU CATALOGUE ALIMENTAIRE
 *
 * `GET /food/items` tolere les fautes de frappe grace a l'index trigramme
 * `food_items_name_trgm`. Il n'existe pas d'index equivalent sur
 * `activities.name`, et en creer un demanderait une migration.
 *
 * Ce n'est pas une economie : les deux catalogues n'ont pas la meme taille. Un
 * referentiel alimentaire compte des milliers de fiches, un catalogue
 * d'activites quelques dizaines. A cette echelle, un `ILIKE '%terme%'` fait un
 * parcours complet de la table - et ce parcours coute moins cher que la lecture
 * d'un index. Ajouter l'index serait du zele mesurable a l'envers.
 *
 *  * La recherche reste insensible a la casse ET aux accents, par
 * `lower(sans_accent(...))`.
 */
export class SearchActivitiesDto {
  @ApiPropertyOptional({
    example: 'velo',
    description:
      'Terme recherche, cherche n’importe ou dans le nom. Insensible a la casse et aux ' +
      'accents : « velo » trouve « Vélo ». NE tolere PAS les fautes de frappe, ' +
      'contrairement au catalogue alimentaire.',
    minLength: RECHERCHE_LONGUEUR_MIN,
    maxLength: RECHERCHE_LONGUEUR_MAX,
  })
  @IsOptional()
  @MinLength(RECHERCHE_LONGUEUR_MIN)
  @MaxLength(RECHERCHE_LONGUEUR_MAX)
  public q?: string;

  @ApiPropertyOptional({
    example: 'cardio',
    description: 'Restreint a une categorie. Comparaison exacte, insensible a la casse.',
  })
  @IsOptional()
  @MaxLength(100)
  public category?: string;

  @ApiPropertyOptional({ enum: Intensity, enumName: 'Intensity' })
  @IsOptional()
  @IsEnum(Intensity)
  public intensity?: Intensity;

  @ApiPropertyOptional({ default: PAGE_TAILLE_DEFAUT, minimum: 1, maximum: PAGE_TAILLE_MAX })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(PAGE_TAILLE_MAX)
  public limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  public offset?: number;
}
