import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';

import { GoalStatus, GoalType } from '../users.enums.js';

export const PAGE_TAILLE_DEFAUT = 20;
export const PAGE_TAILLE_MAX = 100;

/**
 * Criteres de l'historique des objectifs.
 *
 * Pas de critere `userId` : le proprietaire vient du jeton verifie et n'est
 * exprimable ni ici, ni dans l'URL. Meme regle qu'aux etapes 5, 7, 8 et 9.
 */
export class SearchGoalsDto {
  @ApiPropertyOptional({ enum: GoalStatus, enumName: 'GoalStatus' })
  @IsOptional()
  @IsEnum(GoalStatus)
  public status?: GoalStatus;

  @ApiPropertyOptional({ enum: GoalType, enumName: 'GoalType' })
  @IsOptional()
  @IsEnum(GoalType)
  public goalType?: GoalType;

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
