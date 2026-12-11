import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

import { MealStatus, MealType } from '../meals.enums.js';
import { FORMAT_DATE } from './meal.dto.js';

export const PAGE_TAILLE_DEFAUT = 20;
export const PAGE_TAILLE_MAX = 100;

/**
 * Criteres de recherche des repas de l'utilisateur.
 *
 * Tous facultatifs : sans critere, la route renvoie les repas du plus recent
 * au plus ancien, pagine. C'est l'ecran d'historique.
 *
 * ## IL N'Y A PAS DE CRITERE `userId`, ET C'EST VOLONTAIRE
 *
 * Le §9 impose : « Ne laisse jamais un utilisateur consulter les donnees d'un
 * autre utilisateur. » L'identifiant du proprietaire vient du jeton verifie, et
 * n'est pas exprimable par le client - ni ici, ni dans l'URL. Il n'y a donc
 * rien a comparer, et donc rien a oublier de comparer.
 */
export class SearchMealsDto {
  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Borne basse INCLUSE, au format AAAA-MM-JJ.',
  })
  @IsOptional()
  @Matches(FORMAT_DATE, { message: 'from doit etre au format AAAA-MM-JJ.' })
  public from?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Borne haute INCLUSE, au format AAAA-MM-JJ.',
  })
  @IsOptional()
  @Matches(FORMAT_DATE, { message: 'to doit etre au format AAAA-MM-JJ.' })
  public to?: string;

  @ApiPropertyOptional({ enum: MealType, enumName: 'MealType' })
  @IsOptional()
  @IsEnum(MealType)
  public mealType?: MealType;

  @ApiPropertyOptional({
    enum: MealStatus,
    enumName: 'MealStatus',
    description:
      'Filtre de LECTURE : les cinq statuts sont acceptes ici, contrairement a la route ' +
      'de changement de statut, qui n’en accepte que deux.',
  })
  @IsOptional()
  @IsEnum(MealStatus)
  public status?: MealStatus;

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
