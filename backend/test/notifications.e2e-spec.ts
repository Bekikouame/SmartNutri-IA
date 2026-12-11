import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { DataSource } from 'typeorm';

import { ActivitiesImportService } from '../src/modules/activities/activities-import.service.js';
import { Intensity } from '../src/modules/activities/activities.enums.js';
import { MealType } from '../src/modules/meals/meals.enums.js';
import { NotificationType } from '../src/modules/notifications/notifications.enums.js';
import {
  MOTIF_PREFERENCE_DESACTIVEE,
  NotificationsService,
} from '../src/modules/notifications/notifications.service.js';
import { RappelsService, VERROU_RAPPELS } from '../src/modules/notifications/rappels.service.js';
import type { GabaritNotification } from '../src/modules/notifications/templates.js';
import { ConsentType } from '../src/modules/users/users.enums.js';
import { API_ROOT, createTestApp } from './create-test-app.js';
import { pngReel } from './image-fixtures.js';

/**
 * Notifications : creation, consultation, lecture, historique — etape 12.
 *
 * ## RIEN N'EST SIMULE
 *
 * Vrais comptes crees par la route d'inscription, vraie preference modifiee
 * par la route des reglages de l'etape 5, vrai consentement enregistre par
 * celle des consentements, vraie analyse de photo lancee par la route de
 * l'etape 8 - laquelle produit une vraie notification par le vrai service.
 *
 * ## POURQUOI LA CREATION PASSE PAR LE SERVICE, ET NON PAR UNE ROUTE
 *
 * Il n'y a pas de route de creation, et c'est la decision de l'etape : une
 * notification que son destinataire ecrirait lui-meme n'informe de rien, et
 * `users` n'a pas de colonne de role qui permettrait d'en ouvrir une a
 * l'application seule. Un test le verifie explicitement plus bas.
 *
 * Les notifications sont donc produites ici par `NotificationsService`, obtenu
 * du conteneur d'injection reel - le meme objet que celui qu'utilise le module
 * d'analyse. Ce n'est pas un contournement du test : c'est le seul chemin de
 * creation qui existe.
 *
 * ## CE QUE CETTE SUITE SURVEILLE EN PRIORITE
 *
 * Le §12 demande « tests des acces ». Chacune des cinq routes est donc
 * eprouvee sans jeton, avec un jeton valide sur la ressource d'autrui, et avec
 * un identifiant inexistant - et, pour les deux routes qui ECRIVENT, l'etat de
 * la notification d'autrui est relu EN BASE apres la tentative.
 */
describe('Notifications (bout en bout) — etape 12', () => {
  let app: INestApplication;
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let notifications: NotificationsService;

  interface Compte {
    readonly id: string;
    readonly entetes: { Authorization: string };
  }

  interface ReponseNotification {
    readonly id: string;
    readonly notificationType: NotificationType;
    readonly title: string;
    readonly message: string;
    readonly isRead: boolean;
    readonly createdAt: string;
    readonly readAt: string | null;
  }

  interface ReponsePage {
    readonly items: readonly ReponseNotification[];
    readonly total: number;
    readonly limit: number;
    readonly offset: number;
  }

  /** Un gabarit d'essai, differenciable par son titre. */
  const gabarit = (
    titre: string,
    type: NotificationType = NotificationType.System,
  ): GabaritNotification => ({
    notificationType: type,
    title: titre,
    message: `Message d’information pour « ${titre} ».`,
  });

  function serveur(): Server {
    return app.getHttpServer() as Server;
  }

  /**
   * Accorde un consentement, comme le ferait l'application.
   *
   * Depuis la correction des consentements, deux operations les EXIGENT :
   * `photo_storage` pour envoyer une photo, `ai_photo_analysis` pour lancer une
   * analyse. L'inscription n'inscrit que la charte et la politique de
   * confidentialite - un consentement jamais decide n'est pas un consentement
   * accorde - donc les comptes de cette suite accordent explicitement ce dont
   * ils ont besoin. C'est exactement le parcours d'un vrai client.
   */
  async function accorder(
    compte: { entetes: { Authorization: string } },
    types: readonly string[],
  ): Promise<void> {
    for (const consentType of types) {
      await request(serveur())
        .post(`${API_ROOT}/users/me/consents`)
        .set(compte.entetes)
        .send({ consentType, isGranted: true })
        .expect(201);
    }
  }

  async function creerCompte(prefixe: string): Promise<Compte> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/auth/register`)
      .send({
        email: `${prefixe}.${randomUUID()}@example.test`,
        password: 'un cheval bleu mange des etoiles',
        acceptTermsOfService: true,
        acceptPrivacyPolicy: true,
      })
      .expect(201);

    const corps = reponse.body as { userId: string; accessToken: string };
    const compte = { id: corps.userId, entetes: { Authorization: `Bearer ${corps.accessToken}` } };
    await accorder(compte, ['photo_storage', 'ai_photo_analysis']);
    return compte;
  }

  /** Cree une notification par le seul chemin existant, et exige sa creation. */
  async function notifier(compte: Compte, gab: GabaritNotification): Promise<string> {
    const resultat = await notifications.create(compte.id, gab);

    if (resultat.notification === null) {
      throw new Error(`Notification non creee : ${resultat.motifIgnore ?? 'motif inconnu'}`);
    }

    return resultat.notification.id;
  }

  async function liste(compte: Compte, requete: Record<string, string> = {}): Promise<ReponsePage> {
    const reponse = await request(serveur())
      .get(`${API_ROOT}/notifications`)
      .query(requete)
      .set(compte.entetes)
      .expect(200);

    return reponse.body as ReponsePage;
  }

  async function compteur(compte: Compte): Promise<number> {
    const reponse = await request(serveur())
      .get(`${API_ROOT}/notifications/unread-count`)
      .set(compte.entetes)
      .expect(200);

    return (reponse.body as { unread: number }).unread;
  }

  async function lire(
    compte: Compte,
    id: string,
    attendu = 200,
  ): Promise<ReponseNotification | undefined> {
    const reponse = await request(serveur())
      .get(`${API_ROOT}/notifications/${id}`)
      .set(compte.entetes)
      .expect(attendu);

    return attendu === 200 ? (reponse.body as ReponseNotification) : undefined;
  }

  async function marquerLue(
    compte: Compte,
    id: string,
    attendu = 200,
  ): Promise<ReponseNotification | undefined> {
    const reponse = await request(serveur())
      .patch(`${API_ROOT}/notifications/${id}/read`)
      .set(compte.entetes)
      .expect(attendu);

    return attendu === 200 ? (reponse.body as ReponseNotification) : undefined;
  }

  async function toutMarquerLu(compte: Compte): Promise<number> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/notifications/read-all`)
      .set(compte.entetes)
      .expect(200);

    return (reponse.body as { marked: number }).marked;
  }

  /** Lit l'etat de lecture EN BASE : ce que l'API d'un autre compte ne montre pas. */
  async function etatEnBase(id: string): Promise<{ is_read: boolean; read_at: Date | null }> {
    const lignes = await dataSource.query<{ is_read: boolean; read_at: Date | null }[]>(
      `SELECT is_read, read_at FROM notifications WHERE id = $1`,
      [id],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      throw new Error(`Notification ${id} introuvable en base.`);
    }

    return ligne;
  }

  async function reglerPreference(compte: Compte, actif: boolean): Promise<void> {
    await request(serveur())
      .patch(`${API_ROOT}/users/me/settings`)
      .set(compte.entetes)
      .send({ notificationsEnabled: actif })
      .expect(200);
  }

  beforeAll(async () => {
    const demarree = await createTestApp();
    app = demarree.app;
    moduleRef = demarree.moduleRef;
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    notifications = moduleRef.get(NotificationsService);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('la creation', () => {
    it('ecrit une notification non lue, sans date de lecture', async () => {
      const compte = await creerCompte('notif.creation');
      const id = await notifier(compte, gabarit('Information'));

      const lue = await lire(compte, id);

      expect(lue?.isRead).toBe(false);
      expect(lue?.readAt).toBeNull();
      expect(lue?.title).toBe('Information');
      expect(lue?.notificationType).toBe(NotificationType.System);
    });

    it('n’expose PAS `userId` : le destinataire est toujours le porteur du jeton', async () => {
      const compte = await creerCompte('notif.sansuserid');
      const id = await notifier(compte, gabarit('Sans userId'));

      const lue = await lire(compte, id);

      expect(lue).not.toHaveProperty('userId');
    });

    it('AUCUNE route ne cree de notification', async () => {
      // Le test verrouille une absence deliberee. Si un POST etait ajoute un
      // jour, il devrait l'etre en connaissance de cause - et ce test le
      // signalerait.
      const compte = await creerCompte('notif.pasdepost');

      await request(serveur())
        .post(`${API_ROOT}/notifications`)
        .set(compte.entetes)
        .send({ title: 'Ecrit par le client', message: 'Un message', notificationType: 'system' })
        .expect(404);
    });

    describe('la preference `notificationsEnabled`', () => {
      it('desactivee, elle empeche l’ECRITURE et non l’affichage', async () => {
        const compte = await creerCompte('notif.prefoff');
        await reglerPreference(compte, false);

        const resultat = await notifications.create(compte.id, gabarit('Ignoree'));

        expect(resultat.notification).toBeNull();
        expect(resultat.motifIgnore).toBe(MOTIF_PREFERENCE_DESACTIVEE);
        expect((await liste(compte)).total).toBe(0);
        expect(await compteur(compte)).toBe(0);
      });

      it('reactivee, la creation redevient possible', async () => {
        const compte = await creerCompte('notif.prefon');
        await reglerPreference(compte, false);
        await notifications.create(compte.id, gabarit('Perdue'));
        await reglerPreference(compte, true);

        await notifier(compte, gabarit('Recue'));

        const page = await liste(compte);
        expect(page.total).toBe(1);
        expect(page.items[0]?.title).toBe('Recue');
      });

      it('est active par defaut sur un compte neuf', async () => {
        // Sinon un compte neuf ne recevrait rien sans avoir rien demande.
        const compte = await creerCompte('notif.prefdefaut');

        const reponse = await request(serveur())
          .get(`${API_ROOT}/users/me/settings`)
          .set(compte.entetes)
          .expect(200);

        expect((reponse.body as { notificationsEnabled: boolean }).notificationsEnabled).toBe(true);
      });
    });

    it('le consentement `push_notifications` REFUSE ne bloque pas une notification interne', async () => {
      // Decision de l'etape 12, contraire a ce que le commentaire de l'entite
      // annoncait a l'etape 3 : ce consentement porte sur l'envoi PUSH vers un
      // appareil, pas sur l'affichage dans l'application. L'exiger priverait
      // tout compte neuf de « votre analyse est terminee », en silence.
      const compte = await creerCompte('notif.consentement');

      await request(serveur())
        .post(`${API_ROOT}/users/me/consents`)
        .set(compte.entetes)
        .send({ consentType: ConsentType.PushNotifications, isGranted: false })
        .expect(201);

      await notifier(compte, gabarit('Interne malgre le refus'));

      expect(await compteur(compte)).toBe(1);
    });
  });

  describe('le producteur reel : une analyse de photo', () => {
    let compte: Compte;
    let notificationsAvant: number;

    /** Repas + photo + analyse, par les vraies routes de l'etape 8. */
    async function analyserUnePhoto(proprietaire: Compte): Promise<string> {
      const repas = await request(serveur())
        .post(`${API_ROOT}/meals`)
        .set(proprietaire.entetes)
        .send({ mealType: MealType.Lunch, mealDate: new Date().toISOString().slice(0, 10) })
        .expect(201);

      const mealId = (repas.body as { id: string }).id;

      const photo = await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/images`)
        .set(proprietaire.entetes)
        .attach('file', pngReel(), {
          filename: 'plat.bin',
          contentType: 'application/octet-stream',
        })
        .expect(201);

      const imageId = (photo.body as { id: string }).id;

      const analyse = await request(serveur())
        .post(`${API_ROOT}/meals/${mealId}/analyses`)
        .set(proprietaire.entetes)
        .send({ mealImageId: imageId })
        .expect(201);

      return (analyse.body as { status: string }).status;
    }

    beforeAll(async () => {
      compte = await creerCompte('notif.analyse');
      notificationsAvant = (await liste(compte)).total;
    });

    it('une analyse terminee produit une notification `analysis_ready`', async () => {
      const statut = await analyserUnePhoto(compte);
      expect(statut).toBe('completed');

      const page = await liste(compte);

      expect(page.total).toBe(notificationsAvant + 1);
      expect(page.items[0]?.notificationType).toBe(NotificationType.AnalysisReady);
      expect(page.items[0]?.title).toBe('Analyse de photo terminée');
    });

    it('le texte annonce le nombre de detections et rappelle la confirmation', async () => {
      // Le moteur simule de l'etape 8 tire de 1 a 3 detections de l'empreinte
      // de l'image. Le nombre exact n'est PAS verifie ici : ce serait lier ce
      // test a l'algorithme d'empreinte du moteur, qui n'est pas son sujet.
      // La variante « aucun aliment » est couverte par `templates.spec.ts`.
      const page = await liste(compte, { notificationType: NotificationType.AnalysisReady });

      expect(page.items[0]?.message).toMatch(/propose [1-3] aliments?\./);
      expect(page.items[0]?.message).toContain('avant votre confirmation');
    });

    it('l’analyse REUSSIT meme quand les notifications sont desactivees', async () => {
      // C'est la garantie qui compte : l'alerte ne doit jamais faire echouer
      // l'information qu'elle annonce.
      const muet = await creerCompte('notif.analysemuette');
      await reglerPreference(muet, false);

      const statut = await analyserUnePhoto(muet);

      expect(statut).toBe('completed');
      expect(await compteur(muet)).toBe(0);
    });
  });

  describe('l’historique', () => {
    let compte: Compte;
    let premiere: string;
    let derniere: string;

    beforeAll(async () => {
      compte = await creerCompte('notif.historique');
      premiere = await notifier(compte, gabarit('Premiere'));
      await notifier(compte, gabarit('Deuxieme', NotificationType.AnalysisReady));
      derniere = await notifier(compte, gabarit('Troisieme'));
    });

    it('va de la plus recente a la plus ancienne', async () => {
      const page = await liste(compte);

      expect(page.items.map((n) => n.title)).toEqual(['Troisieme', 'Deuxieme', 'Premiere']);
      expect(page.items[0]?.id).toBe(derniere);
      expect(page.items[2]?.id).toBe(premiere);
    });

    it('pagine sans changer le total', async () => {
      const page = await liste(compte, { limit: '2', offset: '1' });

      expect(page.items).toHaveLength(2);
      expect(page.total).toBe(3);
      expect(page.limit).toBe(2);
      expect(page.offset).toBe(1);
      expect(page.items.map((n) => n.title)).toEqual(['Deuxieme', 'Premiere']);
    });

    it('filtre par type', async () => {
      const page = await liste(compte, { notificationType: NotificationType.AnalysisReady });

      expect(page.total).toBe(1);
      expect(page.items[0]?.title).toBe('Deuxieme');
    });

    it('refuse un critere inconnu', async () => {
      await request(serveur())
        .get(`${API_ROOT}/notifications`)
        .query({ unread: 'true' })
        .set(compte.entetes)
        .expect(400);
    });

    describe('le filtre `isRead`', () => {
      it('`isRead=false` ne renvoie que les NON lues', async () => {
        // Defaut reel trouve par un test de cette etape : sans conversion
        // explicite, la chaine « false » devenait le booleen vrai, et ce
        // filtre renvoyait exactement l'inverse de ce qui etait demande.
        const isole = await creerCompte('notif.isread');
        const lue = await notifier(isole, gabarit('Deja lue'));
        await notifier(isole, gabarit('Encore neuve'));
        await marquerLue(isole, lue);

        const nonLues = await liste(isole, { isRead: 'false' });

        expect(nonLues.total).toBe(1);
        expect(nonLues.items[0]?.title).toBe('Encore neuve');
      });

      it('`isRead=true` ne renvoie que les lues', async () => {
        const isole = await creerCompte('notif.isreadvrai');
        const lue = await notifier(isole, gabarit('Deja lue'));
        await notifier(isole, gabarit('Encore neuve'));
        await marquerLue(isole, lue);

        const lues = await liste(isole, { isRead: 'true' });

        expect(lues.total).toBe(1);
        expect(lues.items[0]?.id).toBe(lue);
      });

      it('`isRead=false` donne exactement la liste du compteur', async () => {
        const isole = await creerCompte('notif.coherence');
        await notifier(isole, gabarit('Une'));
        await notifier(isole, gabarit('Deux'));
        await marquerLue(isole, await notifier(isole, gabarit('Trois')));

        expect((await liste(isole, { isRead: 'false' })).total).toBe(await compteur(isole));
      });

      it('refuse une valeur qui n’est ni vraie ni fausse', async () => {
        await request(serveur())
          .get(`${API_ROOT}/notifications`)
          .query({ isRead: 'oui' })
          .set(compte.entetes)
          .expect(400);
      });
    });

    describe('la fenetre de dates', () => {
      let fenetre: Compte;
      let ancienne: string;
      let recente: string;

      /** Antidate une notification en base : `created_at` est pose par defaut,
       *  aucune route ne permet de le choisir - et c'est voulu. */
      async function antidater(id: string, jours: number): Promise<void> {
        await dataSource.query(
          `UPDATE notifications SET created_at = now() - ($2 || ' days')::interval WHERE id = $1`,
          [id, String(jours)],
        );
      }

      const jourUtc = (decalage: number): string =>
        new Date(Date.now() + decalage * 86_400_000).toISOString().slice(0, 10);

      beforeAll(async () => {
        fenetre = await creerCompte('notif.fenetre');
        ancienne = await notifier(fenetre, gabarit('Ancienne'));
        recente = await notifier(fenetre, gabarit('Recente'));
        await antidater(ancienne, 5);
      });

      it('`from` exclut ce qui precede la borne', async () => {
        const page = await liste(fenetre, { from: jourUtc(-1) });

        expect(page.total).toBe(1);
        expect(page.items[0]?.id).toBe(recente);
      });

      it('`to` exclut ce qui suit la borne', async () => {
        const page = await liste(fenetre, { to: jourUtc(-1) });

        expect(page.total).toBe(1);
        expect(page.items[0]?.id).toBe(ancienne);
      });

      it('les deux bornes sont INCLUSES', async () => {
        // La journee de la borne compte en entier : `to` est traduit en
        // « avant minuit du lendemain », pas « avant minuit du jour meme ».
        const page = await liste(fenetre, { from: jourUtc(-5), to: jourUtc(0) });

        expect(page.total).toBe(2);
      });

      it('refuse une date au bon format mais inexistante', async () => {
        // 2026-02-30 passe le motif du DTO ; `verifierDateNue` la refuse.
        await request(serveur())
          .get(`${API_ROOT}/notifications`)
          .query({ from: '2026-02-30' })
          .set(fenetre.entetes)
          .expect(400);
      });

      it('refuse des bornes inversees', async () => {
        await request(serveur())
          .get(`${API_ROOT}/notifications`)
          .query({ from: jourUtc(0), to: jourUtc(-5) })
          .set(fenetre.entetes)
          .expect(400);
      });
    });
  });

  describe('la lecture', () => {
    it('marque lue et horodate la lecture', async () => {
      const compte = await creerCompte('notif.marquage');
      const id = await notifier(compte, gabarit('A lire'));

      const apres = await marquerLue(compte, id);

      expect(apres?.isRead).toBe(true);
      expect(apres?.readAt).not.toBeNull();
      expect(await compteur(compte)).toBe(0);
    });

    it('est IDEMPOTENTE et garde la date de PREMIERE lecture', async () => {
      // `read_at` dit quand l'utilisateur a su. La deplacer a chaque ouverture
      // d'ecran la remplacerait par « quand il a regarde pour la derniere
      // fois », qui n'interesse personne, et detruirait la premiere.
      const compte = await creerCompte('notif.idempotent');
      const id = await notifier(compte, gabarit('Relue'));

      const premiere = await marquerLue(compte, id);
      await new Promise((resolve) => setTimeout(resolve, 25));
      const seconde = await marquerLue(compte, id);

      expect(seconde?.readAt).toBe(premiere?.readAt);
    });

    it('un GET ne marque RIEN comme lu', async () => {
      // Un GET qui modifierait l'etat serait non idempotent : un
      // rafraichissement d'ecran ou un prefetch du client viderait le compteur
      // sans que personne ait rien lu.
      const compte = await creerCompte('notif.getneutre');
      const id = await notifier(compte, gabarit('Consultee'));

      await lire(compte, id);
      await lire(compte, id);

      expect(await compteur(compte)).toBe(1);
      expect((await etatEnBase(id)).is_read).toBe(false);
    });

    it('il n’existe aucune route pour revenir a « non lue »', async () => {
      const compte = await creerCompte('notif.pasdannulation');
      const id = await notifier(compte, gabarit('Lue pour de bon'));
      await marquerLue(compte, id);

      await request(serveur())
        .patch(`${API_ROOT}/notifications/${id}/unread`)
        .set(compte.entetes)
        .expect(404);
    });

    describe('le marquage global', () => {
      it('renvoie le nombre de notifications REELLEMENT changees', async () => {
        const compte = await creerCompte('notif.toutlu');
        await notifier(compte, gabarit('Une'));
        await notifier(compte, gabarit('Deux'));
        await marquerLue(compte, await notifier(compte, gabarit('Trois')));

        expect(await toutMarquerLu(compte)).toBe(2);
        expect(await compteur(compte)).toBe(0);
      });

      it('ne change rien, et le dit, quand tout est deja lu', async () => {
        const compte = await creerCompte('notif.toutdejalu');
        await notifier(compte, gabarit('Une'));
        await toutMarquerLu(compte);

        expect(await toutMarquerLu(compte)).toBe(0);
      });

      it('ne deplace pas la date de lecture deja posee', async () => {
        const compte = await creerCompte('notif.toutlugarde');
        const id = await notifier(compte, gabarit('Lue avant'));
        const avant = await marquerLue(compte, id);
        await notifier(compte, gabarit('Lue par le lot'));

        await toutMarquerLu(compte);

        expect((await lire(compte, id))?.readAt).toBe(avant?.readAt);
      });
    });
  });

  describe('LES ACCES — ce que le §12 demande de verifier', () => {
    let alice: Compte;
    let bob: Compte;
    let notifAlice: string;

    beforeAll(async () => {
      alice = await creerCompte('notif.alice');
      bob = await creerCompte('notif.bob');
      notifAlice = await notifier(alice, gabarit('Pour Alice seule'));
      await notifier(bob, gabarit('Pour Bob seul'));
    });

    it('la liste d’un compte ne contient AUCUNE notification d’un autre', async () => {
      const page = await liste(bob);

      expect(page.total).toBe(1);
      expect(page.items.map((n) => n.title)).toEqual(['Pour Bob seul']);
      expect(page.items.map((n) => n.id)).not.toContain(notifAlice);
    });

    it('le compteur est isole', async () => {
      expect(await compteur(alice)).toBe(1);
      expect(await compteur(bob)).toBe(1);
    });

    it('lire la notification d’un autre repond 404, et non 403', async () => {
      // Un 403 confirmerait au demandeur que l'identifiant existe. Le 404 ne
      // distingue pas « inexistante » de « pas a vous », et c'est le but.
      await lire(bob, notifAlice, 404);
    });

    it('marquer lue la notification d’un autre repond 404 et NE LA TOUCHE PAS', async () => {
      // L'appartenance est dans le WHERE de l'UPDATE : la ligne d'autrui n'est
      // pas modifiee, meme un instant.
      await marquerLue(bob, notifAlice, 404);

      const etat = await etatEnBase(notifAlice);
      expect(etat.is_read).toBe(false);
      expect(etat.read_at).toBeNull();
    });

    it('le marquage global d’un compte ne touche pas les autres', async () => {
      const marquees = await toutMarquerLu(bob);

      expect(marquees).toBe(1);
      expect((await etatEnBase(notifAlice)).is_read).toBe(false);
      expect(await compteur(alice)).toBe(1);
    });

    it('un identifiant inexistant repond 404', async () => {
      await lire(alice, randomUUID(), 404);
      await marquerLue(alice, randomUUID(), 404);
    });

    it('un identifiant qui n’est pas un UUID repond 400', async () => {
      await request(serveur())
        .get(`${API_ROOT}/notifications/pas-un-uuid`)
        .set(alice.entetes)
        .expect(400);
    });

    describe('sans jeton', () => {
      it.each([
        ['GET', '/notifications'],
        ['GET', '/notifications/unread-count'],
        ['GET', '/notifications/01a25ed6-3e10-78c6-966f-2054e27fcd78'],
        ['PATCH', '/notifications/01a25ed6-3e10-78c6-966f-2054e27fcd78/read'],
        ['POST', '/notifications/read-all'],
      ])('%s %s repond 401', async (methode, chemin) => {
        // Le garde est GLOBAL depuis l'etape 4 : ces routes sont protegees
        // sans l'avoir demande. Le test verifie qu'aucune n'a ete ouverte par
        // un `@Public()` oublie.
        const appel = request(serveur());
        const requete =
          methode === 'GET'
            ? appel.get(`${API_ROOT}${chemin}`)
            : methode === 'PATCH'
              ? appel.patch(`${API_ROOT}${chemin}`)
              : appel.post(`${API_ROOT}${chemin}`);

        await requete.expect(401);
      });
    });

    it('un jeton invalide repond 401', async () => {
      await request(serveur())
        .get(`${API_ROOT}/notifications`)
        .set({ Authorization: 'Bearer pas-un-jeton' })
        .expect(401);
    });
  });

  describe('la route `unread-count` n’est pas avalee par `:id`', () => {
    it('repond 200, et non 400', async () => {
      // NestJS teste les routes dans l'ordre de declaration. Declarée apres
      // `:id`, « unread-count » tomberait dans le parametre et le
      // `ParseUUIDPipe` repondrait 400 a la route la plus appelee de
      // l'application.
      const compte = await creerCompte('notif.ordre');

      await request(serveur())
        .get(`${API_ROOT}/notifications/unread-count`)
        .set(compte.entetes)
        .expect(200);
    });
  });

  // ==========================================================================
  describe('LES RAPPELS PROGRAMMES — repas, hydratation, activite', () => {
    let rappels: RappelsService;
    let activiteId: string;

    const ACTIVITE_RAPPELS = `Zorglubage rappels ${randomUUID().slice(0, 8)}`;

    /**
     * Fuseaux SANS heure d'ete, un par decalage entier de -11 a +14.
     *
     * Aucun n'applique de changement saisonnier : le decalage d'un de ces
     * fuseaux est le meme en janvier et en juillet, donc un test qui s'appuie
     * dessus ne change pas de resultat selon la date d'execution. C'est la
     * meme precaution que la suite du suivi, pour la meme raison.
     */
    const FUSEAUX_SANS_HEURE_ETE: readonly string[] = [
      'Pacific/Niue',
      'Pacific/Tahiti',
      'Pacific/Gambier',
      'Pacific/Pitcairn',
      'America/Phoenix',
      'America/Regina',
      'America/Panama',
      'America/Puerto_Rico',
      'America/Argentina/Buenos_Aires',
      'America/Noronha',
      'Atlantic/Cape_Verde',
      'UTC',
      'Africa/Lagos',
      'Africa/Johannesburg',
      'Europe/Istanbul',
      'Asia/Dubai',
      'Asia/Karachi',
      'Asia/Dhaka',
      'Asia/Bangkok',
      'Asia/Shanghai',
      'Asia/Tokyo',
      'Pacific/Port_Moresby',
      'Pacific/Guadalcanal',
      'Pacific/Tarawa',
      'Pacific/Fakaofo',
      'Pacific/Kiritimati',
    ];

    const heureLocale = (fuseau: string): number =>
      Number(
        new Intl.DateTimeFormat('en-GB', {
          timeZone: fuseau,
          hour: '2-digit',
          hour12: false,
        }).format(new Date()),
      );

    const jourLocal = (fuseau: string, decalageJours = 0): string =>
      new Intl.DateTimeFormat('en-CA', { timeZone: fuseau, dateStyle: 'short' }).format(
        new Date(Date.now() + decalageJours * 86_400_000),
      );

    /**
     * Un fuseau ou il est ACTUELLEMENT l'heure demandee.
     *
     * ## POURQUOI CHOISIR LE FUSEAU PLUTOT QUE L'INSTANT
     *
     * `passe()` accepte un instant, et il aurait ete tentant de lui passer
     * « hier 23 h ». Mesure : cela casse l'idempotence du test sans casser
     * celle du code. Le predicat anti-doublon compare la journee locale de la
     * passe a celle des notifications DEJA ecrites - or une notification ecrite
     * pendant le test porte `created_at = now()`, c'est-a-dire aujourd'hui. Les
     * deux journees divergeaient, et une seconde passe aurait renvoye un
     * deuxieme rappel.
     *
     * En production les deux coincident toujours, puisque la passe lit
     * l'horloge. Les tests gardent donc l'horloge reelle et deplacent
     * l'UTILISATEUR : c'est le chemin exact de la production.
     *
     * Les 26 decalages couvrent les 24 residus modulo 24 : il existe toujours
     * un fuseau ou il est l'heure voulue. L'heure est verifiee par `Intl`, et
     * non deduite d'une table de decalages ecrite ici - une table se trompe, et
     * elle vieillit.
     */
    const fuseauOuIlEst = (heureVoulue: number): string => {
      const trouve = FUSEAUX_SANS_HEURE_ETE.find((f) => heureLocale(f) === heureVoulue);

      if (trouve === undefined) {
        throw new Error(
          `Aucun fuseau de la liste n'est a ${String(heureVoulue)} h. ` +
            `La liste doit couvrir les 24 heures.`,
        );
      }

      return trouve;
    };

    /** 22 h locales : au-dela des trois seuils par defaut (15, 18, 20). */
    const HEURE_TARDIVE = 22;
    /** 2 h locales : en dessous des trois seuils. Loin de minuit, pour qu'une
     *  seconde qui passe pendant le test ne change pas la journee locale. */
    const HEURE_MATINALE = 2;

    async function reglerFuseau(compte: Compte, timezone: string): Promise<void> {
      await request(serveur())
        .patch(`${API_ROOT}/users/me/settings`)
        .set(compte.entetes)
        .send({ timezone })
        .expect(200);
    }

    /** Compte les notifications d'un type pour ce compte. */
    async function combien(compte: Compte, type: NotificationType): Promise<number> {
      return (await liste(compte, { notificationType: type })).total;
    }

    async function dernierMessage(compte: Compte, type: NotificationType): Promise<string> {
      const page = await liste(compte, { notificationType: type });
      return page.items[0]?.message ?? '';
    }

    /** Un compte neuf, reglé sur un fuseau ou il est l'heure demandee. */
    async function compteA(prefixe: string, heure: number): Promise<[Compte, string]> {
      const compte = await creerCompte(prefixe);
      const fuseau = fuseauOuIlEst(heure);
      await reglerFuseau(compte, fuseau);
      return [compte, fuseau];
    }

    beforeAll(async () => {
      rappels = moduleRef.get(RappelsService);

      // ---------------------------------------------------------------------
      // VIDANGE : une premiere passe sert les comptes des executions passees.
      //
      // Cette base de test porte 17 462 comptes accumules (compte mesure), et
      // la quasi totalite sont eligibles a un rappel d'hydratation. La premiere
      // passe les sert tous ; le predicat anti-doublon les ecarte ensuite pour
      // le reste de leur journee locale, donc chaque passe des tests suivants
      // n'a plus que les comptes CREES PAR LE TEST a servir.
      //
      // Ce n'est pas un contournement : c'est le chemin de production,
      // execute sur une base qui a de l'historique. Sans cette vidange, chaque
      // test dependrait du nombre de comptes laisses par les executions
      // precedentes.
      // ---------------------------------------------------------------------
      await rappels.passe();

      // Une activite marquee, importee par le VRAI service d'import : les
      // seances du rappel d'activite ont besoin d'une fiche de catalogue.
      await moduleRef.get(ActivitiesImportService).importer({
        activities: [
          {
            name: ACTIVITE_RAPPELS,
            category: `cat-rappels`,
            intensity: Intensity.Moderate,
          },
        ],
      });

      const lignes = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM activities WHERE name = $1`,
        [ACTIVITE_RAPPELS],
      );
      activiteId = String(lignes[0]?.id);
    });

    afterAll(async () => {
      // Les seances d'abord : `ON DELETE RESTRICT` refuse de supprimer une
      // activite encore referencee. L'ordre n'est pas cosmetique.
      await dataSource.query(`DELETE FROM activity_sessions WHERE activity_id = $1`, [activiteId]);
      await dataSource.query(`DELETE FROM activities WHERE id = $1`, [activiteId]);
    });

    // ------------------------------------------------------------------ eau
    describe('hydratation', () => {
      it('rappelle un compte qui n’a RIEN note dans sa journee locale', async () => {
        const [compte] = await compteA('rappel.eau.vide', HEURE_TARDIVE);

        await rappels.passe();

        expect(await combien(compte, NotificationType.HydrationReminder)).toBe(1);
      });

      it('le texte parle d’ENREGISTREMENT, et non de boire', async () => {
        const [compte] = await compteA('rappel.eau.texte', HEURE_TARDIVE);
        await rappels.passe();

        const message = await dernierMessage(compte, NotificationType.HydrationReminder);

        // Le serveur ne sait pas si l'utilisateur a bu : il sait s'il l'a note.
        // « Pensez a boire » affirmerait un fait que la base ne porte pas, et
        // donnerait un ordre de sante que le §5.3 interdit.
        expect(message).toContain('notée');
        expect(message).not.toMatch(/boire|buvez/i);
      });

      it('se TAIT quand une prise d’eau existe dans la journee locale', async () => {
        const [compte] = await compteA('rappel.eau.notee', HEURE_TARDIVE);

        await request(serveur())
          .post(`${API_ROOT}/water-intake`)
          .set(compte.entetes)
          .send({ quantityMl: 250, consumedAt: new Date().toISOString() })
          .expect(201);

        await rappels.passe();

        expect(await combien(compte, NotificationType.HydrationReminder)).toBe(0);
      });

      it('se TAIT avant l’heure locale du seuil', async () => {
        // Le meme compte, les memes donnees : seule l'heure CHEZ LUI change.
        // C'est ce que l'etape 12 ne pouvait pas faire - « un rappel de diner
        // envoye a 19 heures UTC tombe a 6 heures du matin a Noumea ».
        const [compte] = await compteA('rappel.eau.matin', HEURE_MATINALE);

        await rappels.passe();

        expect(await combien(compte, NotificationType.HydrationReminder)).toBe(0);
      });

      it('deux passes ne font QU’UN rappel : l’idempotence par journee locale', async () => {
        const [compte] = await compteA('rappel.eau.idempotent', HEURE_TARDIVE);

        await rappels.passe();
        await rappels.passe();
        await rappels.passe();

        // Aucune colonne « dernier rappel » : l'absence d'une ligne de ce type
        // dans la journee locale suffit a le savoir.
        expect(await combien(compte, NotificationType.HydrationReminder)).toBe(1);
      });
    });

    // ---------------------------------------------------------------- repas
    describe('repas', () => {
      it('rappelle un compte sans aucun repas CONFIRME dans sa journee locale', async () => {
        const [compte] = await compteA('rappel.repas.vide', HEURE_TARDIVE);

        await rappels.passe();

        expect(await combien(compte, NotificationType.MealReminder)).toBe(1);
      });

      it('se TAIT des qu’un repas de la journee locale est confirme', async () => {
        const [compte, fuseau] = await compteA('rappel.repas.confirme', HEURE_TARDIVE);

        const repas = await request(serveur())
          .post(`${API_ROOT}/meals`)
          .set(compte.entetes)
          .send({ mealType: MealType.Dinner, mealDate: jourLocal(fuseau) })
          .expect(201);

        await request(serveur())
          .patch(`${API_ROOT}/meals/${(repas.body as { id: string }).id}/status`)
          .set(compte.entetes)
          .send({ status: 'confirmed' })
          .expect(200);

        await rappels.passe();

        expect(await combien(compte, NotificationType.MealReminder)).toBe(0);
      });

      it('un repas en BROUILLON ne suffit pas a le faire taire', async () => {
        // Frontiere du §9 : un repas non confirme ne compte dans aucun total.
        // Le rappel doit donc parler tant qu'il n'y a aucune confirmation -
        // et son texte dit precisement que les saisies en cours sont
        // conservees, pour qu'un rappel recu en pleine saisie ne paraisse pas
        // absurde.
        const [compte, fuseau] = await compteA('rappel.repas.brouillon', HEURE_TARDIVE);

        await request(serveur())
          .post(`${API_ROOT}/meals`)
          .set(compte.entetes)
          .send({ mealType: MealType.Dinner, mealDate: jourLocal(fuseau) })
          .expect(201);

        await rappels.passe();

        expect(await combien(compte, NotificationType.MealReminder)).toBe(1);
        expect(await dernierMessage(compte, NotificationType.MealReminder)).toContain('conservés');
      });
    });

    // ------------------------------------------------------------- activite
    describe('activite', () => {
      async function creerSeance(compte: Compte, joursPasses: number): Promise<void> {
        await request(serveur())
          .post(`${API_ROOT}/activity-sessions`)
          .set(compte.entetes)
          .send({
            activityId: activiteId,
            durationMinutes: 30,
            performedAt: new Date(Date.now() - joursPasses * 86_400_000).toISOString(),
          })
          .expect(201);
      }

      it('rappelle apres le seuil de jours sans seance, et annonce l’ecart MESURE', async () => {
        const [compte] = await compteA('rappel.activite.ancienne', HEURE_TARDIVE);
        await creerSeance(compte, 5);

        await rappels.passe();

        expect(await combien(compte, NotificationType.ActivityReminder)).toBe(1);
        // 5 jours, et non le seuil de 3 : annoncer le seuil dirait « 3 jours »
        // a quelqu'un qui n'a rien note depuis trois semaines.
        expect(await dernierMessage(compte, NotificationType.ActivityReminder)).toContain(
          'il y a 5 jours',
        );
      });

      it('se TAIT quand une seance est recente', async () => {
        const [compte] = await compteA('rappel.activite.recente', HEURE_TARDIVE);
        await creerSeance(compte, 1);

        await rappels.passe();

        expect(await combien(compte, NotificationType.ActivityReminder)).toBe(0);
      });

      it('ne rappelle JAMAIS un compte qui n’a aucune seance', async () => {
        // Volontaire : quelqu'un qui n'a jamais enregistre de seance n'utilise
        // peut-etre pas cette partie de l'application. Lui rappeler tous les
        // trois jours une fonctionnalite qu'il n'a jamais ouverte serait du
        // harcelement, et le §5.17 interdit d'imposer une saisie.
        const [compte] = await compteA('rappel.activite.jamais', HEURE_TARDIVE);

        await rappels.passe();

        expect(await combien(compte, NotificationType.ActivityReminder)).toBe(0);
        // Les deux autres rappels, eux, sont bien partis : l'absence de rappel
        // d'activite n'est pas une panne de la passe.
        expect(await combien(compte, NotificationType.HydrationReminder)).toBe(1);
      });
    });

    // ----------------------------------------------------- garde-fous communs
    describe('les garde-fous', () => {
      it('la preference `notificationsEnabled` eteint LES TROIS rappels', async () => {
        const [compte] = await compteA('rappel.muet', HEURE_TARDIVE);
        await reglerPreference(compte, false);

        await rappels.passe();

        expect(await compteur(compte)).toBe(0);
      });

      it('une passe concurrente ne fait RIEN : le verrou consultatif', async () => {
        const [compte] = await compteA('rappel.verrou', HEURE_TARDIVE);

        // Une autre session tient le verrou. `pg_try_advisory_xact_lock` est
        // un verrou de TRANSACTION : il est relache par la fin de celle-ci,
        // meme si le processus tombe - la version non transactionnelle
        // survivrait au plantage et bloquerait toutes les passes suivantes.
        await dataSource.transaction(async (manager) => {
          const pris = await manager.query<{ obtenu: boolean }[]>(
            `SELECT pg_try_advisory_xact_lock($1) AS obtenu`,
            [VERROU_RAPPELS],
          );
          expect(pris[0]?.obtenu).toBe(true);

          const resultat = await rappels.passe();

          expect(resultat.verrouObtenu).toBe(false);
          expect(resultat.hydratation).toBe(0);
        });

        // Et rien n'a ete ecrit pendant ce temps.
        expect(await compteur(compte)).toBe(0);

        // Le verrou relache, la passe suivante travaille normalement : la
        // concurrence RETARDE, elle ne perd pas.
        await rappels.passe();
        expect(await combien(compte, NotificationType.HydrationReminder)).toBe(1);
      });

      it('un compte `pending_verification` est rappele, un compte suspendu non', async () => {
        // Ne garder que les comptes `active` aurait rendu le mecanisme muet :
        // la verification d'adresse ne bloque rien (D-028) et la quasi
        // totalite des comptes existants sont restes `pending_verification`.
        const [attente] = await compteA('rappel.attente', HEURE_TARDIVE);
        const [suspendu] = await compteA('rappel.suspendu', HEURE_TARDIVE);

        await dataSource.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [
          suspendu.id,
        ]);

        await rappels.passe();

        expect(await combien(attente, NotificationType.HydrationReminder)).toBe(1);

        // Lu EN BASE et non par l'API : le jeton d'un compte suspendu est
        // refuse (401), ce qui est le bon comportement et rend la route
        // inutilisable ici. C'est l'absence de LIGNE qu'on verifie.
        const lignes = await dataSource.query<{ n: string }[]>(
          `SELECT count(*) AS n FROM notifications WHERE user_id = $1`,
          [suspendu.id],
        );
        expect(Number(lignes[0]?.n)).toBe(0);
      });

      it('aucun rappel n’est de type `goal_progress` ni `system`', async () => {
        // Decider qu'un objectif est atteint inscrirait une conclusion sur la
        // sante de quelqu'un, ce que l'etape 10 refuse (D-021). La passe ne
        // doit donc produire que les trois types de rappel.
        const [compte] = await compteA('rappel.types', HEURE_TARDIVE);
        await rappels.passe();

        const page = await liste(compte);
        const types = new Set(page.items.map((n) => n.notificationType));

        expect(types.has(NotificationType.GoalProgress)).toBe(false);
        expect(types.has(NotificationType.System)).toBe(false);
      });
    });
  });

  describe('la base, inchangee par cette etape', () => {
    it('compte toujours les tables du projet, sans en ajouter', async () => {
      // Le compte est passe de 21 a 23 et les migrations de 3 a 4 avec la
      // correction des allergenes (2026-12-10) : ces tests continuent de dire
      // que CETTE etape-la n'a rien ajoute, en comparant au nouveau total.
      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name NOT LIKE 'typeorm%'`,
      );

      expect(Number(lignes[0]?.n)).toBe(23);
    });

    it('n’a ajoute aucune migration', async () => {
      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM typeorm_migrations`,
      );

      expect(Number(lignes[0]?.n)).toBe(6);
    });

    it('porte l’index PARTIEL des non-lues, avec sa condition', async () => {
      // C'est lui qui rend le compteur tenable : il ne contient qu'une poignee
      // de lignes par compte, alors que la table grossit indefiniment.
      const lignes = await dataSource.query<{ indexdef: string }[]>(
        `SELECT indexdef FROM pg_indexes
          WHERE tablename = 'notifications' AND indexname = 'idx_notifications_non_lues'`,
      );

      expect(lignes[0]?.indexdef).toContain('WHERE (is_read = false)');
    });

    it('refuse un titre vide', async () => {
      const compte = await creerCompte('notif.titrevide');

      await expect(
        dataSource.query(
          `INSERT INTO notifications (user_id, notification_type, title, message)
                VALUES ($1, 'system', '', 'Un message')`,
          [compte.id],
        ),
      ).rejects.toThrow(/ck_notifications_title/);
    });

    it.each([
      ['lue sans date de lecture', `true, NULL`],
      ['non lue avec une date de lecture', `false, now()`],
    ])('refuse une notification %s', async (_cas, valeurs) => {
      // Les deux cas rendraient le compteur de non-lues et l'historique de
      // lecture incoherents, et le defaut ne se verrait qu'a l'usage.
      const compte = await creerCompte('notif.coherencecheck');

      await expect(
        dataSource.query(
          `INSERT INTO notifications (user_id, notification_type, title, message, is_read, read_at)
                VALUES ($1, 'system', 'Un titre', 'Un message', ${valeurs})`,
          [compte.id],
        ),
      ).rejects.toThrow(/ck_notifications_lecture_coherente/);
    });

    it('emporterait les notifications avec leur compte, par cascade', async () => {
      // Comportement non exercable : supprimer un compte est aujourd'hui
      // IMPOSSIBLE, le declencheur « ajout seul » de `user_consents` refusant
      // le DELETE. Constat de l'etape 9, toujours ouvert.
      const lignes = await dataSource.query<{ confdeltype: string }[]>(
        `SELECT confdeltype FROM pg_constraint WHERE conname = 'fk_notifications_user'`,
      );

      expect(lignes[0]?.confdeltype).toBe('c');
    });
  });
});
