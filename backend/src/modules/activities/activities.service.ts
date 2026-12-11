import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type { ActivityCategoryDto, ActivityDto, ActivityPageDto } from './dto/activity.dto.js';
import { PAGE_TAILLE_DEFAUT, type SearchActivitiesDto } from './dto/search-activities.dto.js';
import { Activity } from './entities/activity.entity.js';
import { type Intensity, MetSource } from './activities.enums.js';
import { MET_PAR_INTENSITE } from './calories-estimation.js';
import type { NumericString } from '../../database/numeric.js';

/** Une ligne d'activite telle que la requete de lecture la renvoie. */
interface LigneActivite {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly category: string;
  readonly intensity: Intensity;
  readonly met: NumericString | null;
  readonly created_at: Date;
  readonly total_rows?: string;
}

/**
 * Catalogue des activites physiques.
 *
 * ## LECTURE SEULE, POUR LA RAISON DE L'ETAPE 6
 *
 * `activities` est la troisieme table du projet qui n'appartient a personne :
 * la fiche « Course » est la meme pour tous les utilisateurs. Comme pour
 * `food_items`, il n'existe aucun systeme de role dans le projet, et ouvrir
 * l'ecriture a tout compte authentifie laisserait n'importe qui changer
 * l'intensite d'une activite pour tout le monde.
 *
 * Et ici l'enjeu est plus direct qu'au catalogue alimentaire : l'intensite est
 * **l'entree du calcul de calories**. Faire passer « Yoga » en `high`
 * multiplierait par presque trois les estimations de toutes les seances de
 * yoga de tous les utilisateurs, a partir de maintenant. L'ecriture passe donc
 * par `npm run activites:import`. Voir D-017 et D-020.
 */
@Injectable()
export class ActivitiesService {
  constructor(
    @InjectRepository(Activity)
    private readonly activities: Repository<Activity>,
  ) {}

  /**
   * Recherche une activite du catalogue.
   *
   * @param dto terme, categorie, intensite, pagination ; tous facultatifs
   * @returns une page d'activites
   *
   * Sans terme, le tri est alphabetique. Avec un terme, il l'est AUSSI : il n'y
   * a pas de score de pertinence a trier, puisque la recherche est un simple
   * un test de sous-chaine et non une mesure de similarite (voir
   * `SearchActivitiesDto`).
   */
  public async search(dto: SearchActivitiesDto): Promise<ActivityPageDto> {
    const limit = dto.limit ?? PAGE_TAILLE_DEFAUT;
    const offset = dto.offset ?? 0;

    const conditions: string[] = [];
    const parametres: unknown[] = [];

    const ajouter = (condition: string, valeur: unknown): void => {
      parametres.push(valeur);
      conditions.push(condition.replace('$n', `$${String(parametres.length)}`));
    };

    if (dto.q !== undefined) {
      // `lower(sans_accent(...))` des DEUX cotes.
      //
      // ATTENTION : `sans_accent` ne replie PAS la casse - verifie en base,
      // `sans_accent('Vélo')` vaut `'Velo'`, le V majuscule compris. Le
      // catalogue alimentaire s'en passe parce qu'il compare avec `%>`, un
      // operateur de pg_trgm qui est lui-meme insensible a la casse. Il n'y a
      // ici aucun operateur trigramme pour le faire, donc `lower()` est
      // indispensable : sans lui, `q=velo` ne trouvait pas « Vélo ».
      //
      // `position(... in ...)` et non `LIKE '%terme%'` : le terme vient de
      // l'utilisateur, et `%` comme `_` sont des metacaracteres de LIKE. Une
      // recherche sur « % » ramenerait tout le catalogue, une recherche sur
      // « _ » n'importe quel nom d'un caractere. Les echapper demanderait un
      // `replace` imbrique difficile a relire et facile a faire incomplet ;
      // `position` ne connait pas de metacaractere, donc il n'y a rien a
      // echapper.
      ajouter('position(lower(sans_accent($n)) in lower(sans_accent(a.name))) > 0', dto.q);
    }
    if (dto.category !== undefined) {
      ajouter('lower(a.category) = lower($n)', dto.category);
    }
    if (dto.intensity !== undefined) {
      ajouter('a.intensity = $n', dto.intensity);
    }

    parametres.push(limit, offset);
    const indexLimit = parametres.length - 1;
    const indexOffset = parametres.length;

    const lignes = await this.activities.manager.query<LigneActivite[]>(
      `SELECT a.id, a.name, a.description, a.category, a.intensity, a.met, a.created_at,
              count(*) OVER () AS total_rows
         FROM activities a
         ${conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''}
         ORDER BY a.name ASC, a.id ASC
         LIMIT $${String(indexLimit)} OFFSET $${String(indexOffset)}`,
      parametres,
    );

    return {
      items: lignes.map((ligne) => this.versDto(ligne)),
      total: Number(lignes[0]?.total_rows ?? 0),
      limit,
      offset,
    };
  }

  /**
   * Lit une activite du catalogue.
   *
   * @param id identifiant de l'activite
   * @returns la fiche de l'activite
   * @throws {NotFoundException} activite inexistante
   */
  public async read(id: string): Promise<ActivityDto> {
    const lignes = await this.activities.manager.query<LigneActivite[]>(
      `SELECT a.id, a.name, a.description, a.category, a.intensity, a.met, a.created_at
         FROM activities a WHERE a.id = $1`,
      [id],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      throw new NotFoundException("Cette activite n'existe pas.");
    }

    return this.versDto(ligne);
  }

  /**
   * Liste les categories d'activites presentes dans le catalogue.
   *
   * @returns les categories, par ordre alphabetique, avec leur effectif
   *
   * Non paginee, comme `GET /food/categories` : le client en a besoin en entier
   * pour afficher un filtre.
   *
   * Le regroupement se fait sur `lower(category)` pour que « Cardio » et
   * « cardio » ne produisent pas deux entrees de filtre. Le nom affiche est
   * celui de `min(category)`, donc stable d'un appel a l'autre - sans quoi la
   * liste changerait selon l'ordre de lecture des lignes.
   */
  public async listCategories(): Promise<ActivityCategoryDto[]> {
    const lignes = await this.activities.manager.query<{ name: string; activity_count: string }[]>(
      `SELECT min(a.category) AS name, count(*) AS activity_count
         FROM activities a
        GROUP BY lower(a.category)
        ORDER BY min(a.category) ASC`,
    );

    return lignes.map((ligne) => ({
      name: ligne.name,
      // `count(*)` est un `bigint`, rendu en chaine par le pilote. La
      // conversion est sans risque ici - le nombre est borne par la taille du
      // catalogue - contrairement a celle des valeurs `numeric` (D-012).
      activityCount: Number(ligne.activity_count),
    }));
  }

  /**
   * Traduit une ligne en DTO.
   *
   * ## LE MET RENVOYE EST CELUI QUI SERA REELLEMENT APPLIQUE
   *
   * Et non le contenu brut de la colonne. Renvoyer `null` pour une activite
   * sans MET propre serait exact mais inutilisable : le client ne pourrait pas
   * expliquer un chiffre que le serveur sait calculer. La meme regle que le SQL
   * - la valeur de l'activite, sinon le representant de sa bande - est donc
   * appliquee ici, et `metSource` dit laquelle des deux a servi.
   *
   * `Number(ligne.met)` est l'une des rares conversions de `numeric` tolerees
   * (D-012) : ce MET n'entre dans aucun calcul cote serveur - il est borne
   * entre 1 et 25 par un CHECK et n'a que deux decimales, donc il traverse le
   * flottant sans perte visible. L'arithmetique reelle reste faite par
   * PostgreSQL.
   */
  private versDto(ligne: LigneActivite): ActivityDto {
    const metPropre = ligne.met === null ? null : Number(ligne.met);

    return {
      id: ligne.id,
      name: ligne.name,
      description: ligne.description,
      category: ligne.category,
      intensity: ligne.intensity,
      met: metPropre ?? MET_PAR_INTENSITE[ligne.intensity],
      metSource: metPropre === null ? MetSource.IntensityBand : MetSource.Activity,
      createdAt: ligne.created_at,
    };
  }
}
