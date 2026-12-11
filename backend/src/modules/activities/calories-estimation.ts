import { Intensity } from './activities.enums.js';

/**
 * Estimation des calories depensees pendant une seance.
 *
 * ## CE CHIFFRE EST UNE ESTIMATION, ET LE §5.15 L'EXIGE
 *
 * « Les calories brulees doivent etre presentees comme des estimations et non
 * comme des mesures exactes. » Cette regle est tenue a quatre endroits :
 *
 *  1. le nom de la colonne, `calories_burned_estimated` (etape 3) ;
 *  2. le nom du champ du DTO, `caloriesBurnedEstimated` ;
 *  3. un champ `estimationMethod` renvoye avec CHAQUE seance, qui nomme la
 *     methode et la source ;
 *  4. la nullite assumee : sans poids connu, le champ vaut `null`. Aucune
 *     valeur par defaut n'est substituee.
 *
 * ## POURQUOI LE CLIENT NE PEUT PAS FOURNIR CE CHIFFRE
 *
 * Meme raison qu'au §7.6 pour le calcul nutritionnel d'un repas : la valeur
 * alimente les resumes quotidiens de l'etape 11. Un chiffre envoye par le
 * client serait invérifiable, et gonfler sa depense energetique est exactement
 * la manipulation qu'une application de nutrition doit rendre impossible - pas
 * par defiance envers l'utilisateur, mais parce qu'une statistique qu'il peut
 * ecrire lui-meme ne lui apprend rien.
 *
 * L'estimation est donc **calculee par le serveur, dans PostgreSQL**, et la
 * route de creation n'a aucun champ pour la recevoir.
 *
 * ## LA METHODE : LE MET
 *
 * Un MET (« metabolic equivalent of task ») est le rapport entre la depense
 * energetique d'une activite et la depense au repos. La formule classique est :
 *
 *     kcal = MET x poids_en_kg x duree_en_heures
 *
 * Les bornes des trois bandes d'intensite ne sont pas choisies par le projet :
 * ce sont celles de l'American College of Sports Medicine, reprises par le
 * CDC et les recommandations federales americaines de 2018 :
 *
 *     leger    : 1,6 a 2,9 MET
 *     modere   : 3,0 a 5,9 MET
 *     intense  : 6,0 MET et plus
 *
 * Les trois coefficients ci-dessous sont des **representants de bande**, pris
 * au milieu de chaque intervalle. Ils ne sont pas des valeurs par activite.
 *
 * ## LES TROIS SOURCES D'IMPRECISION, ASSUMEES
 *
 * 1. **La bande quand l'activite n'a pas son propre MET.** C'etait la premiere
 *    imprecision de l'etape 9 : la course a 12 km/h (11,5 MET) et la natation
 *    tranquille (6 MET) etaient toutes deux « intense » et recevaient le meme
 *    coefficient 7,0. La colonne `activities.met` (migration
 *    `SuiviEtActivites`) permet de porter la valeur propre a l'activite ; elle
 *    est **facultative**, et le representant de bande reste le repli. Une
 *    activite dont le MET n'est pas connu d'une source verifiable garde donc
 *    l'imprecision d'origine, plutot qu'un chiffre invente. Voir D-020 et
 *    D-030.
 * 2. **Le poids, pas la composition corporelle.** La depense reelle depend
 *    aussi de la masse maigre, de l'age, du sexe et de l'entrainement. Le MET
 *    ne retient que la masse.
 * 3. **Depense BRUTE.** La formule inclut le metabolisme de repos, qui aurait
 *    eu lieu sans la seance. La depense *supplementaire* due a l'activite est
 *    plus faible, d'environ `1 x poids x heures`. C'est la convention de
 *    presque tous les outils grand public, retenue ici pour la meme raison -
 *    mais c'est une convention, pas une mesure.
 *
 * Aucune de ces trois imprecisions n'est corrigeable par du code : elles sont
 * dans la methode. C'est precisement pourquoi le resultat ne doit jamais etre
 * presente autrement que comme une estimation.
 */

/** Coefficients MET par bande d'intensite, milieu de l'intervalle ACSM.
 *
 *  `high` n'a pas de borne haute dans la classification : 7,0 est un
 *  representant deliberement prudent, la plupart des activites intenses se
 *  situant entre 6 et 10 MET. Surestimer une depense serait plus dommageable
 *  que la sous-estimer, dans une application qui sert aussi a suivre un poids.
 */
export const MET_PAR_INTENSITE: Readonly<Record<Intensity, number>> = {
  [Intensity.Low]: 2.5,
  [Intensity.Moderate]: 4.5,
  [Intensity.High]: 7.0,
};

/**
 * Nom de la methode, renvoye avec chaque seance.
 *
 * ## POURQUOI LA VERSION PASSE A 2.0.0
 *
 * La `1.0.0` nommait sa source de MET - `met-par-bande-acsm` - parce qu'il n'y
 * en avait qu'une. Depuis la colonne `activities.met`, une seance peut avoir
 * ete estimee avec le MET propre a l'activite OU avec le representant de sa
 * bande, et **la seance ne conserve pas lequel**.
 *
 * Le marqueur ne nomme donc plus que la formule. Pretendre nommer la source
 * serait un mensonge mesurable : il faudrait relire `activities.met` au moment
 * de la lecture, et une correction du catalogue ferait alors changer
 * l'explication d'un chiffre ancien sans que le chiffre bouge. Exactement
 * l'erreur que `ActivitySessionDto` refuse deja pour le poids.
 *
 * Ce qui rend l'estimation verifiable, c'est `weight_kg_used` : avec le poids
 * retenu et la duree, le MET applique se retrouve par division. C'est plus
 * honnete qu'un nom de source non conserve.
 *
 * Les deux versions restent distinguables, ce qui etait le but du marqueur :
 * une seance marquee `1.0.0` n'existe pas en base - la colonne n'est pas
 * stockee - mais un client qui aurait garde un chiffre sait a quoi s'attendre.
 */
export const METHODE_ESTIMATION = 'met-poids-duree/2.0.0';

/**
 * Fragment SQL calculant l'estimation.
 *
 * @param indexPoids numero du parametre `$n` portant le poids en kg, ou la
 *   sous-requete qui le produit
 * @param indexDuree numero du parametre `$n` portant la duree en minutes
 * @param indexMet numero du parametre `$n` portant le coefficient MET
 * @returns l'expression SQL, qui vaut `NULL` si le poids est inconnu
 *
 * ## POURQUOI CE CALCUL EST FAIT PAR POSTGRESQL
 *
 * Decision D-012 : les colonnes sont en `numeric`, et toute arithmetique sur
 * elles est faite par la base. Le poids arrive du pilote sous forme de chaine
 * (`"68.50"`) justement pour ne pas passer par le flottant binaire de
 * JavaScript. Le multiplier en TypeScript reintroduirait la derive que le type
 * `numeric` evite.
 *
 * Le `NULL` n'a pas besoin d'etre traite : en SQL, toute multiplication par
 * `NULL` vaut `NULL`. Sans poids connu, l'estimation est donc absente, et non
 * nulle - absence et zero ne disent pas la meme chose.
 *
 * Verifie en base : `round(7.0 * 500.00 * (1440 / 60), 2)` = 84000.00, ce qui
 * tient dans `numeric(8,2)` (plafond 999999.99). Le pire cas possible - 24 h
 * d'activite intense a 500 kg, les deux bornes des CHECK - ne peut donc pas
 * faire deborder la colonne.
 */
export const expressionEstimationSql = (
  indexPoids: string,
  indexDuree: string,
  indexMet: string,
): string => `round(${indexMet}::numeric * ${indexPoids} * (${indexDuree}::numeric / 60), 2)`;

/**
 * Sous-requete donnant le poids a retenir pour une seance.
 *
 * @param indexUtilisateur numero du parametre `$n` portant l'identifiant
 * @param expressionDate expression SQL donnant le moment de la seance
 * @returns la sous-requete, qui vaut `NULL` si l'utilisateur n'a aucun releve
 *
 * ## LE RELEVE LE PLUS PROCHE DANS LE TEMPS, PAS LE PLUS RECENT
 *
 * Le poids retenu est celui du releve le plus proche de la seance, **dans les
 * deux sens**. Trois regles etaient possibles :
 *
 *  - *le dernier releve connu* : estimerait une seance de mars avec le poids de
 *    decembre ;
 *  - *le dernier releve anterieur a la seance* : plus fidele en principe, mais
 *    rend `NULL` pour toute seance saisie apres coup par un utilisateur qui
 *    vient de creer son compte - c'est-a-dire dans le cas le plus courant ;
 *  - *le plus proche dans le temps* : fidele, et defini des qu'un seul releve
 *    existe.
 *
 * La masse corporelle varie lentement ; un releve fait une semaine apres la
 * seance la decrit mieux qu'un releve fait six mois plus tard. Verifie en base
 * sur trois seances et trois releves.
 *
 * `abs(extract(epoch FROM ...))` donne l'ecart en secondes, sans signe. Les
 * deux criteres suivants ne servent qu'a rendre l'ordre deterministe quand
 * deux releves sont a egale distance.
 */
export const sousRequetePoidsSql = (
  indexUtilisateur: string,
  expressionDate: string,
): string => `(SELECT w.weight_kg
                FROM weight_records w
               WHERE w.user_id = ${indexUtilisateur}
               ORDER BY abs(extract(epoch FROM (w.recorded_at - ${expressionDate}))),
                        w.recorded_at DESC, w.id DESC
               LIMIT 1)`;

/**
 * Fragment SQL donnant le coefficient MET a appliquer.
 *
 * @param colonneMet expression SQL donnant `activities.met`, qui peut etre NULL
 * @param colonneIntensite expression SQL donnant `activities.intensity`
 * @returns l'expression SQL, jamais NULL
 *
 * ## LE MET DE L'ACTIVITE D'ABORD, CELUI DE SA BANDE A DEFAUT
 *
 * `coalesce` dit la regle en un mot : la valeur propre a l'activite si le
 * catalogue la porte, sinon le representant de sa bande. Une activite sans MET
 * connu garde donc **exactement** le comportement de l'etape 9, et aucune
 * valeur n'est inventee pour combler la colonne.
 *
 * Ecrit en SQL et non en TypeScript parce que le calcul entier est fait par
 * PostgreSQL (D-012) : le MET doit etre disponible dans la meme instruction
 * que l'insertion, qui est aussi celle qui lit l'activite. Les valeurs de
 * repli viennent de `MET_PAR_INTENSITE`, donc il n'y a toujours qu'une source
 * de verite - un test verifie que les trois bandes y figurent.
 *
 * Le `CASE` n'a pas de branche `ELSE` : les trois valeurs de l'enum sont
 * couvertes, et une quatrieme ajoutee sans toucher a `MET_PAR_INTENSITE`
 * rendrait NULL - donc une estimation absente, et non un chiffre faux. Un test
 * unitaire interdit ce cas en comparant les clefs a l'enum.
 */
export const expressionMetSql = (colonneMet: string, colonneIntensite: string): string => {
  const branches = Object.entries(MET_PAR_INTENSITE)
    .map(([intensite, met]) => `WHEN '${intensite}' THEN ${met.toFixed(2)}`)
    .join(' ');

  return `coalesce(${colonneMet}, (CASE ${colonneIntensite}::text ${branches} END))`;
};
