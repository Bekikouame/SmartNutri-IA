import type { ExecutionContext } from '@nestjs/common';

import type { AuthenticatedUser } from '../types/jwt-payload.js';
import { extraireUtilisateurAuthentifie } from './current-user.decorator.js';

/**
 * Tests du facteur de `@CurrentUser()`.
 *
 * Le cas normal est deja verifie de bout en bout : `GET /auth/me` renvoie bien
 * l'identite du porteur du jeton, et celle d'aucun autre. Ce qui est verifie
 * ici est le garde-fou inverse, celui qui ne peut pas se produire en
 * fonctionnement normal : le decorateur pose sur une route `@Public()`, donc
 * sans garde pour renseigner l'utilisateur.
 *
 * Un garde-fou jamais declenche en test est un garde-fou dont on ne sait pas
 * s'il fonctionne. Celui-ci est la seule barriere entre une erreur de
 * declaration de route et un controleur qui recevrait `undefined` la ou il
 * attend un utilisateur - c'est-a-dire une route de donnees personnelles
 * servie sans identite.
 */
describe('extraireUtilisateurAuthentifie', () => {
  function contexte(requete: unknown): ExecutionContext {
    return {
      switchToHttp: () => ({ getRequest: () => requete }),
    } as unknown as ExecutionContext;
  }

  it("renvoie l'utilisateur attache par le garde", () => {
    const utilisateur: AuthenticatedUser = {
      id: '0193f0a0-0000-7000-8000-000000000001',
      email: 'personne@example.test',
      status: 'active',
    };

    expect(
      extraireUtilisateurAuthentifie(undefined, contexte({ authenticatedUser: utilisateur })),
    ).toBe(utilisateur);
  });

  it('LEVE si aucun utilisateur n est attache, plutot que de renvoyer undefined', () => {
    // Renvoyer `undefined` laisserait le controleur poursuivre avec une
    // identite vide. Selon le code qui suit, cela donnerait une erreur
    // obscure - ou, bien pire, une requete sans filtre sur l'utilisateur.
    expect(() => extraireUtilisateurAuthentifie(undefined, contexte({}))).toThrow(
      /route non protegee/,
    );
  });

  it('ignore un champ `user` renseigne par un autre intergiciel', () => {
    // Le champ s'appelle `authenticatedUser` et non `user` precisement pour
    // cela : `request.user` est le nom par defaut de nombreuses bibliotheques,
    // et une identite venue d'ailleurs ne doit jamais etre prise pour la
    // notre.
    expect(() =>
      extraireUtilisateurAuthentifie(
        undefined,
        contexte({ user: { id: 'identite-etrangere', email: 'x@y.z', status: 'active' } }),
      ),
    ).toThrow(/route non protegee/);
  });
});
