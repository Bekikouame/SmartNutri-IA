import {
  agregationDesJoursSql,
  borneDuJourSql,
  instantDansLeJourSql,
  JOURNEE_AVEC_DONNEES,
  jourDeLInstantSql,
  PERIODE_JOURS_MAX,
  RECALCUL_JOURS_MAX,
} from './jour.js';

/**
 * Le regroupement journalier.
 *
 * ## CE QUE CES TESTS PEUVENT, ET CE QU'ILS NE PEUVENT PAS
 *
 * Ils verifient la FORME du SQL produit. La justesse du resultat, elle, ne se
 * demontre qu'en base, et c'est le role de `test/tracking.e2e-spec.ts` : une
 * prise a 23 h 30 doit tomber la veille, une a 00 h 30 le jour meme.
 *
 * Ce que ces tests apportent est autre chose, et vaut la peine : ils figent
 * deux decisions MESUREES que rien d'autre ne protege. Toutes deux portent sur
 * une forme d'ecriture qui marche a l'oeil nu et qui est fausse.
 */
describe('Le regroupement journalier — etape 11', () => {
  describe('borneDuJourSql', () => {
    it('convertit en passant par AT TIME ZONE, et non par un cast direct', () => {
      // LA decision du fichier. `$2::date::timestamptz` utilise le fuseau de
      // la SESSION PostgreSQL : mesure, le 9 decembre vaut 00:00+14 sous
      // Kiritimati et 00:00-11 sous Niue, soit deux instants distants de 25
      // heures. Le contenu des resumes dependrait alors du reglage du serveur
      // et changerait sans qu'aucune donnee ne bouge.
      const borne = borneDuJourSql('$2', 0);

      expect(borne).toContain('AT TIME ZONE');
      expect(borne).not.toMatch(/::timestamptz/);
      // Depuis le 2026-12-11, le fuseau n'est plus 'UTC' en dur : il est lu
      // dans `user_settings` par la requete elle-meme. `coalesce` le ramene a
      // 'UTC' pour un compte sans reglages - sans quoi `AT TIME ZONE NULL`
      // rendrait NULL, tous les predicats seraient faux, et l'utilisateur ne
      // verrait plus aucune donnee EN SILENCE.
      expect(borne).toContain('user_settings');
      expect(borne).toContain("'UTC'");
    });

    it('rend le debut du jour pour 0, et celui du suivant pour 1', () => {
      expect(borneDuJourSql('$2', 0)).toContain('$2::date');
      expect(borneDuJourSql('$2', 1)).toContain('$2::date + 1');
    });

    it('reprend le parametre tel qu’on le lui donne', () => {
      expect(borneDuJourSql('$7', 0)).toContain('$7::date');
    });
  });

  describe('instantDansLeJourSql', () => {
    it('produit un INTERVALLE, et non un cast de la colonne en date', () => {
      // Seconde decision mesuree. `(w.consumed_at AT TIME ZONE <fuseau>)::date =
      // $2` est plus lisible et rend le meme resultat, mais `EXPLAIN` montre
      // qu'un `::date` applique a la COLONNE la rend inutilisable par l'index :
      // la condition d'index ne porte plus que `user_id`, et chaque ligne de
      // l'utilisateur est ensuite filtree. La forme en intervalle donne un
      // Index Scan sur les deux colonnes.
      const predicat = instantDansLeJourSql('w.consumed_at', '$2');

      expect(predicat).toContain('w.consumed_at >=');
      expect(predicat).toContain('w.consumed_at <');
      // La colonne ne doit jamais etre enveloppee dans une fonction.
      expect(predicat).not.toMatch(/\(w\.consumed_at AT TIME ZONE/);
    });

    it('ferme l’intervalle a gauche et l’ouvre a droite', () => {
      // Une journee contient 00:00:00.000 et exclut le 00:00:00.000 suivant.
      // Avec deux bornes fermees, un instant a minuit pile compterait DEUX
      // fois - une dans chaque journee.
      const predicat = instantDansLeJourSql('s.performed_at', '$2');

      expect(predicat).toContain('>=');
      expect(predicat).not.toContain('<=');
    });
  });

  describe('jourDeLInstantSql', () => {
    it('sert au REGROUPEMENT, ou le cast en date est legitime', () => {
      // Dans un `GROUP BY`, le `::date` ne filtre rien : il nomme la journee.
      // L'index reste utilise par l'intervalle du `WHERE`. Les deux formes
      // coexistent donc a bon droit, chacune a sa place.
      const expression = jourDeLInstantSql('s.performed_at');

      expect(expression).toContain('s.performed_at AT TIME ZONE');
      expect(expression).toMatch(/\)::date$/);
      // L'alias de la sous-requete est `reglages` et non `s` : avec `s`, il
      // aurait masque l'alias de la requete englobante - ici celui des
      // seances - et un lecteur aurait eu raison de douter de ce qui etait
      // designe.
      expect(expression).toContain('user_settings reglages');
    });
  });

  describe('agregationDesJoursSql', () => {
    const sql = agregationDesJoursSql();

    it('ne lit que les repas CONFIRMES', () => {
      // §9 : « Ne pas utiliser les detections IA non validees pour alimenter
      // les statistiques definitives. »
      expect(sql).toContain("m.status = 'confirmed'");
    });

    it('ne lit JAMAIS detected_foods', () => {
      // L'interdit est tenu structurellement : un repas non confirme n'a pas
      // de `meal_items`, donc il n'y a pas de filtre a oublier.
      expect(sql).not.toContain('detected_foods');
    });

    it('lit les trois sources que le §5.19 enumere, et pas une quatrieme', () => {
      expect(sql).toContain('FROM meals m');
      expect(sql).toContain('FROM activity_sessions s');
      expect(sql).toContain('FROM water_intake w');
      // Le poids n'alimente aucune colonne de `daily_summaries` : le §5.19 ne
      // l'y a pas mis.
      expect(sql).not.toContain('weight_records');
    });

    it('compte les repas DISTINCTS, et joint en LEFT', () => {
      // `count(*)` compterait les aliments. Et sans `LEFT JOIN`, un repas
      // confirme vide ne compterait pas pour un repas.
      expect(sql).toContain('count(DISTINCT m.id)');
      expect(sql).toContain('LEFT JOIN meal_items i');
    });

    it('produit une ligne par journee de la plage, y compris les vides', () => {
      // Indispensable : sans la journee vide, on ne saurait pas qu'une ligne
      // stockee doit disparaitre.
      expect(sql).toContain('generate_series($2::date, $3::date');
      expect(sql).toContain('LEFT JOIN repas');
      expect(sql).toContain('LEFT JOIN seances');
      expect(sql).toContain('LEFT JOIN eau');
    });

    it('protege chaque somme par un coalesce', () => {
      // `sum` d'un ensemble vide rend `null`, et les huit colonnes de
      // `daily_summaries` sont `NOT NULL` avec un CHECK `>= 0`.
      expect(sql.match(/coalesce\(/g)?.length).toBeGreaterThanOrEqual(14);
    });

    it('n’interpole aucune valeur : tout passe par des parametres', () => {
      // La fonction ne prend aucun argument, donc rien d'exterieur ne peut
      // entrer dans la chaine. Ce test fige cette propriete : le jour ou elle
      // accepterait un parametre, il faudrait se poser la question.
      expect(agregationDesJoursSql.length).toBe(0);
      expect(sql).toContain('$1');
      expect(sql).toContain('$2');
      expect(sql).toContain('$3');
    });
  });

  describe('JOURNEE_AVEC_DONNEES', () => {
    it('s’appuie sur des COMPTEURS de lignes, et non sur les sommes', () => {
      // Une seance dont l'estimation de calories est `null` a bien eu lieu :
      // deduire la presence de donnees d'une somme nulle serait faux.
      expect(JOURNEE_AVEC_DONNEES).toContain('t.meals_count > 0');
      expect(JOURNEE_AVEC_DONNEES).toContain('t.sessions_count > 0');
      expect(JOURNEE_AVEC_DONNEES).toContain('t.intakes_count > 0');
      expect(JOURNEE_AVEC_DONNEES).not.toContain('calories');
      expect(JOURNEE_AVEC_DONNEES).not.toContain('water_ml');
    });

    it('relie les trois conditions par OU', () => {
      // Une journee ou l'on a seulement bu un verre a bien une donnee.
      expect(JOURNEE_AVEC_DONNEES).toContain('OR');
      expect(JOURNEE_AVEC_DONNEES).not.toContain('AND');
    });
  });

  describe('les bornes de volume', () => {
    it('borne le recalcul plus serre que la lecture', () => {
      // Un recalcul ECRIT : laisser demander dix ans d'un coup offrirait a
      // n'importe quel client un moyen de tenir une transaction ouverte
      // longtemps. Une lecture ne coute pas la meme chose.
      expect(RECALCUL_JOURS_MAX).toBeLessThan(PERIODE_JOURS_MAX);
    });

    it('couvre un trimestre et une annee, respectivement', () => {
      expect(RECALCUL_JOURS_MAX).toBeGreaterThanOrEqual(92);
      expect(PERIODE_JOURS_MAX).toBeGreaterThanOrEqual(366);
    });
  });
});
