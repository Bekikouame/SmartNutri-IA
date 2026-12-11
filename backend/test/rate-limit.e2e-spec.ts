import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

import { API_ROOT, createTestApp } from './create-test-app.js';

/**
 * Limitation de debit par HTTP — etape 13.
 *
 * ## POURQUOI CETTE SUITE A SA PROPRE APPLICATION
 *
 * `.env.test` porte des limites enormes, et il le faut : les douze autres
 * suites envoient des centaines de requetes depuis la meme adresse en
 * quelques secondes, et une limite realiste les ferait echouer sur des 429
 * sans rapport avec ce qu'elles testent.
 *
 * Cette suite demarre donc sa propre application avec des limites
 * minuscules - trois requetes generales, deux sur les routes
 * d'authentification -, obtenues en transformant la configuration REELLE. La
 * base, le stockage et les jetons restent ceux des tests.
 *
 * ## CE QU'ELLE PROUVE, QUE LES TESTS UNITAIRES NE PROUVENT PAS
 *
 * Que le garde est bien GLOBAL - donc qu'aucune route n'a ete oubliee -, que
 * le 429 et son `Retry-After` arrivent reellement au client, et que les
 * sondes de supervision restent joignables quand tout le reste est bloque.
 */
describe('Limitation de debit (bout en bout) — etape 13', () => {
  let app: INestApplication;

  /** Limites volontairement minuscules, pour epuiser en trois requetes. */
  const LIMITE_API = 3;
  const LIMITE_AUTH = 2;

  function serveur(): Server {
    return app.getHttpServer() as Server;
  }

  /** Un corps d'inscription valide, avec une adresse differente a chaque appel. */
  const inscription = (): Record<string, unknown> => ({
    email: `debit.${randomUUID()}@example.test`,
    password: 'un cheval bleu mange des etoiles',
    acceptTermsOfService: true,
    acceptPrivacyPolicy: true,
  });

  beforeAll(async () => {
    const demarree = await createTestApp({
      surchargeConfig: (config) => ({
        ...config,
        rateLimit: { ttlSeconds: 60, max: LIMITE_API, authMax: LIMITE_AUTH },
      }),
    });

    app = demarree.app;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('la limite generale', () => {
    it('laisse passer la limite, puis repond 429', async () => {
      // Une route protegee repond 401 sans jeton : c'est le code attendu
      // tant que la limite n'est pas atteinte. Ce qui est verifie ici, c'est
      // le passage de 401 a 429 - donc que le garde compte bien les requetes
      // REFUSEES par l'authentification, ce qui est le cas interessant : une
      // attaque n'a pas de jeton valide.
      const codes: number[] = [];

      for (let i = 0; i < LIMITE_API + 1; i += 1) {
        const reponse = await request(serveur()).get(`${API_ROOT}/notifications`);
        codes.push(reponse.status);
      }

      expect(codes.slice(0, LIMITE_API)).toEqual(Array(LIMITE_API).fill(401));
      expect(codes[LIMITE_API]).toBe(429);
    });

    it('le 429 porte un en-tete `Retry-After` exploitable', async () => {
      const reponse = await request(serveur()).get(`${API_ROOT}/notifications`);

      expect(reponse.status).toBe(429);
      expect(Number(reponse.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(reponse.headers['retry-after'])).toBeLessThanOrEqual(60);
    });

    it('le corps du 429 n’apprend rien sur la configuration', async () => {
      // Annoncer « 3 requetes par 60 secondes » renseignerait un attaquant
      // sur la marche a suivre pour rester juste sous la limite. Le message
      // est donc fixe, et aucun champ ne porte de compteur.
      const reponse = await request(serveur()).get(`${API_ROOT}/notifications`);
      const corps = reponse.body as Record<string, unknown>;

      expect(corps['message']).toBe('Trop de requetes. Reessayez dans un instant.');
      expect(Object.keys(corps).sort()).toEqual([
        'error',
        'message',
        'path',
        'statusCode',
        'timestamp',
      ]);
      expect(JSON.stringify(corps)).not.toMatch(/requetes par|limite de \d/);
    });

    it('ne protege PAS les URL inconnues — limite mesuree', async () => {
      // Constat de l'etape 13, et non comportement voulu : les gardes de
      // NestJS ne s'executent que sur une route RECONNUE. Une URL qui ne
      // correspond a rien repond 404 sans consommer le moindre budget, meme
      // quand la limite generale est deja depassee.
      //
      // Consequence : un balayage d'URL n'est pas ralenti par ce garde. Le
      // ralentir demande une limitation en amont - repartiteur de charge ou
      // reverse proxy -, qui compte les requetes avant tout routage. C'est
      // signale dans docs/securite.md.
      const reponse = await request(serveur()).get(`${API_ROOT}/une-route-qui-n-existe-pas`);

      expect(reponse.status).toBe(404);
    });
  });

  describe('les routes d’authentification', () => {
    it('ont leur propre compteur, deja epuise ou non par les autres routes', async () => {
      // Compteur separe : la limite generale est deja depassee par les tests
      // precedents, et pourtant les deux premieres inscriptions passent.
      const premiere = await request(serveur())
        .post(`${API_ROOT}/auth/register`)
        .send(inscription());

      expect(premiere.status).toBe(201);
    });

    it('sont limitees plus severement', async () => {
      // Une de plus a deja ete consommee par le test precedent : il reste une
      // tentative avant le refus.
      const deuxieme = await request(serveur())
        .post(`${API_ROOT}/auth/register`)
        .send(inscription());
      const troisieme = await request(serveur())
        .post(`${API_ROOT}/auth/register`)
        .send(inscription());

      expect(deuxieme.status).toBe(201);
      expect(troisieme.status).toBe(429);
    });

    it('limitent aussi les tentatives de CONNEXION', async () => {
      // C'est le cas qui motive la limite : essayer des mots de passe. Le
      // compteur est deja epuise, donc la tentative est refusee avant meme
      // d'etre comparee a une empreinte.
      const reponse = await request(serveur())
        .post(`${API_ROOT}/auth/login`)
        .send({ email: 'inconnu@example.test', password: 'un mot de passe quelconque' });

      expect(reponse.status).toBe(429);
    });
  });

  describe('les sondes de supervision', () => {
    it('restent joignables alors que tout le reste est bloque', async () => {
      // La verification qui compte : si les sondes etaient limitees,
      // l'orchestrateur recevrait 429, conclurait que le service est mort et
      // le redemarrerait. La protection aurait provoque la panne.
      const pret = await request(serveur()).get(`${API_ROOT}/health`);
      const vie = await request(serveur()).get(`${API_ROOT}/health/live`);

      expect(pret.status).toBe(200);
      expect(vie.status).toBe(200);
    });

    it('supportent des dizaines d’appels de suite', async () => {
      for (let i = 0; i < 25; i += 1) {
        await request(serveur()).get(`${API_ROOT}/health/live`).expect(200);
      }
    });

    it('la sonde de VIE ne porte aucune dependance', async () => {
      const reponse = await request(serveur()).get(`${API_ROOT}/health/live`).expect(200);

      expect(reponse.body).not.toHaveProperty('dependencies');
      expect((reponse.body as { status: string }).status).toBe('ok');
    });

    it('la sonde de READINESS verifie la base ET le stockage', async () => {
      // Ajout de l'etape 13 : sans la seconde verification, l'orchestrateur
      // declarait le service pret alors que tout envoi de photo echouait.
      const reponse = await request(serveur()).get(`${API_ROOT}/health`).expect(200);
      const corps = reponse.body as { status: string; dependencies: Record<string, string> };

      expect(Object.keys(corps.dependencies).sort()).toEqual(['database', 'storage']);
      expect(corps.dependencies['database']).toBe('ok');
      expect(corps.dependencies['storage']).toBe('ok');
      expect(corps.status).toBe('ok');
    });
  });
});
