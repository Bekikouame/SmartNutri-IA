/**
 * Convention de typage des colonnes `numeric` de PostgreSQL.
 *
 * ## Pourquoi `string` et non `number`
 *
 * Le cahier des charges interdit `float` pour les valeurs nutritionnelles, et
 * la verification faite a l'etape 3 montre pourquoi :
 *
 *     SELECT (0.1 + 0.2 = 0.3)::text;              -- numeric -> true
 *     SELECT (0.1::float8 + 0.2::float8 = 0.3);    -- float8  -> false
 *
 * Le pilote `pg` renvoie les colonnes `numeric` sous forme de **chaine**,
 * precisement pour ne pas detruire cette exactitude en les faisant passer par
 * le `number` de JavaScript, qui est un flottant binaire 64 bits.
 *
 * Il serait tentant d'installer un « transformer » TypeORM convertissant ces
 * chaines en `number` a la lecture, pour le confort. Ce choix a ete ecarte :
 * il reintroduirait silencieusement, cote applicatif, exactement le probleme
 * que le type `numeric` evite cote base. Un total de calories additionne en
 * JavaScript derive ; additionne par PostgreSQL, non.
 *
 * ## Consequence pratique, a respecter dans tous les services
 *
 * **Toute arithmetique sur ces valeurs est faite par PostgreSQL**, dans la
 * requete. En particulier le calcul nutritionnel du §7.6 du cahier des
 * charges :
 *
 *     round(quantity_g / 100 * valeur_pour_100g, 2)
 *
 * est execute par la base, pas en TypeScript. Les chaines ne sont converties
 * en nombre qu'au tout dernier moment, pour l'affichage, dans les DTO de
 * reponse.
 *
 * Ce type alias existe pour rendre la regle visible a la lecture d'une entite :
 * voir `NumericString` dans une entite signifie « valeur exacte, ne pas
 * calculer dessus en TypeScript ».
 */
export type NumericString = string;

/** Precision des valeurs exprimees pour 100 g dans le catalogue alimentaire.
 *  Plafond 9999.99, largement au-dela des 1000 kcal/100 g autorises par le
 *  CHECK. */
export const PRECISION_PER_100G = { precision: 6, scale: 2 } as const;

/** Precision des quantites et des valeurs nutritionnelles absolues d'un repas.
 *  Plafond 999999.99. */
export const PRECISION_ABSOLUTE = { precision: 8, scale: 2 } as const;

/**
 * Precision des cumuls journaliers de `daily_summaries`. Plafond 9999999.99.
 *
 * Deliberement plus large que les valeurs realistes (de l'ordre de 5000 kcal
 * ou 20000 ml par jour) : une somme n'a pas de borne naturelle, et un
 * depassement de capacite ferait **echouer le recalcul du resume quotidien**,
 * pas seulement arrondir une valeur.
 */
export const PRECISION_DAILY_TOTAL = { precision: 9, scale: 2 } as const;

/** Precision d'un poids en kilogrammes : 999.99 au maximum, le CHECK limitant
 *  de toute facon a 500. */
export const PRECISION_WEIGHT_KG = { precision: 5, scale: 2 } as const;

/** Precision d'un score de confiance de l'IA, entre 0 et 1, au milli pres. */
export const PRECISION_CONFIDENCE = { precision: 4, scale: 3 } as const;
