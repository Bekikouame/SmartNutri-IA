import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Etape 6 — rend la recherche du catalogue utilisable, et corrige un defaut.
 *
 * AUCUNE TABLE, AUCUNE COLONNE N'EST TOUCHEE. Cette migration ne porte que sur
 * une extension, une fonction et deux index.
 *
 * ## 1. Defaut corrige : la source etait sensible a la casse
 *
 * L'etape 3 a cree `UNIQUE (lower(name), source)`. Le nom est insensible a la
 * casse, la source **ne l'est pas** : `('Riz blanc', 'CIQUAL')` et
 * `('riz blanc', 'ciqual')` pouvaient donc coexister, c'est-a-dire le meme
 * aliment deux fois dans le meme referentiel - exactement ce que cette
 * contrainte devait empecher.
 *
 * Le defaut avait ete repere a l'etape 3 par un test qui l'a documente, et son
 * traitement reporte a l'etape 6. L'index est refait avec `lower(source)`.
 *
 * ## 2. Recherche insensible aux ACCENTS
 *
 * L'index trigramme de l'etape 3 portait sur `name` brut. Dans un catalogue
 * alimentaire francais, cela rend la recherche inutilisable : « creme »
 * ne trouve pas « Creme fraiche », « peche » ne trouve pas « Peche jaune »,
 * « boeuf » ne trouve pas « Bœuf hache ». Or personne ne tape les accents dans
 * un champ de recherche sur telephone.
 *
 * `unaccent` est une extension fournie avec PostgreSQL, comme `pg_trgm`.
 *
 * ### Pourquoi une fonction enveloppe est NECESSAIRE
 *
 * `unaccent(text)` est declaree **STABLE**, et non IMMUTABLE : elle depend du
 * dictionnaire `unaccent`, qui peut etre modifie. PostgreSQL refuse donc de
 * l'utiliser dans un index - une expression d'index doit etre immuable, sinon
 * l'index pourrait cesser de correspondre a son contenu.
 *
 * La forme a deux arguments, `unaccent('unaccent', $1)`, nomme explicitement
 * le dictionnaire. L'envelopper dans une fonction declaree IMMUTABLE est le
 * procede documente par PostgreSQL. La responsabilite est assumee : si le
 * dictionnaire `unaccent` etait modifie un jour, l'index devrait etre
 * reconstruit (`REINDEX`).
 */
export class CatalogueRecherche1796720487110 implements MigrationInterface {
  public name = 'CatalogueRecherche1796720487110';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // --- 1. Extension et fonction enveloppe -----------------------------
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS unaccent`);

    // `PARALLEL SAFE` et `STRICT` : la fonction est purement calculatoire et
    // renvoie NULL pour NULL, ce qui permet au planificateur de l'utiliser
    // librement.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION sans_accent(texte text) RETURNS text
        LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
      AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, texte) $$
    `);

    // --- 2. Index trigramme sur le nom SANS ACCENT ----------------------
    await queryRunner.query(`DROP INDEX food_items_name_trgm`);
    await queryRunner.query(`
      CREATE INDEX food_items_name_trgm
        ON food_items USING gin (sans_accent(name) gin_trgm_ops)
    `);

    // --- 3. Unicite : la source devient insensible a la casse ------------
    await queryRunner.query(`DROP INDEX food_items_name_source_unique`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX food_items_name_source_unique
        ON food_items (lower(name), lower(source))
    `);
  }

  /**
   * Retour a l'etat de l'etape 3, defaut de casse compris.
   *
   * `sans_accent` est supprimee APRES l'index qui l'utilise : l'ordre inverse
   * echouerait, PostgreSQL refusant de supprimer une fonction dont depend un
   * index.
   *
   * L'extension `unaccent` n'est PAS supprimee, pour la meme raison que
   * `pg_trgm` a l'etape 3 : une extension peut servir a autre chose dans la
   * meme base, et un `down()` ne doit defaire que ce que son `up()` a fait de
   * specifique au schema.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX food_items_name_source_unique`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX food_items_name_source_unique ON food_items (lower(name), source)`,
    );

    await queryRunner.query(`DROP INDEX food_items_name_trgm`);
    await queryRunner.query(
      `CREATE INDEX food_items_name_trgm ON food_items USING gin (name gin_trgm_ops)`,
    );

    await queryRunner.query(`DROP FUNCTION sans_accent(text)`);
  }
}
