/**
 * Contenu du jeton d'acces.
 *
 * ## Ce qu'il contient, et ce qu'il ne contient pas
 *
 * Un JWT est **signe, pas chiffre** : quiconque le detient peut lire son
 * contenu, sans le secret. Il est stocke sur l'appareil, transmis a chaque
 * requete, et finit regulierement dans des journaux d'acces ou des rapports
 * d'erreur.
 *
 * Il ne porte donc **que l'identifiant de l'utilisateur**. Pas d'adresse
 * e-mail, pas de nom, pas de role, rien qui soit une donnee personnelle au
 * sens du §9. L'adresse e-mail dans un jeton, c'est une adresse e-mail dans
 * tous les journaux qu'il traverse.
 *
 * L'etat du compte n'y figure pas non plus : il est relu en base a chaque
 * requete (voir `JwtAuthGuard`), sinon un compte suspendu garderait l'acces
 * jusqu'a l'expiration de son jeton.
 */
export interface AccessTokenPayload {
  /** Identifiant de l'utilisateur (`users.id`). Claim standard `sub`. */
  readonly sub: string;

  /**
   * Nature du jeton.
   *
   * Les jetons de rafraichissement ne sont pas des JWT - ils sont opaques -
   * donc aucune confusion n'est possible aujourd'hui. Ce champ est une
   * precaution a bas cout : si un second type de JWT apparait un jour
   * (verification d'adresse, reinitialisation de mot de passe), un jeton ne
   * pourra pas etre presente a la place d'un autre.
   */
  readonly typ: 'access';
}

/** Claims standard ajoutes par la signature et verifies a la lecture. */
export interface AccessTokenClaims extends AccessTokenPayload {
  readonly iss: string;
  readonly aud: string;
  readonly iat: number;
  readonly exp: number;
}

/**
 * Utilisateur authentifie, telle que la requete le porte apres le passage du
 * garde.
 *
 * Volontairement reduit a trois champs. Le garde pourrait attacher l'entite
 * `User` entiere, mais cela ferait circuler dans tout le code un objet dont
 * une partie des champs n'est pas chargee (`passwordHash` vaut `undefined`) :
 * une source d'erreurs difficiles a voir.
 */
export interface AuthenticatedUser {
  readonly id: string;
  readonly email: string;
  readonly status: string;
}
