import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import { Logger, type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { jest } from '@jest/globals';
import request from 'supertest';
import type { DataSource } from 'typeorm';

import { APP_CONFIG, type AppConfiguration } from '../src/config/configuration.js';
import { AUDIENCE_VERIFICATION } from '../src/modules/auth/email-verification.service.js';
import { FOURNISSEUR_SIMULE } from '../src/modules/auth/logged-mail.provider.js';
import { UserStatus } from '../src/modules/users/users.enums.js';
import { API_ROOT, createTestApp } from './create-test-app.js';

/**
 * Vérification des adresses e-mail.
 *
 * ## CE QUI EST SIMULE, ET CE QUI NE L'EST PAS
 *
 * **Simulé** : l'envoi. Le projet n'a aucun fournisseur d'e-mail, et le
 * fournisseur livré — `journal-interne` — écrit le lien dans les journaux au
 * lieu de l'envoyer. C'est signalé dans chaque réponse par `sent: false`, et
 * le §13 l'exige.
 *
 * **Réel** : tout le reste. Le jeton est un vrai JWT signé avec le secret de
 * l'application, vérifié avec son audience dédiée, et la transition
 * `pending_verification → active` est une vraie écriture.
 *
 * Les tests lisent donc le lien **dans les journaux**, comme un développeur le
 * ferait — c'est le seul chemin qui existe aujourd'hui, et le faire autrement
 * (en forgeant le jeton dans le test) ne prouverait pas que le lien produit
 * par l'application est utilisable.
 */
describe('Vérification des adresses e-mail (bout en bout)', () => {
  let app: INestApplication;
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let jwtService: JwtService;
  let configuration: AppConfiguration;

  const MDP = 'un cheval bleu mange des etoiles';

  /** Les avertissements du fournisseur simulé, captés au vol. */
  let journal: string[];

  function serveur(): Server {
    return app.getHttpServer() as Server;
  }

  /** Extrait le jeton du lien journalisé par le fournisseur simulé. */
  function jetonDuJournal(): string {
    const message = journal.find((ligne) => ligne.includes('token='));
    if (message === undefined) {
      throw new Error(
        `Aucun lien de verification dans les journaux. Captes : ${String(journal.length)}`,
      );
    }

    const trouve = /token=([^\s]+)/.exec(message);
    if (trouve?.[1] === undefined) {
      throw new Error('Le lien journalise ne porte pas de parametre token.');
    }

    return decodeURIComponent(trouve[1]);
  }

  async function inscrire(prefixe: string): Promise<{
    id: string;
    email: string;
    emailVerified: boolean;
    entetes: { Authorization: string };
  }> {
    const email = `${prefixe}.${randomUUID()}@example.test`;
    const reponse = await request(serveur())
      .post(`${API_ROOT}/auth/register`)
      .send({
        email,
        password: MDP,
        acceptTermsOfService: true,
        acceptPrivacyPolicy: true,
      })
      .expect(201);

    const corps = reponse.body as {
      userId: string;
      accessToken: string;
      emailVerified: boolean;
    };

    return {
      id: corps.userId,
      email,
      emailVerified: corps.emailVerified,
      entetes: { Authorization: `Bearer ${corps.accessToken}` },
    };
  }

  async function statutEnBase(userId: string): Promise<string> {
    const lignes = await dataSource.query<{ status: string }[]>(
      `SELECT status FROM users WHERE id = $1`,
      [userId],
    );

    const statut = lignes[0]?.status;
    if (statut === undefined) {
      throw new Error(`Compte ${userId} introuvable.`);
    }

    return statut;
  }

  beforeAll(async () => {
    const demarree = await createTestApp();
    app = demarree.app;
    moduleRef = demarree.moduleRef;
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    jwtService = moduleRef.get(JwtService, { strict: false });
    configuration = moduleRef.get<AppConfiguration>(APP_CONFIG, { strict: false });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    journal = [];
    // Le fournisseur simulé journalise en AVERTISSEMENT, précisément pour
    // qu'un lien de vérification non envoyé ne passe pas pour une opération
    // normale.
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown): void => {
      journal.push(String(message));
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ==========================================================================
  describe('L’INSCRIPTION PRODUIT UN LIEN, ET LE DIT', () => {
    it('le compte naît en attente de vérification', async () => {
      const compte = await inscrire('verif.naissance');

      expect(compte.emailVerified).toBe(false);
      expect(await statutEnBase(compte.id)).toBe(UserStatus.PendingVerification);
    });

    it('le lien est journalisé, et le journal DIT qu’aucun e-mail n’est parti', async () => {
      // Le §13 interdit de faire passer une simulation pour un vrai
      // traitement. Ce test verrouille l'avertissement.
      await inscrire('verif.journal');

      const avertissement = journal.find((ligne) => ligne.includes('token='));

      expect(avertissement).toContain("AUCUN E-MAIL N'A ETE ENVOYE");
      expect(avertissement).toContain(FOURNISSEUR_SIMULE);
    });

    it('le lien pointe vers le CLIENT, et non vers l’API', async () => {
      // Un lien d'e-mail doit ouvrir une page, pas répondre du JSON.
      await inscrire('verif.lien');

      const ligne = journal.find((l) => l.includes('token=')) ?? '';

      expect(ligne).toContain(configuration.mail.publicBaseUrl);
      expect(ligne).toContain('/verifier-email?token=');
    });

    it('le jeton porte l’audience dédiée, et non celle des jetons d’accès', async () => {
      await inscrire('verif.audience');

      const charge = jwtService.decode<{ aud: string; typ: string; sub: string }>(jetonDuJournal());

      expect(charge.aud).toBe(AUDIENCE_VERIFICATION);
      expect(charge.aud).not.toBe(configuration.auth.audience);
      expect(charge.typ).toBe('email_verification');
    });
  });

  // ==========================================================================
  describe('LA VERIFICATION ACTIVE LE COMPTE', () => {
    it('active le compte, et le dit', async () => {
      const compte = await inscrire('verif.active');
      const jeton = jetonDuJournal();

      const reponse = await request(serveur())
        .post(`${API_ROOT}/auth/verify-email`)
        .send({ token: jeton })
        .expect(200);

      expect((reponse.body as { activated: boolean }).activated).toBe(true);
      expect(await statutEnBase(compte.id)).toBe(UserStatus.Active);
    });

    it('la connexion annonce ensuite `emailVerified: true`', async () => {
      const compte = await inscrire('verif.connexion');
      await request(serveur())
        .post(`${API_ROOT}/auth/verify-email`)
        .send({ token: jetonDuJournal() })
        .expect(200);

      const connexion = await request(serveur())
        .post(`${API_ROOT}/auth/login`)
        .send({ email: compte.email, password: MDP })
        .expect(200);

      expect((connexion.body as { emailVerified: boolean }).emailVerified).toBe(true);
    });

    it('un lien cliqué DEUX FOIS n’est pas une erreur', async () => {
      // Un double clic sur le lien d'un e-mail arrive constamment. Lever une
      // erreur le ferait passer pour une faute de l'utilisateur.
      const compte = await inscrire('verif.deuxfois');
      const jeton = jetonDuJournal();

      const premier = await request(serveur())
        .post(`${API_ROOT}/auth/verify-email`)
        .send({ token: jeton })
        .expect(200);
      const second = await request(serveur())
        .post(`${API_ROOT}/auth/verify-email`)
        .send({ token: jeton })
        .expect(200);

      expect((premier.body as { activated: boolean }).activated).toBe(true);
      // C'est ainsi que l'usage unique est obtenu SANS table : la transition
      // ne part que de `pending_verification`.
      expect((second.body as { activated: boolean }).activated).toBe(false);
      expect(await statutEnBase(compte.id)).toBe(UserStatus.Active);
    });

    it('n’exige AUCUN jeton d’accès : le lien se clique depuis une boîte aux lettres', async () => {
      await inscrire('verif.sanssession');

      // Aucun en-tête Authorization : la route est publique par nécessité.
      await request(serveur())
        .post(`${API_ROOT}/auth/verify-email`)
        .send({ token: jetonDuJournal() })
        .expect(200);
    });
  });

  // ==========================================================================
  describe('CE QUE LA VERIFICATION REFUSE', () => {
    it('refuse un jeton d’ACCES présenté comme lien de vérification', async () => {
      // Le test qui justifie l'audience dédiée. Le secret de signature est le
      // même : sans audience distincte, un jeton d'accès vaudrait lien de
      // vérification — et surtout un lien intercepté dans une boîte aux
      // lettres donnerait accès à l'API.
      const compte = await inscrire('verif.jetonacces');
      const jetonAcces = compte.entetes.Authorization.replace('Bearer ', '');

      await request(serveur())
        .post(`${API_ROOT}/auth/verify-email`)
        .send({ token: jetonAcces })
        .expect(400);

      expect(await statutEnBase(compte.id)).toBe(UserStatus.PendingVerification);
    });

    it('refuse un jeton EXPIRE', async () => {
      const compte = await inscrire('verif.expire');

      const perime = await jwtService.signAsync(
        { sub: compte.id, typ: 'email_verification' },
        {
          secret: configuration.auth.secret,
          issuer: configuration.auth.issuer,
          audience: AUDIENCE_VERIFICATION,
          algorithm: 'HS256',
          expiresIn: -10,
        },
      );

      await request(serveur())
        .post(`${API_ROOT}/auth/verify-email`)
        .send({ token: perime })
        .expect(400);

      expect(await statutEnBase(compte.id)).toBe(UserStatus.PendingVerification);
    });

    it('refuse un jeton signé avec un AUTRE secret', async () => {
      const compte = await inscrire('verif.autresecret');

      const forge = await jwtService.signAsync(
        { sub: compte.id, typ: 'email_verification' },
        {
          secret: 'un-autre-secret-de-trente-deux-caracteres-au-moins',
          issuer: configuration.auth.issuer,
          audience: AUDIENCE_VERIFICATION,
          algorithm: 'HS256',
          expiresIn: 600,
        },
      );

      await request(serveur())
        .post(`${API_ROOT}/auth/verify-email`)
        .send({ token: forge })
        .expect(400);

      expect(await statutEnBase(compte.id)).toBe(UserStatus.PendingVerification);
    });

    it('donne le MEME message pour toutes les causes de refus', async () => {
      // Distinguer « expiré » de « mal signé » apprendrait à un attaquant si
      // un jeton forgé a la bonne forme.
      const compte = await inscrire('verif.memmessage');

      const perime = await jwtService.signAsync(
        { sub: compte.id, typ: 'email_verification' },
        {
          secret: configuration.auth.secret,
          issuer: configuration.auth.issuer,
          audience: AUDIENCE_VERIFICATION,
          algorithm: 'HS256',
          expiresIn: -10,
        },
      );

      const refus = await Promise.all(
        [perime, compte.entetes.Authorization.replace('Bearer ', '')].map(async (jeton) => {
          const reponse = await request(serveur())
            .post(`${API_ROOT}/auth/verify-email`)
            .send({ token: jeton })
            .expect(400);

          return (reponse.body as { message: string }).message;
        }),
      );

      expect(refus[0]).toBe(refus[1]);
    });

    it('refuse un corps sans jeton, et un champ inattendu', async () => {
      await request(serveur()).post(`${API_ROOT}/auth/verify-email`).send({}).expect(400);
      await request(serveur())
        .post(`${API_ROOT}/auth/verify-email`)
        .send({ token: 'a'.repeat(30), userId: randomUUID() })
        .expect(400);
    });
  });

  // ==========================================================================
  describe('LA REDEMANDE NE REVELE PAS QUI EST INSCRIT', () => {
    it('répond la même chose pour une adresse INCONNUE', async () => {
      // Sinon cette route serait un oracle : un attaquant y testerait des
      // adresses pour savoir lesquelles ont un compte sur une application de
      // santé.
      const compte = await inscrire('verif.oracle');

      const connue = await request(serveur())
        .post(`${API_ROOT}/auth/resend-verification`)
        .send({ email: compte.email })
        .expect(200);

      const inconnue = await request(serveur())
        .post(`${API_ROOT}/auth/resend-verification`)
        .send({ email: `inconnue.${randomUUID()}@example.test` })
        .expect(200);

      expect((inconnue.body as { message: string }).message).toBe(
        (connue.body as { message: string }).message,
      );
    });

    it('produit un lien UTILISABLE pour un compte en attente', async () => {
      const compte = await inscrire('verif.redemande');
      journal = [];

      const reponse = await request(serveur())
        .post(`${API_ROOT}/auth/resend-verification`)
        .send({ email: compte.email })
        .expect(200);

      expect((reponse.body as { provider: string }).provider).toBe(FOURNISSEUR_SIMULE);
      // La simulation est dite dans la réponse elle-même.
      expect((reponse.body as { sent: boolean }).sent).toBe(false);

      await request(serveur())
        .post(`${API_ROOT}/auth/verify-email`)
        .send({ token: jetonDuJournal() })
        .expect(200);

      expect(await statutEnBase(compte.id)).toBe(UserStatus.Active);
    });

    it('ne produit AUCUN lien pour un compte déjà vérifié', async () => {
      // Un compte actif n'a rien à vérifier, et un jeton valide traînant dans
      // une boîte aux lettres est un jeton de trop.
      const compte = await inscrire('verif.dejaverifie');
      await request(serveur())
        .post(`${API_ROOT}/auth/verify-email`)
        .send({ token: jetonDuJournal() })
        .expect(200);

      journal = [];

      await request(serveur())
        .post(`${API_ROOT}/auth/resend-verification`)
        .send({ email: compte.email })
        .expect(200);

      expect(journal.some((ligne) => ligne.includes('token='))).toBe(false);
    });

    it('refuse une adresse mal formée', async () => {
      await request(serveur())
        .post(`${API_ROOT}/auth/resend-verification`)
        .send({ email: 'pas-une-adresse' })
        .expect(400);
    });
  });

  // ==========================================================================
  describe('CE QUI N’EST PAS BLOQUE, ET C’EST DELIBERE', () => {
    it('un compte NON vérifié garde tous ses droits', async () => {
      // Décision laissée ouverte au propriétaire du projet (D-028) : avec un
      // envoi simulé, personne ne reçoit de lien, donc bloquer rendrait
      // l'application inutilisable. Et CE qu'il faut bloquer est une décision
      // produit.
      //
      // Ce test documente l'état réel pour qu'il ne soit pas pris pour une
      // protection.
      const compte = await inscrire('verif.nonbloque');

      expect(await statutEnBase(compte.id)).toBe(UserStatus.PendingVerification);
      await request(serveur()).get(`${API_ROOT}/users/me/settings`).set(compte.entetes).expect(200);
      await request(serveur())
        .get(`${API_ROOT}/notifications/unread-count`)
        .set(compte.entetes)
        .expect(200);
    });
  });
});
