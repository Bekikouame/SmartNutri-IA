import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

import { FORMAT_DATE } from '../../users/dto/goal.dto.js';
import { NotificationType } from '../notifications.enums.js';

export const PAGE_TAILLE_DEFAUT = 20;
export const PAGE_TAILLE_MAX = 100;

/**
 * Convertit un booleen de chaine de requete, et REFUSE le reste.
 *
 * ## UN DEFAUT MESURE, PAS UNE PRECAUTION THEORIQUE
 *
 * Le `ValidationPipe` global active `enableImplicitConversion`. Pour une
 * propriete declaree `boolean`, class-transformer applique alors l'equivalent
 * de `Boolean(valeur)` : toute chaine non vide devient **vraie**. Mesure par
 * un test de cette etape :
 *
 * | Requete | Sans cette fonction | Attendu |
 * |---|---|---|
 * | `isRead=false` | `true` - renvoie les notifications DEJA lues | `false` |
 * | `isRead=oui` | `true`, accepte en silence | 400 |
 *
 * Le premier cas est le plus grave : le filtre repondait exactement l'inverse
 * de ce qui etait demande, sans erreur, et le client n'avait aucun moyen de
 * s'en apercevoir.
 *
 * La valeur est relue dans l'objet **source** (`obj`) et non dans `value` :
 * la conversion implicite a deja pu s'appliquer a `value`, et « oui » y serait
 * devenu `true` avant tout controle.
 *
 * @param brut la valeur telle qu'elle est arrivee
 * @returns un booleen, ou la valeur inchangee pour que `@IsBoolean` la refuse
 */
export function booleenDeRequete(brut: unknown): unknown {
  if (typeof brut === 'boolean') {
    return brut;
  }
  if (brut === 'true') {
    return true;
  }
  if (brut === 'false') {
    return false;
  }

  return brut;
}

/**
 * Criteres de l'historique des notifications.
 *
 * Pas de critere `userId` : le proprietaire vient du jeton verifie et n'est
 * exprimable ni ici, ni dans l'URL. Meme regle qu'aux etapes 5, 7, 8, 9, 10
 * et 11.
 *
 * Les bornes `from` et `to` portent sur le **jour UTC** de `created_at`, par
 * la fonction `fenetreDeJours` de l'etape 11 : c'est la meme decision, au meme
 * endroit, avec la meme limite - un utilisateur a Noumea ne voit pas sa
 * journee commencer a minuit.
 */
export class SearchNotificationsDto {
  @ApiPropertyOptional({ enum: NotificationType, enumName: 'NotificationType' })
  @IsOptional()
  @IsEnum(NotificationType)
  public notificationType?: NotificationType;

  @ApiPropertyOptional({
    description: '`isRead=false` donne exactement la liste du compteur de non-lues.',
  })
  @IsOptional()
  @Transform(({ obj }: { obj: Record<string, unknown> }) => booleenDeRequete(obj.isRead))
  @IsBoolean()
  public isRead?: boolean;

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
