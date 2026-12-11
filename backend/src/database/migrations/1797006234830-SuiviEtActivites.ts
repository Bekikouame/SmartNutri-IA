import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Suivi et activités : les trois limites des étapes 9 à 11 — autorisée le 2026-12-11.
 *
 * Trois colonnes ajoutées, aucune supprimée, aucune table créée. Chacune
 * corrige un manque relevé et documenté par l'étape qui l'a laissé.
 *
 * | Colonne | Manque corrigé | Relevé par |
 * |---|---|---|
 * | `user_settings.timezone` | le découpage des journées était en UTC pour tout le monde | D-022, « la limite la plus visible de l'étape 11 » |
 * | `activities.met` | l'estimation des calories utilisait un MET de BANDE, pas celui de l'activité | D-020, « la première source d'imprécision » |
 * | `activity_sessions.weight_kg_used` | le poids retenu pour l'estimation n'était pas conservé, donc le chiffre n'était pas vérifiable | D-020 |
 *
 * ## 1. `user_settings.timezone`
 *
 * L'étape 11 regroupait les instants par journée **UTC**, faute de colonne
 * pour porter autre chose : un verre d'eau bu à 00 h 30 à Paris comptait la
 * veille. Le découpage vivait déjà en un seul endroit — `jour.ts` — précisément
 * pour que cette correction ne demande qu'un paramètre.
 *
 * `NOT NULL DEFAULT 'UTC'` : les comptes existants gardent **exactement** le
 * comportement qu'ils avaient. Aucune journée ne se recalcule toute seule, et
 * aucun résumé déjà écrit ne change de sens.
 *
 * **Pourquoi aucun CHECK ne valide le fuseau.** Un identifiant IANA valide est
 * celui que la base de données de fuseaux connaît — `pg_timezone_names` en
 * compte 487 ici — et cette liste **évolue** avec les décisions politiques des
 * États. Un CHECK devrait l'interroger, donc ne serait pas immuable, et
 * PostgreSQL le refuse. Pire : une liste figée dans un CHECK rendrait
 * inécrivable un fuseau créé après la migration.
 *
 * La validation est donc applicative, contre `Intl.supportedValuesOf`, qui
 * suit la base de fuseaux du système.
 *
 * ## 2. `activities.met`
 *
 * L'étape 9 estime les calories par `MET × poids × heures`, avec un MET
 * **représentant de bande** : 2,5 / 4,5 / 7,0 pour les trois intensités. Le
 * Compendium of Physical Activities donne des valeurs par activité — la marche
 * rapide n'a pas le MET du yoga, même si les deux sont « modérés ».
 *
 * `NULL` autorisé, et c'est le point : une activité sans MET propre garde le
 * représentant de sa bande. La colonne **améliore** sans rien casser, et une
 * valeur absente n'est pas inventée.
 *
 * ## 3. `activity_sessions.weight_kg_used`
 *
 * L'estimation était un chiffre invérifiable : on ne savait pas avec quel poids
 * elle avait été calculée. La colonne le conserve, ce qui rend l'estimation
 * **reproductible** — et permet de distinguer « estimation faite avec 70 kg »
 * de « estimation impossible, aucun poids connu ».
 *
 * `NULL` quand aucun poids n'était connu : exactement les cas où
 * `calories_burned_estimated` est déjà `NULL`.
 */
export class SuiviEtActivites1797006234830 implements MigrationInterface {
  public name = 'SuiviEtActivites1797006234830';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // --- 1. Le fuseau horaire de l'utilisateur ---------------------------
    await queryRunner.query(
      `ALTER TABLE "user_settings" ADD COLUMN "timezone" text NOT NULL DEFAULT 'UTC'`,
    );

    // Un CHECK de forme, et non de validite : il ecarte les valeurs
    // manifestement fausses - vides, avec espaces, demesurees - sans
    // pretendre connaitre la liste des fuseaux, qui evolue.
    await queryRunner.query(`
      ALTER TABLE "user_settings"
        ADD CONSTRAINT "ck_user_settings_timezone"
        CHECK (timezone ~ '^[A-Za-z][A-Za-z0-9_+/-]{1,63}$')
    `);

    // --- 2. Le MET propre a chaque activite ------------------------------
    await queryRunner.query(`ALTER TABLE "activities" ADD COLUMN "met" numeric(4,2)`);

    // Bornes du Compendium of Physical Activities : le repos complet vaut 1
    // par definition, et les efforts les plus intenses mesures plafonnent
    // vers 23 (course a 22 km/h). Une valeur hors de ces bornes est une
    // erreur de saisie, pas une activite extraordinaire.
    await queryRunner.query(`
      ALTER TABLE "activities"
        ADD CONSTRAINT "ck_activities_met"
        CHECK (met IS NULL OR (met >= 1 AND met <= 25))
    `);

    // --- 3. Le poids retenu, conserve avec l'estimation ------------------
    await queryRunner.query(
      `ALTER TABLE "activity_sessions" ADD COLUMN "weight_kg_used" numeric(5,2)`,
    );

    // Memes bornes que `weight_records.weight_kg` : c'est de la que la valeur
    // vient.
    await queryRunner.query(`
      ALTER TABLE "activity_sessions"
        ADD CONSTRAINT "ck_activity_sessions_weight_used"
        CHECK (weight_kg_used IS NULL OR (weight_kg_used >= 20 AND weight_kg_used <= 500))
    `);
  }

  /**
   * Retire les trois colonnes.
   *
   * Aucune perte de donnee anterieure a cette migration : les trois colonnes
   * n'existaient pas. Ce qui est perdu, c'est ce qui aura ete ecrit depuis -
   * les fuseaux choisis par les utilisateurs, les MET renseignes, et les poids
   * conserves avec les estimations.
   *
   * Consequence a connaitre : apres annulation, le decoupage des journees
   * redevient UTC pour tout le monde, donc les resumes quotidiens d'un
   * utilisateur a Noumea changeront de contenu au prochain recalcul.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "activity_sessions" DROP CONSTRAINT "ck_activity_sessions_weight_used"`,
    );
    await queryRunner.query(`ALTER TABLE "activity_sessions" DROP COLUMN "weight_kg_used"`);

    await queryRunner.query(`ALTER TABLE "activities" DROP CONSTRAINT "ck_activities_met"`);
    await queryRunner.query(`ALTER TABLE "activities" DROP COLUMN "met"`);

    await queryRunner.query(
      `ALTER TABLE "user_settings" DROP CONSTRAINT "ck_user_settings_timezone"`,
    );
    await queryRunner.query(`ALTER TABLE "user_settings" DROP COLUMN "timezone"`);
  }
}
