import { SetMetadata, type CustomDecorator, type ExecutionContext } from '@nestjs/common';

/**
 * Limitation de debit : le marqueur des routes sensibles — etape 13.
 *
 * ## LE PROBLEME QUE CE FICHIER RESOUT
 *
 * Le §9 exige une limitation de debit. Une seule limite ne suffit pas : un
 * ecran qui s'ouvre fait dix requetes legitimes, tandis qu'une tentative de
 * connexion n'en fait qu'une. Une limite assez large pour le premier usage
 * laisserait passer des centaines d'essais de mot de passe par minute.
 *
 * Il faut donc deux limites, et la plus severe doit porter sur les routes qui
 * exposent un **compte** plutot que le serveur.
 *
 * ## DES MARQUEURS, ET NON DES LIMITES ECRITES DANS LE DECORATEUR
 *
 * Un decorateur qui porterait les chiffres - `@Throttle({ limit: 10 })` -
 * figerait la limite dans le code, alors qu'elle vient de l'environnement
 * valide (`RATE_LIMIT_MAX`, `RATE_LIMIT_AUTH_MAX`) et qu'aucun fichier n'a le
 * droit de lire `process.env` en dehors de `src/config`.
 *
 * Les routes declarent donc ce qu'elles SONT - sensibles, ou exemptees - et
 * `RateLimitGuard` decide ce que cela vaut en requetes par minute. Changer
 * une limite ne demande alors aucun changement de code.
 *
 * ## CES MARQUEURS N'IMPORTENT QUE `@nestjs/common`
 *
 * Ce n'est pas un detail. `@nestjs/throttler`, le paquet officiel, a ete
 * essaye puis retire : publie en CommonJS, il importe `@nestjs/common`, qui
 * est en ESM dans NestJS 12, et son seul chargement fait echouer les suites
 * de tests. Le detail de la mesure est dans `rate-limit.guard.ts`.
 */

/** Cle de metadonnee posee par `@LimiteStricte`. */
export const CLE_LIMITE_STRICTE = 'smartnutri:limite-stricte';

/**
 * Marque une route comme sensible : elle recoit la limite d'authentification.
 *
 * A reserver aux routes qui permettent d'ESSAYER quelque chose contre un
 * compte - se connecter, s'inscrire, echanger un jeton. Une route de lecture,
 * meme personnelle, n'en a pas besoin : elle exige deja un jeton valide.
 */
export const LimiteStricte = (): CustomDecorator<string> => SetMetadata(CLE_LIMITE_STRICTE, true);

/**
 * Dit si la route visee par cette requete porte le marqueur.
 *
 * @param context contexte d'execution fourni par NestJS
 * @returns vrai si le gestionnaire ou son controleur est marque
 *
 * Le gestionnaire est consulte d'abord, puis la classe : un controleur entier
 * peut ainsi etre declare sensible, et une route particuliere l'etre seule.
 * `Reflect.getMetadata` est lu directement plutot que par un `Reflector`
 * injecte, parce que cette fonction est appelee depuis une fabrique de
 * configuration, qui n'a pas de conteneur d'injection a sa disposition.
 */
export function estRouteSensible(context: ExecutionContext): boolean {
  return (
    Reflect.getMetadata(CLE_LIMITE_STRICTE, context.getHandler()) === true ||
    Reflect.getMetadata(CLE_LIMITE_STRICTE, context.getClass()) === true
  );
}

/** Cle de metadonnee posee par `@SansLimiteDeDebit`. */
export const CLE_SANS_LIMITE = 'smartnutri:sans-limite-de-debit';

/**
 * Exempte une route de la limitation de debit.
 *
 * A reserver aux routes dont l'appelant est une MACHINE qui doit pouvoir
 * insister : les sondes de disponibilite d'un orchestrateur. Une sonde
 * limitee recevrait 429, l'orchestrateur en conclurait que le service est
 * mort, et le redemarrerait - la limitation aurait alors provoque la panne
 * qu'elle devait empecher.
 */
export const SansLimiteDeDebit = (): CustomDecorator<string> => SetMetadata(CLE_SANS_LIMITE, true);

/**
 * Dit si la route visee par cette requete est exemptee de limitation.
 *
 * @param context contexte d'execution fourni par NestJS
 * @returns vrai si le gestionnaire ou son controleur porte le marqueur
 */
export function estRouteExemptee(context: ExecutionContext): boolean {
  return (
    Reflect.getMetadata(CLE_SANS_LIMITE, context.getHandler()) === true ||
    Reflect.getMetadata(CLE_SANS_LIMITE, context.getClass()) === true
  );
}
