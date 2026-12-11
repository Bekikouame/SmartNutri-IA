import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { DataSource } from 'typeorm';

import {
  CatalogueImportService,
  type CatalogueAImporter,
} from '../src/modules/food/catalogue-import.service.js';
import { MealType } from '../src/modules/meals/meals.enums.js';
import { AllergySeverity } from '../src/modules/users/users.enums.js';
import { API_ROOT, createTestApp } from './create-test-app.js';

/**
 * Alertes d'allergène : la correction du défaut de conception.
 *
 * ## LE DÉFAUT QUE CETTE SUITE VERROUILLE
 *
 * L'alerte se faisait sur le **nom** de l'aliment, par similarité trigramme.
 * Mesuré en SQL sur le catalogue réel :
 *
 *     word_similarity('lait', 'riz au lait')            = 1,000
 *     word_similarity('lait', 'creme fraiche epaisse')  = 0,000
 *
 * Une crème fraîche contient du lait, et aucune alerte ne se déclenchait. Ce
 * n'était pas un bug : l'information n'existait pas en base.
 *
 * Le test central ci-dessous est l'inverse exact de celui que l'étape 8 avait
 * écrit pour documenter la limite : **la crème fraîche déclenche désormais
 * l'alerte au lait**, par sa composition.
 *
 * ## RIEN N'EST SIMULÉ
 *
 * Le catalogue d'essai est importé par le **vrai** service d'import, avec sa
 * composition. Les allergies sont déclarées par la **vraie** route de
 * l'étape 5. Les repas et les analyses passent par les routes des étapes 7
 * et 8. Les alertes sont calculées par la vraie requête SQL.
 *
 * ## CE QUI EST VÉRIFIÉ EN PRIORITÉ
 *
 * Pas seulement que l'alerte se déclenche — mais qu'**aucune fausse
 * assurance** n'est jamais donnée. Une fiche dont la composition n'a pas été
 * renseignée répond « inconnue », jamais « aucun allergène ». C'est le §9 :
 * « Une simple détection visuelle ne suffit jamais à confirmer l'absence
 * d'allergènes. »
 */
describe('Alertes d’allergène (bout en bout) — correction', () => {
  let app: INestApplication;
  let moduleRef: TestingModule;
  let dataSource: DataSource;

  const MARQUE = randomUUID().slice(0, 8);
  const SOURCE = `essai-allergenes-${MARQUE}`;
  const CATEGORIE = `Categorie allergenes ${MARQUE}`;

  /** Le cas emblématique : son nom ne porte pas « lait ». */
  const CREME = `Creme fraiche epaisse ${MARQUE}`;
  /** Composition renseignée, et aucun allergène déclaré. */
  const RIZ = `Riz blanc verifie ${MARQUE}`;
  /** Composition JAMAIS renseignée. */
  const INCONNU = `Plat mystere ${MARQUE}`;
  /** Traces seulement. */
  const CHOCOLAT = `Chocolat noir ${MARQUE}`;
  /** Le nom porte l'allergène, mais la composition ne le déclare pas. */
  const RIZ_AU_LAIT = `Riz au lait ${MARQUE}`;
  /** Deux allergènes, de deux niveaux différents : sert à éprouver l'ordre. */
  const MIXTE = `Gateau mixte ${MARQUE}`;
  /**
   * Allergène déclaré, mais composition NON vérifiée.
   *
   * Le cas de loin le plus fréquent dans un import Open Food Facts réel : la
   * source déduit les allergènes du texte des ingrédients, et ce texte est
   * souvent incomplet. La fiche doit alors alerter — l'allergène est bien
   * déclaré — sans pour autant prétendre que sa composition est connue.
   */
  const PARTIEL = `Plat partiellement renseigne ${MARQUE}`;

  const VALEURS = {
    caloriesPer100g: '100.00',
    proteinsPer100g: '10.00',
    carbohydratesPer100g: '20.00',
    fatsPer100g: '5.00',
    fiberPer100g: '2.50',
  };

  const CATALOGUE: CatalogueAImporter = {
    categories: [{ name: CATEGORIE, description: 'Jeu d’essai de la correction.' }],
    items: [
      {
        name: CREME,
        categoryName: CATEGORIE,
        source: SOURCE,
        ...VALEURS,
        allergens: [{ code: 'milk', presence: 'contains' }],
        allergensReviewed: true,
      },
      {
        name: RIZ,
        categoryName: CATEGORIE,
        source: SOURCE,
        ...VALEURS,
        allergens: [],
        allergensReviewed: true,
      },
      {
        // Aucun champ `allergens`, aucun `allergensReviewed` : la composition
        // doit rester INCONNUE.
        name: INCONNU,
        categoryName: CATEGORIE,
        source: SOURCE,
        ...VALEURS,
      },
      {
        name: CHOCOLAT,
        categoryName: CATEGORIE,
        source: SOURCE,
        ...VALEURS,
        allergens: [{ code: 'milk', presence: 'may_contain' }],
        allergensReviewed: true,
      },
      {
        name: RIZ_AU_LAIT,
        categoryName: CATEGORIE,
        source: SOURCE,
        ...VALEURS,
        allergens: [],
        allergensReviewed: true,
      },
      {
        name: MIXTE,
        categoryName: CATEGORIE,
        source: SOURCE,
        ...VALEURS,
        allergens: [
          { code: 'gluten', presence: 'may_contain' },
          { code: 'milk', presence: 'contains' },
        ],
        allergensReviewed: true,
      },
      {
        name: PARTIEL,
        categoryName: CATEGORIE,
        source: SOURCE,
        ...VALEURS,
        allergens: [{ code: 'milk', presence: 'contains' }],
        allergensReviewed: false,
      },
    ],
  };

  interface Compte {
    readonly id: string;
    readonly entetes: { Authorization: string };
  }

  interface Alerte {
    readonly declaredAs: string;
    readonly severity: AllergySeverity;
    readonly origin: 'composition' | 'name';
    readonly allergenCode: string | null;
    readonly allergenLabel: string | null;
    readonly presence: 'contains' | 'may_contain' | null;
    readonly source: string | null;
  }

  interface FicheLue {
    readonly id: string;
    readonly name: string;
    readonly allergens: {
      readonly compositionStatus: 'reviewed' | 'unknown';
      readonly reviewedAt: string | null;
      readonly allergens: readonly { code: string; presence: string; source: string }[];
    };
    readonly allergenAlerts: readonly Alerte[];
  }

  const fiches = new Map<string, string>();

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

  /** Déclare une allergie par la vraie route de l'étape 5. */
  async function declarer(
    compte: Compte,
    nom: string,
    severity: AllergySeverity = AllergySeverity.Severe,
  ): Promise<{ allergenCode: string | null }> {
    const reponse = await request(serveur())
      .post(`${API_ROOT}/users/me/allergies`)
      .set(compte.entetes)
      .send({ allergyName: nom, severity })
      .expect(201);

    return reponse.body as { allergenCode: string | null };
  }

  async function lireFiche(compte: Compte, nom: string): Promise<FicheLue> {
    const id = fiches.get(nom);
    if (id === undefined) {
      throw new Error(`Fiche d’essai « ${nom} » absente du catalogue importé.`);
    }

    const reponse = await request(serveur())
      .get(`${API_ROOT}/food/items/${id}`)
      .set(compte.entetes)
      .expect(200);

    return reponse.body as FicheLue;
  }

  /** Ajoute un aliment à un repas neuf, et renvoie la ligne créée. */
  async function ajouterAUnRepas(
    compte: Compte,
    nom: string,
  ): Promise<{ allergenAlerts: Alerte[]; allergenCompositionStatus: string }> {
    const repas = await request(serveur())
      .post(`${API_ROOT}/meals`)
      .set(compte.entetes)
      .send({ mealType: MealType.Lunch, mealDate: new Date().toISOString().slice(0, 10) })
      .expect(201);

    const reponse = await request(serveur())
      .post(`${API_ROOT}/meals/${(repas.body as { id: string }).id}/items`)
      .set(compte.entetes)
      .send({ foodItemId: fiches.get(nom), quantityG: 100 })
      .expect(201);

    return reponse.body as { allergenAlerts: Alerte[]; allergenCompositionStatus: string };
  }

  beforeAll(async () => {
    const demarree = await createTestApp();
    app = demarree.app;
    moduleRef = demarree.moduleRef;
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());

    const resultat = await moduleRef
      .get(CatalogueImportService, { strict: false })
      .importer(CATALOGUE);

    // L'import est vérifié ici : si la composition n'était pas écrite, tous
    // les tests suivants « passeraient » en ne trouvant aucune alerte.
    expect(resultat.alimentsCrees).toBe(7);
    expect(resultat.compositionsEcrites).toBe(6);
    expect(resultat.allergenesLies).toBe(5);

    const lignes = await dataSource.query<{ id: string; name: string }[]>(
      `SELECT id, name FROM food_items WHERE source = $1`,
      [SOURCE],
    );
    for (const ligne of lignes) {
      fiches.set(ligne.name, ligne.id);
    }
  });

  afterAll(async () => {
    // L'ORDRE EST IMPOSÉ PAR LES CONTRAINTES, et il n'est pas négociable :
    //
    //   1. `meal_items` d'abord. `fk_meal_items_food_item` est en RESTRICT, et
    //      ces tests ont ajouté les aliments d'essai à des repas. La base
    //      refuse de supprimer une fiche encore citée dans un repas — elle
    //      protège l'historique nutritionnel, et elle a raison.
    //   2. `food_items` ensuite. Les compositions partent avec elles, par
    //      CASCADE.
    //   3. La catégorie en dernier, une fois ses aliments partis.
    //
    // Rien ne supprime ces fiches autrement : le catalogue est partagé par
    // tous les utilisateurs, et aucune route ne l'écrit.
    await dataSource.query(
      `DELETE FROM meal_items WHERE food_item_id IN (SELECT id FROM food_items WHERE source = $1)`,
      [SOURCE],
    );
    await dataSource.query(`DELETE FROM food_items WHERE source = $1`, [SOURCE]);
    await dataSource.query(`DELETE FROM food_categories WHERE name = $1`, [CATEGORIE]);
    await app.close();
  });

  // ==========================================================================
  describe('LE DÉFAUT CORRIGÉ', () => {
    let compte: Compte;

    beforeAll(async () => {
      compte = await creerCompte('allerg.creme');
      await declarer(compte, 'lait');
    });

    it('la crème fraîche DÉCLENCHE l’alerte au lait, par sa composition', async () => {
      // Le test qui dit que le défaut est corrigé. Avant la correction,
      // `word_similarity('lait', 'creme fraiche epaisse')` valait 0,000 et
      // aucune alerte ne se déclenchait.
      const fiche = await lireFiche(compte, CREME);

      expect(fiche.allergenAlerts).toHaveLength(1);
      expect(fiche.allergenAlerts[0]).toMatchObject({
        declaredAs: 'lait',
        origin: 'composition',
        allergenCode: 'milk',
        presence: 'contains',
        severity: AllergySeverity.Severe,
      });
    });

    it('l’alerte porte la SOURCE de l’information', async () => {
      // Une alerte sur la santé doit pouvoir être remontée à son origine, et
      // une source douteuse retirée sans toucher aux autres.
      const fiche = await lireFiche(compte, CREME);

      expect(fiche.allergenAlerts[0]?.source).toBe(SOURCE);
    });

    it('la même alerte arrive à l’AJOUT dans un repas', async () => {
      // Le chemin le plus fiable, et celui qui ne vérifiait rien du tout avant
      // la correction : l'utilisateur choisit une fiche du catalogue, donc la
      // composition est connue avec certitude.
      const ligne = await ajouterAUnRepas(compte, CREME);

      expect(ligne.allergenCompositionStatus).toBe('reviewed');
      expect(ligne.allergenAlerts.map((a) => a.allergenCode)).toEqual(['milk']);
    });

    it('« peut contenir » alerte AUSSI, et se distingue de « contient »', async () => {
      // Pour un utilisateur anaphylactique les deux doivent alerter ; pour un
      // utilisateur allergique léger, la distinction change sa décision.
      const fiche = await lireFiche(compte, CHOCOLAT);

      expect(fiche.allergenAlerts).toHaveLength(1);
      expect(fiche.allergenAlerts[0]?.presence).toBe('may_contain');
      expect(fiche.allergenAlerts[0]?.origin).toBe('composition');
    });
  });

  // ==========================================================================
  describe('AUCUNE FAUSSE ASSURANCE', () => {
    let compte: Compte;

    beforeAll(async () => {
      compte = await creerCompte('allerg.assurance');
      await declarer(compte, 'lait');
    });

    it('une composition jamais renseignée répond « unknown », et non « aucun allergène »', async () => {
      // La distinction qui justifie la colonne `allergens_reviewed_at`. Sans
      // elle, cette fiche et la suivante seraient indistinguables, et l'API
      // affirmerait une absence qu'elle n'a pas vérifiée.
      const fiche = await lireFiche(compte, INCONNU);

      expect(fiche.allergens.compositionStatus).toBe('unknown');
      expect(fiche.allergens.reviewedAt).toBeNull();
      expect(fiche.allergens.allergens).toEqual([]);
      expect(fiche.allergenAlerts).toEqual([]);
    });

    it('une composition vérifiée SANS allergène le dit explicitement', async () => {
      const fiche = await lireFiche(compte, RIZ);

      expect(fiche.allergens.compositionStatus).toBe('reviewed');
      expect(fiche.allergens.reviewedAt).not.toBeNull();
      expect(fiche.allergens.allergens).toEqual([]);
      expect(fiche.allergenAlerts).toEqual([]);
    });

    it('les deux cas sont bien DIFFÉRENTS dans la réponse', async () => {
      // Le test qui échouerait si quelqu'un « simplifiait » un jour en
      // supprimant `compositionStatus`.
      const [inconnue, verifiee] = await Promise.all([
        lireFiche(compte, INCONNU),
        lireFiche(compte, RIZ),
      ]);

      expect(inconnue.allergens.compositionStatus).not.toBe(verifiee.allergens.compositionStatus);
    });

    it('un allergène DÉCLARÉ alerte même si la composition n’est pas vérifiée', async () => {
      // Le cas le plus fréquent d'un import réel : Open Food Facts déduit les
      // allergènes du texte des ingrédients, et ce texte est souvent
      // incomplet. Les deux affirmations doivent coexister sans se contredire :
      //   - « cette fiche déclare du lait »       -> alerte
      //   - « sa composition n'est pas connue »   -> aucune garantie
      //
      // Les confondre dans un sens priverait l'utilisateur d'une alerte réelle ;
      // dans l'autre, cela affirmerait une vérification qui n'a pas eu lieu.
      const fiche = await lireFiche(compte, PARTIEL);

      expect(fiche.allergens.compositionStatus).toBe('unknown');
      expect(fiche.allergens.reviewedAt).toBeNull();
      expect(fiche.allergens.allergens.map((a) => a.code)).toEqual(['milk']);
      expect(fiche.allergenAlerts).toHaveLength(1);
      expect(fiche.allergenAlerts[0]).toMatchObject({
        allergenCode: 'milk',
        origin: 'composition',
        presence: 'contains',
      });
    });

    it('l’ajout d’un aliment non renseigné annonce « unknown »', async () => {
      const ligne = await ajouterAUnRepas(compte, INCONNU);

      expect(ligne.allergenCompositionStatus).toBe('unknown');
      expect(ligne.allergenAlerts).toEqual([]);
    });
  });

  // ==========================================================================
  describe('LA RÉSOLUTION DU TEXTE LIBRE', () => {
    it.each([
      ['lait', 'milk'],
      ['Lait', 'milk'],
      ['LACTOSE', 'milk'],
      ['produits laitiers', 'milk'],
      ['Beurre', 'milk'],
      ['crème', 'milk'],
      ['Blé', 'gluten'],
      ['fruits à coque', 'nuts'],
      ['Arachide', 'peanuts'],
      ['sulfites', 'sulphur-dioxide-and-sulphites'],
    ])('« %s » est reconnu comme %s', async (texte, code) => {
      const compte = await creerCompte('allerg.resolution');

      expect((await declarer(compte, texte)).allergenCode).toBe(code);
    });

    it.each(['laitue', 'fraise', 'kiwi', 'sarrasin'])('« %s » n’est PAS résolu', async (texte) => {
      // « laitue » est le piège : un rapprochement approchant le résoudrait
      // vers « lait » et déclencherait une alerte au lait sur une salade. Une
      // alerte fausse apprend à l'utilisateur à les ignorer — pire que pas
      // d'alerte.
      const compte = await creerCompte('allerg.nonresolu');

      expect((await declarer(compte, texte)).allergenCode).toBeNull();
    });

    it('une allergie « laitue » ne déclenche AUCUNE alerte sur la crème fraîche', async () => {
      const compte = await creerCompte('allerg.laitue');
      await declarer(compte, 'laitue');

      expect((await lireFiche(compte, CREME)).allergenAlerts).toEqual([]);
    });

    it('renommer une allergie RECALCULE le lien', async () => {
      // Passer de « lait » à « fraise » doit retirer le lien, sinon l'alerte
      // par composition continuerait de se déclencher sur le lait.
      const compte = await creerCompte('allerg.renomme');
      const creee = await request(serveur())
        .post(`${API_ROOT}/users/me/allergies`)
        .set(compte.entetes)
        .send({ allergyName: 'lait', severity: AllergySeverity.Mild })
        .expect(201);

      expect((creee.body as { allergenCode: string | null }).allergenCode).toBe('milk');

      const modifiee = await request(serveur())
        .patch(`${API_ROOT}/users/me/allergies/${(creee.body as { id: string }).id}`)
        .set(compte.entetes)
        .send({ allergyName: 'fraise' })
        .expect(200);

      expect((modifiee.body as { allergenCode: string | null }).allergenCode).toBeNull();
      expect((await lireFiche(compte, CREME)).allergenAlerts).toEqual([]);
    });
  });

  // ==========================================================================
  describe('LES DEUX ORIGINES SE CUMULENT', () => {
    it('une allergie hors liste alerte par le NOM, et le signale', async () => {
      // « fraise » n'est pas dans les 14 du règlement européen, et doit rester
      // déclarable. L'alerte se fait alors sur le nom, ce que `origin` dit.
      const compte = await creerCompte('allerg.nom');
      await declarer(compte, 'riz au lait');

      const fiche = await lireFiche(compte, RIZ_AU_LAIT);

      expect(fiche.allergenAlerts).toHaveLength(1);
      expect(fiche.allergenAlerts[0]).toMatchObject({
        origin: 'name',
        allergenCode: null,
        presence: null,
        source: null,
      });
    });

    it('le nom alerte même quand la composition ne déclare rien', async () => {
      // « Riz au lait » a une composition VÉRIFIÉE sans allergène — la fiche
      // est incomplète, cela arrive. Le rapprochement par le nom reste donc
      // utile : il ne doit pas être supprimé au prétexte que la composition
      // existe.
      const compte = await creerCompte('allerg.cumul');
      await declarer(compte, 'lait');

      const fiche = await lireFiche(compte, RIZ_AU_LAIT);

      expect(fiche.allergens.compositionStatus).toBe('reviewed');
      expect(fiche.allergenAlerts).toHaveLength(1);
      expect(fiche.allergenAlerts[0]?.origin).toBe('name');
    });

    it('une même déclaration ne produit JAMAIS deux alertes', async () => {
      // La crème fraîche déclare `milk` par composition. Si son nom contenait
      // aussi « lait », les deux origines répondraient — un seul risque ne doit
      // pas apparaître deux fois, et c'est la composition qui doit gagner.
      const compte = await creerCompte('allerg.dedoublonne');
      await declarer(compte, 'creme');

      const fiche = await lireFiche(compte, CREME);
      const parDeclaration = fiche.allergenAlerts.filter((a) => a.declaredAs === 'creme');

      expect(parDeclaration).toHaveLength(1);
      expect(parDeclaration[0]?.origin).toBe('composition');
    });
  });

  // ==========================================================================
  describe('L’ORDRE DES ALERTES', () => {
    it('place « contient » AVANT « peut contenir »', async () => {
      // L'ordre n'est pas cosmétique : un client qui n'affiche qu'une alerte
      // doit montrer la plus certaine. Afficher « peut contenir du gluten »
      // en masquant « contient du lait » serait un défaut d'affichage aux
      // conséquences réelles.
      const compte = await creerCompte('allerg.ordre');
      await declarer(compte, 'lait');
      await declarer(compte, 'gluten');

      const fiche = await lireFiche(compte, MIXTE);

      expect(fiche.allergenAlerts).toHaveLength(2);
      expect(fiche.allergenAlerts.map((a) => [a.allergenCode, a.presence])).toEqual([
        ['milk', 'contains'],
        ['gluten', 'may_contain'],
      ]);
    });

    it('place la COMPOSITION avant le rapprochement par nom', async () => {
      // Deux déclarations distinctes, donc deux alertes légitimes : l'une
      // exacte, l'autre indicative. La solide d'abord.
      const compte = await creerCompte('allerg.ordre2');
      await declarer(compte, 'lait');
      await declarer(compte, `creme fraiche epaisse ${MARQUE}`);

      const fiche = await lireFiche(compte, CREME);

      expect(fiche.allergenAlerts).toHaveLength(2);
      expect(fiche.allergenAlerts.map((a) => a.origin)).toEqual(['composition', 'name']);
    });

    it('à origine et niveau égaux, trie par la déclaration', async () => {
      // Un ordre stable, pour que l'affichage ne change pas d'un appel à
      // l'autre — ce qui ferait croire à une nouvelle alerte.
      const compte = await creerCompte('allerg.ordre3');
      await declarer(compte, 'lait');
      await declarer(compte, 'beurre');

      const fiche = await lireFiche(compte, CREME);
      const parComposition = fiche.allergenAlerts.filter((a) => a.origin === 'composition');

      expect(parComposition.map((a) => a.declaredAs)).toEqual(['beurre', 'lait']);
    });
  });

  // ==========================================================================
  describe('LA RÉFÉRENCE', () => {
    it('expose les 14 allergènes du règlement (UE) 1169/2011', async () => {
      const compte = await creerCompte('allerg.reference');

      const reponse = await request(serveur())
        .get(`${API_ROOT}/allergens`)
        .set(compte.entetes)
        .expect(200);

      const corps = reponse.body as { code: string; labelFr: string; isRegulated: boolean }[];

      expect(corps).toHaveLength(14);
      expect(corps.every((a) => a.isRegulated)).toBe(true);
      expect(corps.map((a) => a.code).sort()).toEqual(
        [
          'celery',
          'crustaceans',
          'eggs',
          'fish',
          'gluten',
          'lupin',
          'milk',
          'molluscs',
          'mustard',
          'nuts',
          'peanuts',
          'sesame-seeds',
          'soybeans',
          'sulphur-dioxide-and-sulphites',
        ].sort(),
      );
    });

    it('n’a AUCUNE route d’écriture', async () => {
      // Renommer ou supprimer un allergène changerait les alertes de TOUS les
      // utilisateurs. `users` n'ayant pas de colonne de rôle, l'absence de
      // route est la seule protection — même raisonnement qu'à l'étape 6.
      const compte = await creerCompte('allerg.lectureseule');

      await request(serveur())
        .post(`${API_ROOT}/allergens`)
        .set(compte.entetes)
        .send({ code: 'invente', labelFr: 'Invente' })
        .expect(404);
    });

    it('exige un jeton', async () => {
      await request(serveur()).get(`${API_ROOT}/allergens`).expect(401);
    });
  });

  // ==========================================================================
  describe('LES ACCÈS', () => {
    it('les allergies d’un compte ne fuient JAMAIS dans la fiche d’un autre', async () => {
      const alice = await creerCompte('allerg.alice');
      const bob = await creerCompte('allerg.bob');
      await declarer(alice, 'lait');

      const vueDeBob = await lireFiche(bob, CREME);

      expect(vueDeBob.allergenAlerts).toEqual([]);
      // La composition, elle, est publique : c'est une propriété de l'aliment,
      // pas une donnée personnelle. Bob doit pouvoir lire « contient du lait »,
      // ne serait-ce que pour cuisiner pour Alice.
      expect(vueDeBob.allergens.allergens.map((a) => a.code)).toEqual(['milk']);
    });

    it('la composition est lisible sans avoir déclaré aucune allergie', async () => {
      const compte = await creerCompte('allerg.sansallergie');

      const fiche = await lireFiche(compte, CREME);

      expect(fiche.allergens.compositionStatus).toBe('reviewed');
      expect(fiche.allergenAlerts).toEqual([]);
    });
  });

  // ==========================================================================
  describe('LA COUCHE DE DONNÉES', () => {
    it('refuse deux fois le même allergène sur une fiche', async () => {
      // Sans cette unicité, une fiche pourrait porter « contient » ET « peut
      // contenir » du lait, et l'alerte dépendrait de l'ordre de lecture.
      const ficheId = fiches.get(CREME);
      const allergene = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM allergens WHERE code = 'milk'`,
      );

      await expect(
        dataSource.query(
          `INSERT INTO food_item_allergens (food_item_id, allergen_id, presence, source)
                VALUES ($1, $2, 'may_contain', 'essai')`,
          [ficheId, allergene[0]?.id],
        ),
      ).rejects.toThrow(/food_item_allergens_unique/);
    });

    it('refuse de supprimer un allergène encore référencé', async () => {
      // RESTRICT : supprimer « lait » alors que des fiches le déclarent ferait
      // disparaître autant d'alertes, en silence.
      await expect(dataSource.query(`DELETE FROM allergens WHERE code = 'milk'`)).rejects.toThrow(
        /fk_food_item_allergens_allergen|fk_user_allergies_allergen/,
      );
    });

    it('refuse un niveau de présence inventé', async () => {
      const ficheId = fiches.get(RIZ);
      const allergene = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM allergens WHERE code = 'eggs'`,
      );

      await expect(
        dataSource.query(
          `INSERT INTO food_item_allergens (food_item_id, allergen_id, presence, source)
                VALUES ($1, $2, 'absent', 'essai')`,
          [ficheId, allergene[0]?.id],
        ),
      ).rejects.toThrow(/allergen_presence/);
    });

    it('emporte la composition avec la fiche supprimée', async () => {
      // CASCADE : une composition orpheline pourrait être rattachée par erreur
      // à un futur aliment.
      const categorie = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM food_categories WHERE name = $1`,
        [CATEGORIE],
      );
      const creee = await dataSource.query<{ id: string }[]>(
        `INSERT INTO food_items
           (category_id, name, source, calories_per_100g, proteins_per_100g,
            carbohydrates_per_100g, fats_per_100g, fiber_per_100g)
         VALUES ($1, $2, $3, 10, 1, 1, 1, 1) RETURNING id`,
        [categorie[0]?.id, `Jetable ${MARQUE}`, SOURCE],
      );
      const ficheId = creee[0]?.id;
      const allergene = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM allergens WHERE code = 'fish'`,
      );
      await dataSource.query(
        `INSERT INTO food_item_allergens (food_item_id, allergen_id, presence, source)
              VALUES ($1, $2, 'contains', 'essai')`,
        [ficheId, allergene[0]?.id],
      );

      await dataSource.query(`DELETE FROM food_items WHERE id = $1`, [ficheId]);

      const restantes = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM food_item_allergens WHERE food_item_id = $1`,
        [ficheId],
      );
      expect(Number(restantes[0]?.n)).toBe(0);
    });

    it('un code d’allergène inconnu ARRÊTE l’import', async () => {
      // Et n'est pas ignoré en silence : la fiche serait sinon marquée
      // « vérifiée » avec un allergène en moins — une affirmation de
      // vérification, sans l'alerte.
      const import_ = moduleRef.get(CatalogueImportService, { strict: false });

      await expect(
        import_.importer({
          categories: [],
          items: [
            {
              name: CREME,
              categoryName: CATEGORIE,
              source: SOURCE,
              ...VALEURS,
              allergens: [{ code: 'lactose', presence: 'contains' }],
              allergensReviewed: true,
            },
          ],
        }),
      ).rejects.toThrow(/lactose/);
    });

    it('l’import REMPLACE la composition, il ne la complète pas', async () => {
      // Pour refléter un RETRAIT : si une source corrige une fiche en retirant
      // un allergène, compléter laisserait l'alerte se déclencher pour
      // toujours.
      const import_ = moduleRef.get(CatalogueImportService, { strict: false });

      await import_.importer({
        categories: [],
        items: [
          {
            name: CHOCOLAT,
            categoryName: CATEGORIE,
            source: SOURCE,
            ...VALEURS,
            allergens: [{ code: 'nuts', presence: 'contains' }],
            allergensReviewed: true,
          },
        ],
      });

      const lignes = await dataSource.query<{ code: string }[]>(
        `SELECT a.code
           FROM food_item_allergens fia
           JOIN allergens a ON a.id = fia.allergen_id
          WHERE fia.food_item_id = $1`,
        [fiches.get(CHOCOLAT)],
      );

      expect(lignes.map((l) => l.code)).toEqual(['nuts']);
    });
  });
});
