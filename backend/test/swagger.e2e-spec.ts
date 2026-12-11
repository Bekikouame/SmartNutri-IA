import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import request from 'supertest';

import { API_ROOT, createTestApp } from './create-test-app.js';

/**
 * Documentation OpenAPI — contrôle de véracité.
 *
 * ## CE QUE CETTE SUITE VERIFIE, ET POURQUOI C'EST UTILE
 *
 * Une documentation d'API n'a de valeur que si elle correspond au
 * comportement reel. Les deux divergent silencieusement : un
 * `@ApiBearerAuth` oublie ne casse rien, un `@Public()` ajoute par megarde ne
 * casse rien non plus - et le client mobile, lui, decouvre l'ecart en
 * production.
 *
 * Le test central est donc un **recoupement** : pour chaque operation que le
 * document declare protegee, une requete SANS jeton doit repondre 401. Et la
 * liste des operations declarees ouvertes doit etre exactement celle des
 * routes `@Public()`, nommees une par une.
 *
 * ## POURQUOI LE DOCUMENT EST CONSTRUIT ICI
 *
 * `createTestApp` ne monte pas Swagger - les autres suites n'en ont pas
 * besoin, et le monter partout ralentirait chaque demarrage. Le document est
 * donc produit ici par `SwaggerModule.createDocument`, exactement comme
 * `main.ts` le fait.
 */
describe('Documentation OpenAPI (bout en bout) — etape 13', () => {
  let app: INestApplication;

  /** Une operation du document, aplatie pour etre parcourue. */
  interface Operation {
    readonly methode: string;
    readonly chemin: string;
    readonly resume?: string;
    readonly description?: string;
    readonly etiquettes: readonly string[];
    readonly securite?: readonly unknown[];
    readonly reponses: readonly string[];
  }

  interface Document {
    readonly openapi: string;
    readonly info: { title: string; version: string };
    readonly paths: Record<string, Record<string, unknown>>;
    readonly components?: {
      securitySchemes?: Record<string, { type?: string; scheme?: string; bearerFormat?: string }>;
      schemas?: Record<string, { properties?: Record<string, unknown> }>;
    };
  }

  const VERBES = ['get', 'post', 'patch', 'put', 'delete'] as const;

  /**
   * Les huit routes ouvertes, nommees une par une.
   *
   * Cette liste est volontairement ecrite a la main : elle doit etre un acte
   * deliberé. Si une route devient publique, ce test echoue et oblige a
   * l'inscrire ici - ce qui est exactement le moment ou quelqu'un doit se
   * demander si c'est voulu.
   */
  const ROUTES_OUVERTES: readonly string[] = [
    `GET ${API_ROOT}/health`,
    `GET ${API_ROOT}/health/live`,
    `POST ${API_ROOT}/auth/register`,
    `POST ${API_ROOT}/auth/login`,
    `POST ${API_ROOT}/auth/refresh`,
    `POST ${API_ROOT}/auth/logout`,
    // Verification d'adresse : publiques par necessite. Le lien est clique
    // depuis une boite aux lettres, sans session ouverte - exiger un jeton
    // reviendrait a demander de se connecter pour prouver qu'on peut se
    // connecter. Leur seule preuve est le jeton du lien, qui porte une
    // audience dediee.
    `POST ${API_ROOT}/auth/verify-email`,
    `POST ${API_ROOT}/auth/resend-verification`,
  ];

  let document: Document;
  let operations: Operation[];

  function serveur(): Server {
    return app.getHttpServer() as Server;
  }

  /** Remplace chaque paramètre de chemin par un UUID plausible. */
  const cheminAppelable = (chemin: string): string =>
    chemin.replace(/\{[^}]+\}/g, '01a25ed6-3e10-78c6-966f-2054e27fcd78');

  beforeAll(async () => {
    const demarree = await createTestApp();
    app = demarree.app;

    // Meme construction que main.ts : titre, version, et le schema de securite
    // par jeton porteur.
    const configuration = new DocumentBuilder()
      .setTitle('SmartNutri AI — API')
      .setVersion('0.1.0')
      .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'access-token')
      .build();

    document = SwaggerModule.createDocument(app, configuration) as unknown as Document;

    operations = Object.entries(document.paths).flatMap(([chemin, item]) =>
      Object.entries(item)
        .filter(([methode]) => (VERBES as readonly string[]).includes(methode))
        .map(([methode, brute]) => {
          const o = brute as {
            summary?: string;
            description?: string;
            tags?: string[];
            security?: unknown[];
            responses?: Record<string, unknown>;
          };

          return {
            methode: methode.toUpperCase(),
            chemin,
            resume: o.summary,
            description: o.description,
            etiquettes: o.tags ?? [],
            securite: o.security,
            reponses: Object.keys(o.responses ?? {}),
          };
        }),
    );
  });

  afterAll(async () => {
    await app.close();
  });

  describe('le document lui-meme', () => {
    it('est un document OpenAPI 3', () => {
      expect(document.openapi).toMatch(/^3\./);
    });

    it('porte un titre et une version', () => {
      expect(document.info.title).toContain('SmartNutri AI');
      expect(document.info.version).toMatch(/^\d+\.\d+\.\d+$/);
    });

    it('declare un schema de securite par jeton porteur JWT', () => {
      const schema = document.components?.securitySchemes?.['access-token'];

      expect(schema).toBeDefined();
      expect(schema?.type).toBe('http');
      expect(schema?.scheme).toBe('bearer');
      expect(schema?.bearerFormat).toBe('JWT');
    });

    it('documente TOUTES les routes de l’application', () => {
      // 84 operations : 80 a l'etape 13, plus `GET /allergens` (allergenes),
      // `DELETE /users/me` (effacement) et les deux routes de verification
      // d'adresse. Le nombre est volontairement verrouille :
      // une route ajoutee sans decorateur de documentation ferait echouer ce
      // test, et c'est le but - une route indocumentee est une route que le
      // client mobile ne peut pas utiliser.
      expect(operations).toHaveLength(84);
    });
  });

  describe('chaque operation est utilisable par un client', () => {
    it('porte un resume', () => {
      const sansResume = operations
        .filter((o) => o.resume === undefined || o.resume.length === 0)
        .map((o) => `${o.methode} ${o.chemin}`);

      expect(sansResume).toEqual([]);
    });

    it('porte au moins une etiquette', () => {
      // Sans etiquette, une operation tombe dans un fourre-tout en bas de la
      // page de documentation, ou personne ne la trouve.
      const sansEtiquette = operations
        .filter((o) => o.etiquettes.length === 0)
        .map((o) => `${o.methode} ${o.chemin}`);

      expect(sansEtiquette).toEqual([]);
    });

    it('documente au moins une reponse', () => {
      const sansReponse = operations
        .filter((o) => o.reponses.length === 0)
        .map((o) => `${o.methode} ${o.chemin}`);

      expect(sansReponse).toEqual([]);
    });
  });

  describe('LA DOCUMENTATION DIT LA VERITE SUR L’AUTHENTIFICATION', () => {
    it('declare ouvertes exactement les huit routes publiques', () => {
      const ouvertes = operations
        .filter((o) => o.securite === undefined)
        .map((o) => `${o.methode} ${o.chemin}`)
        .sort();

      expect(ouvertes).toEqual([...ROUTES_OUVERTES].sort());
    });

    it('les 76 autres exigent un jeton dans le document', () => {
      const protegees = operations.filter((o) => o.securite !== undefined);

      expect(protegees).toHaveLength(84 - ROUTES_OUVERTES.length);
      // Le nom du schema doit etre celui que le document declare, sinon la
      // page de documentation affiche un cadenas qui n'ouvre rien.
      for (const operation of protegees) {
        expect(JSON.stringify(operation.securite)).toContain('access-token');
      }
    });

    it('CHAQUE operation declaree protegee repond REELLEMENT 401 sans jeton', async () => {
      // Le recoupement qui donne sa valeur a tout le reste : un
      // `@ApiBearerAuth` oublie ne casse rien, et l'ecart ne se verrait qu'en
      // production. Ici, les 76 operations protegees sont appelees sans jeton.
      const divergences: string[] = [];

      for (const operation of operations.filter((o) => o.securite !== undefined)) {
        const chemin = cheminAppelable(operation.chemin);
        const appel = request(serveur());

        const reponse = await (operation.methode === 'GET'
          ? appel.get(chemin)
          : operation.methode === 'POST'
            ? appel.post(chemin)
            : operation.methode === 'PATCH'
              ? appel.patch(chemin)
              : operation.methode === 'PUT'
                ? appel.put(chemin)
                : appel.delete(chemin));

        if (reponse.status !== 401) {
          divergences.push(`${operation.methode} ${operation.chemin} -> ${String(reponse.status)}`);
        }
      }

      expect(divergences).toEqual([]);
    }, 60_000);

    it('les deux sondes repondent SANS jeton, comme le document l’annonce', async () => {
      await request(serveur()).get(`${API_ROOT}/health`).expect(200);
      await request(serveur()).get(`${API_ROOT}/health/live`).expect(200);
    });
  });

  describe('la documentation ne divulgue rien', () => {
    it('aucun schema ne porte de champ d’empreinte ni de secret', () => {
      // `password_hash` ne doit apparaitre dans AUCUN schema : ni en entree,
      // ni en sortie. Le §9 l'interdit dans les reponses, et la documentation
      // est publique quand Swagger est active.
      const suspects = Object.entries(document.components?.schemas ?? {}).flatMap(([nom, schema]) =>
        Object.keys(schema.properties ?? {})
          .filter((champ) => /hash|secret|salt/i.test(champ))
          .map((champ) => `${nom}.${champ}`),
      );

      expect(suspects).toEqual([]);
    });

    it('le mot de passe n’apparait que dans les TROIS DTO qui le recoivent', () => {
      // Le troisieme est `EraseAccountDto` : effacer un compte exige une
      // RE-AUTHENTIFICATION, parce qu'un jeton d'acces vit quinze minutes et
      // qu'un jeton vole ne doit pas suffire a detruire un compte.
      //
      // Ce test a echoue le jour ou cette route a ete ajoutee, et c'est tout
      // son interet : tout nouvel endroit ou l'API accepte un mot de passe
      // doit etre un choix conscient, inscrit ici.
      const avecMotDePasse = Object.entries(document.components?.schemas ?? {})
        .filter(([, schema]) =>
          Object.keys(schema.properties ?? {}).some((champ) => /password/i.test(champ)),
        )
        .map(([nom]) => nom)
        .sort();

      expect(avecMotDePasse).toEqual(['EraseAccountDto', 'LoginDto', 'RegisterDto']);
    });

    it('aucun schema ne porte de jeton de rafraichissement en SORTIE non voulu', () => {
      // `refreshToken` est legitime dans la reponse d'authentification : c'est
      // la seule facon de le remettre au client. Le test verifie qu'il ne
      // s'est pas propage ailleurs.
      const avecJeton = Object.entries(document.components?.schemas ?? {})
        .filter(([, schema]) =>
          Object.keys(schema.properties ?? {}).some((champ) => /^refreshToken$/.test(champ)),
        )
        .map(([nom]) => nom)
        .sort();

      expect(avecJeton).toEqual(['AuthTokensDto', 'RefreshTokenDto']);
    });
  });

  describe('la page de documentation', () => {
    it('est servie par l’application, et non par cette suite', () => {
      // `SwaggerModule.setup` doit etre appele AVANT `app.init()` : apres, le
      // routeur Express est deja construit et les deux routes repondent 404.
      // Mesure pendant l'ecriture de cette suite, ou `createTestApp` initialise
      // l'application avant de la rendre.
      //
      // Le service effectif des deux routes est donc verifie par
      // `test/app.e2e-spec.ts`, qui monte Swagger avant l'initialisation. Il
      // n'est pas redit ici : un second test qui monterait Swagger apres coup
      // ne prouverait que le piege ci-dessus.
      expect(JSON.stringify(document)).toContain('openapi');
    });
  });
});
