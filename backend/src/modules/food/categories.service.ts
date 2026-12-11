import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type { CategoryDto } from './dto/category.dto.js';
import { FoodCategory } from './entities/food-category.entity.js';

/**
 * Categories du catalogue alimentaire.
 *
 * ROLE DE CETTE CLASSE
 * Lire les categories, en y joignant le nombre d'aliments de chacune.
 *
 * ## Lecture seule, et pourquoi
 *
 * C'est la premiere ressource du projet qui n'appartient a personne : pas de
 * `user_id`, donc pas de cloisonnement a appliquer. Mais l'absence de
 * proprietaire pose le probleme inverse : **qui a le droit d'ecrire ?**
 *
 * Il n'existe aucun systeme de role dans le projet - la table `users` n'a pas
 * de colonne de role. Exposer la creation ou la modification a tout compte
 * authentifie laisserait n'importe quel utilisateur renommer une categorie, ou
 * changer les calories d'un aliment, pour TOUS les autres. L'ecriture passe
 * donc par un import en ligne de commande (`catalogue-import`), et non par
 * l'API. Voir D-017.
 */
@Injectable()
export class CategoriesService {
  constructor(
    @InjectRepository(FoodCategory)
    private readonly categories: Repository<FoodCategory>,
  ) {}

  /**
   * Liste les categories, par ordre alphabetique.
   *
   * @returns toutes les categories, avec le nombre d'aliments de chacune
   *
   * Pas de pagination : le nombre de categories est de l'ordre de la dizaine,
   * et le client en a besoin en entier pour afficher un filtre. Paginer
   * obligerait l'application mobile a enchainer des requetes pour construire
   * une liste deroulante.
   *
   * Le comptage est fait par une sous-requete correlee et non par un `GROUP BY`
   * avec jointure externe : une categorie sans aucun aliment doit apparaitre
   * avec `itemCount: 0`, et non disparaitre de la liste.
   */
  public async list(): Promise<CategoryDto[]> {
    return this.interroger();
  }

  /**
   * Lit une categorie.
   *
   * @param id identifiant de la categorie
   * @returns la categorie et son nombre d'aliments
   * @throws {NotFoundException} categorie inexistante
   */
  public async read(id: string): Promise<CategoryDto> {
    const trouvees = await this.interroger(id);

    if (trouvees[0] === undefined) {
      throw new NotFoundException("Cette categorie n'existe pas.");
    }

    return trouvees[0];
  }

  /**
   * Requete commune aux deux lectures.
   *
   * @param id pour ne lire qu'une categorie ; absent pour les lire toutes
   *
   * Une seule methode plutot que deux requetes jumelles : la sous-requete de
   * comptage n'a ainsi qu'une definition, et le jour ou elle changera - par
   * exemple pour ne compter que les aliments d'un referentiel donne - elle
   * changera au meme endroit pour les deux routes.
   */
  private async interroger(id?: string): Promise<CategoryDto[]> {
    const requete = this.categories
      .createQueryBuilder('c')
      .select(['c.id AS id', 'c.name AS name', 'c.description AS description'])
      .addSelect(`(SELECT count(*) FROM food_items fi WHERE fi.category_id = c.id)`, 'item_count')
      .orderBy('c.name', 'ASC');

    if (id !== undefined) {
      requete.where('c.id = :id', { id });
    }

    const lignes = await requete.getRawMany<{
      id: string;
      name: string;
      description: string | null;
      item_count: string;
    }>();

    return lignes.map((ligne) => ({
      id: ligne.id,
      name: ligne.name,
      description: ligne.description,
      // `count(*)` est un `bigint`, que le pilote renvoie en chaine pour ne pas
      // perdre de precision. Ici le nombre est petit et borne par la taille du
      // catalogue : la conversion est sans risque, contrairement a celle des
      // valeurs nutritionnelles, ou elle est interdite (D-012).
      itemCount: Number(ligne.item_count),
    }));
  }
}
