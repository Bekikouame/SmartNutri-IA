/**
 * Constantes du module Authentification.
 *
 * Elles sont regroupees ici pour qu'un parametre de securite ne soit jamais
 * un nombre magique au milieu d'une methode, et pour que le choix de chaque
 * valeur soit justifie a un seul endroit.
 */

/**
 * Parametres d'argon2id pour le hachage des mots de passe.
 *
 * Valeurs recommandees par l'OWASP Password Storage Cheat Sheet : m = 19 MiB,
 * t = 2, p = 1. Elles visent un cout d'environ 50 ms par verification sur un
 * serveur courant - assez lent pour rendre une attaque par dictionnaire
 * couteuse, assez rapide pour ne pas penaliser une connexion legitime.
 *
 * `argon2id` et non `argon2i` ni `argon2d` : c'est la variante hybride, la
 * seule qui resiste a la fois aux attaques par canal auxiliaire et aux
 * attaques par compromis temps-memoire. C'est le choix par defaut recommande.
 *
 * Augmenter ces valeurs plus tard est sans danger : l'empreinte stockee
 * contient ses propres parametres (`$argon2id$v=19$m=19456,t=2,p=1$...`), donc
 * les anciennes empreintes restent verifiables.
 */
/**
 * Identifiant numerique de la variante argon2id dans `@node-rs/argon2`.
 *
 * Pourquoi un nombre et non `Algorithm.Argon2id` : cette bibliotheque declare
 * `Algorithm` comme un `const enum` **ambiant**, qu'il est interdit de lire
 * lorsque `isolatedModules` est actif - et il l'est, car la compilation se fait
 * fichier par fichier. TypeScript refuse donc l'acces au membre.
 *
 * La valeur est verifiee et non supposee : `password.service.spec.ts` controle
 * que l'empreinte produite commence par `$argon2id$`. Un changement de
 * numerotation dans la bibliotheque ferait echouer ce test au lieu de nous
 * faire basculer silencieusement sur argon2i ou argon2d.
 */
export const ARGON2_ALGORITHM_ARGON2ID = 2;

export const ARGON2_MEMORY_COST_KIB = 19_456;
export const ARGON2_TIME_COST = 2;
export const ARGON2_PARALLELISM = 1;

/**
 * Longueur minimale d'un mot de passe, en caracteres.
 *
 * 12 et non 8 : le NIST SP 800-63B autorise 8, mais la longueur est le seul
 * facteur qui compte reellement face a une attaque hors ligne.
 *
 * AUCUNE regle de composition n'est imposee - ni majuscule, ni chiffre, ni
 * caractere special. Le meme NIST les deconseille explicitement : elles
 * produisent des mots de passe previsibles (« Password1! ») et poussent les
 * gens a les noter. La longueur est exigee, la forme est libre.
 */
export const PASSWORD_MIN_LENGTH = 12;

/**
 * Longueur maximale d'un mot de passe, en caracteres.
 *
 * Une borne haute est necessaire : argon2 hache son entree quelle que soit sa
 * taille, et accepter un mot de passe de plusieurs megaoctets offrirait un
 * moyen simple de saturer le processeur du serveur. 128 caracteres laissent
 * toute la place a une phrase de passe.
 */
export const PASSWORD_MAX_LENGTH = 128;

/**
 * Taille du jeton de rafraichissement, en octets, avant encodage.
 *
 * 32 octets = 256 bits d'entropie, tires du generateur cryptographique du
 * systeme. A ce niveau, le jeton n'est pas devinable : c'est ce qui autorise a
 * n'en stocker qu'une empreinte SHA-256 plutot qu'une empreinte salee et lente
 * (voir `refresh-token.entity.ts`).
 */
export const REFRESH_TOKEN_BYTES = 32;

/**
 * Empreinte argon2id d'une valeur arbitraire, utilisee lorsque l'adresse
 * presentee a la connexion ne correspond a aucun compte.
 *
 * POURQUOI ELLE EXISTE
 *
 * Sans elle, une connexion avec une adresse inconnue repondrait
 * immediatement, alors qu'une adresse connue avec un mauvais mot de passe
 * couterait les ~50 ms d'une verification argon2id. L'ecart de temps de reponse
 * suffirait a savoir si une adresse possede un compte - une fuite silencieuse,
 * mesurable depuis l'extérieur, et qui porte sur une donnee personnelle.
 *
 * On verifie donc le mot de passe presente contre cette empreinte factice : le
 * chemin « compte inconnu » coute le meme temps que le chemin « mauvais mot de
 * passe ».
 *
 * Cette empreinte ne correspond a aucun mot de passe utilisable : elle a ete
 * produite a partir de 32 octets aleatoires jetes aussitot.
 */
export const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$wfKoYhG7Y4slbJhGfUpPSg$/LdDZzS3VQQAmvDHaXzWdLCDcMhaeZfxMDZa69g5vUo';

/** Prefixe attendu de l'en-tete `Authorization`. */
export const BEARER_PREFIX = 'Bearer ';

/**
 * Cle de metadonnees marquant une route comme publique.
 *
 * Voir `decorators/public.decorator.ts` : la protection est GLOBALE, et cette
 * cle est le seul moyen de s'en exempter.
 */
export const IS_PUBLIC_ROUTE = 'auth:isPublicRoute';
