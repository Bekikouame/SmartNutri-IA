import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';

import { FORMAT_INSTANT } from './activity-session.dto.js';

export const PAGE_TAILLE_DEFAUT = 20;
export const PAGE_TAILLE_MAX = 100;

/**
 * Criteres de l'historique d'activite.
 *
 * ## IL N'Y A PAS DE CRITERE `userId`, ET C'EST VOLONTAIRE
 *
 * Meme regle qu'aux etapes 5, 7 et 8 : le §9 impose qu'un utilisateur ne
 * puisse jamais consulter les donnees d'un autre. L'identifiant du
 * proprietaire vient du jeton verifie et n'est exprimable ni ici, ni dans
 * l'URL. Il n'y a donc rien a comparer, et rien a oublier de comparer.
 *
 * ## LES BORNES SONT DES INSTANTS, PAS DES DATES
 *
 * `performed_at` est un `timestamptz` : l'heure d'une seance a un sens.
 * Filtrer par date seule obligerait le serveur a choisir un fuseau pour
 * decider ce qu'est « le 9 decembre », et ce choix serait faux pour une partie
 * des utilisateurs. Le client envoie donc des instants avec leur decalage, ce
 * qui rend l'intervalle non ambigu.
 *
 * Le regroupement par journee, lui, viendra avec `daily_summaries` (etape 11),
 * ou le fuseau de l'utilisateur devra etre tranche explicitement.
 */
export class SearchActivitySessionsDto {
  @ApiPropertyOptional({
    example: '2026-12-01T00:00:00Z',
    description: 'Borne basse INCLUSE, instant ISO-8601 avec decalage.',
  })
  @IsOptional()
  @Matches(FORMAT_INSTANT, {
    message: 'from doit etre un instant ISO-8601 avec son decalage.',
  })
  public from?: string;

  @ApiPropertyOptional({
    example: '2026-12-31T23:59:59Z',
    description: 'Borne haute INCLUSE, instant ISO-8601 avec decalage.',
  })
  @IsOptional()
  @Matches(FORMAT_INSTANT, {
    message: 'to doit etre un instant ISO-8601 avec son decalage.',
  })
  public to?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Restreint a une activite.' })
  @IsOptional()
  @IsUUID()
  public activityId?: string;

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
