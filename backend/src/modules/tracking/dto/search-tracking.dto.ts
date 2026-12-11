import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

import { FORMAT_DATE } from '../../users/dto/goal.dto.js';

export const PAGE_TAILLE_DEFAUT = 20;
export const PAGE_TAILLE_MAX = 100;

/** Une page de resumes peut legitimement couvrir un mois entier d'un coup. */
export const RESUMES_PAGE_TAILLE_DEFAUT = 31;
export const RESUMES_PAGE_TAILLE_MAX = 366;

/**
 * Criteres communs aux historiques de suivi : une fenetre de dates et une page.
 *
 * Les bornes portent sur le **jour UTC** de l'instant, comme le regroupement
 * des resumes. Voir `jour.ts` : c'est la meme decision, au meme endroit.
 *
 * Pas de critere `userId`, ici non plus : le proprietaire vient du jeton
 * verifie et n'est exprimable ni dans la requete, ni dans l'URL.
 */
export class SearchTrackingDto {
  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Premier jour inclus, format AAAA-MM-JJ. Journee UTC.',
  })
  @IsOptional()
  @Matches(FORMAT_DATE, { message: 'from doit etre une date au format AAAA-MM-JJ.' })
  public from?: string;

  @ApiPropertyOptional({
    example: '2026-12-10',
    description: 'Dernier jour inclus, format AAAA-MM-JJ. Journee UTC.',
  })
  @IsOptional()
  @Matches(FORMAT_DATE, { message: 'to doit etre une date au format AAAA-MM-JJ.' })
  public to?: string;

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

/** Criteres de l'historique des resumes. Meme fenetre, pagination plus large. */
export class SearchDailySummariesDto {
  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @Matches(FORMAT_DATE, { message: 'from doit etre une date au format AAAA-MM-JJ.' })
  public from?: string;

  @ApiPropertyOptional({ example: '2026-12-10' })
  @IsOptional()
  @Matches(FORMAT_DATE, { message: 'to doit etre une date au format AAAA-MM-JJ.' })
  public to?: string;

  @ApiPropertyOptional({
    default: RESUMES_PAGE_TAILLE_DEFAUT,
    minimum: 1,
    maximum: RESUMES_PAGE_TAILLE_MAX,
    description: 'Par defaut un mois, parce qu’un resume quotidien se lit par mois.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(RESUMES_PAGE_TAILLE_MAX)
  public limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  public offset?: number;
}

/** La periode sur laquelle porte une statistique. Les deux bornes sont exigees :
 *  une statistique sans periode explicite serait un chiffre sans signification. */
export class StatisticsPeriodDto {
  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Premier jour inclus. Par defaut : 29 jours avant `to`, soit 30 jours.',
  })
  @IsOptional()
  @Matches(FORMAT_DATE, { message: 'from doit etre une date au format AAAA-MM-JJ.' })
  public from?: string;

  @ApiPropertyOptional({
    example: '2026-12-10',
    description: 'Dernier jour inclus. Par defaut : aujourd’hui en UTC.',
  })
  @IsOptional()
  @Matches(FORMAT_DATE, { message: 'to doit etre une date au format AAAA-MM-JJ.' })
  public to?: string;
}
