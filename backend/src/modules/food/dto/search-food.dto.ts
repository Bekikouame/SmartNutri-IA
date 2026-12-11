import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';

/** Longueur minimale du terme recherche. Voir le commentaire de `q`. */
export const RECHERCHE_LONGUEUR_MIN = 2;
export const RECHERCHE_LONGUEUR_MAX = 100;

/** A partir de cette longueur, la recherche approchante est activee. */
export const RECHERCHE_LONGUEUR_APPROCHANTE = 4;

export const PAGE_TAILLE_DEFAUT = 20;
export const PAGE_TAILLE_MAX = 100;

/**
 * Criteres de recherche d'un aliment.
 *
 * Tous les champs sont facultatifs : sans aucun critere, la route renvoie le
 * catalogue par ordre alphabetique, pagine.
 */
export class SearchFoodDto {
  @ApiPropertyOptional({
    example: 'creme',
    description:
      'Terme recherche. Insensible a la casse ET aux accents : « creme » trouve ' +
      '« Crème fraiche ». A partir de 4 caracteres, la recherche tolere aussi les ' +
      'fautes de frappe (« poullet » trouve « Poulet roti »).',
    minLength: RECHERCHE_LONGUEUR_MIN,
    maxLength: RECHERCHE_LONGUEUR_MAX,
  })
  @IsOptional()
  // Deux caracteres au minimum. En dessous, l'index trigramme ne peut pas
  // servir - un trigramme fait trois caracteres - et la requete degenererait en
  // parcours complet de la table a chaque frappe de l'utilisateur.
  @MinLength(RECHERCHE_LONGUEUR_MIN)
  @MaxLength(RECHERCHE_LONGUEUR_MAX)
  public q?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Restreint a une categorie.' })
  @IsOptional()
  // Sans cette validation, un identifiant mal forme atteindrait PostgreSQL et
  // produirait une erreur 500 (SQLSTATE 22P02) la ou un 400 est la bonne
  // reponse.
  @IsUUID()
  public categoryId?: string;

  @ApiPropertyOptional({
    example: 'ciqual',
    description: 'Restreint a un referentiel. Insensible a la casse.',
  })
  @IsOptional()
  @MaxLength(50)
  public source?: string;

  @ApiPropertyOptional({
    default: PAGE_TAILLE_DEFAUT,
    minimum: 1,
    maximum: PAGE_TAILLE_MAX,
    description:
      'Nombre de resultats par page. Plafonne : sans plafond, un client pourrait ' +
      'demander le catalogue entier en une requete.',
  })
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
