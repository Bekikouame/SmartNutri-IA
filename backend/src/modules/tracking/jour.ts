import { BadRequestException } from '@nestjs/common';

import { verifierDateNue } from '../../common/utils/dates.js';

/**
 * Le regroupement journalier : la seule decision de l'etape 11 qui touche
 * toutes les autres.
 *
 * ## LE PROBLEME
 *
 * Un resume quotidien agrege trois sources qui ne portent pas la meme notion
 * de temps :
 *
 *  - `meals.meal_date` est une **date nue**, choisie par le client. Aucun
 *    fuseau n'intervient : si l'utilisateur dit « c'etait mon dejeuner du
 *    9 decembre », c'est le 9 decembre.
 *  - `activity_sessions.performed_at` et `water_intake.consumed_at` sont des
 *    **instants** (`timestamptz`). Decider a quelle journee appartient un
 *    instant demande un fuseau, et ce choix n'a pas de reponse neutre.
 *
 * La decision D-020 de l'etape 9 avait explicitement renvoye ce point ici.
 *
 * ## LA DECISION
 *
 * Le decoupage se fait dans le fuseau de l'utilisateur -
 * `user_settings.timezone`, par defaut `UTC` - et nulle part ailleurs dans le
 * code.
 *
 * L'etape 11 avait d'abord decoupe en UTC pour tout le monde, faute de colonne
 * pour porter autre chose : un verre d'eau bu a 00 h 30 a Paris en hiver etait
 * compte la veille. C'etait la limite la plus visible de cette etape, et elle
 * etait **confinee a ce fichier** precisement pour que la correction ne touche
 * qu'une expression. Elle n'a effectivement touche que celle-ci, plus la
 * deduction du jour cote TypeScript (`joursDesInstants`), qui avait le meme
 * defaut sans etre au meme endroit.
 *
 * ## POURQUOI UN INTERVALLE, ET NON UN CAST EN `date`
 *
 * Deux formes donnent le meme resultat :
 *
 *     (w.consumed_at AT TIME ZONE 'UTC')::date = $2::date       -- lisible
 *     w.consumed_at >= <borne basse> AND w.consumed_at < <borne haute>
 *
 * Mesure sur `EXPLAIN`, avec l'index `idx_water_intake_user_date (user_id,
 * consumed_at)` :
 *
 *  - la premiere donne un `Bitmap Heap Scan` dont la condition d'index ne
 *    porte que `user_id` : chaque ligne de l'utilisateur est ensuite filtree ;
 *  - la seconde donne un `Index Scan` dont la condition d'index porte **les
 *    deux colonnes**.
 *
 * Un `::date` applique a la colonne la rend inutilisable par l'index. Sur un
 * historique de plusieurs annees, la difference n'est pas theorique.
 */

/**
 * Borne d'un jour, en instant, a partir d'un parametre SQL portant une date.
 *
 * @param parametreDate le `$n` qui porte la date, par exemple `'$2'`
 * @param decalageJours 0 pour le debut du jour, 1 pour le debut du suivant
 *
 * ## LE PIEGE EVITE, MESURE EN BASE
 *
 * On pourrait croire que `$2::date::timestamptz` suffit. C'est faux : ce cast
 * utilise le fuseau **de la session PostgreSQL**. Mesure, pour le 9 decembre :
 *
 *     SET timezone = 'Pacific/Kiritimati';  -> 2026-12-09 00:00:00+14
 *     SET timezone = 'Pacific/Niue';        -> 2026-12-09 00:00:00-11
 *
 * Soit deux instants distants de **25 heures**. Le contenu des resumes
 * dependrait alors du reglage du serveur, et changerait sans qu'aucune donnee
 * ne bouge.
 *
 * La forme retenue, `($2::date)::timestamp AT TIME ZONE 'UTC'`, donne le meme
 * instant sous les deux fuseaux - verifie par la meme mesure.
 */
/**
 * Le fuseau de l'utilisateur, lu PAR la requete.
 *
 * ## POURQUOI UNE SOUS-REQUETE, ET NON UN PARAMETRE DE PLUS
 *
 * Le fuseau est devenu une colonne de `user_settings` le 2026-12-11. Trois
 * facons de l'amener dans ces expressions etaient possibles :
 *
 *  1. **un parametre supplementaire** : chaque service aurait du lire le
 *     fuseau avant sa requete - une lecture de plus par appel, et cinq
 *     services a modifier de la meme facon, donc cinq occasions de divergir ;
 *  2. **un reglage de session** (`SET timezone`) : il vaut pour la connexion
 *     entiere, donc pour les requetes suivantes du pool. C'est exactement le
 *     piege que D-022 avait mesure - 25 heures d'ecart entre deux fuseaux de
 *     session ;
 *  3. **cette sous-requete**, retenue.
 *
 * Elle ne correspelle a aucune table de la requete englobante : PostgreSQL
 * l'evalue **une seule fois** (InitPlan), et les predicats restent de la forme
 * `colonne >= constante`, donc utilisables par un index. Verifie par EXPLAIN.
 *
 * `coalesce` avec `'UTC'` : un compte sans ligne de reglages est une
 * incoherence de la base, et sans ce garde-fou `AT TIME ZONE NULL` rendrait
 * NULL - tous les predicats seraient faux et l'utilisateur ne verrait plus
 * aucune donnee, **en silence**.
 *
 * Toutes les requetes concernees portent l'utilisateur en `$1` : c'est
 * verifie, et c'est la seule hypothese de cette expression.
 *
 * L'alias `reglages` est deliberement long : `s` aurait masque l'alias de la
 * requete englobante dans au moins un appelant - `s.performed_at` pour les
 * seances -, et un lecteur aurait eu raison de douter de ce qui etait designe.
 */
export const FUSEAU_UTILISATEUR_SQL = `coalesce((SELECT reglages.timezone FROM user_settings reglages WHERE reglages.user_id = $1), 'UTC')`;

export const borneDuJourSql = (parametreDate: string, decalageJours: 0 | 1): string => {
  const date = decalageJours === 0 ? `${parametreDate}::date` : `${parametreDate}::date + 1`;
  return `(${date})::timestamp AT TIME ZONE ${FUSEAU_UTILISATEUR_SQL}`;
};

/** Predicat « cet instant appartient a ce jour », utilisable par un index. */
export const instantDansLeJourSql = (colonne: string, parametreDate: string): string =>
  `${colonne} >= ${borneDuJourSql(parametreDate, 0)} AND ` +
  `${colonne} < ${borneDuJourSql(parametreDate, 1)}`;

/**
 * Le jour auquel appartient un instant, dans le fuseau de l'utilisateur.
 *
 * @param colonne l'expression d'instant a situer
 * @param fuseau l'expression donnant le fuseau. Par defaut la sous-requete
 *   ci-dessus, qui suppose `$1 = userId` - vrai pour toutes les requetes d'un
 *   seul utilisateur, et verifie.
 *
 * ## POURQUOI LE FUSEAU EST UN PARAMETRE
 *
 * Les rappels programmes parcourent **plusieurs** comptes dans une seule
 * requete : `$1` n'y designe aucun utilisateur, et la sous-requete par defaut
 * n'a aucun sens. Ils portent donc la colonne `user_settings.timezone` dans
 * leur propre jointure et la passent ici.
 *
 * L'alternative aurait ete d'ecrire `(x AT TIME ZONE c.timezone)::date` dans
 * le service des rappels. C'est trois mots, et c'est exactement comme cela
 * qu'une regle de decoupage se met a exister en deux endroits - puis a
 * diverger, sans que rien le signale. Un parametre coute moins cher qu'une
 * seconde definition.
 */
export const jourDeLInstantSql = (
  colonne: string,
  fuseau: string = FUSEAU_UTILISATEUR_SQL,
): string => `(${colonne} AT TIME ZONE ${fuseau})::date`;

/**
 * L'heure LOCALE d'un instant, de 0 a 23, dans un fuseau donne.
 *
 * Utilisee par les rappels programmes : « a partir de 15 heures chez
 * l'utilisateur » ne peut pas se decider en UTC. Meme raison qu'au-dessus pour
 * le fuseau explicite.
 *
 * `extract(hour FROM ...)` rend un `numeric` ; la comparaison se fait donc
 * contre un parametre `::int` cote appelant.
 */
export const heureLocaleSql = (colonne: string, fuseau: string): string =>
  `extract(hour FROM (${colonne} AT TIME ZONE ${fuseau}))`;

/**
 * L'agregation d'une PLAGE de journees, a partir des sources et d'elles seules.
 *
 * Rend une expression de table (`WITH ... totaux`) ou `totaux` porte une ligne
 * par journee de la plage, avec les huit totaux de `daily_summaries` et trois
 * compteurs de lignes sources. Parametres attendus : `$1` l'utilisateur, `$2`
 * le premier jour, `$3` le dernier - tous deux inclus.
 *
 * ## LES TROIS SOURCES, ET LA QUATRIEME QUI N'EN EST PAS UNE
 *
 * Le §5.19 les enumere : repas **confirmes**, activites, hydratation.
 * `detected_foods` n'est jamais lue, et l'interdit du §9 sur les detections non
 * validees est tenu **structurellement** : un repas non confirme n'a pas de
 * `meal_items`, donc il n'apporte rien a sommer. Il n'y a pas de filtre a
 * oublier, parce qu'il n'y a pas de filtre.
 *
 * ## POURQUOI UNE PLAGE ET NON UNE JOURNEE
 *
 * Recalculer trois mois, c'est 93 journees. Une requete par journee ferait 93
 * allers-retours ; ici le recalcul complet tient en **deux** instructions,
 * quelle que soit la largeur de la plage. `generate_series` fournit les
 * journees, y compris celles qui n'ont aucune donnee - indispensable pour
 * savoir qu'une ligne stockee doit disparaitre.
 *
 * ## POURQUOI `count(DISTINCT m.id)` ET NON `count(*)`
 *
 * La jointure avec `meal_items` multiplie la ligne du repas par son nombre
 * d'aliments. Un `count(*)` compterait les aliments, pas les repas. Le
 * `LEFT JOIN` est indispensable pour la raison inverse : un repas confirme sans
 * aucun aliment doit tout de meme compter pour un repas.
 *
 * ## POURQUOI DES COMPTEURS DE LIGNES SOURCES
 *
 * `sessions_count` et `intakes_count` ne sont pas stockes : ils servent a
 * decider si une journee **a des donnees**. Deduire ce fait des sommes serait
 * une inference de plus a verifier - une seance dont l'estimation de calories
 * est `null` a bien eu lieu. Compter les lignes ne demande rien a deviner.
 *
 * ## POURQUOI UNE SEULE EXPRESSION PARTAGEE
 *
 * Trois endroits ont besoin de ces totaux : le recalcul qui les stocke, la
 * suppression des journees devenues vides, et les statistiques. Les ecrire
 * trois fois, c'est se donner trois occasions de divergence - et la divergence
 * serait invisible, puisque chaque chemin resterait coherent avec lui-meme.
 */
export const agregationDesJoursSql = (): string => `
  WITH jours AS (
    SELECT d::date AS jour
      FROM generate_series($2::date, $3::date, interval '1 day') d
  ), repas AS (
    SELECT m.meal_date                       AS jour,
           count(DISTINCT m.id)              AS meals_count,
           coalesce(sum(i.calories), 0)      AS calories_consumed,
           coalesce(sum(i.proteins), 0)      AS proteins,
           coalesce(sum(i.carbohydrates), 0) AS carbohydrates,
           coalesce(sum(i.fats), 0)          AS fats
      FROM meals m
      LEFT JOIN meal_items i ON i.meal_id = m.id
     WHERE m.user_id = $1
       AND m.meal_date BETWEEN $2::date AND $3::date
       AND m.status = 'confirmed'
     GROUP BY m.meal_date
  ), seances AS (
    SELECT ${jourDeLInstantSql('s.performed_at')}                AS jour,
           count(*)                                              AS sessions_count,
           coalesce(sum(s.calories_burned_estimated), 0)          AS calories_burned_estimated,
           coalesce(sum(s.duration_minutes), 0)                   AS activity_minutes
      FROM activity_sessions s
     WHERE s.user_id = $1
       AND s.performed_at >= ${borneDuJourSql('$2', 0)}
       AND s.performed_at <  ${borneDuJourSql('$3', 1)}
     GROUP BY 1
  ), eau AS (
    SELECT ${jourDeLInstantSql('w.consumed_at')}  AS jour,
           count(*)                                AS intakes_count,
           coalesce(sum(w.quantity_ml), 0)         AS water_ml
      FROM water_intake w
     WHERE w.user_id = $1
       AND w.consumed_at >= ${borneDuJourSql('$2', 0)}
       AND w.consumed_at <  ${borneDuJourSql('$3', 1)}
     GROUP BY 1
  ), totaux AS (
    SELECT j.jour,
           coalesce(r.meals_count, 0)               AS meals_count,
           coalesce(r.calories_consumed, 0)         AS calories_consumed,
           coalesce(r.proteins, 0)                  AS proteins,
           coalesce(r.carbohydrates, 0)             AS carbohydrates,
           coalesce(r.fats, 0)                      AS fats,
           coalesce(s.sessions_count, 0)            AS sessions_count,
           coalesce(s.calories_burned_estimated, 0) AS calories_burned_estimated,
           coalesce(s.activity_minutes, 0)          AS activity_minutes,
           coalesce(e.intakes_count, 0)             AS intakes_count,
           coalesce(e.water_ml, 0)                  AS water_ml
      FROM jours j
      LEFT JOIN repas   r ON r.jour = j.jour
      LEFT JOIN seances s ON s.jour = j.jour
      LEFT JOIN eau     e ON e.jour = j.jour
  )`;

/**
 * Predicat « cette journee porte au moins une donnee source ».
 *
 * Une journee sans aucune donnee ne recoit **pas** de ligne de resume, et une
 * ligne existante dont la journee s'est videe est supprimee. La raison est la
 * lecon de l'etape 10 (D-021 §5) : une ligne a zero affirmerait « 0 kcal
 * consommee », ce qui est faux - l'utilisateur a mange, il n'a simplement rien
 * enregistre. Les statistiques divisent par les journees SUIVIES, et une fausse
 * journee a zero y entrerait comme une vraie.
 */
export const JOURNEE_AVEC_DONNEES = `(t.meals_count > 0 OR t.sessions_count > 0 OR t.intakes_count > 0)`;

/** Nombre maximal de journees recalculables en un appel. */
export const RECALCUL_JOURS_MAX = 93;

/** Nombre maximal de journees couvertes par une lecture ou une statistique. */
export const PERIODE_JOURS_MAX = 366;

/**
 * Traduit une fenetre de jours en conditions SQL et en parametres.
 *
 * Les deux historiques de suivi - releves de poids et prises d'eau - en ont
 * besoin a l'identique. La logique etait ecrite deux fois ; c'est exactement la
 * duplication qui finit par diverger, et la divergence serait invisible
 * puisque chaque copie resterait coherente avec elle-meme.
 *
 * @param colonne la colonne d'instant a borner, par exemple w.consumed_at
 * @param dto les bornes, chacune facultative
 * @param parametres les parametres deja constitues ; la fonction y ajoute les
 *   bornes fournies et renvoie le tout
 * @returns les conditions a joindre par AND, et les parametres completes
 * @throws {BadRequestException} date invalide, ou bornes inversees
 */
export function fenetreDeJours(
  colonne: string,
  dto: { from?: string; to?: string },
  parametres: unknown[],
): { conditions: string[]; parametres: unknown[] } {
  const conditions: string[] = [];
  const complets = [...parametres];

  // Les bornes sont verifiees SEPAREMENT, et pas seulement quand les deux sont
  // fournies : from=2026-02-30 respecte le format du DTO et doit etre refuse
  // meme sans to.
  if (dto.from !== undefined) {
    verifierDateNue(dto.from, 'from');
    complets.push(dto.from);
    conditions.push(`${colonne} >= ${borneDuJourSql(`$${String(complets.length)}`, 0)}`);
  }

  if (dto.to !== undefined) {
    verifierDateNue(dto.to, 'to');
    complets.push(dto.to);
    conditions.push(`${colonne} < ${borneDuJourSql(`$${String(complets.length)}`, 1)}`);
  }

  if (dto.from !== undefined && dto.to !== undefined && dto.to < dto.from) {
    // Comparaison de chaines volontaire : le format AAAA-MM-JJ est
    // lexicographiquement ordonne, donc exacte, et elle ne construit aucune
    // Date - donc aucun fuseau ne s'en mele.
    throw new BadRequestException(`La borne « to » (${dto.to}) precede « from » (${dto.from}).`);
  }

  return { conditions, parametres: complets };
}

/**
 * Le ou les jours auxquels appartiennent des instants, dans le fuseau de
 * l'utilisateur.
 *
 * @param manager de quoi interroger la base ; un `EntityManager` suffit
 * @param userId proprietaire, dont le fuseau decide du decoupage
 * @param instants les instants a situer ; les doublons sont ecartes
 * @returns les jours distincts, au format AAAA-MM-JJ
 *
 * ## POURQUOI CE CALCUL N'EST PAS FAIT EN TYPESCRIPT
 *
 * Il l'etait. Chaque appelant ecrivait `instant.toISOString().slice(0, 10)` -
 * donc le jour **UTC** - pour dire quelle journee recalculer. Tant que
 * l'agregation decoupait aussi en UTC, les deux etaient d'accord.
 *
 * Avec un fuseau par utilisateur, ils ne le sont plus, et le desaccord est
 * silencieux. Mesure, pour un compte a `Europe/Paris` :
 *
 *     seance a 2026-12-09T23:30:00Z
 *       jour UTC   : 2026-12-09   <- la journee qu'on recalculait
 *       jour local : 2026-12-10   <- la journee ou la seance compte
 *
 * On recalculait donc une journee qui ne contenait pas la seance, et on
 * laissait perimee celle qui la contenait. Aucune lecture ne le signalait : les
 * deux resumes restaient coherents avec eux-memes.
 *
 * La deduction du jour est donc faite par la MEME expression que
 * l'agregation - `jourDeLInstantSql` - et donc par PostgreSQL, qui porte la
 * base de fuseaux. Node en connait 418, PostgreSQL 487 : les faire decider
 * tous les deux etait une deuxieme source de divergence.
 *
 * ## UNE SEULE REQUETE, QUEL QUE SOIT LE NOMBRE D'INSTANTS
 *
 * `unnest` deplie le tableau en lignes. Deux instants - la journee qu'on
 * quitte et celle qu'on rejoint - ne coutent donc pas deux allers-retours.
 *
 * `::text` sur le resultat : sans lui le pilote rend un objet `Date` pour une
 * colonne `date`, que l'on reconvertirait en chaine par le fuseau du serveur -
 * exactement l'erreur que cette fonction corrige. Meme precaution que
 * `summary_date::text` dans les resumes.
 */
export async function joursDesInstants(
  manager: { query: <T>(sql: string, parametres?: unknown[]) => Promise<T> },
  userId: string,
  instants: readonly Date[],
): Promise<string[]> {
  if (instants.length === 0) {
    return [];
  }

  const lignes = await manager.query<{ jour: string }[]>(
    `SELECT DISTINCT ${jourDeLInstantSql('i.instant')}::text AS jour
       FROM unnest($2::timestamptz[]) AS i(instant)`,
    [userId, instants.map((instant) => instant.toISOString())],
  );

  return lignes.map((ligne) => ligne.jour);
}

/**
 * La journee en cours, dans le fuseau de l'utilisateur.
 *
 * @param manager de quoi interroger la base
 * @param userId proprietaire, dont le fuseau decide du decoupage
 * @returns le jour courant, au format AAAA-MM-JJ
 *
 * ## POURQUOI PAS `jourUtcAujourdHui()`
 *
 * « Aujourd'hui » n'est pas la meme date partout au meme moment. A 00 h 30 a
 * Paris en hiver, le jour UTC est **encore la veille**. Un utilisateur qui
 * demandait son resume « du jour » juste apres minuit recevait donc celui de la
 * veille, alors que ses saisies de la soiree etaient desormais rangees dans le
 * nouveau jour. Le defaut contredisait le decoupage.
 *
 * Le defaut est donc lu dans la base, par la meme expression de fuseau que
 * tout le reste de ce fichier. `now()` est l'instant de la transaction, et
 * PostgreSQL le situe dans le fuseau du compte.
 *
 * `::text` pour la meme raison que `joursDesInstants` : une colonne `date`
 * revient en objet `Date` chez le pilote.
 */
export async function jourCourantDe(
  manager: { query: <T>(sql: string, parametres?: unknown[]) => Promise<T> },
  userId: string,
): Promise<string> {
  const lignes = await manager.query<{ jour: string }[]>(
    `SELECT ${jourDeLInstantSql('now()')}::text AS jour`,
    [userId],
  );

  const jour = lignes[0]?.jour;
  if (jour === undefined) {
    // Inatteignable : un SELECT sans FROM rend toujours une ligne. Present
    // pour que le type soit honnete.
    throw new Error("La lecture de la journee courante n'a renvoye aucune ligne.");
  }

  return jour;
}
