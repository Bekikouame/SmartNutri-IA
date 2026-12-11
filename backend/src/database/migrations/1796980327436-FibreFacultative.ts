import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * La fibre devient facultative — autorisee le 2026-12-11.
 *
 * ## LE PROBLEME MESURE
 *
 * L'import Open Food Facts rejetait **60 % des produits** faute de fibre.
 * Mesure sur la categorie « fromages » : 72 produits examines, 29 retenus.
 * Open Food Facts porte rarement `fiber_100g`, alors qu'il porte les quatre
 * autres valeurs.
 *
 * Les deux conduites possibles etaient mauvaises :
 *
 *  - **ecrire 0** : inventer une valeur nutritionnelle dans une application de
 *    sante. Un fromage affiche a « 0 g de fibres » est faux, pas incomplet ;
 *  - **rejeter la fiche** : perdre les calories, les proteines, les glucides,
 *    les lipides ET les allergenes d'un produit, pour une seule valeur
 *    manquante. Et les allergenes sont ce qui protege l'utilisateur.
 *
 * `NULL` dit la verite : « non renseignee ».
 *
 * ## DEUX COLONNES, ET NON UNE
 *
 * | Colonne | Pourquoi |
 * |---|---|
 * | `food_items.fiber_per_100g` | la source ne la porte pas |
 * | `meal_items.fiber` | elle est **calculee** depuis la precedente : `round(quantity_g / 100 * fiber_per_100g, 2)` rend `NULL` quand la source est `NULL`, et l'insertion echouerait |
 *
 * Oublier la seconde aurait rendu tout ajout d'un aliment sans fibre
 * impossible, avec une erreur 500 incomprehensible.
 *
 * Les deux CHECK existants (`ck_food_items_fiber`, `ck_meal_items_fiber`) sont
 * conserves tels quels : en SQL, une contrainte CHECK est satisfaite quand elle
 * s'evalue a `NULL`. Ils continuent donc de refuser une valeur negative, et
 * acceptent l'absence de valeur.
 *
 * ## AUCUNE DONNEE N'EST TOUCHEE
 *
 * `DROP NOT NULL` n'ecrit rien : les lignes existantes gardent leur valeur.
 * Seules les ecritures futures peuvent omettre la fibre.
 *
 * ## CE QUE LE TOTAL D'UN REPAS DEVIENT
 *
 * `sum()` ignore les `NULL` : un repas melangeant une fibre connue et une
 * inconnue aurait affiche la somme des connues, comme si elle etait complete -
 * une sous-estimation silencieuse. La requete des repas rend donc desormais
 * `NULL` des qu'**un seul** aliment du repas a une fibre inconnue. Voir
 * `meals.service.ts` ; ce n'est pas dans cette migration, mais c'en est la
 * consequence directe.
 */
export class FibreFacultative1796980327436 implements MigrationInterface {
  public name = 'FibreFacultative1796980327436';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "food_items" ALTER COLUMN "fiber_per_100g" DROP NOT NULL`);
    await queryRunner.query(`ALTER TABLE "meal_items" ALTER COLUMN "fiber" DROP NOT NULL`);
  }

  /**
   * Remet les deux colonnes obligatoires.
   *
   * ## CETTE ANNULATION PEUT ECHOUER, ET C'EST VOULU
   *
   * `SET NOT NULL` est refuse par PostgreSQL s'il existe une seule ligne a
   * `NULL`. L'annulation echouera donc des qu'une fiche sans fibre aura ete
   * importee.
   *
   * L'alternative aurait ete de remplir les `NULL` avec 0 pour que l'annulation
   * passe toujours. Elle est ecartee : cela inventerait des valeurs
   * nutritionnelles, et ferait passer « non renseignee » pour « zero gramme de
   * fibres » - exactement ce que cette migration existe pour eviter.
   *
   * Pour annuler reellement, il faut donc decider d'abord quoi faire des fiches
   * concernees : les completer a la source, ou les supprimer. C'est une
   * decision de donnees, pas de schema.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "meal_items" ALTER COLUMN "fiber" SET NOT NULL`);
    await queryRunner.query(`ALTER TABLE "food_items" ALTER COLUMN "fiber_per_100g" SET NOT NULL`);
  }
}
