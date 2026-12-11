/** Enumerations du module Authentification. */

/**
 * Raison pour laquelle un jeton de rafraichissement a ete revoque.
 *
 * Cette colonne n'est pas decorative : elle est la seule facon de distinguer,
 * dans la table, une deconnexion normale d'une suspicion de vol de jeton. Sans
 * elle, un incident de securite serait indiscernable d'un usage courant.
 *
 *  - `rotated`         : le jeton a servi une fois et a ete remplace par un
 *                        nouveau. C'est le cas normal, de loin le plus
 *                        frequent.
 *  - `logout`          : l'utilisateur s'est deconnecte.
 *  - `reuse_detected`  : un jeton DEJA consomme a ete represente. Un jeton
 *                        n'etant utilisable qu'une fois, cela signifie qu'il
 *                        existe deux detenteurs : le legitime et un autre.
 *                        Toute la lignee est alors revoquee.
 *  - `account_erasure` : effacement du compte.
 */
export const REFRESH_TOKEN_REVOCATION_REASON_ENUM_NAME = 'refresh_token_revocation_reason';
export enum RefreshTokenRevocationReason {
  Rotated = 'rotated',
  Logout = 'logout',
  ReuseDetected = 'reuse_detected',
  AccountErasure = 'account_erasure',
}
