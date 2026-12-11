import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { DataSource } from 'typeorm';

import { Intensity } from '../src/modules/activities/activities.enums.js';
import {
  ActivitiesImportService,
  type CatalogueActivitesAImporter,
} from '../src/modules/activities/activities-import.service.js';
import {
  METHODE_ESTIMATION,
  MET_PAR_INTENSITE,
} from '../src/modules/activities/calories-estimation.js';
import { API_ROOT, createTestApp } from './create-test-app.js';

/**
 * Activites physiques, de bout en bout — etape 9.
 *
 * ## RIEN N'EST SIMULE ICI
 *
 * Vrai catalogue importe par le vrai service d'import, vrais comptes, vraies
 * seances, vrais relevés de poids, vrai calcul execute par PostgreSQL. Les
 * valeurs attendues sont calculees A LA MAIN dans les tests, a partir de la
 * formule documentee - jamais en reutilisant le code teste, ce qui ne
 * prouverait que sa coherence avec lui-meme.
 *
 * ## LES RELEVES DE POIDS SONT INSERES EN SQL, ET POURQUOI
 *
 * L'estimation lit `weight_records`, dont les routes d'ecriture arrivent a
 * l'etape 11. Les tests inserent donc directement en base. Ce n'est pas un
 * contournement de l'API : c'est la consequence de l'ordre du plan, et c'est
 * aussi la limite reelle de l'etape 9 - voir la section E du rapport.
 */
describe('Activites physiques (bout en bout) — etape 9', () => {
  let app: INestApplication;
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let importService: ActivitiesImportService;

  /**
   * Marque unique par execution.
   *
   * Le catalogue d'activites est partage et persiste entre les suites. Sans
   * marque, une activite laissee par une execution precedente ferait varier
   * les comptes de la recherche, et les tests passeraient ou non selon
   * l'historique de la base.
   */
  const MARQUE = randomUUID().slice(0, 8);

  const LEGERE = `Zorglub lent ${MARQUE}`;
  const MODEREE = `Zorglub moyen ${MARQUE}`;
  const INTENSE = `Zorglub rapide ${MARQUE}`;
  const ACCENTUEE = `Vélo Zorglub ${MARQUE}`;
  const AVEC_MET = `Zorglub chronometre ${MARQUE}`;

  /**
   * MET propre a `AVEC_MET`, et pourquoi cette valeur.
   *
   * 11,5 est le MET de la course a 12 km/h au Compendium of Physical
   * Activities. Il est COHERENT avec la bande `high` (6 MET et plus) mais tres
   * different de son representant, 7,0 : une implementation qui ignorerait la
   * colonne donnerait un chiffre faux de 64 %, impossible a confondre avec une
   * erreur d'arrondi.
   */
  const MET_PROPRE = 11.5;
  const CATEGORIE = `cat-${MARQUE}`;

  const CATALOGUE: CatalogueActivitesAImporter = {
    activities: [
      { name: LEGERE, category: CATEGORIE, intensity: Intensity.Low, description: 'Jeu d’essai.' },
      { name: MODEREE, category: CATEGORIE, intensity: Intensity.Moderate },
      { name: INTENSE, category: CATEGORIE, intensity: Intensity.High },
      { name: ACCENTUEE, category: `autre-${MARQUE}`, intensity: Intensity.Moderate },
      { name: AVEC_MET, category: CATEGORIE, intensity: Intensity.High, met: MET_PROPRE },
    ],
  };

  const idParNom = new Map<string, string>();

  interface Compte {
    readonly id: string;
    readonly entetes: { Authorization: string };
  }

  let alice: Compte;
  let bob: Compte;

  interface ReponseSeance {
    readonly id: string;
    readonly activity: {
      readonly id: string;
      readonly name: string;
      readonly category: string;
      readonly intensity: Intensity;
    };
    readonly durationMinutes: number;
    readonly caloriesBurnedEstimated: string | null;
    readonly weightKgUsed: string | null;
    readonly estimationMethod: string | null;
    readonly performedAt: string;
    readonly notes: string | null;
    readonly createdAt: string;
  }

  interface PageSeances {
    readonly items: readonly ReponseSeance[];
    readonly total: number;
    readonly limit: number;
    readonly offset: number;
  }

  interface ReponseActivite {
    readonly id: string;
    readonly name: string;
    readonly description: string | null;
    readonly category: string;
    readonly intensity: Intensity;
    readonly met: number;
    readonly metSource: string;
    readonly createdAt: string;
  }

  interface PageActivites {
    readonly items: readonly ReponseActivite[];
    readonly total: number;
    readonly limit: number;
    readonly offset: number;
  }

  function serveur(): Server {
    return app.getHttpServer() as Server;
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
    return { id: corps.userId, entetes: { Authorization: `Bearer ${corps.accessToken}` } };
  }

  /** Insere un releve de poids. Pas de route avant l'etape 11. */
  async function enregistrerPoids(compte: Compte, poidsKg: string, instant: string): Promise<void> {
    await dataSource.query(
      `INSERT INTO weight_records (user_id, weight_kg, recorded_at)
            VALUES ($1, $2, $3::timestamptz)`,
      [compte.id, poidsKg, instant],
    );
  }

  async function effacerPoids(compte: Compte): Promise<void> {
    await dataSource.query(`DELETE FROM weight_records WHERE user_id = $1`, [compte.id]);
  }

  async function effacerSeances(compte: Compte): Promise<void> {
    await dataSource.query(`DELETE FROM activity_sessions WHERE user_id = $1`, [compte.id]);
  }

  function activite(nom: string): string {
    const id = idParNom.get(nom);
    if (id === undefined) {
      throw new Error(`L'activite « ${nom} » n'a pas ete importee.`);
    }
    return id;
  }

  async function creerSeance(
    compte: Compte,
    corps: Record<string, unknown>,
  ): Promise<ReponseSeance> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/activity-sessions`)
      .set(compte.entetes)
      .send(corps)
      .expect(201);

    return reponse.body as ReponseSeance;
  }

  /**
   * Estimation attendue, calculee A LA MAIN.
   *
   * Volontairement ecrite en JavaScript ici, alors que le code de production
   * l'interdit (D-012) : le but est justement de comparer le resultat de
   * PostgreSQL a un calcul fait AUTREMENT. Reutiliser l'expression SQL du
   * service ne prouverait que sa coherence avec elle-meme.
   */
  function attendu(met: number, poidsKg: number, minutes: number): string {
    return (Math.round(met * poidsKg * (minutes / 60) * 100) / 100).toFixed(2);
  }

  beforeAll(async () => {
    const demarree = await createTestApp();
    app = demarree.app;
    moduleRef = demarree.moduleRef;
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    importService = moduleRef.get(ActivitiesImportService);

    await importService.importer(CATALOGUE);

    const lignes = await dataSource.query<{ id: string; name: string }[]>(
      `SELECT id, name FROM activities WHERE name = ANY($1::text[])`,
      [CATALOGUE.activities.map((a) => a.name)],
    );
    for (const ligne of lignes) {
      idParNom.set(ligne.name, ligne.id);
    }

    alice = await creerCompte('alice.activites');
    bob = await creerCompte('bob.activites');
  });

  afterAll(async () => {
    // Les seances d'abord : le `ON DELETE RESTRICT` empeche de supprimer une
    // activite encore referencee. L'ordre n'est pas cosmetique.
    await dataSource.query(
      `DELETE FROM activity_sessions WHERE activity_id IN
         (SELECT id FROM activities WHERE name = ANY($1::text[]))`,
      [CATALOGUE.activities.map((a) => a.name)],
    );
    await dataSource.query(`DELETE FROM activities WHERE name = ANY($1::text[])`, [
      CATALOGUE.activities.map((a) => a.name),
    ]);
    await app.close();
  });

  describe('Import du catalogue', () => {
    it('a cree les quatre activites de la marque', () => {
      expect(idParNom.size).toBe(CATALOGUE.activities.length);
    });

    it('est idempotent : relancer ne cree aucun doublon', async () => {
      const resultat = await importService.importer(CATALOGUE);

      expect(resultat.creees).toBe(0);
      expect(resultat.misesAJour).toBe(CATALOGUE.activities.length);

      const [compte] = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM activities WHERE name = ANY($1::text[])`,
        [CATALOGUE.activities.map((a) => a.name)],
      );
      expect(Number(compte?.n)).toBe(CATALOGUE.activities.length);
    });

    it('corrige une intensite sans toucher a l’identifiant', async () => {
      // Un referentiel se corrige. L'identifiant doit survivre, sinon les
      // seances existantes perdraient leur reference - et le RESTRICT ferait
      // de toute facon echouer la suppression.
      const avant = activite(MODEREE);

      await importService.importer({
        activities: [{ name: MODEREE, category: CATEGORIE, intensity: Intensity.High }],
      });
      const [apres] = await dataSource.query<{ id: string; intensity: Intensity }[]>(
        `SELECT id, intensity FROM activities WHERE name = $1`,
        [MODEREE],
      );

      expect(apres?.id).toBe(avant);
      expect(apres?.intensity).toBe(Intensity.High);

      // Remise en etat, les tests suivants attendant « moderate ».
      await importService.importer({
        activities: [{ name: MODEREE, category: CATEGORIE, intensity: Intensity.Moderate }],
      });
    });

    it.each([
      ['sous la borne basse', 0.5],
      ['au-dessus de la borne haute', 30],
      ['non fini', Number.NaN],
    ])('refuse un MET %s, en nommant l’activite', async (_cas, met) => {
      // Les memes bornes que le CHECK `ck_activities_met` : 1 au repos complet
      // par definition, 23 pour les efforts mesures les plus intenses. Un MET
      // de 30 ne serait pas « imprecis », il serait faux - et il multiplierait
      // les estimations de toutes les seances de cette activite.
      await expect(
        importService.importer({
          activities: [
            {
              name: `MET hors bornes ${MARQUE}`,
              category: CATEGORIE,
              intensity: Intensity.Low,
              met,
            },
          ],
        }),
      ).rejects.toThrow(/MET hors bornes/);
    });

    it('un fichier SANS met remet la colonne a NULL, donc au repli de bande', async () => {
      // L'import est la source de verite du catalogue. Si une valeur retiree du
      // fichier survivait en base, on ne pourrait corriger un MET faux qu'en en
      // ecrivant un autre - jamais revenir au representant de bande.
      await importService.importer({
        activities: [{ name: AVEC_MET, category: CATEGORIE, intensity: Intensity.High }],
      });

      const [sansMet] = await dataSource.query<{ met: string | null }[]>(
        `SELECT met FROM activities WHERE name = $1`,
        [AVEC_MET],
      );
      expect(sansMet?.met).toBeNull();

      // Remise en etat : les tests suivants attendent le MET propre.
      await importService.importer({
        activities: [
          { name: AVEC_MET, category: CATEGORIE, intensity: Intensity.High, met: MET_PROPRE },
        ],
      });
      const [remis] = await dataSource.query<{ met: string }[]>(
        `SELECT met FROM activities WHERE name = $1`,
        [AVEC_MET],
      );
      expect(Number(remis?.met)).toBe(MET_PROPRE);
    });

    it('refuse une intensite inconnue, en nommant l’activite', async () => {
      await expect(
        importService.importer({
          activities: [
            {
              name: `Inconnue ${MARQUE}`,
              category: CATEGORIE,
              intensity: 'extreme' as Intensity,
            },
          ],
        }),
      ).rejects.toThrow(/extreme/);
    });

    it('n’ecrit rien quand une seule ligne est refusee', async () => {
      // Tout ou rien : un fichier a moitie importe laisserait un catalogue
      // dont on ne saurait pas ou l'import s'est arrete.
      const nom = `Jamais importee ${MARQUE}`;

      await expect(
        importService.importer({
          activities: [
            { name: nom, category: CATEGORIE, intensity: Intensity.Low },
            { name: `Autre ${MARQUE}`, category: CATEGORIE, intensity: 'faux' as Intensity },
          ],
        }),
      ).rejects.toThrow();

      const lignes = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM activities WHERE name = $1`,
        [nom],
      );
      expect(lignes).toHaveLength(0);
    });
  });

  describe('Catalogue — lecture', () => {
    it('exige un jeton', async () => {
      await request(serveur()).get(`${API_ROOT}/activities`).expect(401);
      await request(serveur()).get(`${API_ROOT}/activities/categories`).expect(401);
    });

    it('n’expose AUCUNE route d’ecriture', async () => {
      // L'intensite est l'entree du calcul de calories : une route ouverte a
      // tout compte authentifie serait un levier sur les statistiques des
      // autres utilisateurs. Voir D-017 et D-020.
      for (const verbe of ['post', 'put', 'patch', 'delete'] as const) {
        const reponse = await request(serveur())
          [verbe](`${API_ROOT}/activities`)
          .set(alice.entetes);
        expect(reponse.status).toBe(404);
      }

      const surUne = await request(serveur())
        .patch(`${API_ROOT}/activities/${activite(LEGERE)}`)
        .set(alice.entetes)
        .send({ intensity: Intensity.High });
      expect(surUne.status).toBe(404);
    });

    it('trouve une activite par son nom', async () => {
      const reponse = await request(serveur())
        .get(`${API_ROOT}/activities`)
        .query({ q: LEGERE })
        .set(alice.entetes)
        .expect(200);

      const page = reponse.body as PageActivites;
      expect(page.items.map((a) => a.name)).toEqual([LEGERE]);
    });

    it('est insensible aux accents ET a la casse', async () => {
      // `sans_accent` ne replie PAS la casse - mesure en base. C'est `lower()`
      // qui s'en charge ici, le catalogue d'activites n'ayant pas d'operateur
      // trigramme pour le faire a sa place, contrairement a l'etape 6.
      for (const terme of [`velo zorglub ${MARQUE}`, `VÉLO ZORGLUB ${MARQUE}`, `vElO`]) {
        const reponse = await request(serveur())
          .get(`${API_ROOT}/activities`)
          .query({ q: terme })
          .set(alice.entetes)
          .expect(200);

        const page = reponse.body as PageActivites;
        expect(page.items.map((a) => a.name)).toContain(ACCENTUEE);
      }
    });

    it('cherche n’importe ou dans le nom, pas seulement au debut', async () => {
      const reponse = await request(serveur())
        .get(`${API_ROOT}/activities`)
        .query({ q: `lent ${MARQUE}` })
        .set(alice.entetes)
        .expect(200);

      expect((reponse.body as PageActivites).items.map((a) => a.name)).toEqual([LEGERE]);
    });

    it('IGNORE les metacaracteres de LIKE', async () => {
      // `position(... in ...)` ne connait pas de metacaractere. Avec un
      // `ILIKE '%terme%'` non echappe, « %% » ramenerait le catalogue entier -
      // ce qui est mesurable sur `GET /food/items` de l'etape 6.
      for (const terme of ['%%', '_a', '%a']) {
        const reponse = await request(serveur())
          .get(`${API_ROOT}/activities`)
          .query({ q: terme })
          .set(alice.entetes)
          .expect(200);

        expect((reponse.body as PageActivites).total).toBe(0);
      }
    });

    it('ne tolere PAS les fautes de frappe, contrairement au catalogue alimentaire', async () => {
      // Limite assumee : il n'existe pas d'index trigramme sur
      // `activities.name`. Le test fige le comportement pour que personne ne
      // croie l'inverse en lisant la documentation de l'etape 6.
      const reponse = await request(serveur())
        .get(`${API_ROOT}/activities`)
        .query({ q: `zorglubb lent ${MARQUE}` })
        .set(alice.entetes)
        .expect(200);

      expect((reponse.body as PageActivites).total).toBe(0);
    });

    it('filtre par categorie, insensible a la casse', async () => {
      const reponse = await request(serveur())
        .get(`${API_ROOT}/activities`)
        .query({ category: CATEGORIE.toUpperCase() })
        .set(alice.entetes)
        .expect(200);

      const page = reponse.body as PageActivites;
      expect(page.items.map((a) => a.name).sort()).toEqual(
        [AVEC_MET, INTENSE, LEGERE, MODEREE].sort(),
      );
    });

    it('filtre par intensite', async () => {
      const reponse = await request(serveur())
        .get(`${API_ROOT}/activities`)
        // La marque seule : la recherche est un test de SOUS-CHAINE, et
        // « zorglub <marque> » n'est pas une sous-chaine de
        // « Zorglub rapide <marque> ».
        .query({ q: MARQUE, intensity: Intensity.High })
        .set(alice.entetes)
        .expect(200);

      expect((reponse.body as PageActivites).items.map((a) => a.name).sort()).toEqual(
        [AVEC_MET, INTENSE].sort(),
      );
    });

    it('trie par ordre alphabetique', async () => {
      const reponse = await request(serveur())
        .get(`${API_ROOT}/activities`)
        .query({ category: CATEGORIE })
        .set(alice.entetes)
        .expect(200);

      const noms = (reponse.body as PageActivites).items.map((a) => a.name);
      expect(noms).toEqual([...noms].sort((a, b) => a.localeCompare(b, 'fr')));
    });

    it('pagine en conservant le total', async () => {
      const reponse = await request(serveur())
        .get(`${API_ROOT}/activities`)
        .query({ category: CATEGORIE, limit: 2, offset: 0 })
        .set(alice.entetes)
        .expect(200);

      const page = reponse.body as PageActivites;
      expect(page.items).toHaveLength(2);
      expect(page.total).toBe(4);
      expect(page.limit).toBe(2);
    });

    it('renvoie le coefficient MET de la bande, en le DISANT', async () => {
      for (const [nom, intensite] of [
        [LEGERE, Intensity.Low],
        [MODEREE, Intensity.Moderate],
        [INTENSE, Intensity.High],
      ] as const) {
        const reponse = await request(serveur())
          .get(`${API_ROOT}/activities/${activite(nom)}`)
          .set(alice.entetes)
          .expect(200);

        const fiche = reponse.body as ReponseActivite;
        expect(fiche.intensity).toBe(intensite);
        expect(fiche.met).toBe(MET_PAR_INTENSITE[intensite]);
        // Le champ qui empeche de presenter un representant de bande comme une
        // valeur propre a l'activite.
        expect(fiche.metSource).toBe('intensity-band');
      }
    });

    it('renvoie le MET PROPRE de l activite quand le catalogue en porte un', async () => {
      const reponse = await request(serveur())
        .get(`${API_ROOT}/activities/${activite(AVEC_MET)}`)
        .set(alice.entetes)
        .expect(200);

      const fiche = reponse.body as ReponseActivite;
      expect(fiche.intensity).toBe(Intensity.High);
      expect(fiche.met).toBe(MET_PROPRE);
      expect(fiche.metSource).toBe('activity');
      // Et ce n'est pas le representant de la bande, sinon le test ne prouverait
      // rien.
      expect(fiche.met).not.toBe(MET_PAR_INTENSITE[Intensity.High]);
    });

    it('renvoie 404 pour une activite inexistante', async () => {
      await request(serveur())
        .get(`${API_ROOT}/activities/${randomUUID()}`)
        .set(alice.entetes)
        .expect(404);
    });

    it('renvoie 400 pour un identifiant mal forme', async () => {
      await request(serveur())
        .get(`${API_ROOT}/activities/pas-un-uuid`)
        .set(alice.entetes)
        .expect(400);
    });

    it('expose « categories » sans que le chemin soit pris pour un identifiant', async () => {
      // La route est declaree AVANT `:id`. Sans cet ordre, `ParseUUIDPipe`
      // repondrait 400 sur une route parfaitement valide.
      const reponse = await request(serveur())
        .get(`${API_ROOT}/activities/categories`)
        .set(alice.entetes)
        .expect(200);

      const categories = reponse.body as { name: string; activityCount: number }[];
      const notre = categories.find((c) => c.name === CATEGORIE);
      expect(notre?.activityCount).toBe(4);
    });

    it('le catalogue est le MEME pour deux comptes : c’est une donnee partagee', async () => {
      const [pourAlice, pourBob] = await Promise.all(
        [alice, bob].map(async (compte) =>
          request(serveur())
            .get(`${API_ROOT}/activities`)
            .query({ category: CATEGORIE })
            .set(compte.entetes)
            .expect(200),
        ),
      );

      expect((pourAlice?.body as PageActivites).items.map((a) => a.id)).toEqual(
        (pourBob?.body as PageActivites).items.map((a) => a.id),
      );
    });
  });

  describe('Seances — estimation des calories', () => {
    beforeEach(async () => {
      await effacerSeances(alice);
      await effacerPoids(alice);
    });

    it('laisse l’estimation VIDE quand aucun poids n’est connu', async () => {
      // §5.15 : aucune valeur par defaut n'est substituee. Un poids suppose
      // produirait un chiffre que l'utilisateur n'a aucun moyen de corriger.
      const seance = await creerSeance(alice, {
        activityId: activite(INTENSE),
        durationMinutes: 45,
        performedAt: '2026-12-01T06:00:00Z',
      });

      expect(seance.caloriesBurnedEstimated).toBeNull();
      expect(seance.estimationMethod).toBeNull();
    });

    it('applique MET x poids x heures, verifie par un calcul independant', async () => {
      await enregistrerPoids(alice, '70.00', '2026-12-01T07:00:00Z');

      const seance = await creerSeance(alice, {
        activityId: activite(INTENSE),
        durationMinutes: 45,
        performedAt: '2026-12-01T06:00:00Z',
      });

      expect(seance.caloriesBurnedEstimated).toBe(
        attendu(MET_PAR_INTENSITE[Intensity.High], 70, 45),
      );
      expect(seance.estimationMethod).toBe(METHODE_ESTIMATION);
    });

    it('donne trois estimations DIFFERENTES pour les trois bandes', async () => {
      await enregistrerPoids(alice, '70.00', '2026-12-01T07:00:00Z');

      const chiffres: string[] = [];
      for (const [nom, intensite] of [
        [LEGERE, Intensity.Low],
        [MODEREE, Intensity.Moderate],
        [INTENSE, Intensity.High],
      ] as const) {
        const seance = await creerSeance(alice, {
          activityId: activite(nom),
          durationMinutes: 60,
          performedAt: '2026-12-01T06:00:00Z',
        });
        expect(seance.caloriesBurnedEstimated).toBe(attendu(MET_PAR_INTENSITE[intensite], 70, 60));
        chiffres.push(seance.caloriesBurnedEstimated ?? '');
      }

      // Trois valeurs distinctes : une formule qui ignorerait l'intensite
      // passerait les tests precedents un par un, mais pas celui-ci.
      expect(new Set(chiffres).size).toBe(3);
    });

    it('renvoie une CHAINE et non un nombre (D-012)', async () => {
      await enregistrerPoids(alice, '62.50', '2026-12-01T07:00:00Z');

      const seance = await creerSeance(alice, {
        activityId: activite(MODEREE),
        durationMinutes: 45,
        performedAt: '2026-12-01T06:00:00Z',
      });

      expect(typeof seance.caloriesBurnedEstimated).toBe('string');
      // Deux decimales toujours presentes : « 210.94 » et jamais « 210.9375 »
      // ni « 210.94000 ».
      expect(seance.caloriesBurnedEstimated).toMatch(/^\d+\.\d{2}$/);
    });

    it('retient le releve LE PLUS PROCHE de la seance, pas le plus recent', async () => {
      await enregistrerPoids(alice, '60.00', '2026-03-01T07:00:00Z');
      await enregistrerPoids(alice, '80.00', '2026-12-01T07:00:00Z');

      const enMars = await creerSeance(alice, {
        activityId: activite(INTENSE),
        durationMinutes: 60,
        performedAt: '2026-03-05T06:00:00Z',
      });
      const enDecembre = await creerSeance(alice, {
        activityId: activite(INTENSE),
        durationMinutes: 60,
        performedAt: '2026-12-02T06:00:00Z',
      });

      expect(enMars.caloriesBurnedEstimated).toBe(
        attendu(MET_PAR_INTENSITE[Intensity.High], 60, 60),
      );
      expect(enDecembre.caloriesBurnedEstimated).toBe(
        attendu(MET_PAR_INTENSITE[Intensity.High], 80, 60),
      );
    });

    it('estime une seance ANTERIEURE au premier releve, par le plus proche', async () => {
      // La regle « dernier releve anterieur a la seance » aurait rendu NULL
      // ici - c'est-a-dire dans le cas le plus courant : un compte neuf qui
      // saisit ses seances de la semaine passee.
      await enregistrerPoids(alice, '75.00', '2026-12-01T07:00:00Z');

      const seance = await creerSeance(alice, {
        activityId: activite(MODEREE),
        durationMinutes: 30,
        performedAt: '2026-11-20T06:00:00Z',
      });

      expect(seance.caloriesBurnedEstimated).toBe(
        attendu(MET_PAR_INTENSITE[Intensity.Moderate], 75, 30),
      );
    });

    it('n’utilise JAMAIS le poids d’un autre compte', async () => {
      // Le §9 vaut aussi pour une donnee qui ne fait que servir a un calcul :
      // une estimation derivee du poids d'autrui serait une fuite indirecte.
      await effacerPoids(bob);
      await enregistrerPoids(bob, '120.00', '2026-12-01T07:00:00Z');

      const seance = await creerSeance(alice, {
        activityId: activite(INTENSE),
        durationMinutes: 60,
        performedAt: '2026-12-01T06:00:00Z',
      });

      expect(seance.caloriesBurnedEstimated).toBeNull();
      await effacerPoids(bob);
    });

    it('n’ecrit jamais une estimation negative', async () => {
      await enregistrerPoids(alice, '20.00', '2026-12-01T07:00:00Z');

      const seance = await creerSeance(alice, {
        activityId: activite(LEGERE),
        durationMinutes: 1,
        performedAt: '2026-12-01T06:00:00Z',
      });

      expect(Number(seance.caloriesBurnedEstimated)).toBeGreaterThan(0);
    });

    it('le MET PROPRE a l activite remplace le representant de sa bande', async () => {
      await enregistrerPoids(alice, '70.00', '2026-12-01T07:00:00Z');

      const bande = await creerSeance(alice, {
        activityId: activite(INTENSE),
        durationMinutes: 60,
        performedAt: '2026-12-01T06:00:00Z',
      });
      const propre = await creerSeance(alice, {
        activityId: activite(AVEC_MET),
        durationMinutes: 60,
        performedAt: '2026-12-01T06:00:00Z',
      });

      // Les deux activites sont dans la MEME bande `high` et la seance a la
      // meme duree : seul le MET de la fiche peut expliquer l'ecart.
      expect(bande.caloriesBurnedEstimated).toBe(
        attendu(MET_PAR_INTENSITE[Intensity.High], 70, 60),
      );
      expect(propre.caloriesBurnedEstimated).toBe(attendu(MET_PROPRE, 70, 60));
      expect(propre.caloriesBurnedEstimated).not.toBe(bande.caloriesBurnedEstimated);
    });

    it('renvoie le POIDS AYANT SERVI au calcul, et il produit bien le chiffre', async () => {
      await enregistrerPoids(alice, '68.50', '2026-12-01T07:00:00Z');

      const seance = await creerSeance(alice, {
        activityId: activite(AVEC_MET),
        durationMinutes: 30,
        performedAt: '2026-12-01T06:00:00Z',
      });

      expect(seance.weightKgUsed).toBe('68.50');

      // La verification qui donne son sens au champ : le poids renvoye,
      // la duree renvoyee et le MET de la fiche redonnent EXACTEMENT le chiffre
      // renvoye. C'est ce qu'un client peut montrer a l'utilisateur.
      expect(seance.caloriesBurnedEstimated).toBe(
        attendu(MET_PROPRE, 68.5, seance.durationMinutes),
      );
    });

    it('le poids retenu reste FIGE quand un releve plus proche arrive ensuite', async () => {
      await enregistrerPoids(alice, '70.00', '2026-12-01T07:00:00Z');

      const seance = await creerSeance(alice, {
        activityId: activite(INTENSE),
        durationMinutes: 60,
        performedAt: '2026-12-01T06:00:00Z',
      });

      // Un releve a la MINUTE de la seance : il serait desormais le plus
      // proche dans le temps.
      await enregistrerPoids(alice, '60.00', '2026-12-01T06:00:00Z');

      const relue = await request(serveur())
        .get(`${API_ROOT}/activity-sessions/${seance.id}`)
        .set(alice.entetes)
        .expect(200);
      const corps = relue.body as ReponseSeance;

      // Ni le chiffre ni son explication ne bougent. C'etait le defaut de la
      // premiere version : le poids etait RELU, donc la lecture annoncait
      // « 490 kcal pour 60 kg » alors que 60 kg donne 420.
      expect(corps.caloriesBurnedEstimated).toBe(seance.caloriesBurnedEstimated);
      expect(corps.weightKgUsed).toBe('70.00');
    });

    it('le poids utilise est absent EXACTEMENT quand l estimation est absente', async () => {
      const seance = await creerSeance(alice, {
        activityId: activite(INTENSE),
        durationMinutes: 45,
        performedAt: '2026-12-01T06:00:00Z',
      });

      expect(seance.caloriesBurnedEstimated).toBeNull();
      expect(seance.weightKgUsed).toBeNull();
    });

    it('tient la borne haute sans faire deborder la colonne', async () => {
      // `numeric(8,2)` plafonne a 999999.99. Le pire cas autorise par les deux
      // CHECK - 24 heures a 500 kg - doit passer, sinon la creation echouerait
      // par une erreur 500 sur une saisie pourtant valide.
      await enregistrerPoids(alice, '500.00', '2026-12-01T07:00:00Z');

      const seance = await creerSeance(alice, {
        activityId: activite(INTENSE),
        durationMinutes: 1440,
        performedAt: '2026-12-01T06:00:00Z',
      });

      expect(seance.caloriesBurnedEstimated).toBe(
        attendu(MET_PAR_INTENSITE[Intensity.High], 500, 1440),
      );
    });
  });

  describe('Seances — creation et validation', () => {
    beforeEach(async () => {
      await effacerSeances(alice);
    });

    it('exige un jeton', async () => {
      await request(serveur())
        .post(`${API_ROOT}/activity-sessions`)
        .send({
          activityId: activite(LEGERE),
          durationMinutes: 30,
          performedAt: '2026-12-01T06:00:00Z',
        })
        .expect(401);
    });

    it('REFUSE un chiffre de calories envoye par le client', async () => {
      const reponse = await request(serveur())
        .post(`${API_ROOT}/activity-sessions`)
        .set(alice.entetes)
        .send({
          activityId: activite(LEGERE),
          durationMinutes: 30,
          performedAt: '2026-12-01T06:00:00Z',
          caloriesBurnedEstimated: '99999.00',
        })
        .expect(400);

      expect(JSON.stringify(reponse.body)).toContain('caloriesBurnedEstimated');
    });

    it('renvoie 404 pour une activite absente du catalogue', async () => {
      // 404 et non 500 : l'insertion ne produit aucune ligne quand la jointure
      // sur le catalogue ne trouve rien, au lieu de violer la cle etrangere.
      await request(serveur())
        .post(`${API_ROOT}/activity-sessions`)
        .set(alice.entetes)
        .send({
          activityId: randomUUID(),
          durationMinutes: 30,
          performedAt: '2026-12-01T06:00:00Z',
        })
        .expect(404);
    });

    it('refuse un instant dans le futur', async () => {
      const demain = new Date(Date.now() + 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

      const reponse = await request(serveur())
        .post(`${API_ROOT}/activity-sessions`)
        .set(alice.entetes)
        .send({ activityId: activite(LEGERE), durationMinutes: 30, performedAt: demain })
        .expect(400);

      expect(JSON.stringify(reponse.body)).toContain('futur');
    });

    it('accepte un instant tout juste passe, malgre la derive d’horloge', async () => {
      const maintenant = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

      await creerSeance(alice, {
        activityId: activite(LEGERE),
        durationMinutes: 30,
        performedAt: maintenant,
      });
    });

    it.each([
      ['2026-02-30T06:00:00Z', 'le 30 fevrier'],
      ['2026-02-29T06:00:00Z', 'le 29 fevrier d’une annee non bissextile'],
      ['2026-04-31T06:00:00Z', 'le 31 avril'],
    ])('refuse %s (%s), que new Date REPORTE en silence', async (instant) => {
      // `new Date('2026-02-30T06:00:00Z')` rend 2026-03-02 sans lever. Une
      // premiere version du controle comparait la date reconstruite a une date
      // recalculee par `Date.UTC`, qui applique le MEME report : les deux
      // concordaient toujours et le controle ne detectait rien. C'est l'essai
      // reel qui l'a montre, avec un code 201.
      const reponse = await request(serveur())
        .post(`${API_ROOT}/activity-sessions`)
        .set(alice.entetes)
        .send({ activityId: activite(LEGERE), durationMinutes: 30, performedAt: instant })
        .expect(400);

      expect(JSON.stringify(reponse.body)).toContain("n'existe pas");
    });

    it('accepte un decalage qui franchit minuit', async () => {
      const seance = await creerSeance(alice, {
        activityId: activite(LEGERE),
        durationMinutes: 30,
        performedAt: '2026-12-01T23:00:00-05:00',
      });

      // 23 h a -05:00, c'est 4 h UTC le LENDEMAIN. La colonne est un
      // `timestamptz` : elle enregistre l'instant, pas la date ecrite.
      expect(seance.performedAt).toBe('2026-12-02T04:00:00.000Z');
    });

    it.each(['2026-12-01T25:00:00Z', '2026-12-01T12:99:00Z', '2026-12-01T23:59:60Z'])(
      'refuse %s : une heure hors bornes passe le format mais pas l’instant',
      async (instant) => {
        // Le format du DTO n'impose que deux chiffres par composante : « 25 »
        // et « 99 » le respectent. C'est le service qui les refuse, par la
        // verification de validite de la date construite.
        await request(serveur())
          .post(`${API_ROOT}/activity-sessions`)
          .set(alice.entetes)
          .send({ activityId: activite(LEGERE), durationMinutes: 30, performedAt: instant })
          .expect(400);
      },
    );

    it('accepte 24:00:00, qui designe la fin de journee en ISO-8601', async () => {
      // Node le ramene au lendemain 00:00, ce qui est l'instant correct. Ce
      // n'est pas un report fautif comme le 30 fevrier : c'est la notation
      // normalisee de minuit en fin de journee.
      const seance = await creerSeance(alice, {
        activityId: activite(LEGERE),
        durationMinutes: 30,
        performedAt: '2026-12-01T24:00:00Z',
      });

      expect(seance.performedAt).toBe('2026-12-02T00:00:00.000Z');
    });

    it('refuse un instant sans decalage', async () => {
      await request(serveur())
        .post(`${API_ROOT}/activity-sessions`)
        .set(alice.entetes)
        .send({
          activityId: activite(LEGERE),
          durationMinutes: 30,
          performedAt: '2026-12-01T06:00:00',
        })
        .expect(400);
    });

    it('refuse un instant anterieur a 1900', async () => {
      await request(serveur())
        .post(`${API_ROOT}/activity-sessions`)
        .set(alice.entetes)
        .send({
          activityId: activite(LEGERE),
          durationMinutes: 30,
          performedAt: '1899-06-01T06:00:00Z',
        })
        .expect(400);
    });

    it.each([0, -5, 1441, 45.5])('refuse une duree de %s minutes', async (duree) => {
      await request(serveur())
        .post(`${API_ROOT}/activity-sessions`)
        .set(alice.entetes)
        .send({
          activityId: activite(LEGERE),
          durationMinutes: duree,
          performedAt: '2026-12-01T06:00:00Z',
        })
        .expect(400);
    });

    it('conserve les notes telles quelles', async () => {
      const seance = await creerSeance(alice, {
        activityId: activite(LEGERE),
        durationMinutes: 30,
        performedAt: '2026-12-01T06:00:00Z',
        notes: 'Parcours du bord de lagune, 3 tours.',
      });

      expect(seance.notes).toBe('Parcours du bord de lagune, 3 tours.');
    });

    it('inclut l’activite dans la reponse, et non son seul identifiant', async () => {
      const seance = await creerSeance(alice, {
        activityId: activite(MODEREE),
        durationMinutes: 30,
        performedAt: '2026-12-01T06:00:00Z',
      });

      expect(seance.activity).toEqual({
        id: activite(MODEREE),
        name: MODEREE,
        category: CATEGORIE,
        intensity: Intensity.Moderate,
      });
    });
  });

  describe('Seances — historique', () => {
    beforeEach(async () => {
      await effacerSeances(alice);
      await effacerPoids(alice);
      await enregistrerPoids(alice, '70.00', '2026-06-15T07:00:00Z');

      for (const [nom, instant] of [
        [LEGERE, '2026-03-05T06:00:00Z'],
        [MODEREE, '2026-07-10T06:00:00Z'],
        [INTENSE, '2026-11-20T06:00:00Z'],
      ] as const) {
        await creerSeance(alice, {
          activityId: activite(nom),
          durationMinutes: 30,
          performedAt: instant,
        });
      }
    });

    async function historique(criteres: Record<string, unknown> = {}): Promise<PageSeances> {
      const reponse = await request(serveur())
        .get(`${API_ROOT}/activity-sessions`)
        .query(criteres)
        .set(alice.entetes)
        .expect(200);

      return reponse.body as PageSeances;
    }

    it('trie de la plus recente a la plus ancienne', async () => {
      const page = await historique();

      expect(page.items.map((s) => s.performedAt.slice(0, 10))).toEqual([
        '2026-11-20',
        '2026-07-10',
        '2026-03-05',
      ]);
    });

    it('filtre par borne basse, incluse', async () => {
      expect((await historique({ from: '2026-07-10T06:00:00Z' })).total).toBe(2);
    });

    it('filtre par borne haute, incluse', async () => {
      expect((await historique({ to: '2026-07-10T06:00:00Z' })).total).toBe(2);
    });

    it('filtre par intervalle', async () => {
      const page = await historique({
        from: '2026-04-01T00:00:00Z',
        to: '2026-10-01T00:00:00Z',
      });

      expect(page.items.map((s) => s.activity.name)).toEqual([MODEREE]);
    });

    it('compare les bornes comme des INSTANTS, pas comme des chaines', async () => {
      // `2026-07-10T08:00:00+03:00` vaut 05:00 UTC, donc AVANT la seance de
      // 06:00 UTC. Compare comme une chaine, il paraitrait posterieur.
      const page = await historique({ from: '2026-07-10T08:00:00+03:00' });

      expect(page.total).toBe(2);
    });

    it('filtre par activite', async () => {
      const page = await historique({ activityId: activite(INTENSE) });

      expect(page.items.map((s) => s.activity.name)).toEqual([INTENSE]);
    });

    it('refuse un intervalle vide', async () => {
      await request(serveur())
        .get(`${API_ROOT}/activity-sessions`)
        .query({ from: '2026-12-01T00:00:00Z', to: '2026-01-01T00:00:00Z' })
        .set(alice.entetes)
        .expect(400);
    });

    it('refuse une borne dont la date n’existe pas, SEULE comme en paire', async () => {
      // Sans verification separee de chaque borne, `from` seul atteindrait
      // PostgreSQL et produirait une erreur 22008, donc un 500.
      for (const criteres of [
        { from: '2026-02-30T00:00:00Z' },
        { to: '2026-04-31T00:00:00Z' },
        { from: '2026-02-30T00:00:00Z', to: '2026-12-01T00:00:00Z' },
      ]) {
        await request(serveur())
          .get(`${API_ROOT}/activity-sessions`)
          .query(criteres)
          .set(alice.entetes)
          .expect(400);
      }
    });

    it('autorise une borne dans le futur : « jusqu’a » est legitime', async () => {
      const page = await historique({ to: '2030-01-01T00:00:00Z' });

      expect(page.total).toBe(3);
    });

    it('pagine en conservant le total', async () => {
      const page = await historique({ limit: 2 });

      expect(page.items).toHaveLength(2);
      expect(page.total).toBe(3);
    });

    it('renvoie un total de zero, et non une erreur, quand rien ne correspond', async () => {
      const page = await historique({ from: '2027-01-01T00:00:00Z', to: '2027-02-01T00:00:00Z' });

      expect(page.items).toHaveLength(0);
      expect(page.total).toBe(0);
    });

    it('refuse un critere inconnu', async () => {
      await request(serveur())
        .get(`${API_ROOT}/activity-sessions`)
        .query({ couleur: 'bleu' })
        .set(alice.entetes)
        .expect(400);
    });
  });

  describe('Seances — modification', () => {
    let seance: ReponseSeance;

    beforeEach(async () => {
      await effacerSeances(alice);
      await effacerPoids(alice);
      await enregistrerPoids(alice, '70.00', '2026-12-01T07:00:00Z');

      seance = await creerSeance(alice, {
        activityId: activite(INTENSE),
        durationMinutes: 30,
        performedAt: '2026-12-01T06:00:00Z',
        notes: 'version 1',
      });
    });

    async function modifier(
      corps: Record<string, unknown>,
      attenduCode = 200,
    ): Promise<ReponseSeance> {
      const reponse = await request(serveur())
        .patch(`${API_ROOT}/activity-sessions/${seance.id}`)
        .set(alice.entetes)
        .send(corps)
        .expect(attenduCode);

      return reponse.body as ReponseSeance;
    }

    it('RELANCE l’estimation quand la duree change', async () => {
      const apres = await modifier({ durationMinutes: 60 });

      expect(apres.caloriesBurnedEstimated).toBe(
        attendu(MET_PAR_INTENSITE[Intensity.High], 70, 60),
      );
    });

    it('RELANCE l’estimation quand l’activite change', async () => {
      const apres = await modifier({ activityId: activite(LEGERE) });

      expect(apres.activity.name).toBe(LEGERE);
      expect(apres.caloriesBurnedEstimated).toBe(attendu(MET_PAR_INTENSITE[Intensity.Low], 70, 30));
    });

    it('RELANCE l’estimation quand l’instant change, donc le poids retenu', async () => {
      await enregistrerPoids(alice, '50.00', '2026-03-01T07:00:00Z');

      const apres = await modifier({ performedAt: '2026-03-02T06:00:00Z' });

      expect(apres.caloriesBurnedEstimated).toBe(
        attendu(MET_PAR_INTENSITE[Intensity.High], 50, 30),
      );
    });

    it('ne touche PAS a l’estimation quand seules les notes changent', async () => {
      // Relancer ferait bouger le chiffre d'une seance ancienne simplement
      // parce que l'utilisateur a corrige une faute de frappe.
      await enregistrerPoids(alice, '95.00', '2026-12-01T06:30:00Z');

      const apres = await modifier({ notes: 'version 2' });

      expect(apres.notes).toBe('version 2');
      expect(apres.caloriesBurnedEstimated).toBe(seance.caloriesBurnedEstimated);
    });

    it('comble une estimation restee vide', async () => {
      // Une seance creee sans poids connu garde `null`. Il n'y a pas de
      // rattrapage automatique - voir la section E - mais un PATCH la comble.
      await effacerPoids(alice);
      const sansPoids = await creerSeance(alice, {
        activityId: activite(MODEREE),
        durationMinutes: 30,
        performedAt: '2026-12-01T06:00:00Z',
      });
      expect(sansPoids.caloriesBurnedEstimated).toBeNull();

      await enregistrerPoids(alice, '70.00', '2026-12-01T07:00:00Z');
      const reponse = await request(serveur())
        .patch(`${API_ROOT}/activity-sessions/${sansPoids.id}`)
        .set(alice.entetes)
        .send({ durationMinutes: 30 })
        .expect(200);

      expect((reponse.body as ReponseSeance).caloriesBurnedEstimated).toBe(
        attendu(MET_PAR_INTENSITE[Intensity.Moderate], 70, 30),
      );
    });

    it('conserve les champs absents', async () => {
      const apres = await modifier({ durationMinutes: 60 });

      expect(apres.notes).toBe('version 1');
      expect(apres.performedAt).toBe(seance.performedAt);
      expect(apres.activity.id).toBe(activite(INTENSE));
    });

    it('efface les notes avec une chaine vide', async () => {
      expect((await modifier({ notes: '' })).notes).toBeNull();
    });

    it('accepte un corps vide sans rien changer', async () => {
      const apres = await modifier({});

      expect(apres).toEqual(seance);
    });

    it('REFUSE un chiffre de calories en modification', async () => {
      await modifier({ caloriesBurnedEstimated: '99999.00' }, 400);
    });

    it('renvoie 404 vers une activite inexistante, sans rien modifier', async () => {
      await modifier({ activityId: randomUUID(), durationMinutes: 99 }, 404);

      const relue = await request(serveur())
        .get(`${API_ROOT}/activity-sessions/${seance.id}`)
        .set(alice.entetes)
        .expect(200);

      expect((relue.body as ReponseSeance).durationMinutes).toBe(30);
    });

    it('refuse un instant futur en modification', async () => {
      const demain = new Date(Date.now() + 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
      await modifier({ performedAt: demain }, 400);
    });
  });

  describe('Seances — suppression', () => {
    it('supprime reellement, puis renvoie 404', async () => {
      const seance = await creerSeance(alice, {
        activityId: activite(LEGERE),
        durationMinutes: 30,
        performedAt: '2026-12-01T06:00:00Z',
      });

      await request(serveur())
        .delete(`${API_ROOT}/activity-sessions/${seance.id}`)
        .set(alice.entetes)
        .expect(204);

      await request(serveur())
        .delete(`${API_ROOT}/activity-sessions/${seance.id}`)
        .set(alice.entetes)
        .expect(404);

      const lignes = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM activity_sessions WHERE id = $1`,
        [seance.id],
      );
      expect(lignes).toHaveLength(0);
    });

    it('renvoie 404 pour une seance inexistante', async () => {
      await request(serveur())
        .delete(`${API_ROOT}/activity-sessions/${randomUUID()}`)
        .set(alice.entetes)
        .expect(404);
    });
  });

  describe('Cloisonnement entre comptes (§9)', () => {
    let deAlice: ReponseSeance;

    beforeEach(async () => {
      await effacerSeances(alice);
      await effacerSeances(bob);
      deAlice = await creerSeance(alice, {
        activityId: activite(LEGERE),
        durationMinutes: 30,
        performedAt: '2026-12-01T06:00:00Z',
        notes: 'note privee d’Alice',
      });
    });

    it('renvoie 404 — et non 403 — a Bob sur la seance d’Alice', async () => {
      // Un 403 confirmerait au demandeur que l'identifiant existe, ce qui est
      // deja une information qu'il ne doit pas obtenir.
      const lecture = await request(serveur())
        .get(`${API_ROOT}/activity-sessions/${deAlice.id}`)
        .set(bob.entetes)
        .expect(404);

      expect(JSON.stringify(lecture.body)).not.toContain('Alice');
    });

    it('interdit a Bob de modifier la seance d’Alice', async () => {
      await request(serveur())
        .patch(`${API_ROOT}/activity-sessions/${deAlice.id}`)
        .set(bob.entetes)
        .send({ durationMinutes: 999 })
        .expect(404);

      const relue = await request(serveur())
        .get(`${API_ROOT}/activity-sessions/${deAlice.id}`)
        .set(alice.entetes)
        .expect(200);
      expect((relue.body as ReponseSeance).durationMinutes).toBe(30);
    });

    it('interdit a Bob de supprimer la seance d’Alice', async () => {
      await request(serveur())
        .delete(`${API_ROOT}/activity-sessions/${deAlice.id}`)
        .set(bob.entetes)
        .expect(404);

      const lignes = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM activity_sessions WHERE id = $1`,
        [deAlice.id],
      );
      expect(lignes).toHaveLength(1);
    });

    it('ne montre jamais la seance d’Alice dans l’historique de Bob', async () => {
      const page = await request(serveur())
        .get(`${API_ROOT}/activity-sessions`)
        .set(bob.entetes)
        .expect(200);

      expect((page.body as PageSeances).total).toBe(0);
    });

    it('ne laisse pas Bob filtrer par identifiant d’utilisateur', async () => {
      await request(serveur())
        .get(`${API_ROOT}/activity-sessions`)
        .query({ userId: alice.id })
        .set(bob.entetes)
        .expect(400);
    });
  });

  describe('Integrite du schema', () => {
    it('refuse de supprimer une activite encore referencee (RESTRICT)', async () => {
      // Supprimer une activite du catalogue ne doit pas trouer l'historique
      // d'un utilisateur. Meme regle que `food_items` vers `meal_items`.
      await effacerSeances(alice);
      await creerSeance(alice, {
        activityId: activite(MODEREE),
        durationMinutes: 30,
        performedAt: '2026-12-01T06:00:00Z',
      });

      await expect(
        dataSource.query(`DELETE FROM activities WHERE id = $1`, [activite(MODEREE)]),
      ).rejects.toThrow(/RESTRICT|fk_activity_sessions_activity/);
    });

    it('declare bien CASCADE vers le compte et RESTRICT vers le catalogue', async () => {
      // Verification du CATALOGUE SYSTEME et non du comportement, parce que le
      // comportement n'est pas exercable - voir le test suivant. `c` =
      // CASCADE, `r` = RESTRICT.
      const regles = await dataSource.query<{ conname: string; confdeltype: string }[]>(
        `SELECT conname, confdeltype FROM pg_constraint
          WHERE conrelid = 'activity_sessions'::regclass AND contype = 'f'
          ORDER BY conname`,
      );

      expect(regles).toEqual([
        { conname: 'fk_activity_sessions_activity', confdeltype: 'r' },
        { conname: 'fk_activity_sessions_user', confdeltype: 'c' },
      ]);
    });

    it('CONSTAT : aucun compte ayant consenti ne peut etre supprime', async () => {
      // Ce test ne verifie pas une fonctionnalite de l'etape 9 : il fige un
      // constat fait en mesurant, et qui doit etre tranche.
      //
      // Le CASCADE vers `activity_sessions` est correctement declare, mais il
      // ne peut pas s'exercer : supprimer un compte entraine la suppression de
      // ses lignes de `user_consents`, et le declencheur « ajout seul » de
      // l'etape 5 la refuse. Or l'inscription EXIGE les deux consentements,
      // donc tout compte en possede.
      //
      // Consequence : il n'existe aujourd'hui aucun moyen - ni par l'API, qui
      // n'a pas de route d'effacement, ni en SQL - de supprimer un compte. Le
      // jour ou cette route existera, elle devra soit exempter la cascade du
      // declencheur, soit anonymiser au lieu de supprimer. Voir la section E du
      // rapport de l'etape 9.
      const jetable = await creerCompte('jetable.activites');
      await creerSeance(jetable, {
        activityId: activite(LEGERE),
        durationMinutes: 30,
        performedAt: '2026-12-01T06:00:00Z',
      });

      await expect(
        dataSource.query(`DELETE FROM users WHERE id = $1`, [jetable.id]),
      ).rejects.toThrow(/ajout seul/);

      // La seance est donc toujours la, avec son compte.
      const restantes = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM activity_sessions WHERE user_id = $1`,
        [jetable.id],
      );
      expect(restantes).toHaveLength(1);

      await effacerSeances(jetable);
    });

    it('la base refuse une duree hors bornes, meme en contournant l’API', async () => {
      // Le DTO est le premier rempart, le CHECK est le dernier. Les deux
      // doivent tenir : une insertion par un autre chemin - un import, une
      // migration - ne passe pas par la validation applicative.
      for (const duree of [0, 1441]) {
        await expect(
          dataSource.query(
            `INSERT INTO activity_sessions (user_id, activity_id, duration_minutes, performed_at)
                  VALUES ($1, $2, $3, now())`,
            [alice.id, activite(LEGERE), duree],
          ),
        ).rejects.toThrow(/ck_activity_sessions_duration/);
      }
    });

    it('la base refuse une estimation negative', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO activity_sessions
             (user_id, activity_id, duration_minutes, calories_burned_estimated, performed_at)
                VALUES ($1, $2, 30, -1, now())`,
          [alice.id, activite(LEGERE)],
        ),
      ).rejects.toThrow(/ck_activity_sessions_calories/);
    });

    it('n’a cree AUCUNE table : les deux existent depuis l’etape 3', async () => {
      // Le compte est passe de 21 a 23 et les migrations de 3 a 4 avec la
      // correction des allergenes (2026-12-10) : ces tests continuent de dire
      // que CETTE etape-la n'a rien ajoute, en comparant au nouveau total.
      const lignes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name NOT LIKE 'typeorm%'`,
      );
      expect(Number(lignes[0]?.n)).toBe(23);
    });
  });
});
