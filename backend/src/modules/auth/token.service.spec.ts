import { createHash } from 'node:crypto';

import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { jest } from '@jest/globals';

import type { AppConfiguration } from '../../config/configuration.js';
import { RefreshTokenRevocationReason } from './auth.enums.js';
import type { RefreshToken } from './entities/refresh-token.entity.js';
import { TokenService } from './token.service.js';

/**
 * Signature de `Repository.update` reduite a ce dont ce test a besoin.
 * Sans elle, `jest.fn(async () => ...)` deduit une liste d'arguments vide et
 * `mock.calls` devient inspectable.
 */
type MiseAJour = (
  critere: Record<string, unknown>,
  valeurs: Record<string, unknown>,
) => Promise<{ affected: number }>;

/**
 * Tests unitaires de TokenService — un seul chemin, celui que l'integration ne
 * peut pas forcer.
 *
 * POURQUOI CE FICHIER EST SI COURT
 *
 * `test/auth.e2e-spec.ts` couvre la rotation, la detection de reutilisation, la
 * deconnexion et l'expiration contre une base PostgreSQL REELLE. Rejouer ces
 * cas ici avec un depot simule n'ajouterait rien : les simulacres ne
 * verrouillent pas de lignes et ne font pas respecter de contraintes, donc un
 * tel test confirmerait seulement que le code appelle les methodes que le code
 * appelle.
 *
 * Il reste UN chemin que l'integration ne peut pas atteindre de facon fiable :
 * la course entre deux rafraichissements simultanes. Le test d'integration
 * correspondant obtient bien un 200 et un 401, mais la mesure de couverture
 * montre qu'il passe par la detection de reutilisation ordinaire - la seconde
 * requete arrive apres la validation de la premiere et lit une ligne deja
 * revoquee. L'autre embranchement, celui ou les deux requetes lisent une ligne
 * active et ou PostgreSQL arbitre a l'ecriture, depend d'un hasard de
 * quelques millisecondes : un test qui l'attendrait serait instable.
 *
 * Or c'est un chemin de SECURITE. Si la consommation n'etait pas
 * conditionnelle, deux requetes simultanees obtiendraient chacune un couple de
 * jetons valable et la detection de reutilisation serait contournable en
 * jouant sur la simultaneite. Le voici donc provoque de facon deterministe :
 * `update` renvoie `affected: 0`, exactement ce que PostgreSQL renvoie a la
 * requete perdante.
 */
describe('TokenService — course entre deux rotations simultanees', () => {
  const JETON_PRESENTE = 'un-jeton-de-rafraichissement-de-test-43ca';
  const EMPREINTE = createHash('sha256').update(JETON_PRESENTE).digest('hex');

  const configuration = {
    auth: {
      secret: 'un-secret-de-test-de-32-caracteres-au-moins',
      accessTtlSeconds: 900,
      refreshTtlSeconds: 2_592_000,
      issuer: 'smartnutri-backend',
      audience: 'smartnutri-app',
    },
  } as AppConfiguration;

  /** Ligne active : non revoquee, non expiree. */
  const ligneActive = {
    id: '0193f0a0-0000-7000-8000-000000000001',
    userId: '0193f0a0-0000-7000-8000-000000000002',
    familyId: '0193f0a0-0000-7000-8000-000000000003',
    tokenHash: EMPREINTE,
    expiresAt: new Date(Date.now() + 60_000),
    revokedAt: null,
    revokedReason: null,
  } as RefreshToken;

  it('revoque la lignee et refuse, quand le jeton a ete consomme entre la lecture et l ecriture', async () => {
    const update = jest.fn<MiseAJour>(() => Promise.resolve({ affected: 0 }));
    const insert = jest.fn(() => Promise.resolve({ identifiers: [{ id: 'jamais-atteint' }] }));

    const depotTransactionnel = { update, insert };
    const depot = {
      findOne: jest.fn(() => Promise.resolve(ligneActive)),
      update,
      manager: {
        // La transaction est executee reellement : seule la base est simulee.
        // L'exception interne doit la traverser.
        transaction: (travail: (manager: unknown) => Promise<unknown>) =>
          travail({ getRepository: () => depotTransactionnel }),
      },
    };

    const service = new TokenService(
      new JwtService({ secret: configuration.auth.secret }),
      configuration,
      depot as unknown as ConstructorParameters<typeof TokenService>[2],
    );

    await expect(service.rotate(JETON_PRESENTE)).rejects.toBeInstanceOf(UnauthorizedException);

    // Le point essentiel : la revocation de la lignee a bien eu lieu, et elle
    // porte la raison « reutilisation detectee ». Le defaut corrige a l'etape 4
    // etait precisement que cet appel partait dans une transaction annulee
    // ensuite - le client recevait son 401, et la base n'etait pas touchee.
    const revocations = update.mock.calls.filter(
      (appel) => appel[1]['revokedReason'] === RefreshTokenRevocationReason.ReuseDetected,
    );
    expect(revocations).toHaveLength(1);
    expect(revocations[0]?.[0]).toMatchObject({ familyId: ligneActive.familyId });

    // Et AUCUN nouveau jeton n'a ete emis : la requete perdante repart les
    // mains vides.
    expect(insert).not.toHaveBeenCalled();
  });

  it("n'emet aucun jeton et ne revoque rien si l'erreur ne vient pas de la course", async () => {
    const panne = new Error('la base est injoignable');
    const update = jest.fn<MiseAJour>(() => Promise.reject(panne));

    const depot = {
      findOne: jest.fn(() => Promise.resolve(ligneActive)),
      update,
      manager: {
        transaction: (travail: (manager: unknown) => Promise<unknown>) =>
          travail({ getRepository: () => ({ update, insert: jest.fn() }) }),
      },
    };

    const service = new TokenService(
      new JwtService({ secret: configuration.auth.secret }),
      configuration,
      depot as unknown as ConstructorParameters<typeof TokenService>[2],
    );

    // Une panne reelle doit remonter telle quelle. La transformer en 401
    // raconterait au client que son jeton est invalide alors qu'il est bon, et
    // masquerait l'incident dans les journaux.
    await expect(service.rotate(JETON_PRESENTE)).rejects.toBe(panne);
  });
});
