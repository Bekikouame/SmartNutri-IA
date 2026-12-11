import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { DataSource } from 'typeorm';

import { API_ROOT, createTestApp } from './create-test-app.js';

/**
 * Tests de securite de l'authentification — etape 4.
 *
 *   Prerequis :  npm run db:up && npm run migration:run:test
 *
 * PERIMETRE, conformement au §11 du cahier des charges
 * Scenario normal, donnees invalides, acces non autorise, cas limites,
 * duplications, et ce que la base contient reellement apres chaque operation.
 *
 * CES TESTS VALIDENT L'ETAT DE LA BASE, PAS SEULEMENT LES REPONSES HTTP
 *
 * Un defaut trouve a l'etape 4 l'impose : la revocation d'une lignee pour
 * reutilisation s'annulait elle-meme, parce qu'elle etait faite dans une
 * transaction que l'exception suivante annulait. Le client recevait bien un
 * 401 et le journal affichait « lignee revoquee » - mais le jeton le plus
 * recent restait valable. Aucun test portant seulement sur le code HTTP ne
 * l'aurait vu.
 *
 * NETTOYAGE
 *
 * Contrairement a `contraintes.e2e-spec.ts`, ces tests ne peuvent pas tourner
 * dans une transaction annulee : ils passent par HTTP, donc par les propres
 * transactions de l'application. Les comptes crees portent donc un suffixe
 * unique au lancement, et `afterAll` les supprime - avec le drapeau
 * d'effacement, sans lequel le declencheur d'ajout seul de `user_consents`
 * bloquerait la cascade.
 */
describe('Authentification (securite, e2e) — etape 4', () => {
  let app: INestApplication<Server>;
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let jwtService: JwtService;

  /** Suffixe unique a ce lancement, pour ne jamais heurter un reste. */
  const SUFFIXE = randomUUID().slice(0, 8);
  const MOT_DE_PASSE = 'un cheval bleu mange';

  let compteur = 0;
  function adresse(): string {
    compteur += 1;
    return `essai.auth.${SUFFIXE}.${String(compteur)}@example.test`;
  }

  interface ReponseJetons {
    accessToken: string;
    refreshToken: string;
    accessTokenExpiresInSeconds: number;
    userId: string;
  }

  beforeAll(async () => {
    ({ app, moduleRef } = await createTestApp());
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    jwtService = moduleRef.get(JwtService);
  });

  afterAll(async () => {
    // Suppression reelle des comptes crees (decision D-014). Le drapeau est
    // indispensable : sans lui, le declencheur d'ajout seul de `user_consents`
    // refuse la cascade et la base de test conserverait des comptes.
    if (dataSource?.isInitialized) {
      await dataSource.transaction(async (manager) => {
        await manager.query(`SET LOCAL smartnutri.effacement_compte = 'on'`);
        await manager.query(`DELETE FROM users WHERE email LIKE $1`, [
          `essai.auth.${SUFFIXE}.%@example.test`,
        ]);
      });
    }
    await app?.close();
  });

  /** Inscrit un compte et renvoie ses jetons. */
  async function inscrire(
    email: string = adresse(),
    motDePasse: string = MOT_DE_PASSE,
  ): Promise<ReponseJetons & { email: string }> {
    const reponse = await request(app.getHttpServer())
      .post(`${API_ROOT}/auth/register`)
      .send({
        email,
        password: motDePasse,
        acceptTermsOfService: true,
        acceptPrivacyPolicy: true,
      })
      .expect(201);

    return { ...(reponse.body as ReponseJetons), email };
  }

  async function nombre(sql: string, parametres: unknown[]): Promise<number> {
    const lignes = await dataSource.query<{ n: string }[]>(sql, parametres);
    return Number(lignes[0]?.n ?? '0');
  }

  // ==========================================================================
  describe('INSCRIPTION — scenario normal', () => {
    it('cree le compte et ouvre une session', async () => {
      const jetons = await inscrire();

      expect(jetons.userId).toMatch(/^[0-9a-f-]{36}$/);
      expect(jetons.accessToken.split('.')).toHaveLength(3);
      // 43 caracteres : 32 octets en base64url.
      expect(jetons.refreshToken).toHaveLength(43);
      expect(jetons.accessTokenExpiresInSeconds).toBeGreaterThan(0);
    });

    it('ecrit le compte, ses parametres et SES DEUX CONSENTEMENTS', async () => {
      const jetons = await inscrire();

      expect(await nombre(`SELECT count(*) AS n FROM users WHERE id = $1`, [jetons.userId])).toBe(
        1,
      );
      expect(
        await nombre(`SELECT count(*) AS n FROM user_settings WHERE user_id = $1`, [jetons.userId]),
      ).toBe(1);

      // Un compte sans trace du consentement qui a permis sa creation serait
      // un compte dont le traitement des donnees n'est pas justifie. Les deux
      // ecritures sont dans la meme transaction que le compte.
      // `ORDER BY consent_type` trierait dans l'ordre de DECLARATION du type
      // enum, pas alphabetiquement : la conversion en texte est indispensable
      // pour obtenir un ordre stable et lisible ici.
      const consentements = await dataSource.query<{ consent_type: string }[]>(
        `SELECT consent_type FROM user_consents WHERE user_id = $1
          ORDER BY consent_type::text`,
        [jetons.userId],
      );
      expect(consentements.map((c) => c.consent_type)).toEqual([
        'privacy_policy',
        'terms_of_service',
      ]);
    });

    it('ne cree AUCUN profil', async () => {
      const jetons = await inscrire();

      // §5.2 : le profil est renseigne par choix de l'utilisateur. Une ligne
      // vide creee d'office ne distinguerait plus « jamais renseigne » de
      // « vide volontaire ».
      expect(
        await nombre(`SELECT count(*) AS n FROM user_profiles WHERE user_id = $1`, [jetons.userId]),
      ).toBe(0);
    });

    it('place le compte en pending_verification', async () => {
      const jetons = await inscrire();

      const lignes = await dataSource.query<{ status: string }[]>(
        `SELECT status FROM users WHERE id = $1`,
        [jetons.userId],
      );

      // AUCUN e-mail n'est envoye a cette etape : il n'existe pas de service de
      // messagerie dans la pile. Le compte reste donc utilisable en l'etat.
      expect(lignes[0]?.status).toBe('pending_verification');
    });
  });

  describe('INSCRIPTION — le mot de passe ne fuit pas', () => {
    it('la reponse ne contient ni le mot de passe ni son empreinte', async () => {
      const email = adresse();
      const reponse = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/register`)
        .send({
          email,
          password: MOT_DE_PASSE,
          acceptTermsOfService: true,
          acceptPrivacyPolicy: true,
        })
        .expect(201);

      const corps = JSON.stringify(reponse.body);
      expect(corps).not.toContain(MOT_DE_PASSE);
      expect(corps).not.toContain('password');
      expect(corps).not.toContain('argon2');
    });

    it('la base stocke une empreinte argon2id, jamais le mot de passe', async () => {
      const jetons = await inscrire();

      const lignes = await dataSource.query<{ password_hash: string }[]>(
        `SELECT password_hash FROM users WHERE id = $1`,
        [jetons.userId],
      );
      const empreinte = lignes[0]?.password_hash ?? '';

      expect(empreinte.startsWith('$argon2id$')).toBe(true);
      expect(empreinte).not.toContain(MOT_DE_PASSE);
    });

    it('deux comptes ayant le MEME mot de passe ont des empreintes differentes', async () => {
      const premier = await inscrire();
      const second = await inscrire();

      const lignes = await dataSource.query<{ password_hash: string }[]>(
        `SELECT password_hash FROM users WHERE id IN ($1, $2)`,
        [premier.userId, second.userId],
      );

      // Sel aleatoire. Sans lui, une copie de la base revelerait quels comptes
      // partagent un mot de passe.
      expect(lignes[0]?.password_hash).not.toBe(lignes[1]?.password_hash);
    });
  });

  describe('INSCRIPTION — donnees invalides et duplications', () => {
    it('refuse une adresse deja utilisee', async () => {
      const premier = await inscrire();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/register`)
        .send({
          email: premier.email,
          password: MOT_DE_PASSE,
          acceptTermsOfService: true,
          acceptPrivacyPolicy: true,
        })
        .expect(409);
    });

    it('refuse la MEME adresse ecrite dans une autre casse', async () => {
      const premier = await inscrire();

      // L'unicite porte sur `lower(email)` : deux casses designent le meme
      // compte, et deux comptes pour une seule adresse rendraient la connexion
      // non deterministe.
      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/register`)
        .send({
          email: premier.email.toUpperCase(),
          password: MOT_DE_PASSE,
          acceptTermsOfService: true,
          acceptPrivacyPolicy: true,
        })
        .expect(409);
    });

    it("le message de conflit ne reprend pas l'adresse", async () => {
      const premier = await inscrire();

      const reponse = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/register`)
        .send({
          email: premier.email,
          password: MOT_DE_PASSE,
          acceptTermsOfService: true,
          acceptPrivacyPolicy: true,
        })
        .expect(409);

      // Reprise telle quelle, l'adresse se retrouverait dans tous les journaux
      // d'erreur du client comme du serveur.
      expect(JSON.stringify(reponse.body)).not.toContain(premier.email);
    });

    it.each([
      ['adresse mal formee', { email: 'pas-une-adresse' }],
      ['mot de passe trop court', { password: 'court' }],
      ['conditions refusees', { acceptTermsOfService: false }],
      ['politique de confidentialite refusee', { acceptPrivacyPolicy: false }],
      ['statut impose par le client', { status: 'active' }],
      ['identifiant impose par le client', { id: randomUUID() }],
      ['empreinte imposee par le client', { passwordHash: '$argon2id$factice' }],
    ])('refuse : %s', async (_libelle, modification) => {
      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/register`)
        .send({
          email: adresse(),
          password: MOT_DE_PASSE,
          acceptTermsOfService: true,
          acceptPrivacyPolicy: true,
          ...modification,
        })
        .expect(400);
    });

    it('un consentement refuse ne cree AUCUN compte', async () => {
      const email = adresse();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/register`)
        .send({
          email,
          password: MOT_DE_PASSE,
          acceptTermsOfService: false,
          acceptPrivacyPolicy: true,
        })
        .expect(400);

      expect(await nombre(`SELECT count(*) AS n FROM users WHERE email = $1`, [email])).toBe(0);
    });
  });

  // ==========================================================================
  describe('CONNEXION', () => {
    it('ouvre une session avec les bons identifiants', async () => {
      const compte = await inscrire();

      const reponse = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/login`)
        .send({ email: compte.email, password: MOT_DE_PASSE })
        .expect(200);

      expect((reponse.body as ReponseJetons).userId).toBe(compte.userId);
    });

    it('accepte une adresse saisie dans une autre casse', async () => {
      const compte = await inscrire();

      // Sinon un utilisateur ayant saisi son adresse autrement qu'a
      // l'inscription serait incapable de se connecter, sans comprendre
      // pourquoi.
      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/login`)
        .send({ email: compte.email.toUpperCase(), password: MOT_DE_PASSE })
        .expect(200);
    });

    it('emet une session DISTINCTE a chaque connexion', async () => {
      const compte = await inscrire();

      const premiere = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/login`)
        .send({ email: compte.email, password: MOT_DE_PASSE })
        .expect(200);
      const seconde = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/login`)
        .send({ email: compte.email, password: MOT_DE_PASSE })
        .expect(200);

      // Deux appareils doivent pouvoir etre connectes en meme temps, et se
      // deconnecter independamment : les lignees sont distinctes.
      const lignees = await dataSource.query<{ n: string }[]>(
        `SELECT count(DISTINCT family_id) AS n FROM refresh_tokens WHERE user_id = $1`,
        [compte.userId],
      );
      expect(Number(lignees[0]?.n)).toBe(3);
      expect((premiere.body as ReponseJetons).refreshToken).not.toBe(
        (seconde.body as ReponseJetons).refreshToken,
      );
    });

    it('REFUSE avec le meme message, que l adresse soit inconnue ou le mot de passe faux', async () => {
      const compte = await inscrire();

      const mauvaisMotDePasse = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/login`)
        .send({ email: compte.email, password: 'ce nest pas le bon' })
        .expect(401);

      const adresseInconnue = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/login`)
        .send({ email: adresse(), password: 'ce nest pas le bon' })
        .expect(401);

      // Distinguer les deux transformerait ce point d'entree en outil de
      // verification d'adresses : il suffirait d'essayer une liste pour savoir
      // lesquelles ont un compte sur une application de sante.
      expect((mauvaisMotDePasse.body as { message: string }).message).toBe(
        (adresseInconnue.body as { message: string }).message,
      );
      expect((mauvaisMotDePasse.body as { message: string }).message).toBe(
        'Identifiants invalides.',
      );
    });

    it.each([
      ['suspendu', 'suspended'],
      ['supprime', 'deleted'],
    ])('refuse la connexion a un compte %s', async (_libelle, statut) => {
      const compte = await inscrire();
      await dataSource.query(`UPDATE users SET status = $1::user_status WHERE id = $2`, [
        statut,
        compte.userId,
      ]);

      const reponse = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/login`)
        .send({ email: compte.email, password: MOT_DE_PASSE })
        .expect(401);

      expect((reponse.body as { message: string }).message).toContain(
        "Ce compte n'est pas autorise",
      );
    });

    it('un mot de passe faux sur un compte suspendu ne revele pas la suspension', async () => {
      const compte = await inscrire();
      await dataSource.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [
        compte.userId,
      ]);

      const reponse = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/login`)
        .send({ email: compte.email, password: 'ce nest pas le bon' })
        .expect(401);

      // L'etat du compte est verifie APRES le mot de passe : annoncer
      // « suspendu » sans l'avoir verifie confirmerait l'existence du compte a
      // quiconque devine l'adresse.
      expect((reponse.body as { message: string }).message).toBe('Identifiants invalides.');
    });
  });

  // ==========================================================================
  describe('PROTECTION DES ROUTES', () => {
    it('/health reste accessible sans jeton', async () => {
      // Sans l'exemption, les sondes de l'orchestrateur recevraient 401 et le
      // service serait redemarre en boucle.
      await request(app.getHttpServer()).get(`${API_ROOT}/health`).expect(200);
    });

    it('/auth/me exige un jeton', async () => {
      await request(app.getHttpServer()).get(`${API_ROOT}/auth/me`).expect(401);
    });

    it('/auth/me renvoie le compte du porteur du jeton', async () => {
      const compte = await inscrire();

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${compte.accessToken}`)
        .expect(200);

      expect(reponse.body).toEqual({
        id: compte.userId,
        email: compte.email,
        status: 'pending_verification',
      });
    });

    it('la reponse de /auth/me ne contient aucune empreinte', async () => {
      const compte = await inscrire();

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${compte.accessToken}`)
        .expect(200);

      expect(JSON.stringify(reponse.body)).not.toContain('argon2');
      expect(Object.keys(reponse.body as object)).toEqual(['id', 'email', 'status']);
    });

    it.each([
      ['sans prefixe Bearer', 'abcdef'],
      ['prefixe en minuscules', 'bearer abcdef'],
      ['Basic', 'Basic dXNlcjpwYXNz'],
      ['Bearer sans jeton', 'Bearer '],
      ['jeton qui n est pas un JWT', 'Bearer pas-un-jeton'],
      ['JWT a trois parties mais signature fausse', 'Bearer aaa.bbb.ccc'],
    ])('refuse un en-tete %s', async (_libelle, enTete) => {
      await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', enTete)
        .expect(401);
    });
  });

  describe('PROTECTION DES ROUTES — jetons forges', () => {
    const CHARGE = { sub: randomUUID(), typ: 'access' } as const;

    it('refuse un jeton signe avec un AUTRE secret', async () => {
      const forge = await jwtService.signAsync(CHARGE, {
        secret: 'un-autre-secret-de-32-caracteres-au-moins',
        issuer: 'smartnutri-backend',
        audience: 'smartnutri-app',
        expiresIn: 900,
      });

      await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${forge}`)
        .expect(401);
    });

    it('refuse un jeton au mauvais EMETTEUR, meme signe avec le bon secret', async () => {
      const compte = await inscrire();
      const forge = await jwtService.signAsync(
        { sub: compte.userId, typ: 'access' },
        {
          secret: 'secret-de-test-uniquement-32-caracteres-minimum-ok',
          issuer: 'un-autre-service',
          audience: 'smartnutri-app',
          expiresIn: 900,
        },
      );

      // Un jeton emis par un autre service partageant le secret ne doit pas
      // etre accepte ici.
      await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${forge}`)
        .expect(401);
    });

    it('refuse un jeton au mauvais DESTINATAIRE', async () => {
      const compte = await inscrire();
      const forge = await jwtService.signAsync(
        { sub: compte.userId, typ: 'access' },
        {
          secret: 'secret-de-test-uniquement-32-caracteres-minimum-ok',
          issuer: 'smartnutri-backend',
          audience: 'une-autre-application',
          expiresIn: 900,
        },
      );

      await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${forge}`)
        .expect(401);
    });

    it('refuse un jeton EXPIRE', async () => {
      const compte = await inscrire();
      const expire = await jwtService.signAsync(
        { sub: compte.userId, typ: 'access' },
        {
          secret: 'secret-de-test-uniquement-32-caracteres-minimum-ok',
          issuer: 'smartnutri-backend',
          audience: 'smartnutri-app',
          // Date d'expiration dans le passe : evite d'attendre reellement.
          expiresIn: -60,
        },
      );

      await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${expire}`)
        .expect(401);
    });

    it("refuse un jeton dont le champ typ n'est pas « access »", async () => {
      const compte = await inscrire();
      const forge = await jwtService.signAsync(
        { sub: compte.userId, typ: 'refresh' },
        {
          secret: 'secret-de-test-uniquement-32-caracteres-minimum-ok',
          issuer: 'smartnutri-backend',
          audience: 'smartnutri-app',
          expiresIn: 900,
        },
      );

      await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${forge}`)
        .expect(401);
    });

    it("refuse le jeton d'un compte inexistant, meme parfaitement signe", async () => {
      const forge = await jwtService.signAsync(
        { sub: randomUUID(), typ: 'access' },
        {
          secret: 'secret-de-test-uniquement-32-caracteres-minimum-ok',
          issuer: 'smartnutri-backend',
          audience: 'smartnutri-app',
          expiresIn: 900,
        },
      );

      // Sans relecture en base, ce jeton serait accepte : il est valide.
      await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${forge}`)
        .expect(401);
    });
  });

  describe('PROTECTION DES ROUTES — effet immediat d un changement de statut', () => {
    it.each([
      ['suspendu', 'suspended'],
      ['supprime', 'deleted'],
    ])('un jeton VALIDE cesse de fonctionner si le compte est %s', async (_libelle, statut) => {
      const compte = await inscrire();

      // Le jeton fonctionne.
      await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${compte.accessToken}`)
        .expect(200);

      await dataSource.query(`UPDATE users SET status = $1::user_status WHERE id = $2`, [
        statut,
        compte.userId,
      ]);

      // Le MEME jeton, toujours cryptographiquement valide, est maintenant
      // refuse. C'est tout l'interet de relire l'etat du compte a chaque
      // requete : la suspension prend effet immediatement, et non au bout de la
      // duree de vie du jeton.
      await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${compte.accessToken}`)
        .expect(401);
    });
  });

  describe('CLOISONNEMENT DES COMPTES', () => {
    it('le jeton de A ne donne jamais acces aux donnees de B', async () => {
      const a = await inscrire();
      const b = await inscrire();

      const vueDeA = await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${a.accessToken}`)
        .expect(200);
      const vueDeB = await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${b.accessToken}`)
        .expect(200);

      // L'identifiant vient du jeton verifie, jamais d'un parametre de la
      // requete : il n'existe aucun moyen de demander les donnees d'un autre
      // compte. C'est l'interdit du §9, obtenu par construction.
      expect((vueDeA.body as { id: string }).id).toBe(a.userId);
      expect((vueDeB.body as { id: string }).id).toBe(b.userId);
      expect((vueDeA.body as { id: string }).id).not.toBe(b.userId);
    });
  });

  // ==========================================================================
  describe("LE JETON D'ACCES NE CONTIENT AUCUNE DONNEE PERSONNELLE", () => {
    it('sa charge utile ne porte que l identifiant et les claims standard', async () => {
      const compte = await inscrire();

      // Un JWT est SIGNE, pas chiffre : n'importe qui le detenant peut lire
      // son contenu, sans le secret. Il est stocke sur l'appareil, transmis a
      // chaque requete, et finit dans des journaux d'acces.
      const charge = jwtService.decode<Record<string, unknown>>(compte.accessToken);

      expect(Object.keys(charge).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'sub', 'typ']);
      expect(charge['sub']).toBe(compte.userId);
      expect(JSON.stringify(charge)).not.toContain(compte.email);
    });
  });

  describe("LE JETON DE RAFRAICHISSEMENT N'EST PAS STOCKE EN CLAIR", () => {
    it('la base ne contient que son empreinte SHA-256', async () => {
      const compte = await inscrire();

      const lignes = await dataSource.query<{ token_hash: string }[]>(
        `SELECT token_hash FROM refresh_tokens WHERE user_id = $1`,
        [compte.userId],
      );
      const empreinte = lignes[0]?.token_hash ?? '';

      // 64 caracteres hexadecimaux : SHA-256. Une copie de la base ne permet
      // donc pas de se connecter aux comptes.
      expect(empreinte).toMatch(/^[0-9a-f]{64}$/);
      expect(empreinte).not.toBe(compte.refreshToken);

      const enClair = await nombre(
        `SELECT count(*) AS n FROM refresh_tokens WHERE token_hash = $1`,
        [compte.refreshToken],
      );
      expect(enClair).toBe(0);
    });
  });

  // ==========================================================================
  describe('RAFRAICHISSEMENT — rotation', () => {
    it('remet un couple neuf et consomme le jeton presente', async () => {
      const compte = await inscrire();

      const reponse = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: compte.refreshToken })
        .expect(200);
      const nouveaux = reponse.body as ReponseJetons;

      expect(nouveaux.refreshToken).not.toBe(compte.refreshToken);
      expect(nouveaux.userId).toBe(compte.userId);

      const etats = await dataSource.query<{ revoked_reason: string | null }[]>(
        `SELECT revoked_reason FROM refresh_tokens
          WHERE user_id = $1 ORDER BY created_at`,
        [compte.userId],
      );
      // L'ancien est consomme, le nouveau est actif.
      expect(etats.map((e) => e.revoked_reason)).toEqual(['rotated', null]);
    });

    it('conserve la MEME lignee a travers les rotations', async () => {
      const compte = await inscrire();

      let courant = compte.refreshToken;
      for (let i = 0; i < 3; i += 1) {
        const reponse = await request(app.getHttpServer())
          .post(`${API_ROOT}/auth/refresh`)
          .send({ refreshToken: courant })
          .expect(200);
        courant = (reponse.body as ReponseJetons).refreshToken;
      }

      // Une lignee par connexion : se deconnecter ferme la session entiere,
      // quel que soit le nombre de rotations deja faites.
      const lignees = await dataSource.query<{ n: string }[]>(
        `SELECT count(DISTINCT family_id) AS n FROM refresh_tokens WHERE user_id = $1`,
        [compte.userId],
      );
      expect(Number(lignees[0]?.n)).toBe(1);
      expect(
        await nombre(`SELECT count(*) AS n FROM refresh_tokens WHERE user_id = $1`, [
          compte.userId,
        ]),
      ).toBe(4);
    });

    it('refuse un jeton inconnu', async () => {
      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: 'a'.repeat(43) })
        .expect(401);
    });

    it('refuse un jeton EXPIRE', async () => {
      const compte = await inscrire();

      // La contrainte `expires_at > created_at` impose de deplacer les deux
      // dates, et non la seule expiration : le schema refuse un jeton qui
      // expirerait avant d'avoir ete cree.
      await dataSource.query(
        `UPDATE refresh_tokens
            SET created_at = now() - interval '2 hours',
                expires_at = now() - interval '1 hour'
          WHERE user_id = $1`,
        [compte.userId],
      );

      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: compte.refreshToken })
        .expect(401);
    });
  });

  describe('RAFRAICHISSEMENT — DETECTION DE REUTILISATION', () => {
    it('revoque TOUTE LA LIGNEE, et le jeton courant cesse de fonctionner', async () => {
      const compte = await inscrire();

      const premiere = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: compte.refreshToken })
        .expect(200);
      const courant = (premiere.body as ReponseJetons).refreshToken;

      // Reutilisation du jeton deja consomme : c'est le signe qu'il en existe
      // deux detenteurs.
      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: compte.refreshToken })
        .expect(401);

      // REGRESSION DU DEFAUT DE L'ETAPE 4 : la revocation etait faite dans la
      // transaction que le 401 annulait ensuite. Le client recevait bien un
      // 401, le journal affichait « lignee revoquee », et pourtant ce jeton
      // repondait encore 200 - le voleur gardait son acces.
      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: courant })
        .expect(401);

      const etats = await dataSource.query<{ revoked_reason: string | null }[]>(
        `SELECT revoked_reason FROM refresh_tokens WHERE user_id = $1 ORDER BY created_at`,
        [compte.userId],
      );
      expect(etats.map((e) => e.revoked_reason)).toEqual(['rotated', 'reuse_detected']);
      expect(
        await nombre(
          `SELECT count(*) AS n FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL`,
          [compte.userId],
        ),
      ).toBe(0);
    });

    it('traite DEUX rafraichissements SIMULTANES comme une reutilisation', async () => {
      const compte = await inscrire();

      // Deux requetes partent en meme temps avec le MEME jeton. Les deux lisent
      // une ligne non revoquee : sans precaution, les deux emettraient un
      // nouveau couple, et la detection de reutilisation serait contournable en
      // jouant sur la simultaneite.
      //
      // La consommation est donc conditionnelle (`revoked_at IS NULL` dans la
      // clause WHERE) : PostgreSQL verrouille la ligne, la seconde transaction
      // attend, puis ne modifie aucune ligne. Elle sait alors qu'elle a perdu,
      // et revoque la lignee.
      const resultats = await Promise.all([
        request(app.getHttpServer())
          .post(`${API_ROOT}/auth/refresh`)
          .send({ refreshToken: compte.refreshToken }),
        request(app.getHttpServer())
          .post(`${API_ROOT}/auth/refresh`)
          .send({ refreshToken: compte.refreshToken }),
      ]);

      const codes = resultats.map((r) => r.status).sort((a, b) => a - b);
      expect(codes).toEqual([200, 401]);

      // La lignee entiere est fermee, y compris le jeton que la requete
      // gagnante vient d'emettre : une double consommation ne se distingue pas
      // d'un vol, et c'est volontairement traite comme tel.
      expect(
        await nombre(
          `SELECT count(*) AS n FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL`,
          [compte.userId],
        ),
      ).toBe(0);

      const gagnante = resultats.find((r) => r.status === 200);
      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: (gagnante?.body as ReponseJetons).refreshToken })
        .expect(401);
    });

    it('ne touche PAS aux autres sessions du meme utilisateur', async () => {
      const compte = await inscrire();
      const seconde = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/login`)
        .send({ email: compte.email, password: MOT_DE_PASSE })
        .expect(200);
      const jetonAutreAppareil = (seconde.body as ReponseJetons).refreshToken;

      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: compte.refreshToken })
        .expect(200);
      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: compte.refreshToken })
        .expect(401);

      // La revocation est limitee a la lignee concernee : un vol sur un
      // appareil ne doit pas deconnecter les autres, sans quoi la mesure
      // deviendrait un moyen de nuisance.
      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: jetonAutreAppareil })
        .expect(200);
    });
  });

  // ==========================================================================
  describe('DECONNEXION', () => {
    it('revoque la lignee et renvoie 204', async () => {
      const compte = await inscrire();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/logout`)
        .send({ refreshToken: compte.refreshToken })
        .expect(204);

      const etats = await dataSource.query<{ revoked_reason: string | null }[]>(
        `SELECT revoked_reason FROM refresh_tokens WHERE user_id = $1`,
        [compte.userId],
      );
      expect(etats.map((e) => e.revoked_reason)).toEqual(['logout']);
    });

    it('le rafraichissement devient impossible apres deconnexion', async () => {
      const compte = await inscrire();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/logout`)
        .send({ refreshToken: compte.refreshToken })
        .expect(204);

      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: compte.refreshToken })
        .expect(401);
    });

    it('revoque TOUTE la lignee, pas seulement le jeton presente', async () => {
      const compte = await inscrire();
      const rafraichi = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: compte.refreshToken })
        .expect(200);
      const courant = (rafraichi.body as ReponseJetons).refreshToken;

      // Deconnexion avec l'ANCIEN jeton : le courant doit tomber aussi, sinon
      // la deconnexion ne deconnecterait rien.
      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/logout`)
        .send({ refreshToken: compte.refreshToken })
        .expect(204);

      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: courant })
        .expect(401);
    });

    it.each([
      ['deux fois de suite', true],
      ['avec un jeton inconnu', false],
    ])('reussit %s', async (_libelle, utiliserUnVraiJeton) => {
      const compte = await inscrire();
      const jeton = utiliserUnVraiJeton ? compte.refreshToken : 'b'.repeat(43);

      if (utiliserUnVraiJeton) {
        await request(app.getHttpServer())
          .post(`${API_ROOT}/auth/logout`)
          .send({ refreshToken: jeton })
          .expect(204);
      }

      // L'etat voulu par l'appelant est atteint dans tous les cas. Repondre
      // « ce jeton n'existe pas » offrirait un moyen de tester la validite d'un
      // jeton sans etre authentifie.
      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/logout`)
        .send({ refreshToken: jeton })
        .expect(204);
    });

    it('ne deconnecte PAS les autres appareils', async () => {
      const compte = await inscrire();
      const autre = await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/login`)
        .send({ email: compte.email, password: MOT_DE_PASSE })
        .expect(200);

      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/logout`)
        .send({ refreshToken: compte.refreshToken })
        .expect(204);

      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: (autre.body as ReponseJetons).refreshToken })
        .expect(200);
    });

    it("LIMITE ASSUMEE : le jeton d'acces reste valable jusqu'a son expiration", async () => {
      const compte = await inscrire();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/logout`)
        .send({ refreshToken: compte.refreshToken })
        .expect(204);

      // Ce test documente une limite, il ne valide pas un comportement
      // souhaitable. Un jeton d'acces est autoporte : rien ne peut retirer une
      // signature deja emise. La deconnexion ferme la session - plus aucun
      // rafraichissement n'est possible - mais le dernier jeton d'acces vit
      // jusqu'a son expiration.
      //
      // C'est la raison pour laquelle sa duree de vie est courte (15 minutes en
      // production). La rendre nulle exigerait une liste de revocation
      // consultee a chaque requete, c'est-a-dire de renoncer a l'interet du
      // jeton autoporte. Si cette fenetre devient inacceptable, ce sera un
      // choix explicite, a prendre et a mesurer.
      await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${compte.accessToken}`)
        .expect(200);
    });
  });

  // ==========================================================================
  describe("EFFACEMENT D'UN COMPTE", () => {
    it('emporte ses jetons de rafraichissement', async () => {
      const compte = await inscrire();

      await dataSource.transaction(async (manager) => {
        await manager.query(`SET LOCAL smartnutri.effacement_compte = 'on'`);
        await manager.query(`DELETE FROM users WHERE id = $1`, [compte.userId]);
      });

      // Sans la cascade, des empreintes survivraient a leur proprietaire.
      expect(
        await nombre(`SELECT count(*) AS n FROM refresh_tokens WHERE user_id = $1`, [
          compte.userId,
        ]),
      ).toBe(0);

      await request(app.getHttpServer())
        .post(`${API_ROOT}/auth/refresh`)
        .send({ refreshToken: compte.refreshToken })
        .expect(401);
      await request(app.getHttpServer())
        .get(`${API_ROOT}/auth/me`)
        .set('Authorization', `Bearer ${compte.accessToken}`)
        .expect(401);
    });
  });
});
