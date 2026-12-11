import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

import type { AuthenticatedUser } from '../types/jwt-payload.js';

/** Requete portant l'utilisateur attache par `JwtAuthGuard`. */
interface RequeteAuthentifiee extends Request {
  authenticatedUser?: AuthenticatedUser;
}

/**
 * Injecte l'utilisateur authentifie dans un parametre de methode.
 *
 * ## Ce decorateur est une PIECE DE SECURITE, pas un confort
 *
 * Le §9 du cahier des charges impose : « Ne laisse jamais un utilisateur
 * consulter les donnees d'un autre utilisateur. » La facon la plus courante
 * d'enfreindre cette regle est de lire un identifiant d'utilisateur depuis la
 * requete : `GET /meals?userId=...` ou `GET /users/:id/meals`. Il suffit alors
 * d'oublier une verification pour qu'un identifiant etranger soit accepte.
 *
 * Ici, l'identifiant ne vient **jamais** du client : il vient du jeton verifie
 * par le garde. Il n'y a donc rien a verifier, et donc rien a oublier.
 *
 * `authenticatedUser` et non `user` : le nom par defaut `request.user` est
 * aussi celui qu'utilisent de nombreuses bibliotheques. Un nom distinct rend
 * impossible qu'un autre intergiciel renseigne ce champ a notre place.
 *
 * Lever plutot que renvoyer `undefined` en l'absence d'utilisateur : cela
 * signifierait que le decorateur est pose sur une route `@Public()`, c'est-a-
 * dire une erreur de programmation, qui doit se voir au premier appel.
 *
 * Le facteur est une fonction NOMMEE et exportee, et non une lambda passee
 * directement : `createParamDecorator` enferme la fonction qu'il recoit dans
 * des metadonnees, d'ou elle n'est pas rappelable depuis un test. Ce garde-fou
 * doit etre verifie, donc la fonction doit etre atteignable.
 */
export function extraireUtilisateurAuthentifie(
  _donnees: unknown,
  context: ExecutionContext,
): AuthenticatedUser {
  const requete = context.switchToHttp().getRequest<RequeteAuthentifiee>();
  const utilisateur = requete.authenticatedUser;

  if (utilisateur === undefined) {
    throw new Error(
      '@CurrentUser() a ete utilise sur une route non protegee par JwtAuthGuard. ' +
        'Retirez @Public() de cette route, ou n’utilisez pas ce decorateur.',
    );
  }

  return utilisateur;
}

export const CurrentUser = createParamDecorator(extraireUtilisateurAuthentifie);
