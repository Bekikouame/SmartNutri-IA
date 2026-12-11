import { UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { jest } from '@jest/globals';
import type { Repository } from 'typeorm';

import type { User } from '../../users/entities/user.entity.js';
import { UserStatus } from '../../users/users.enums.js';
import type { TokenService } from '../token.service.js';
import type { AccessTokenClaims } from '../types/jwt-payload.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';

/**
 * Tests du garde d'authentification.
 *
 * Perimetre : route publique, en-tete absent ou mal forme, jeton invalide,
 * compte inconnu, compte suspendu ou supprime, et scenario normal.
 *
 * Les dependances sont remplacees par des doubles : ce qui est teste ici est la
 * LOGIQUE D'AUTORISATION, pas la verification cryptographique ni l'acces a la
 * base, couverts ailleurs.
 */
describe('JwtAuthGuard', () => {
  interface RequeteSimulee {
    headers: Record<string, unknown>;
    authenticatedUser?: { id: string; email: string; status: string };
  }

  /** Construit un contexte d'execution minimal. */
  function contexte(requete: RequeteSimulee): ExecutionContext {
    return {
      switchToHttp: () => ({ getRequest: () => requete }),
      getHandler: () => function gestionnaire() {},
      getClass: () => class Controleur {},
    } as unknown as ExecutionContext;
  }

  function reflectorQuiRenvoie(valeur: boolean | undefined): Reflector {
    return { getAllAndOverride: () => valeur } as unknown as Reflector;
  }

  const CLAIMS: AccessTokenClaims = {
    sub: '01a25353-2533-72e0-bdba-f603a65dfb45',
    typ: 'access',
    iss: 'smartnutri-backend',
    aud: 'smartnutri-app',
    iat: 1,
    exp: 2,
  };

  function tokenServiceValide(): TokenService {
    return {
      verifyAccessToken: jest.fn<() => Promise<AccessTokenClaims>>().mockResolvedValue(CLAIMS),
    } as unknown as TokenService;
  }

  function depotQuiRenvoie(utilisateur: Partial<User> | null): Repository<User> {
    return {
      findOne: jest.fn<() => Promise<Partial<User> | null>>().mockResolvedValue(utilisateur),
    } as unknown as Repository<User>;
  }

  describe('route publique', () => {
    it('autorise sans jeton lorsque @Public() est pose', async () => {
      const garde = new JwtAuthGuard(
        reflectorQuiRenvoie(true),
        tokenServiceValide(),
        depotQuiRenvoie(null),
      );

      await expect(garde.canActivate(contexte({ headers: {} }))).resolves.toBe(true);
    });

    it('ne consulte MEME PAS la base pour une route publique', async () => {
      const depot = depotQuiRenvoie(null);
      const garde = new JwtAuthGuard(reflectorQuiRenvoie(true), tokenServiceValide(), depot);

      await garde.canActivate(contexte({ headers: {} }));

      // Une route publique est souvent la plus appelee - une sonde de
      // disponibilite, par exemple. Elle ne doit rien couter.
      expect(depot.findOne).not.toHaveBeenCalled();
    });
  });

  describe('en-tete Authorization', () => {
    it.each([
      ['absent', {}],
      ['vide', { authorization: '' }],
      ['sans prefixe Bearer', { authorization: 'abcdef' }],
      ['prefixe en minuscules', { authorization: 'bearer abcdef' }],
      ['Basic au lieu de Bearer', { authorization: 'Basic dXNlcjpwYXNz' }],
      ['Bearer sans jeton', { authorization: 'Bearer ' }],
      ['Bearer suivi d espaces', { authorization: 'Bearer    ' }],
      ['fourni deux fois (tableau)', { authorization: ['Bearer a', 'Bearer b'] }],
    ])('refuse un en-tete %s', async (_libelle, headers) => {
      const garde = new JwtAuthGuard(
        reflectorQuiRenvoie(undefined),
        tokenServiceValide(),
        depotQuiRenvoie({ id: CLAIMS.sub }),
      );

      await expect(garde.canActivate(contexte({ headers }))).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('un en-tete fourni deux fois est refuse, et non arbitre', async () => {
      // Node remet alors un tableau. Choisir le premier element serait un
      // choix arbitraire, et donc exploitable : un attaquant pourrait tenter
      // de faire prevaloir son jeton sur celui du client legitime.
      const garde = new JwtAuthGuard(
        reflectorQuiRenvoie(undefined),
        tokenServiceValide(),
        depotQuiRenvoie({ id: CLAIMS.sub }),
      );

      await expect(
        garde.canActivate(contexte({ headers: { authorization: ['Bearer a', 'Bearer b'] } })),
      ).rejects.toThrow(/Authorization absent ou mal forme/);
    });
  });

  describe('jeton invalide', () => {
    it('propage le refus du service de jetons', async () => {
      const tokenService = {
        verifyAccessToken: jest
          .fn<() => Promise<AccessTokenClaims>>()
          .mockRejectedValue(new UnauthorizedException("Jeton d'acces invalide ou expire.")),
      } as unknown as TokenService;

      const garde = new JwtAuthGuard(
        reflectorQuiRenvoie(undefined),
        tokenService,
        depotQuiRenvoie({ id: CLAIMS.sub }),
      );

      await expect(
        garde.canActivate(contexte({ headers: { authorization: 'Bearer faux' } })),
      ).rejects.toThrow(/Jeton d'acces invalide ou expire/);
    });
  });

  describe('ETAT DU COMPTE relu en base', () => {
    it('refuse un compte supprime entre-temps, dont le jeton est encore valable', async () => {
      // C'est le cas que la relecture en base existe pour couvrir : le jeton
      // est cryptographiquement valide, mais le compte n'existe plus.
      const garde = new JwtAuthGuard(
        reflectorQuiRenvoie(undefined),
        tokenServiceValide(),
        depotQuiRenvoie(null),
      );

      await expect(
        garde.canActivate(contexte({ headers: { authorization: 'Bearer valide' } })),
      ).rejects.toThrow(/Jeton d'acces invalide ou expire/);
    });

    it.each([UserStatus.Suspended, UserStatus.Deleted])(
      'refuse un compte dont le statut vaut %s',
      async (status) => {
        const garde = new JwtAuthGuard(
          reflectorQuiRenvoie(undefined),
          tokenServiceValide(),
          depotQuiRenvoie({ id: CLAIMS.sub, email: 'a@example.com', status }),
        );

        // Message distinct d'un jeton invalide : l'utilisateur doit savoir que
        // c'est son compte qui est en cause, sinon il reessaiera sans fin.
        await expect(
          garde.canActivate(contexte({ headers: { authorization: 'Bearer valide' } })),
        ).rejects.toThrow(/Ce compte n'est pas autorise/);
      },
    );

    it.each([UserStatus.Active, UserStatus.PendingVerification])(
      'autorise un compte dont le statut vaut %s',
      async (status) => {
        // `pending_verification` est accepte parce qu'aucun envoi d'e-mail
        // n'existe a l'etape 4 : le refuser fermerait l'application a tous.
        const garde = new JwtAuthGuard(
          reflectorQuiRenvoie(undefined),
          tokenServiceValide(),
          depotQuiRenvoie({ id: CLAIMS.sub, email: 'a@example.com', status }),
        );

        await expect(
          garde.canActivate(contexte({ headers: { authorization: 'Bearer valide' } })),
        ).resolves.toBe(true);
      },
    );
  });

  describe('scenario normal', () => {
    it('attache l utilisateur sous authenticatedUser, et non sous user', async () => {
      const requete: RequeteSimulee = { headers: { authorization: 'Bearer valide' } };
      const garde = new JwtAuthGuard(
        reflectorQuiRenvoie(undefined),
        tokenServiceValide(),
        depotQuiRenvoie({
          id: CLAIMS.sub,
          email: 'alice@example.com',
          status: UserStatus.Active,
        }),
      );

      await garde.canActivate(contexte(requete));

      // Le nom par defaut `request.user` est aussi celui qu'utilisent de
      // nombreuses bibliotheques : un nom distinct rend impossible qu'un autre
      // intergiciel renseigne ce champ a notre place.
      expect(requete.authenticatedUser).toEqual({
        id: CLAIMS.sub,
        email: 'alice@example.com',
        status: UserStatus.Active,
      });
      expect((requete as unknown as Record<string, unknown>)['user']).toBeUndefined();
    });

    it("l'identifiant attache vient du JETON, jamais de la requete", async () => {
      const requete: RequeteSimulee = {
        headers: { authorization: 'Bearer valide' },
        // Tentative d'injection : un champ deja pose sur la requete.
        authenticatedUser: { id: 'identifiant-d-un-autre', email: 'x@y.z', status: 'active' },
      };
      const garde = new JwtAuthGuard(
        reflectorQuiRenvoie(undefined),
        tokenServiceValide(),
        depotQuiRenvoie({
          id: CLAIMS.sub,
          email: 'alice@example.com',
          status: UserStatus.Active,
        }),
      );

      await garde.canActivate(contexte(requete));

      // Le garde ECRASE ce qui etait la : c'est ce qui garantit l'interdit du
      // §9, « ne laisse jamais un utilisateur consulter les donnees d'un autre
      // utilisateur ».
      expect(requete.authenticatedUser?.id).toBe(CLAIMS.sub);
      expect(requete.authenticatedUser?.id).not.toBe('identifiant-d-un-autre');
    });

    it('ne selectionne que trois colonnes, password_hash exclu', async () => {
      const depot = depotQuiRenvoie({
        id: CLAIMS.sub,
        email: 'alice@example.com',
        status: UserStatus.Active,
      });
      const garde = new JwtAuthGuard(reflectorQuiRenvoie(undefined), tokenServiceValide(), depot);

      await garde.canActivate(contexte({ headers: { authorization: 'Bearer valide' } }));

      expect(depot.findOne).toHaveBeenCalledWith({
        where: { id: CLAIMS.sub },
        select: { id: true, email: true, status: true },
      });
    });
  });
});
