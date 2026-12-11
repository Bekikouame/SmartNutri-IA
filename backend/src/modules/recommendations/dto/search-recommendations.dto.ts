import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';

import { RecommendationStatus, RecommendationType } from '../recommendations.enums.js';

export const PAGE_TAILLE_DEFAUT = 20;
export const PAGE_TAILLE_MAX = 100;

/**
 * Criteres de l'historique des recommandations.
 *
 * Pas de critere `userId` : le proprietaire vient du jeton verifie et n'est
 * exprimable ni ici, ni dans l'URL. Meme regle qu'aux etapes 5, 7, 8 et 9.
 */
export class SearchRecommendationsDto {
  @ApiPropertyOptional({ enum: RecommendationType, enumName: 'RecommendationType' })
  @IsOptional()
  @IsEnum(RecommendationType)
  public recommendationType?: RecommendationType;

  @ApiPropertyOptional({
    enum: RecommendationStatus,
    enumName: 'RecommendationStatus',
    description: '`status=new` donne la liste des conseils non encore vus.',
  })
  @IsOptional()
  @IsEnum(RecommendationStatus)
  public status?: RecommendationStatus;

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
