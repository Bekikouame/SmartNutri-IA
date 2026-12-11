import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Allergenes : la composition des aliments, et le lien avec les allergies declarees.
 *
 * ## LE DEFAUT CORRIGE
 *
 * Jusqu'ici, l'alerte d'allergie se faisait sur le **nom** de l'aliment, par
 * similarite trigramme. Mesure en SQL sur le catalogue reel :
 *
 *     word_similarity('lait', 'riz au lait')            = 1,000
 *     word_similarity('lait', 'creme fraiche epaisse')  = 0,000
 *
 * Une creme fraiche contient du lait, et aucune alerte ne se declenchait.
 * Ce n'etait pas un bug : l'information n'existait pas en base. `food_items`
 * ne porte que des valeurs nutritionnelles, et `user_allergies.allergy_name`
 * est un champ libre sans reference.
 *
 * ## CE QUE CETTE MIGRATION AJOUTE, ET CE QU'ELLE NE TOUCHE PAS
 *
 * | Objet | Operation |
 * |---|---|
 * | `allergen_presence` | type enumere cree |
 * | `allergens` | table creee, et **semee** avec les 14 allergenes reglementaires |
 * | `food_item_allergens` | table creee |
 * | `food_items.allergens_reviewed_at` | colonne ajoutee, `NULL` |
 * | `user_allergies.allergen_id` | colonne ajoutee, `NULL`, puis **resolue** pour les lignes existantes |
 *
 * **Aucune table n'est supprimee, renommee ou fusionnee. Aucune colonne n'est
 * retiree. Aucune donnee n'est perdue.** Le `down()` defait exactement ce que
 * le `up()` a fait, et il est teste.
 *
 * Le projet passe de 21 a **23 tables**, avec l'accord du proprietaire du
 * projet obtenu le 2026-12-10.
 *
 * ## LES 14 ALLERGENES NE SONT PAS UN CHOIX
 *
 * Ce sont ceux du **reglement (UE) n° 1169/2011, annexe II**. Les codes sont
 * ceux d'Open Food Facts, sans prefixe de langue, pour que l'import de
 * composition se rapproche sans table de correspondance.
 *
 * ## LES SYNONYMES SERVENT A UNE RESOLUTION EXACTE, JAMAIS APPROCHANTE
 *
 * Ils permettent de reconnaitre `milk` dans « lactose » ou « beurre ». La
 * comparaison se fait sur le texte replie - minuscules, sans accent - et par
 * EGALITE. Un rapprochement approchant ferait resoudre « laitue » vers
 * « lait », et declencherait une alerte au lait sur une salade : une alerte
 * fausse apprend a l'utilisateur a les ignorer, ce qui est pire que pas
 * d'alerte.
 */
export class Allergenes1796908432574 implements MigrationInterface {
  public name = 'Allergenes1796908432574';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // --- 1. Le type de presence ------------------------------------------
    // Deux valeurs seulement, et surtout PAS de valeur « absent » : voir
    // `food.enums.ts`. Une valeur « absent » finirait par etre lue comme une
    // garantie d'innocuite.
    await queryRunner.query(
      `CREATE TYPE "public"."allergen_presence" AS ENUM('contains', 'may_contain')`,
    );

    // --- 2. La table de reference ----------------------------------------
    await queryRunner.query(`
      CREATE TABLE "allergens" (
        "id"           uuid        NOT NULL DEFAULT uuidv7(),
        "code"         text        NOT NULL,
        "label_fr"     text        NOT NULL,
        "is_regulated" boolean     NOT NULL DEFAULT true,
        "synonyms"     text[]      NOT NULL DEFAULT '{}'::text[],
        "created_at"   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_allergens" PRIMARY KEY ("id"),
        CONSTRAINT "ck_allergens_code"  CHECK (code ~ '^[a-z0-9-]{2,60}$'),
        CONSTRAINT "ck_allergens_label" CHECK (length(label_fr) BETWEEN 1 AND 120)
      )
    `);

    // Le code est la cle utilisee par l'import : son unicite est la condition
    // pour qu'un import ne cree pas deux references du meme allergene.
    await queryRunner.query(`CREATE UNIQUE INDEX "allergens_code_unique" ON "allergens" ("code")`);

    // Index GIN sur le tableau de synonymes : la resolution d'un texte libre
    // fait `$1 = ANY(synonyms)`, qui parcourrait les 14 lignes sans index. A
    // 14 lignes c'est sans effet mesurable ; l'index est pose parce que la
    // liste peut s'etendre, et qu'un ajout futur ne doit pas degrader une
    // requete faite a chaque ecriture d'allergie.
    await queryRunner.query(
      `CREATE INDEX "idx_allergens_synonyms" ON "allergens" USING gin ("synonyms")`,
    );

    // --- 3. Le semis : reglement (UE) 1169/2011, annexe II ----------------
    // Les synonymes sont ecrits REPLIES - minuscules, sans accent - parce que
    // c'est sous cette forme que la resolution compare. « cereales » et non
    // « cereales » accentue, « fruits a coque » et non « fruits à coque ».
    await queryRunner.query(`
      INSERT INTO "allergens" ("code", "label_fr", "synonyms") VALUES
        ('gluten', 'Gluten (ble, seigle, orge, avoine)',
         '{gluten,ble,froment,seigle,orge,avoine,epeautre,kamut,cereales,farine,"farine de ble"}'),
        ('crustaceans', 'Crustaces',
         '{crustaces,crustace,crevette,crevettes,crabe,homard,langoustine,ecrevisse}'),
        ('eggs', 'Oeufs',
         '{oeuf,oeufs,"blanc d''oeuf","jaune d''oeuf",ovoproduit,albumine}'),
        ('fish', 'Poissons',
         '{poisson,poissons,cabillaud,saumon,thon,anchois,sardine,merlu,colin}'),
        ('peanuts', 'Arachides',
         '{arachide,arachides,cacahuete,cacahuetes,"beurre de cacahuete"}'),
        ('soybeans', 'Soja',
         '{soja,soya,"lecithine de soja",tofu,edamame}'),
        ('milk', 'Lait et produits laitiers',
         '{lait,lactose,"produits laitiers","produit laitier",beurre,creme,fromage,yaourt,caseine,"petit-lait",lactoserum,"lait de vache"}'),
        ('nuts', 'Fruits a coque',
         '{"fruits a coque","fruit a coque",amande,amandes,noisette,noisettes,noix,"noix de cajou",pistache,pistaches,"noix du bresil",macadamia,pecan}'),
        ('celery', 'Celeri',
         '{celeri,celeris,"celeri-rave","celeri branche"}'),
        ('mustard', 'Moutarde',
         '{moutarde,"graines de moutarde",sinapis}'),
        ('sesame-seeds', 'Graines de sesame',
         '{sesame,"graines de sesame",tahini,tahine}'),
        ('sulphur-dioxide-and-sulphites', 'Anhydride sulfureux et sulfites',
         '{sulfites,sulfite,"anhydride sulfureux","dioxyde de soufre",so2}'),
        ('lupin', 'Lupin',
         '{lupin,lupins,"farine de lupin"}'),
        ('molluscs', 'Mollusques',
         '{mollusques,mollusque,moule,moules,huitre,huitres,escargot,escargots,calmar,poulpe,seiche,"saint-jacques"}')
    `);

    // --- 4. La composition ------------------------------------------------
    await queryRunner.query(`
      CREATE TABLE "food_item_allergens" (
        "id"           uuid                 NOT NULL DEFAULT uuidv7(),
        "food_item_id" uuid                 NOT NULL,
        "allergen_id"  uuid                 NOT NULL,
        "presence"     "public"."allergen_presence" NOT NULL,
        "source"       text                 NOT NULL,
        "created_at"   timestamptz          NOT NULL DEFAULT now(),
        CONSTRAINT "pk_food_item_allergens" PRIMARY KEY ("id"),
        CONSTRAINT "food_item_allergens_unique" UNIQUE ("food_item_id", "allergen_id"),
        CONSTRAINT "ck_food_item_allergens_source" CHECK (length(source) BETWEEN 1 AND 120)
      )
    `);

    // CASCADE sur la fiche : la composition n'a aucun sens sans elle.
    await queryRunner.query(`
      ALTER TABLE "food_item_allergens"
        ADD CONSTRAINT "fk_food_item_allergens_item"
        FOREIGN KEY ("food_item_id") REFERENCES "food_items"("id") ON DELETE CASCADE
    `);

    // RESTRICT sur l'allergene : supprimer « lait » alors que des fiches le
    // declarent ferait disparaitre autant d'alertes, en silence.
    await queryRunner.query(`
      ALTER TABLE "food_item_allergens"
        ADD CONSTRAINT "fk_food_item_allergens_allergen"
        FOREIGN KEY ("allergen_id") REFERENCES "allergens"("id") ON DELETE RESTRICT
    `);

    await queryRunner.query(
      `CREATE INDEX "idx_food_item_allergens_item" ON "food_item_allergens" ("food_item_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_food_item_allergens_allergen" ON "food_item_allergens" ("allergen_id")`,
    );

    // --- 5. « Verifie » n'est pas « vide » --------------------------------
    // Sans cette colonne, une fiche sans ligne de composition et une fiche
    // verifiee sans allergene seraient indistinguables, et l'API repondrait
    // « aucun allergene » pour une fiche que personne n'a jamais regardee.
    await queryRunner.query(
      `ALTER TABLE "food_items" ADD COLUMN "allergens_reviewed_at" timestamptz`,
    );

    // --- 6. Le lien avec les allergies declarees --------------------------
    await queryRunner.query(`ALTER TABLE "user_allergies" ADD COLUMN "allergen_id" uuid`);
    await queryRunner.query(`
      ALTER TABLE "user_allergies"
        ADD CONSTRAINT "fk_user_allergies_allergen"
        FOREIGN KEY ("allergen_id") REFERENCES "allergens"("id") ON DELETE RESTRICT
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_user_allergies_allergen" ON "user_allergies" ("allergen_id")`,
    );

    // --- 7. Resolution des allergies DEJA declarees -----------------------
    // Les comptes existants ont declare leurs allergies en texte libre. Les
    // laisser non resolues reviendrait a reserver la correction aux nouveaux
    // comptes : ceux qui ont declare « lait » hier doivent etre proteges
    // aujourd'hui.
    //
    // La comparaison est EXACTE sur le texte replie, jamais approchante -
    // meme regle que la resolution applicative. `sans_accent` vient de la
    // migration de l'etape 6 ; elle ne replie pas la casse, d'ou le `lower()`
    // explicite (constat de l'etape 9).
    await queryRunner.query(`
      UPDATE "user_allergies" ua
         SET "allergen_id" = a."id"
        FROM "allergens" a
       WHERE ua."allergen_id" IS NULL
         AND (
           lower(sans_accent(ua."allergy_name")) = a."code"
           OR lower(sans_accent(ua."allergy_name")) = ANY(
                SELECT lower(sans_accent(s)) FROM unnest(a."synonyms") AS s
              )
         )
    `);
  }

  /**
   * Defait exactement ce que `up()` a fait.
   *
   * ## CE QUE L'ANNULATION DETRUIT, ET IL FAUT LE SAVOIR
   *
   * Les lignes de `food_item_allergens` sont perdues : c'est la table
   * elle-meme qui disparait. Une composition importee devra etre reimportee.
   * `food_items` et `user_allergies` ne perdent, elles, que les deux colonnes
   * ajoutees - aucune donnee anterieure a cette migration n'est touchee.
   *
   * L'ordre est l'inverse strict de `up()` : les cles etrangeres avant les
   * tables, les tables avant le type enumere - PostgreSQL refusant de
   * supprimer un type encore utilise par une colonne.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "idx_user_allergies_allergen"`);
    await queryRunner.query(
      `ALTER TABLE "user_allergies" DROP CONSTRAINT "fk_user_allergies_allergen"`,
    );
    await queryRunner.query(`ALTER TABLE "user_allergies" DROP COLUMN "allergen_id"`);

    await queryRunner.query(`ALTER TABLE "food_items" DROP COLUMN "allergens_reviewed_at"`);

    await queryRunner.query(`DROP TABLE "food_item_allergens"`);
    await queryRunner.query(`DROP TABLE "allergens"`);
    await queryRunner.query(`DROP TYPE "public"."allergen_presence"`);
  }
}
