import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Table `refresh_tokens` : 21e table du projet, ajoutee a l'etape 4.
 *
 * ROLE DE CETTE CLASSE
 * Creer l'etat cote serveur sans lequel la deconnexion exigee au §4 du plan ne
 * peut rien revoquer. Voir `refresh-token.entity.ts` pour la justification du
 * modele, et D-015 dans `docs/decisions.md` pour celle de l'ajout.
 *
 * AVERTISSEMENT SUR SA PROVENANCE
 *
 * Le SQL ci-dessous a ete produit par `typeorm migration:generate`, puis
 * **relu et amende**. La migration generee commencait par quatre instructions
 * destructrices :
 *
 *     ALTER TABLE "ai_analyses" DROP CONSTRAINT "ai_analyses_image_coherente"
 *     DROP INDEX "public"."food_items_name_source_unique"
 *     DROP INDEX "public"."food_items_name_trgm"
 *     DROP INDEX "public"."user_allergies_nom_unique"
 *
 * TypeORM ne sait pas lire ces objets dans les metadonnees d'entite et les
 * prend donc pour des objets a supprimer. Appliquees, ces quatre lignes
 * auraient detruit la coherence image/repas et trois unicites, sans perdre une
 * seule ligne de donnees - donc sans rien de visible. Elles ont ete retirees.
 *
 * C'est le cas concret prevu par la decision D-013 : toute migration generee
 * est relue. `test/schema.e2e-spec.ts` echoue si l'un de ces objets disparait.
 */
export class RefreshTokens1796704670928 implements MigrationInterface {
  public name = 'RefreshTokens1796704670928';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."refresh_token_revocation_reason" AS ENUM('rotated', 'logout', 'reuse_detected', 'account_erasure')`,
    );

    await queryRunner.query(
      `CREATE TABLE "refresh_tokens" (` +
        `"id" uuid NOT NULL DEFAULT uuidv7(), ` +
        `"user_id" uuid NOT NULL, ` +
        `"family_id" uuid NOT NULL, ` +
        `"token_hash" text NOT NULL, ` +
        `"expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, ` +
        `"revoked_at" TIMESTAMP WITH TIME ZONE, ` +
        `"revoked_reason" "public"."refresh_token_revocation_reason", ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `CONSTRAINT "ck_refresh_tokens_expiration" CHECK (expires_at > created_at), ` +
        `CONSTRAINT "ck_refresh_tokens_revocation_coherente" CHECK ((revoked_at IS NULL AND revoked_reason IS NULL) OR (revoked_at IS NOT NULL AND revoked_reason IS NOT NULL)), ` +
        `CONSTRAINT "PK_7d8bee0204106019488c4c50ffa" PRIMARY KEY ("id"))`,
    );

    // Recherche du jeton presente par le client : une seule lecture d'index.
    await queryRunner.query(
      `CREATE UNIQUE INDEX "refresh_tokens_token_hash_unique" ON "refresh_tokens" ("token_hash")`,
    );

    // Revocation en masse : tous les jetons d'un compte, toute une lignee.
    await queryRunner.query(
      `CREATE INDEX "idx_refresh_tokens_user" ON "refresh_tokens" ("user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_refresh_tokens_family" ON "refresh_tokens" ("family_id")`,
    );

    // Index PARTIEL : seuls les jetons encore valables y figurent. La table
    // grossit indefiniment, l'index non.
    await queryRunner.query(
      `CREATE INDEX "idx_refresh_tokens_actifs" ON "refresh_tokens" ("user_id") WHERE revoked_at IS NULL`,
    );

    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" ADD CONSTRAINT "fk_refresh_tokens_user" ` +
        `FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" DROP CONSTRAINT "fk_refresh_tokens_user"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_refresh_tokens_actifs"`);
    await queryRunner.query(`DROP INDEX "public"."idx_refresh_tokens_family"`);
    await queryRunner.query(`DROP INDEX "public"."idx_refresh_tokens_user"`);
    await queryRunner.query(`DROP INDEX "public"."refresh_tokens_token_hash_unique"`);
    await queryRunner.query(`DROP TABLE "refresh_tokens"`);
    await queryRunner.query(`DROP TYPE "public"."refresh_token_revocation_reason"`);
  }
}
