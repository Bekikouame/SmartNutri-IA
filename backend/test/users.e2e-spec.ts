import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { DataSource } from 'typeorm';

import { ConsentType } from '../src/modules/users/users.enums.js';
import { API_ROOT, createTestApp } from './create-test-app.js';

/**
 * Tests de bout en bout — etape 5, « Profils et confidentialite ».
 *
 *   Prerequis :  npm run db:up && npm run migration:run:test
 *
 * PERIMETRE, selon le cahier des charges : « Tests CRUD et controle d'acces »,
 * plus le §11 - scenario normal, donnees invalides, erreurs de base, acces non
 * autorise, cas limites, duplications.
 *
 * ## LE CONTROLE D'ACCES EST LA PARTIE QUI COMPTE
 *
 * Ces quatre ressources portent des donnees personnelles et des donnees de
 * sante. Le §9 impose : « Ne laisse jamais un utilisateur consulter les
 * donnees d'un autre utilisateur », et « les allergies, informations
 * personnelles et photos doivent etre protegees ».
 *
 * Un test qui verifie seulement qu'un utilisateur lit ses propres donnees ne
 * prouve rien sur ce point. Chaque ressource est donc eprouvee avec DEUX
 * comptes, et on verifie que le second ne peut ni lire, ni modifier, ni
 * supprimer, ni meme deduire l'existence des donnees du premier.
 *
 * NETTOYAGE : les comptes crees portent un suffixe unique au lancement et sont
 * reellement supprimes dans `afterAll`, drapeau d'effacement pose - sans lui le
 * declencheur d'ajout seul de `user_consents` bloquerait la cascade.
 */
describe('Profils et confidentialite (e2e) — etape 5', () => {
  let app: INestApplication<Server>;
  let moduleRef: TestingModule;
  let dataSource: DataSource;

  const SUFFIXE = randomUUID().slice(0, 8);
  const MOT_DE_PASSE = 'un cheval bleu mange';

  let compteur = 0;

  interface Compte {
    readonly userId: string;
    readonly accessToken: string;
    readonly email: string;
  }

  beforeAll(async () => {
    ({ app, moduleRef } = await createTestApp());
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.transaction(async (manager) => {
        await manager.query(`SET LOCAL smartnutri.effacement_compte = 'on'`);
        await manager.query(`DELETE FROM users WHERE email LIKE $1`, [
          `essai.e5.${SUFFIXE}.%@example.test`,
        ]);
      });
    }
    await app?.close();
  });

  /** Cree un compte et renvoie son jeton d'acces. */
  async function inscrire(): Promise<Compte> {
    compteur += 1;
    const email = `essai.e5.${SUFFIXE}.${String(compteur)}@example.test`;

    const reponse = await request(app.getHttpServer())
      .post(`${API_ROOT}/auth/register`)
      .send({
        email,
        password: MOT_DE_PASSE,
        acceptTermsOfService: true,
        acceptPrivacyPolicy: true,
      })
      .expect(201);

    const corps = reponse.body as { userId: string; accessToken: string };
    return { userId: corps.userId, accessToken: corps.accessToken, email };
  }

  /** Raccourci : une requete authentifiee. */
  function avec(compte: Compte): { Authorization: string } {
    return { Authorization: `Bearer ${compte.accessToken}` };
  }

  async function nombre(sql: string, parametres: unknown[]): Promise<number> {
    const lignes = await dataSource.query<{ n: string }[]>(sql, parametres);
    return Number(lignes[0]?.n ?? '0');
  }

  const PROFIL_COMPLET = {
    firstName: 'Alice',
    lastName: 'Martin',
    birthDate: '1990-05-17',
    sex: 'female',
    heightCm: 172,
    activityLevel: 'moderate',
  } as const;

  // ==========================================================================
  //  CONTROLE D'ACCES — la partie la plus importante de cette etape
  // ==========================================================================
  describe("CONTROLE D'ACCES — aucune route n'est accessible sans jeton", () => {
    /** Les treize routes de l'etape 5, verbe et chemin. */
    const ROUTES = [
      ['get', 'users/me/profile'],
      ['put', 'users/me/profile'],
      ['delete', 'users/me/profile'],
      ['get', 'users/me/settings'],
      ['patch', 'users/me/settings'],
      ['get', 'users/me/allergies'],
      ['post', 'users/me/allergies'],
      ['get', `users/me/allergies/${randomUUID()}`],
      ['patch', `users/me/allergies/${randomUUID()}`],
      ['delete', `users/me/allergies/${randomUUID()}`],
      ['get', 'users/me/consents'],
      ['get', 'users/me/consents/history'],
      ['post', 'users/me/consents'],
    ] as const;

    it.each(ROUTES)('%s /%s exige un jeton', async (verbe, chemin) => {
      // Le garde est global depuis l'etape 4 : une route ajoutee est protegee
      // sans rien declarer. Ce test verifie que personne n'a pose `@Public()`
      // sur une route de donnees personnelles, par copie d'un exemple.
      const agent = request(app.getHttpServer());
      await agent[verbe](`${API_ROOT}/${chemin}`).send({}).expect(401);
    });
  });

  describe("CONTROLE D'ACCES — un compte ne voit JAMAIS les donnees d'un autre", () => {
    it('chaque compte lit son propre profil, et seulement le sien', async () => {
      const a = await inscrire();
      const b = await inscrire();

      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(a))
        .send({ firstName: 'Alice' })
        .expect(200);
      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(b))
        .send({ firstName: 'Bruno' })
        .expect(200);

      const vueDeA = await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/profile`)
        .set(avec(a))
        .expect(200);
      const vueDeB = await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/profile`)
        .set(avec(b))
        .expect(200);

      // Il n'existe pas de route `/users/:id/profile` : l'identifiant vient du
      // jeton verifie et le client n'a aucun moyen d'en designer un autre.
      // C'est l'exigence du §9 obtenue par construction, non par verification.
      expect((vueDeA.body as { firstName: string }).firstName).toBe('Alice');
      expect((vueDeB.body as { firstName: string }).firstName).toBe('Bruno');
      expect((vueDeA.body as { id: string }).id).not.toBe((vueDeB.body as { id: string }).id);
    });

    it.each([
      ['lire', 'get'],
      ['modifier', 'patch'],
      ['supprimer', 'delete'],
    ] as const)(
      "B ne peut pas %s l'allergie de A : 404, et JAMAIS 403",
      async (_libelle, verbe: 'get' | 'patch' | 'delete') => {
        const a = await inscrire();
        const b = await inscrire();

        const creee = await request(app.getHttpServer())
          .post(`${API_ROOT}/users/me/allergies`)
          .set(avec(a))
          .send({ allergyName: 'Arachide', severity: 'anaphylactic' })
          .expect(201);
        const id = (creee.body as { id: string }).id;

        // 404 et non 403 : repondre « interdit » confirmerait que la ligne
        // existe. En essayant des identifiants, un tiers compterait les
        // allergies d'un autre compte sans en lire une seule - deduire
        // l'existence d'une donnee de sante est deja une fuite.
        const agent = request(app.getHttpServer());
        await agent[verbe](`${API_ROOT}/users/me/allergies/${id}`)
          .set(avec(b))
          .send({ severity: 'mild' })
          .expect(404);

        // Et la donnee de A est INTACTE : la tentative n'a rien modifie.
        const apres = await request(app.getHttpServer())
          .get(`${API_ROOT}/users/me/allergies/${id}`)
          .set(avec(a))
          .expect(200);
        expect((apres.body as { severity: string }).severity).toBe('anaphylactic');
      },
    );

    it('la liste des allergies de B ne contient aucune allergie de A', async () => {
      const a = await inscrire();
      const b = await inscrire();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(a))
        .send({ allergyName: 'Arachide', severity: 'severe' })
        .expect(201);

      const listeDeB = await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/allergies`)
        .set(avec(b))
        .expect(200);

      expect(listeDeB.body).toEqual([]);
    });

    it('le journal des consentements de B ne contient aucun acte de A', async () => {
      const a = await inscrire();
      const b = await inscrire();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/consents`)
        .set(avec(a))
        .send({ consentType: ConsentType.Analytics, isGranted: true })
        .expect(201);

      const journalDeB = await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/consents/history`)
        .set(avec(b))
        .expect(200);

      const types = (journalDeB.body as { consentType: string }[]).map((r) => r.consentType);
      expect(types).not.toContain(ConsentType.Analytics);
      // B n'a que les deux consentements de sa propre inscription.
      expect(types).toHaveLength(2);
    });

    it('B ne peut pas modifier les reglages de A, meme en connaissant leur identifiant', async () => {
      const a = await inscrire();
      const b = await inscrire();

      const reglagesDeA = await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/settings`)
        .set(avec(a))
        .expect(200);

      // B modifie « ses » reglages : la mise a jour porte sur son `user_id`,
      // jamais sur un identifiant de ligne venu de la requete. Il n'existe
      // donc aucune facon d'exprimer la demande « modifie cette ligne-la ».
      await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(avec(b))
        .send({ theme: 'dark' })
        .expect(200);

      const apres = await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/settings`)
        .set(avec(a))
        .expect(200);

      expect((apres.body as { id: string }).id).toBe((reglagesDeA.body as { id: string }).id);
      expect((apres.body as { theme: string }).theme).toBe('system');
    });
  });

  // ==========================================================================
  //  PROFIL
  // ==========================================================================
  describe('PROFIL — scenario normal', () => {
    it("renvoie 404 tant qu'aucun profil n'a ete enregistre", async () => {
      const compte = await inscrire();

      // L'inscription ne cree PAS de profil vide (decision de l'etape 4) :
      // une ligne creee d'office ne distinguerait plus « jamais renseigne » de
      // « volontairement vide ».
      await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .expect(404);
      expect(
        await nombre(`SELECT count(*) AS n FROM user_profiles WHERE user_id = $1`, [compte.userId]),
      ).toBe(0);
    });

    it('cree le profil au premier enregistrement', async () => {
      const compte = await inscrire();

      const reponse = await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send(PROFIL_COMPLET)
        .expect(200);

      expect(reponse.body).toMatchObject(PROFIL_COMPLET);
      expect(
        await nombre(`SELECT count(*) AS n FROM user_profiles WHERE user_id = $1`, [compte.userId]),
      ).toBe(1);
    });

    it("n'expose jamais user_id dans la reponse", async () => {
      const compte = await inscrire();

      const reponse = await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send(PROFIL_COMPLET)
        .expect(200);

      // Le DTO est construit champ par champ : une colonne ajoutee au schema
      // n'apparait pas dans la reponse tant que le DTO n'a pas change.
      expect(Object.keys(reponse.body as object).sort()).toEqual([
        'activityLevel',
        'birthDate',
        'createdAt',
        'firstName',
        'heightCm',
        'id',
        'lastName',
        'sex',
        'updatedAt',
      ]);
    });
  });

  describe('PROFIL — le PUT est un REMPLACEMENT', () => {
    it('un champ absent du corps devient nul', async () => {
      const compte = await inscrire();
      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send(PROFIL_COMPLET)
        .expect(200);

      const reponse = await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send({ firstName: 'Alice' })
        .expect(200);

      // C'est le comportement voulu, et la raison d'avoir choisi PUT plutot
      // que PATCH : les six champs etant annulables, « champ absent »
      // signifierait sinon tantot « ne touche pas », tantot « efface », sans
      // que le client puisse savoir lequel.
      expect(reponse.body).toMatchObject({
        firstName: 'Alice',
        lastName: null,
        birthDate: null,
        sex: null,
        heightCm: null,
        activityLevel: null,
      });
    });

    it('un corps VIDE vide le profil sans le supprimer', async () => {
      const compte = await inscrire();
      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send(PROFIL_COMPLET)
        .expect(200);

      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send({})
        .expect(200);

      // La LIGNE subsiste : le profil existe et est vide, ce qui n'est pas la
      // meme chose que « jamais renseigne ». `GET` renvoie donc 200.
      await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .expect(200);
      expect(
        await nombre(`SELECT count(*) AS n FROM user_profiles WHERE user_id = $1`, [compte.userId]),
      ).toBe(1);
    });

    it('conserve id et created_at a travers les remplacements', async () => {
      const compte = await inscrire();
      const premier = await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send({ firstName: 'Alice' })
        .expect(200);

      const second = await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send({ firstName: 'Alicia' })
        .expect(200);

      // Un remplacement n'est pas une recreation : la ligne est mise a jour.
      expect((second.body as { id: string }).id).toBe((premier.body as { id: string }).id);
      expect((second.body as { createdAt: string }).createdAt).toBe(
        (premier.body as { createdAt: string }).createdAt,
      );
    });

    it('deux PUT SIMULTANES ne provoquent aucune erreur', async () => {
      const compte = await inscrire();

      // Deux appareils, ou un double appui : les deux requetes voient
      // l'absence de profil et tentent une insertion. Sans `upsert`, la
      // seconde violerait l'unicite de `user_id` et le client recevrait un 500
      // pour avoir appuye deux fois.
      const resultats = await Promise.all([
        request(app.getHttpServer())
          .put(`${API_ROOT}/users/me/profile`)
          .set(avec(compte))
          .send({ firstName: 'Alice' }),
        request(app.getHttpServer())
          .put(`${API_ROOT}/users/me/profile`)
          .set(avec(compte))
          .send({ firstName: 'Alice' }),
      ]);

      expect(resultats.map((r) => r.status)).toEqual([200, 200]);
      expect(
        await nombre(`SELECT count(*) AS n FROM user_profiles WHERE user_id = $1`, [compte.userId]),
      ).toBe(1);
    });
  });

  describe('PROFIL — donnees invalides', () => {
    it.each([
      ['le 31 fevrier', { birthDate: '2000-02-31' }],
      ['le 31 avril', { birthDate: '2024-04-31' }],
      ['le 29 fevrier d une annee non bissextile', { birthDate: '2023-02-29' }],
      ['une date future', { birthDate: '2099-01-01' }],
      ['une date anterieure a 1900', { birthDate: '1899-12-31' }],
    ])('refuse %s', async (_libelle, corps) => {
      const compte = await inscrire();

      // Ces dates passent la validation de FORME du DTO : une expression
      // reguliere ne connait pas le calendrier. C'est le service qui les
      // refuse, en 400 - la contrainte CHECK en base donnerait un 500.
      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send(corps)
        .expect(400);
    });

    it.each([
      ['un mois 13', '2000-13-01'],
      ['un mois 00', '2000-00-15'],
      ['un jour 00', '2000-01-00'],
      ['un jour 99', '2000-01-99'],
    ])('refuse %s, que le format accepte pourtant', async (_libelle, birthDate) => {
      const compte = await inscrire();

      // Ces valeurs passent l'expression reguliere du DTO - quatre chiffres,
      // deux, deux - mais ne designent aucune date. `new Date` renvoie alors
      // une date invalide, cas distinct du 31 fevrier, que `Date` accepte en
      // le decalant silencieusement au 2 ou 3 mars.
      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send({ birthDate })
        .expect(400);
    });

    it('accepte le 29 fevrier d une annee bissextile', async () => {
      const compte = await inscrire();

      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send({ birthDate: '2000-02-29' })
        .expect(200);
    });

    it.each([
      ['une taille de 500 cm', { heightCm: 500 }],
      ['une taille de 10 cm', { heightCm: 10 }],
      ['un sexe inconnu', { sex: 'autre_chose' }],
      ['un niveau d activite inconnu', { activityLevel: 'olympique' }],
      ['un champ inconnu', { weightKg: 70 }],
      ['un user_id impose par le client', { userId: randomUUID() }],
    ])('refuse %s', async (_libelle, corps) => {
      const compte = await inscrire();

      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send(corps)
        .expect(400);
    });

    it("une requete refusee n'ecrit RIEN en base", async () => {
      const compte = await inscrire();

      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send({ firstName: 'Alice', heightCm: 500 })
        .expect(400);

      expect(
        await nombre(`SELECT count(*) AS n FROM user_profiles WHERE user_id = $1`, [compte.userId]),
      ).toBe(0);
    });
  });

  describe('PROFIL — effacement des informations personnelles', () => {
    it('supprime reellement la ligne, et conserve le compte', async () => {
      const compte = await inscrire();
      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send(PROFIL_COMPLET)
        .expect(200);

      await request(app.getHttpServer())
        .delete(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .expect(204);

      // Suppression REELLE, conformement a D-014 : une anonymisation
      // laisserait une ligne de donnees personnelles en base.
      expect(
        await nombre(`SELECT count(*) AS n FROM user_profiles WHERE user_id = $1`, [compte.userId]),
      ).toBe(0);

      // Le compte, lui, fonctionne toujours : retirer ses donnees nominatives
      // n'oblige pas a perdre son suivi.
      await request(app.getHttpServer()).get(`${API_ROOT}/auth/me`).set(avec(compte)).expect(200);
    });

    it('un second effacement renvoie 404', async () => {
      const compte = await inscrire();
      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send({ firstName: 'Alice' })
        .expect(200);

      await request(app.getHttpServer())
        .delete(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .expect(204);

      // 404 plutot qu'un 204 complaisant : le client doit savoir que sa
      // demande ne portait sur rien, notamment s'il croyait effacer des
      // donnees situees ailleurs.
      await request(app.getHttpServer())
        .delete(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .expect(404);
    });

    it('un profil peut etre reenregistre apres effacement', async () => {
      const compte = await inscrire();
      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send({ firstName: 'Alice' })
        .expect(200);
      await request(app.getHttpServer())
        .delete(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .expect(204);

      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send({ firstName: 'Alice' })
        .expect(200);
    });
  });

  // ==========================================================================
  //  REGLAGES
  // ==========================================================================
  describe('REGLAGES', () => {
    it('existent des l inscription, avec les valeurs par defaut', async () => {
      const compte = await inscrire();

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/settings`)
        .set(avec(compte))
        .expect(200);

      // La ligne est creee dans la MEME transaction que le compte : il n'y a
      // donc pas de route de creation, et `GET` ne renvoie jamais 404.
      expect(reponse.body).toMatchObject({
        language: 'fr',
        theme: 'system',
        notificationsEnabled: true,
        // Le fuseau par defaut est UTC, et non le fuseau du serveur : deux
        // deploiements de la meme application decouperaient sinon les journees
        // differemment.
        timezone: 'UTC',
      });
    });

    it('le fuseau est modifiable et valide contre la liste du systeme', async () => {
      const compte = await inscrire();

      const reponse = await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(avec(compte))
        .send({ timezone: 'Europe/Paris' })
        .expect(200);

      expect((reponse.body as { timezone: string }).timezone).toBe('Europe/Paris');
    });

    it.each([
      ['un fuseau inexistant', 'Europe/Pariss'],
      ['un decalage numerique', '+01:00'],
      ['une chaine vide', ''],
      ['un fuseau de forme valide mais inconnu', 'Mars/Olympus'],
    ])('refuse %s', async (_libelle, timezone) => {
      const compte = await inscrire();

      // `Mars/Olympus` passerait le CHECK de FORME de la base : la validation
      // reelle est donc celle du DTO, qui interroge la liste de fuseaux du
      // systeme. Le CHECK n'est la que pour empecher une valeur absurde
      // d'entrer par une autre porte.
      await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(avec(compte))
        .send({ timezone })
        .expect(400);
    });

    it('la modification est PARTIELLE : les champs absents sont conserves', async () => {
      const compte = await inscrire();
      await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(avec(compte))
        .send({ language: 'en', theme: 'dark' })
        .expect(200);

      const reponse = await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(avec(compte))
        .send({ notificationsEnabled: false })
        .expect(200);

      // C'est l'inverse du profil, et pour la raison inverse : aucun reglage
      // n'etant annulable, un champ absent ne peut signifier que « ne change
      // pas ». Un remplacement obligerait a renvoyer la langue pour changer le
      // theme, et un client qui l'oublierait la remettrait a « fr ».
      expect(reponse.body).toMatchObject({
        language: 'en',
        theme: 'dark',
        notificationsEnabled: false,
      });
    });

    it('un corps vide est accepte et ne change rien', async () => {
      const compte = await inscrire();
      await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(avec(compte))
        .send({ theme: 'dark' })
        .expect(200);

      const reponse = await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(avec(compte))
        .send({})
        .expect(200);

      expect((reponse.body as { theme: string }).theme).toBe('dark');
    });

    it.each([
      ['en majuscules', 'FR'],
      ['sur trois lettres', 'fra'],
      ['avec une region', 'fr-FR'],
    ])('refuse un code de langue %s', async (_libelle, language) => {
      const compte = await inscrire();

      // Meme regle que le CHECK `ck_user_settings_language`. Verifiee cote
      // DTO pour repondre 400, la base restant la derniere barriere.
      await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(avec(compte))
        .send({ language })
        .expect(400);
    });

    it('refuse un theme inconnu et un champ inconnu', async () => {
      const compte = await inscrire();

      await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(avec(compte))
        .send({ theme: 'sombre' })
        .expect(400);
      await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(avec(compte))
        .send({ couleur: 'bleu' })
        .expect(400);
    });

    it('renvoie 500 et non 404 si la ligne manque, car tout compte doit en avoir', async () => {
      const compte = await inscrire();

      // Situation qui ne doit pas arriver : inscription incomplete, ou
      // suppression manuelle en production. Elle est provoquee ici en
      // contournant l'API, aucune route ne permettant de supprimer ces lignes.
      await dataSource.query(`DELETE FROM user_settings WHERE user_id = $1`, [compte.userId]);

      // 404 dirait au client « vous n'avez pas de reglages », alors que tout
      // compte en a par construction - et l'inviterait a creer la ligne, ce
      // qu'aucune route ne permet. C'est une incoherence de la base, et un 500
      // est la reponse honnete.
      await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/settings`)
        .set(avec(compte))
        .expect(500);
      await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(avec(compte))
        .send({ theme: 'dark' })
        .expect(500);
    });

    it("n'offre aucune route de suppression", async () => {
      const compte = await inscrire();

      // Supprimer la ligne laisserait l'application sans langue ni theme.
      // « Revenir aux valeurs par defaut » est une modification, pas une
      // suppression.
      await request(app.getHttpServer())
        .delete(`${API_ROOT}/users/me/settings`)
        .set(avec(compte))
        .expect(404);
    });
  });

  // ==========================================================================
  //  ALLERGIES
  // ==========================================================================
  describe('ALLERGIES — cycle complet', () => {
    it('declare, lit, modifie et supprime', async () => {
      const compte = await inscrire();

      const creee = await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(compte))
        .send({ allergyName: 'Arachide', severity: 'anaphylactic', notes: 'En dix minutes.' })
        .expect(201);
      const id = (creee.body as { id: string }).id;

      await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/allergies/${id}`)
        .set(avec(compte))
        .expect(200);

      const modifiee = await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/allergies/${id}`)
        .set(avec(compte))
        .send({ allergyName: 'Arachides' })
        .expect(200);
      // La gravite n'a pas ete renvoyee et doit etre conservee : l'exiger a la
      // modification empecherait de corriger une faute de frappe.
      expect(modifiee.body).toMatchObject({
        allergyName: 'Arachides',
        severity: 'anaphylactic',
      });

      await request(app.getHttpServer())
        .delete(`${API_ROOT}/users/me/allergies/${id}`)
        .set(avec(compte))
        .expect(204);

      // Suppression REELLE : une allergie que l'utilisateur declare ne plus
      // avoir ne doit plus declencher d'alerte.
      expect(
        await nombre(`SELECT count(*) AS n FROM user_allergies WHERE user_id = $1`, [
          compte.userId,
        ]),
      ).toBe(0);
    });

    it('trie la liste par gravite decroissante, l anaphylaxie en tete', async () => {
      const compte = await inscrire();

      for (const [allergyName, severity] of [
        ['Lactose', 'mild'],
        ['Arachide', 'anaphylactic'],
        ['Gluten', 'severe'],
        ['Soja', 'moderate'],
      ]) {
        await request(app.getHttpServer())
          .post(`${API_ROOT}/users/me/allergies`)
          .set(avec(compte))
          .send({ allergyName, severity })
          .expect(201);
      }

      const liste = await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/allergies`)
        .set(avec(compte))
        .expect(200);

      // Le tri vient de l'ordre de DECLARATION du type enum PostgreSQL
      // `allergy_severity`, qui est aussi son ordre de tri. Trier cote serveur
      // par une liste ecrite a la main dupliquerait cette information.
      expect((liste.body as { allergyName: string }[]).map((a) => a.allergyName)).toEqual([
        'Arachide',
        'Gluten',
        'Soja',
        'Lactose',
      ]);
    });

    it('notes: null efface la note, son absence la conserve', async () => {
      const compte = await inscrire();
      const creee = await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(compte))
        .send({ allergyName: 'Arachide', severity: 'mild', notes: 'Une note.' })
        .expect(201);
      const id = (creee.body as { id: string }).id;

      const sansChangement = await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/allergies/${id}`)
        .set(avec(compte))
        .send({ severity: 'severe' })
        .expect(200);
      expect((sansChangement.body as { notes: string | null }).notes).toBe('Une note.');

      const effacee = await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/allergies/${id}`)
        .set(avec(compte))
        .send({ notes: null })
        .expect(200);
      expect((effacee.body as { notes: string | null }).notes).toBeNull();
    });
  });

  describe('ALLERGIES — duplications et donnees invalides', () => {
    it('refuse le meme allergene deux fois', async () => {
      const compte = await inscrire();
      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(compte))
        .send({ allergyName: 'Arachide', severity: 'severe' })
        .expect(201);

      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(compte))
        .send({ allergyName: 'Arachide', severity: 'mild' })
        .expect(409);
    });

    it('refuse le meme allergene dans une AUTRE CASSE', async () => {
      const compte = await inscrire();
      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(compte))
        .send({ allergyName: 'Arachide', severity: 'severe' })
        .expect(201);

      // L'index unique porte sur `(user_id, lower(allergy_name))`. Une
      // allergie presente en deux exemplaires, dont un seul serait corrige
      // plus tard, affaiblirait les alertes de l'etape 10.
      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(compte))
        .send({ allergyName: 'ARACHIDE', severity: 'mild' })
        .expect(409);
      expect(
        await nombre(`SELECT count(*) AS n FROM user_allergies WHERE user_id = $1`, [
          compte.userId,
        ]),
      ).toBe(1);
    });

    it('DEUX comptes peuvent declarer le MEME allergene', async () => {
      const a = await inscrire();
      const b = await inscrire();

      // L'unicite est par compte, pas globale : sinon le premier utilisateur
      // allergique a l'arachide empecherait tous les autres de le declarer.
      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(a))
        .send({ allergyName: 'Arachide', severity: 'severe' })
        .expect(201);
      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(b))
        .send({ allergyName: 'Arachide', severity: 'mild' })
        .expect(201);
    });

    it('refuse de renommer une allergie vers un nom deja declare', async () => {
      const compte = await inscrire();
      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(compte))
        .send({ allergyName: 'Arachide', severity: 'severe' })
        .expect(201);
      const seconde = await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(compte))
        .send({ allergyName: 'Gluten', severity: 'mild' })
        .expect(201);

      await request(app.getHttpServer())
        .patch(`${API_ROOT}/users/me/allergies/${(seconde.body as { id: string }).id}`)
        .set(avec(compte))
        .send({ allergyName: 'arachide' })
        .expect(409);
    });

    it('EXIGE la gravite a la declaration', async () => {
      const compte = await inscrire();

      // Une valeur par defaut enregistrerait une allergie anaphylactique comme
      // legere si le client omettait le champ, et l'alerte de l'etape 10
      // cesserait d'etre bloquante. Mieux vaut un 400 sur une donnee de sante.
      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(compte))
        .send({ allergyName: 'Arachide' })
        .expect(400);
    });

    it.each([
      ['un nom vide', { allergyName: '', severity: 'mild' }],
      ['un nom de 101 caracteres', { allergyName: 'a'.repeat(101), severity: 'mild' }],
      ['une gravite inconnue', { allergyName: 'Arachide', severity: 'tres_grave' }],
      ['un champ inconnu', { allergyName: 'Arachide', severity: 'mild', userId: randomUUID() }],
    ])('refuse %s', async (_libelle, corps) => {
      const compte = await inscrire();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(compte))
        .send(corps)
        .expect(400);
    });

    it('renvoie 400 et non 500 pour un identifiant qui n est pas un UUID', async () => {
      const compte = await inscrire();

      // Sans `ParseUUIDPipe`, la chaine atteindrait PostgreSQL et produirait un
      // 500 (SQLSTATE 22P02, entree invalide pour le type uuid).
      await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/allergies/pas-un-uuid`)
        .set(avec(compte))
        .expect(400);
    });

    it('renvoie 404 pour un UUID bien forme mais inexistant', async () => {
      const compte = await inscrire();

      await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/allergies/${randomUUID()}`)
        .set(avec(compte))
        .expect(404);
    });
  });

  // ==========================================================================
  //  CONSENTEMENTS
  // ==========================================================================
  describe('CONSENTEMENTS — etat courant', () => {
    it('renvoie TOUS les types, y compris ceux jamais repondus', async () => {
      const compte = await inscrire();

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/consents`)
        .set(avec(compte))
        .expect(200);
      const etats = reponse.body as { consentType: ConsentType; isGranted: boolean | null }[];

      // Les sept types sont renvoyes, et non les seules lignes du journal :
      // sinon le client ne saurait pas quels consentements restent a demander.
      expect(etats).toHaveLength(Object.values(ConsentType).length);
      expect(etats.map((e) => e.consentType)).toEqual(Object.values(ConsentType));
    });

    it('distingue « jamais repondu » (null) de « refuse » (false)', async () => {
      const compte = await inscrire();
      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/consents`)
        .set(avec(compte))
        .send({ consentType: ConsentType.Analytics, isGranted: false })
        .expect(201);

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/consents`)
        .set(avec(compte))
        .expect(200);
      const parType = new Map(
        (reponse.body as { consentType: ConsentType; isGranted: boolean | null }[]).map((e) => [
          e.consentType,
          e.isGranted,
        ]),
      );

      // C'est l'information la plus utile de cette route. Sans cette
      // distinction, le client devrait soit redemander des choix deja faits,
      // soit ne jamais demander ceux qui manquent.
      expect(parType.get(ConsentType.Analytics)).toBe(false);
      expect(parType.get(ConsentType.PhotoStorage)).toBeNull();
      expect(parType.get(ConsentType.TermsOfService)).toBe(true);
    });

    it("l'etat courant est l'acte le PLUS RECENT", async () => {
      const compte = await inscrire();

      for (const isGranted of [true, false, true]) {
        await request(app.getHttpServer())
          .post(`${API_ROOT}/users/me/consents`)
          .set(avec(compte))
          .send({ consentType: ConsentType.AiPhotoAnalysis, isGranted })
          .expect(201);
      }

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/consents`)
        .set(avec(compte))
        .expect(200);
      const etat = (reponse.body as { consentType: ConsentType; isGranted: boolean | null }[]).find(
        (e) => e.consentType === ConsentType.AiPhotoAnalysis,
      );

      expect(etat?.isGranted).toBe(true);
    });
  });

  describe('CONSENTEMENTS — la table est en AJOUT SEUL', () => {
    it('un retrait AJOUTE une ligne, il n en modifie aucune', async () => {
      const compte = await inscrire();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/consents`)
        .set(avec(compte))
        .send({ consentType: ConsentType.AiPhotoAnalysis, isGranted: true })
        .expect(201);
      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/consents`)
        .set(avec(compte))
        .send({ consentType: ConsentType.AiPhotoAnalysis, isGranted: false })
        .expect(201);

      // Deux lignes, pas une ligne modifiee. Un journal dont les lignes
      // peuvent changer ne prouve plus rien : si « accorde » peut devenir
      // « refuse », aucune des deux ne temoigne de quoi que ce soit.
      expect(
        await nombre(
          `SELECT count(*) AS n FROM user_consents
            WHERE user_id = $1 AND consent_type = 'ai_photo_analysis'`,
          [compte.userId],
        ),
      ).toBe(2);
    });

    it('le journal conserve les actes dans l ordre, du plus recent au plus ancien', async () => {
      const compte = await inscrire();
      for (const isGranted of [true, false, true]) {
        await request(app.getHttpServer())
          .post(`${API_ROOT}/users/me/consents`)
          .set(avec(compte))
          .send({ consentType: ConsentType.PhotoStorage, isGranted })
          .expect(201);
      }

      const journal = await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/consents/history`)
        .set(avec(compte))
        .expect(200);
      const photos = (journal.body as { consentType: ConsentType; isGranted: boolean }[]).filter(
        (r) => r.consentType === ConsentType.PhotoStorage,
      );

      expect(photos.map((r) => r.isGranted)).toEqual([true, false, true]);
    });

    it('un acte IDENTIQUE au precedent est quand meme enregistre', async () => {
      const compte = await inscrire();

      for (let i = 0; i < 3; i += 1) {
        await request(app.getHttpServer())
          .post(`${API_ROOT}/users/me/consents`)
          .set(avec(compte))
          .send({ consentType: ConsentType.Analytics, isGranted: true })
          .expect(201);
      }

      // Ce n'est pas un doublon a eviter : c'est un acte reel de
      // l'utilisateur, a une date reelle. Le dedoublonner reviendrait a
      // decider que certains de ses actes ne comptent pas.
      expect(
        await nombre(
          `SELECT count(*) AS n FROM user_consents WHERE user_id = $1 AND consent_type = 'analytics'`,
          [compte.userId],
        ),
      ).toBe(3);
    });

    it.each([
      ['PATCH', 'patch'],
      ['DELETE', 'delete'],
    ] as const)(
      "n'offre AUCUNE route %s : la base les refuserait",
      async (_libelle, verbe: 'patch' | 'delete') => {
        const compte = await inscrire();

        // Ce ne sont pas des routes oubliees. Un declencheur PostgreSQL leve
        // une exception sur tout UPDATE et tout DELETE de `user_consents`,
        // meme lances a la main en production.
        const agent = request(app.getHttpServer());
        await agent[verbe](`${API_ROOT}/users/me/consents`).set(avec(compte)).send({}).expect(404);
      },
    );

    it('la base refuse un UPDATE direct, meme hors de l API', async () => {
      const compte = await inscrire();

      // La protection ne depend pas du code applicatif : c'est tout l'interet
      // du declencheur. Ce test le prouve en contournant l'API.
      await expect(
        dataSource.query(`UPDATE user_consents SET is_granted = false WHERE user_id = $1`, [
          compte.userId,
        ]),
      ).rejects.toThrow(/ajout seul/);
    });
  });

  describe('CONSENTEMENTS — donnees invalides et limite assumee', () => {
    it.each([
      ['un type inconnu', { consentType: 'cookies', isGranted: true }],
      ['isGranted absent', { consentType: ConsentType.Analytics }],
      [
        'une date imposee par le client',
        { consentType: ConsentType.Analytics, isGranted: true, grantedAt: '2020-01-01T00:00:00Z' },
      ],
    ])('refuse %s', async (_libelle, corps) => {
      const compte = await inscrire();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/consents`)
        .set(avec(compte))
        .send(corps)
        .expect(400);
    });

    it("LIMITE ASSUMEE : retirer privacy_policy est enregistre, mais n'a aucune consequence", async () => {
      const compte = await inscrire();

      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/consents`)
        .set(avec(compte))
        .send({ consentType: ConsentType.PrivacyPolicy, isGranted: false })
        .expect(201);

      // L'acte est bien enregistre : refuser serait pire, l'utilisateur ayant
      // le droit de retirer son consentement, et un journal qui refuse un acte
      // ne reflete plus la realite.
      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/consents`)
        .set(avec(compte))
        .expect(200);
      const etat = (reponse.body as { consentType: ConsentType; isGranted: boolean | null }[]).find(
        (e) => e.consentType === ConsentType.PrivacyPolicy,
      );
      expect(etat?.isGranted).toBe(false);

      // MAIS le compte continue de fonctionner. Ce test documente un manque,
      // il ne valide pas un comportement souhaitable : ce qui devrait se
      // produire - blocage de l'acces, effacement, relance - est une decision
      // du proprietaire du projet, signalee dans le rapport de l'etape 5
      // plutot que tranchee en silence.
      await request(app.getHttpServer()).get(`${API_ROOT}/auth/me`).set(avec(compte)).expect(200);
    });
  });

  // ==========================================================================
  describe('EFFACEMENT DU COMPTE — les quatre ressources suivent', () => {
    it('emporte le profil, les reglages, les allergies et les consentements', async () => {
      const compte = await inscrire();
      await request(app.getHttpServer())
        .put(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .send(PROFIL_COMPLET)
        .expect(200);
      await request(app.getHttpServer())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(avec(compte))
        .send({ allergyName: 'Arachide', severity: 'anaphylactic' })
        .expect(201);

      await dataSource.transaction(async (manager) => {
        await manager.query(`SET LOCAL smartnutri.effacement_compte = 'on'`);
        await manager.query(`DELETE FROM users WHERE id = $1`, [compte.userId]);
      });

      // Sans ces cascades, des donnees de sante survivraient a leur
      // proprietaire - ce qui viderait de son sens le droit a l'effacement.
      for (const table of ['user_profiles', 'user_settings', 'user_allergies', 'user_consents']) {
        expect(
          await nombre(`SELECT count(*) AS n FROM ${table} WHERE user_id = $1`, [compte.userId]),
        ).toBe(0);
      }

      await request(app.getHttpServer())
        .get(`${API_ROOT}/users/me/profile`)
        .set(avec(compte))
        .expect(401);
    });
  });
});
