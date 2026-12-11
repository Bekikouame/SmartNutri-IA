import { ValidateIf } from 'class-validator';

/**
 * « Valide ce champ des qu'il est FOURNI, meme a `null`. »
 *
 * ## LE DEFAUT QUE CE DECORATEUR CORRIGE, MESURE EN BOUT EN BOUT
 *
 * `@IsOptional()` de class-validator ne veut pas dire « facultatif » : il veut
 * dire **« ignore les validations si la valeur est `undefined` OU `null` »**.
 * Les deux sont traites de la meme facon, et c'est la source du defaut.
 *
 * Sur un `PATCH`, l'absence et `null` ne disent pourtant pas la meme chose :
 *
 *     PATCH /users/me/settings  {}                      -> ne change rien
 *     PATCH /users/me/settings  { "timezone": null }    -> ?
 *
 * Avec `@IsOptional()`, la seconde requete passait la validation, puis le
 * service ecrivait `timezone = NULL` dans une colonne `NOT NULL`. Mesure :
 * **500**, la ou 400 est la seule reponse correcte. Le meme piege existait sur
 * neuf autres champs, dont certains faisaient echouer une fonction de
 * verification avant meme d'atteindre la base - donc un 500 encore moins
 * explicable.
 *
 * `@SiFourni()` ne saute la validation que pour `undefined`. Un `null` est donc
 * soumis aux validateurs du champ (`@IsString`, `@IsEnum`, `@Matches`...), qui
 * le refusent tous - et le client recoit un 400 nommant le champ.
 *
 * ## QUAND GARDER `@IsOptional()`
 *
 * Quand `null` est une valeur ATTENDUE du champ, c'est-a-dire quand son type le
 * declare : `notes?: string | null` sur une allergie, ou les champs d'un `PUT`
 * de profil ou `null` signifie « efface ce champ ». Le critere est simple et
 * verifiable : le type declare porte-t-il `| null` ?
 *
 * Partout ailleurs dans les `PATCH` du projet, la convention d'effacement est
 * la **chaine vide**, documentee champ par champ - pas `null`.
 */
export const SiFourni = (): PropertyDecorator =>
  ValidateIf((_objet: unknown, valeur: unknown) => valeur !== undefined);
