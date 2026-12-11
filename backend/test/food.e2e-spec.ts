import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { DataSource } from 'typeorm';

import {
  type CatalogueAImporter,
  CatalogueImportService,
  type ResultatImport,
} from '../src/modules/food/catalogue-import.service.js';
import { API_ROOT, createTestApp } from './create-test-app.js';

/**
 * Tests de bout en bout — etape 6, « Catalogue alimentaire ».
 *
 *   Prerequis :  npm run db:up && npm run migration:run:test
 *
 * PERIMETRE, selon le cahier des charges : « Tests de recherche et
 * validation », plus le §11 - scenario normal, donnees invalides, erreurs de
 * base, acces non autorise, cas limites, duplications.
 *
 * ## CE QUI REND CES TESTS DIFFERENTS DE CEUX DES ETAPES 4 ET 5
 *
 * Le catalogue est la premiere ressource SANS `user_id` : c'est une donnee de
 * REFERENCE, partagee. Il n'y a donc rien a cloisonner entre utilisateurs, et
 * les tests d'isolation des etapes precedentes n'ont pas d'equivalent ici. En
 * revanche la base de test est partagee entre les suites, et le catalogue y
 * survit d'une execution a l'autre.
 *
 * Deux consequences sur la facon d'ecrire ces tests :
 *
 *  1. TOUTE assertion portant sur un nombre total filtre sur `source`. Sans
 *     cela, un compteur dependrait des lignes laissees par une autre suite, et
 *     le test echouerait sans que le code ait change.
 *  2. Le jeu d'essai est pose par `CatalogueImportService`, c'est-a-dire par LE
 *     MEME chemin d'ecriture que la production. Un `INSERT` ecrit a la main
 *     dans les tests prouverait la lecture mais laisserait l'ecriture reelle
 *     sans couverture, et masquerait toute regression de l'import.
 *
 * ## POURQUOI LE JEU D'ESSAI A CETTE FORME EXACTE
 *
 * Les cinq premiers aliments ne sont pas un echantillon realiste : chacun
 * occupe un rang precis du tri pour le terme « galette », et le sixieme sert de
 * temoin negatif. Les valeurs de similarite ont ete MESUREES en SQL avant
 * d'ecrire ces tests, pas supposees :
 *
 * | Aliment | Rang pour « galette » | word_similarity |
 * |---|---|---|
 * | `Galette`                | 0 — le nom EST le terme   | 1,00 |
 * | `Galette de riz souffle` | 1 — commence par le terme | 1,00 |
 * | `Mini galette salee`     | 2 — contient le terme     | 1,00 |
 * | `Gallette de froment`    | 3 — approchant            | 0,70 |
 * | `Galete bretonne`        | 3 — approchant            | 0,67 |
 * | `Crepe de froment`       | exclu                     | 0,00 |
 *
 * Les deux aliments de rang 3 ont des scores NETTEMENT distincts (0,70 et
 * 0,67) et tous deux au-dessus du seuil de 0,6 : l'ordre entre eux est donc
 * une propriete du code, pas un hasard de flottants.
 */
describe('Tests de bout en bout — catalogue alimentaire (etape 6)', () => {
  let app: INestApplication<Server>;
  let moduleRef: TestingModule;
  let dataSource: DataSource;

  /**
   * Marque propre a CETTE EXECUTION de la suite.
   *
   * ## Pourquoi un jeu d'essai marque, et non un jeu fixe
   *
   * La base de test est partagee entre les suites et survit d'une execution a
   * l'autre. Avec un jeu fixe, le premier passage creait les lignes et les
   * suivants ne faisaient plus que les mettre a jour : la branche
   * « categorie creee » et la branche « aliment cree » de l'import
   * n'etaient alors JAMAIS parcourues - constate en mesurant la couverture,
   * qui laissait deux lignes rouges.
   *
   * Avec une marque par execution, l'import de `beforeAll` cree toujours tout,
   * et le second import ne met toujours rien a jour d'autre. La suite ne depend
   * donc plus de l'etat anterieur de la base, et les deux branches sont
   * couvertes a chaque passage.
   *
   * La contrepartie est que la base de test accumule des lignes de reference
   * d'une execution a l'autre. Elle est jetable - `npm run migration:run:test`
   * la reconstruit - et c'est deja le cas des comptes crees par les suites des
   * etapes 4 et 5.
   */
  const MARQUE = randomUUID().slice(0, 8);

  /**
   * Referentiel propre a cette execution.
   *
   * Il sert de cloison : chaque recherche le passe en filtre, donc les
   * compteurs ne dependent jamais des autres lignes de la base de test.
   */
  const SOURCE = `essai-e2e-etape6-${MARQUE}`;
  const CAT_GALETTES = `Essais e2e — galettes ${MARQUE}`;
  const CAT_ACCENTS = `Essais e2e — accents ${MARQUE}`;

  /** Valeurs nutritionnelles neutres : ces tests portent sur la recherche. */
  const NUTRITION = {
    caloriesPer100g: '100.00',
    proteinsPer100g: '2.50',
    carbohydratesPer100g: '20.00',
    fatsPer100g: '1.25',
    fiberPer100g: '0.50',
  } as const;

  const CATALOGUE: CatalogueAImporter = {
    categories: [
      { name: CAT_GALETTES, description: 'Jeu d’essai du tri par rangs.' },
      { name: CAT_ACCENTS, description: 'Jeu d’essai du repli des accents.' },
    ],
    items: [
      // Les cinq rangs du tri, plus un temoin negatif.
      { name: 'Galette', categoryName: CAT_GALETTES, source: SOURCE, ...NUTRITION },
      { name: 'Galette de riz soufflé', categoryName: CAT_GALETTES, source: SOURCE, ...NUTRITION },
      { name: 'Mini galette salée', categoryName: CAT_GALETTES, source: SOURCE, ...NUTRITION },
      { name: 'Gallette de froment', categoryName: CAT_GALETTES, source: SOURCE, ...NUTRITION },
      { name: 'Galete bretonne', categoryName: CAT_GALETTES, source: SOURCE, ...NUTRITION },
      { name: 'Crêpe de froment', categoryName: CAT_GALETTES, source: SOURCE, ...NUTRITION },
      // Trois formes d'accents : diacritique simple, et ligature « œ ».
      { name: 'Crème fraîche épaisse', categoryName: CAT_ACCENTS, source: SOURCE, ...NUTRITION },
      { name: 'Pêche jaune', categoryName: CAT_ACCENTS, source: SOURCE, ...NUTRITION },
      { name: 'Bœuf haché', categoryName: CAT_ACCENTS, source: SOURCE, ...NUTRITION },
      // Deux fiches dont le NOM porte les metacaracteres de LIKE. Sans elles,
      // on pourrait verifier qu'une recherche de « % » ne renvoie plus tout,
      // mais pas qu'elle renvoie encore ce qu'elle doit renvoyer.
      { name: 'Lait entier 3% MG', categoryName: CAT_ACCENTS, source: SOURCE, ...NUTRITION },
      { name: 'Barre proteinee_30', categoryName: CAT_ACCENTS, source: SOURCE, ...NUTRITION },
    ],
  };

  const NB_GALETTES = 6;
  const NB_ACCENTS = 5;
  const NB_TOTAL = NB_GALETTES + NB_ACCENTS;

  /** Jeton d'acces : toutes les routes du catalogue en exigent un. */
  let entetes: { Authorization: string };

  /** Resultat du premier import, eprouve dans le bloc « IMPORT ». */
  let premierImport: ResultatImport;

  interface ReponseAliment {
    readonly id: string;
    readonly name: string;
    readonly description: string | null;
    readonly categoryId: string;
    readonly categoryName: string;
    readonly source: string;
    readonly caloriesPer100g: string;
    readonly proteinsPer100g: string;
    readonly carbohydratesPer100g: string;
    readonly fatsPer100g: string;
    readonly fiberPer100g: string;
  }

  interface ReponsePage {
    readonly items: readonly ReponseAliment[];
    readonly total: number;
    readonly limit: number;
    readonly offset: number;
  }

  interface ReponseCategorie {
    readonly id: string;
    readonly name: string;
    readonly description: string | null;
    readonly itemCount: number;
  }

  /** Lance une recherche cloisonnee sur `SOURCE` et renvoie la page. */
  async function chercher(parametres: string): Promise<ReponsePage> {
    const reponse = await request(app.getHttpServer())
      .get(`${API_ROOT}/food/items?source=${encodeURIComponent(SOURCE)}&${parametres}`)
      .set(entetes)
      .expect(200);

    return reponse.body as ReponsePage;
  }

  /** Les noms d'une page, dans l'ordre renvoye par le serveur. */
  function noms(page: ReponsePage): string[] {
    return page.items.map((aliment) => aliment.name);
  }

  beforeAll(async () => {
    ({ app, moduleRef } = await createTestApp());
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());

    // `strict: false` : le service est expose par FoodModule, pas par le module
    // racine.
    const import_ = moduleRef.get(CatalogueImportService, { strict: false });
    premierImport = await import_.importer(CATALOGUE);

    const inscription = await request(app.getHttpServer())
      .post(`${API_ROOT}/auth/register`)
      .send({
        email: `food.${randomUUID()}@example.test`,
        password: 'un cheval bleu mange des etoiles',
        acceptTermsOfService: true,
        acceptPrivacyPolicy: true,
      })
      .expect(201);

    const corps = inscription.body as { accessToken: string };
    entetes = { Authorization: `Bearer ${corps.accessToken}` };
  });

  afterAll(async () => {
    await app.close();
  });

  // ==========================================================================
  describe("CONTROLE D'ACCES — le catalogue n'est pas public", () => {
    // Le catalogue est une donnee de reference, non personnelle : on pourrait
    // croire qu'il peut etre ouvert. Il ne l'est pas, et c'est un choix. Le
    // garde global de l'etape 4 protege tout ce qui n'est pas explicitement
    // marque `@Public()`, et aucune route du catalogue ne l'est. Ces tests
    // verifient que personne n'a ajoute ce decorateur par commodite.
    const ROUTES = [
      'food/categories',
      `food/categories/${randomUUID()}`,
      'food/items',
      `food/items/${randomUUID()}`,
    ] as const;

    it.each(ROUTES)('GET /%s exige un jeton', async (chemin) => {
      await request(app.getHttpServer()).get(`${API_ROOT}/${chemin}`).expect(401);
    });

    it('refuse un jeton forge', async () => {
      await request(app.getHttpServer())
        .get(`${API_ROOT}/food/items`)
        .set({ Authorization: 'Bearer pas.un.jeton' })
        .expect(401);
    });
  });

  // ==========================================================================
  describe('CATEGORIES', () => {
    it('liste les categories avec le nombre d’aliments de chacune', async () => {
      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/food/categories`)
        .set(entetes)
        .expect(200);

      const categories = reponse.body as readonly ReponseCategorie[];
      const galettes = categories.find((c) => c.name === CAT_GALETTES);
      const accents = categories.find((c) => c.name === CAT_ACCENTS);

      expect(galettes).toBeDefined();
      expect(accents).toBeDefined();
      // Le compte vient d'une sous-requete correlee, pas d'une jointure : une
      // jointure avec GROUP BY aurait fait disparaitre les categories vides.
      expect(galettes?.itemCount).toBe(NB_GALETTES);
      expect(accents?.itemCount).toBe(NB_ACCENTS);
    });

    it('trie les categories par nom', async () => {
      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/food/categories`)
        .set(entetes)
        .expect(200);

      const noms_ = (reponse.body as readonly ReponseCategorie[]).map((c) => c.name);
      expect(noms_).toEqual([...noms_].sort((a, b) => a.localeCompare(b, 'fr')));
    });

    it('lit une categorie par son identifiant', async () => {
      const liste = await request(app.getHttpServer())
        .get(`${API_ROOT}/food/categories`)
        .set(entetes)
        .expect(200);

      const attendue = (liste.body as readonly ReponseCategorie[]).find(
        (c) => c.name === CAT_GALETTES,
      );
      expect(attendue).toBeDefined();

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/food/categories/${String(attendue?.id)}`)
        .set(entetes)
        .expect(200);

      expect(reponse.body).toEqual({
        id: attendue?.id,
        name: CAT_GALETTES,
        description: 'Jeu d’essai du tri par rangs.',
        itemCount: NB_GALETTES,
      });
    });

    it('renvoie 404 pour un identifiant bien forme mais inconnu', async () => {
      await request(app.getHttpServer())
        .get(`${API_ROOT}/food/categories/${randomUUID()}`)
        .set(entetes)
        .expect(404);
    });

    it('renvoie 400 pour un identifiant mal forme', async () => {
      // Sans `ParseUUIDPipe`, la valeur atteindrait PostgreSQL et produirait une
      // 500 (SQLSTATE 22P02).
      await request(app.getHttpServer())
        .get(`${API_ROOT}/food/categories/pas-un-uuid`)
        .set(entetes)
        .expect(400);
    });
  });

  // ==========================================================================
  describe('RECHERCHE — repli des accents, dans LES DEUX SENS', () => {
    // Le §5 impose une recherche utilisable sur un clavier mobile, ou les
    // accents sont penibles a saisir. Mais l'inverse compte autant : un
    // utilisateur qui copie « Crème » depuis une etiquette doit aussi trouver.
    // `sans_accent()` est appliquee des DEUX cotes de la comparaison, donc les
    // deux sens fonctionnent - ce que ces tests verifient separement, parce
    // qu'une normalisation appliquee d'un seul cote passerait le premier test et
    // echouerait au second.
    it.each([
      ['creme', 'Crème fraîche épaisse'],
      ['Crème', 'Crème fraîche épaisse'],
      ['CREME', 'Crème fraîche épaisse'],
      ['peche', 'Pêche jaune'],
      ['Pêche', 'Pêche jaune'],
      ['boeuf', 'Bœuf haché'],
      ['Bœuf', 'Bœuf haché'],
      ['hache', 'Bœuf haché'],
    ] as const)('« %s » trouve « %s »', async (terme, attendu) => {
      const page = await chercher(`q=${encodeURIComponent(terme)}`);
      expect(noms(page)).toContain(attendu);
    });

    it('replie la ligature « œ » en « oe »', async () => {
      // `unaccent` ne fait pas que retirer des diacritiques : elle decompose
      // aussi les ligatures. Sans cela, « boeuf » ne trouverait jamais
      // « Bœuf », qui est l'orthographe correcte en base.
      const page = await chercher('q=boeuf');
      expect(noms(page)).toEqual(['Bœuf haché']);
    });

    it('replie aussi l’apostrophe typographique', async () => {
      // Constate en ecrivant ces tests : `sans_accent` ramene « ’ » (U+2019) a
      // « ' ». C'est un benefice reel - les referentiels nutritionnels melangent
      // les deux apostrophes - et c'est verifie ici pour que personne ne
      // remplace la fonction par un simple retrait de diacritiques.
      const [resultat] = await dataSource.query<{ replie: string }[]>(
        `SELECT sans_accent($1) AS replie`,
        ['L’huile d’olive'],
      );
      expect(resultat?.replie).toBe("L'huile d'olive");
    });
  });

  // ==========================================================================
  describe('RECHERCHE — les metacaracteres de LIKE sont LITTERAUX', () => {
    // Defaut de l'etape 6, corrige le 2026-12-11. Le terme etait un parametre
    // LIE - donc aucune injection SQL possible - mais `%` et `_` sont les
    // metacaracteres de LIKE, et un parametre lie ne les neutralise pas.
    //
    // Mesure sur le catalogue reel de 5 232 fiches, avant correction :
    //   q=%%  ->  5 232 fiches, soit TOUT le catalogue
    //   q=_a  ->  toutes les fiches dont la 2e lettre est « a »
    //
    // Mesure APRES correction, sur le meme catalogue : q=%% rend 0.

    it('« %% » ne renvoie PLUS tout le catalogue', async () => {
      const page = await chercher('q=%25%25&limit=100');

      // Aucune fiche d'essai ne porte deux pourcents de suite.
      expect(page.total).toBe(0);
    });

    it('un terme d’UN caractere est refuse avant d’atteindre SQL', async () => {
      // Deuxieme ligne de defense, anterieure a cette correction : le DTO
      // exige deux caracteres, parce qu'un trigramme en fait trois et qu'un
      // terme plus court degenererait en parcours complet de la table.
      //
      // Elle ne rendait pas l'echappement inutile - « %% » et « _a » font bien
      // deux caracteres - mais elle ecarte le cas le plus brutal.
      for (const terme of ['%25', '_', '%5C']) {
        await request(app.getHttpServer())
          .get(`${API_ROOT}/food/items?source=${encodeURIComponent(SOURCE)}&q=${terme}`)
          .set(entetes)
          .expect(400);
      }
    });

    it('« 3% » trouve la fiche qui en porte un, et elle seule', async () => {
      const page = await chercher('q=3%25&limit=100');

      expect(noms(page)).toEqual(['Lait entier 3% MG']);
    });

    it('« e_ » ne correspond plus a n’importe quel caractere', async () => {
      // Avant correction, `_` etait un joker : « e_ » retenait toute fiche
      // portant un « e » suivi de n'importe quoi - donc presque tout le jeu
      // d'essai. Seule « Barre proteinee_30 » porte reellement « e_ ».
      const page = await chercher('q=e_&limit=100');

      expect(noms(page)).toEqual(['Barre proteinee_30']);
    });

    it('une barre oblique inverse ne casse pas la requete', async () => {
      // Elle est le caractere d'echappement : mal traitee, PostgreSQL leve
      // « invalid escape sequence » et la route repond 500 au lieu de 200.
      const page = await chercher('q=%5C%5C&limit=100');

      expect(page.total).toBe(0);
    });

    it('le TRI reste juste quand le terme porte un pourcent', async () => {
      // Le second defaut, moins visible : les rangs « commence par » et
      // « contient » reposent eux aussi sur LIKE. Avec un « % » dans le terme,
      // toutes les fiches tombaient au rang 1 et l'ordre ne voulait plus rien
      // dire.
      const page = await chercher('q=lait%20entier%203%25&limit=100');

      expect(noms(page)[0]).toBe('Lait entier 3% MG');
    });

    it('une recherche ordinaire n’est pas affectee', async () => {
      // Le test qui empeche la correction de trop en faire : l'echappement ne
      // doit toucher que les trois metacaracteres.
      const page = await chercher('q=galette&limit=100');

      expect(page.total).toBeGreaterThanOrEqual(3);
      expect(noms(page)[0]).toBe('Galette');
    });
  });

  describe('RECHERCHE — tolerance aux fautes de frappe', () => {
    it('« galete » trouve « Galette de riz soufflé » malgre la lettre manquante', async () => {
      // C'est le cas qui a motive le passage de `%` a `%>` : `similarity()`
      // comparait le terme au nom ENTIER et donnait 0,25, sous le seuil de 0,3,
      // donc ce resultat etait INTROUVABLE. `word_similarity()` compare le terme
      // a la meilleure suite de mots du nom et donne 0,71.
      const page = await chercher('q=galete');
      expect(noms(page)).toContain('Galette de riz soufflé');
    });

    it('« gallette » trouve les galettes correctement orthographiees', async () => {
      const page = await chercher('q=gallette');
      expect(noms(page)).toContain('Galette');
    });

    it('un terme sans rapport ne ramene rien', async () => {
      // Le test qui compte vraiment pour une recherche approchante : elle doit
      // etre tolerante, pas complaisante. Un seuil trop bas rendrait chaque
      // requete bruyante.
      const page = await chercher('q=xyzabcdef');
      expect(page.items).toEqual([]);
      expect(page.total).toBe(0);
    });

    it('un terme de 3 caracteres ne ramene QUE des correspondances par fragment', async () => {
      // La recherche approchante n'est activee qu'a partir de 4 caracteres.
      //
      // HONNETETE SUR CE QUE CE TEST PROUVE : au seuil par defaut
      // (`pg_trgm.word_similarity_threshold` = 0,6), aucun terme de 3
      // caracteres n'atteint le seuil de toute facon - une lettre changee sur
      // trois plafonne a 0,5, mesure en SQL. Ce test verifie donc le
      // COMPORTEMENT OBSERVABLE - tous les resultats contiennent le fragment -
      // et non que le garde-fou bloque quelque chose qui passerait sans lui. Le
      // garde-fou est conserve parce qu'il protege d'un abaissement futur du
      // seuil, qui est un reglage de la base et non du code.
      const page = await chercher('q=gal');

      expect(page.items.length).toBeGreaterThan(0);
      for (const aliment of page.items) {
        expect(aliment.name.toLowerCase()).toContain('gal');
      }
      expect(noms(page)).not.toContain('Crêpe de froment');
    });
  });

  // ==========================================================================
  describe('RECHERCHE — le tri en QUATRE RANGS', () => {
    it('range exact, puis prefixe, puis contenu, puis approchant', async () => {
      // L'assertion centrale de l'etape : l'ordre complet, pas seulement sa
      // presence. Ecrit apres avoir constate en interrogeant l'API qu'un tri sur
      // le seul score favorisait mecaniquement les noms courts.
      const page = await chercher('q=galette&limit=10');

      expect(noms(page)).toEqual([
        'Galette', // rang 0 — le nom EST le terme
        'Galette de riz soufflé', // rang 1 — commence par le terme
        'Mini galette salée', // rang 2 — contient le terme
        'Gallette de froment', // rang 3 — approchant, score 0,70
        'Galete bretonne', // rang 3 — approchant, score 0,67
      ]);
    });

    it('exclut l’aliment qui ne correspond par aucun des deux chemins', async () => {
      // Temoin negatif : « Crepe de froment » partage « de froment » avec un
      // aliment retenu, mais ne correspond ni par fragment ni par similarite au
      // terme lui-meme. Sans ce test, un filtre trop large passerait inapercu.
      const page = await chercher('q=galette&limit=10');
      expect(noms(page)).not.toContain('Crêpe de froment');
      expect(page.total).toBe(5);
    });

    it('ordonne l’interieur d’un rang par score decroissant', async () => {
      // Les deux aliments de rang 3 ne se distinguent que par leur score.
      // « Gallette de froment » (0,70) doit preceder « Galete bretonne » (0,67).
      const page = await chercher('q=galette&limit=10');
      const liste = noms(page);

      expect(liste.indexOf('Gallette de froment')).toBeLessThan(liste.indexOf('Galete bretonne'));
    });

    it('trie par nom en l’absence de terme recherche', async () => {
      const page = await chercher('limit=100');
      const liste = noms(page);

      expect(liste).toEqual([...liste].sort((a, b) => a.localeCompare(b, 'fr')));
      expect(page.total).toBe(NB_TOTAL);
    });
  });

  // ==========================================================================
  describe('FILTRES', () => {
    let idGalettes: string;

    beforeAll(async () => {
      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/food/categories`)
        .set(entetes)
        .expect(200);

      const categorie = (reponse.body as readonly ReponseCategorie[]).find(
        (c) => c.name === CAT_GALETTES,
      );
      idGalettes = String(categorie?.id);
    });

    it('restreint a une categorie', async () => {
      const page = await chercher(`categoryId=${idGalettes}&limit=100`);

      expect(page.total).toBe(NB_GALETTES);
      for (const aliment of page.items) {
        expect(aliment.categoryName).toBe(CAT_GALETTES);
      }
    });

    it('combine le terme recherche et la categorie', async () => {
      const page = await chercher(`q=galette&categoryId=${idGalettes}&limit=100`);
      expect(page.total).toBe(5);
    });

    it('renvoie une page vide, et non 404, pour une categorie inconnue', async () => {
      // Une recherche sans resultat n'est pas une erreur : le client affiche
      // « aucun resultat ». Un 404 obligerait chaque client a traiter ce cas
      // comme une panne.
      const page = await chercher(`categoryId=${randomUUID()}`);
      expect(page.items).toEqual([]);
      expect(page.total).toBe(0);
    });

    it('sans filtre de source, la recherche porte sur TOUT le catalogue', async () => {
      // POURQUOI CE TEST EXISTE
      //
      // Toutes les autres recherches de cette suite passent `source`, pour etre
      // independantes des lignes laissees par les executions precedentes. La
      // consequence est que le chemin SANS filtre de source - celui que
      // l'application mobile utilisera reellement - n'etait parcouru par aucun
      // test, ce que la mesure de couverture a montre.
      //
      // L'assertion est volontairement une INEGALITE : le catalogue entier
      // contient au moins ce que contient un referentiel, mais son contenu
      // exact depend des autres suites et des executions anterieures. Un
      // nombre fixe ici serait un test qui echoue sans qu'aucun code ait
      // change.
      const cloisonnee = await chercher('q=galette&limit=100');

      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/food/items?q=galette&limit=100`)
        .set(entetes)
        .expect(200);
      const toutes = reponse.body as ReponsePage;

      expect(toutes.total).toBeGreaterThanOrEqual(cloisonnee.total);
      expect(cloisonnee.total).toBe(5);
    });

    it('filtre la source SANS tenir compte de la casse', async () => {
      // Meme raison que l'index unique devenu insensible a la casse a cette
      // etape : « CIQUAL » et « ciqual » designent un seul referentiel. Un
      // filtre sensible a la casse renverrait zero resultat sur une saisie
      // pourtant correcte.
      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/food/items?source=${encodeURIComponent(SOURCE.toUpperCase())}&limit=100`)
        .set(entetes)
        .expect(200);

      expect((reponse.body as ReponsePage).total).toBe(NB_TOTAL);
    });
  });

  // ==========================================================================
  describe('PAGINATION', () => {
    it('applique la taille de page par defaut', async () => {
      const page = await chercher('');
      expect(page.limit).toBe(20);
      expect(page.offset).toBe(0);
    });

    it('renvoie le total independamment du decalage', async () => {
      // Le total est le nombre de resultats TOUS DECALAGES CONFONDUS : c'est ce
      // qui permet au client d'afficher « 9 resultats » et de savoir s'il reste
      // une page.
      const premiere = await chercher('limit=4&offset=0');
      const seconde = await chercher('limit=4&offset=4');
      const troisieme = await chercher('limit=4&offset=8');

      expect(premiere.total).toBe(NB_TOTAL);
      expect(seconde.total).toBe(NB_TOTAL);
      expect(troisieme.total).toBe(NB_TOTAL);
      expect(premiere.items).toHaveLength(4);
      expect(seconde.items).toHaveLength(4);
      // Le jeu d'essai compte 11 fiches depuis l'ajout des deux noms portant
      // les metacaracteres de LIKE : la troisieme page en porte donc 3.
      expect(troisieme.items).toHaveLength(NB_TOTAL - 8);
    });

    it('ne repete ni n’omet aucun aliment d’une page a l’autre', async () => {
      // Le vrai risque de la pagination par decalage : un tri non deterministe.
      // Deux aliments de meme rang et de meme score sortiraient dans un ordre
      // arbitraire, et une ligne pourrait apparaitre deux fois ou jamais. Le tri
      // final sur le nom existe pour cela, et c'est ce test qui le prouve.
      const pages = await Promise.all([
        chercher('limit=4&offset=0'),
        chercher('limit=4&offset=4'),
        chercher('limit=4&offset=8'),
      ]);

      const assemble = pages.flatMap((page) => noms(page));
      expect(assemble).toHaveLength(NB_TOTAL);
      expect(new Set(assemble).size).toBe(NB_TOTAL);
    });

    it('renvoie une page vide au-dela du dernier resultat', async () => {
      const page = await chercher('limit=10&offset=1000');
      expect(page.items).toEqual([]);
      expect(page.total).toBe(NB_TOTAL);
    });
  });

  // ==========================================================================
  describe('FICHE D’UN ALIMENT', () => {
    let aliment: ReponseAliment;

    beforeAll(async () => {
      const page = await chercher('q=Galette de riz');
      aliment = page.items[0];
    });

    it('lit un aliment par son identifiant', async () => {
      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/food/items/${aliment.id}`)
        .set(entetes)
        .expect(200);

      // `toMatchObject` et non `toEqual` : depuis la correction des
      // allergenes, la fiche porte DEUX champs de plus que la page de
      // recherche - la composition en allergenes et les alertes propres au
      // demandeur. Ils sont verifies par `test/allergenes.e2e-spec.ts` ; ici,
      // ce qui compte est que la fiche lue soit la meme que celle listee.
      expect(reponse.body).toMatchObject(aliment);
    });

    it('porte la composition en allergenes, inconnue par defaut', async () => {
      // Le catalogue d'essai n'a aucune composition renseignee : la reponse
      // doit donc dire « inconnue », et surtout pas « aucun allergene ».
      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/food/items/${aliment.id}`)
        .set(entetes)
        .expect(200);

      const corps = reponse.body as {
        allergens: { compositionStatus: string; reviewedAt: string | null };
        allergenAlerts: unknown[];
      };

      expect(corps.allergens.compositionStatus).toBe('unknown');
      expect(corps.allergens.reviewedAt).toBeNull();
      expect(corps.allergenAlerts).toEqual([]);
    });

    it('renvoie les valeurs nutritionnelles en CHAINES, et non en nombres', async () => {
      // Decision D-012 : les colonnes sont en `numeric` et toute arithmetique
      // est faite par PostgreSQL. Les convertir en `number` ici reintroduirait
      // le defaut que `numeric` existe pour eviter. Ce test est la garde de
      // cette decision : il echouerait si quelqu'un ajoutait un transformateur.
      const reponse = await request(app.getHttpServer())
        .get(`${API_ROOT}/food/items/${aliment.id}`)
        .set(entetes)
        .expect(200);

      const corps = reponse.body as ReponseAliment;
      for (const champ of [
        'caloriesPer100g',
        'proteinsPer100g',
        'carbohydratesPer100g',
        'fatsPer100g',
        'fiberPer100g',
      ] as const) {
        expect(typeof corps[champ]).toBe('string');
      }

      // Et la precision de la base est conservee telle quelle : « 2.50 » et non
      // « 2.5 ».
      expect(corps.proteinsPer100g).toBe('2.50');
      expect(corps.fatsPer100g).toBe('1.25');
    });

    it('accompagne l’aliment de sa provenance et du libelle de sa categorie', () => {
      // §5.8 : une valeur nutritionnelle sans provenance n'est pas verifiable.
      expect(aliment.source).toBe(SOURCE);
      expect(aliment.categoryName).toBe(CAT_GALETTES);
    });

    it('renvoie 404 pour un identifiant bien forme mais inconnu', async () => {
      await request(app.getHttpServer())
        .get(`${API_ROOT}/food/items/${randomUUID()}`)
        .set(entetes)
        .expect(404);
    });

    it('renvoie 400 pour un identifiant mal forme', async () => {
      await request(app.getHttpServer())
        .get(`${API_ROOT}/food/items/pas-un-uuid`)
        .set(entetes)
        .expect(400);
    });
  });

  // ==========================================================================
  describe('VALIDATION DES CRITERES', () => {
    // `src/modules/food/dto/dto-validation.spec.ts` verifie champ par champ
    // quelle contrainte refuse quoi. Ici on verifie seulement que le
    // `ValidationPipe` est bien branche sur cette route : une validation parfaite
    // mais non appliquee ne protege rien.
    it.each([
      'q=a', // terme trop court
      `q=${'a'.repeat(101)}`, // terme trop long
      'limit=0', // page vide : indemandable
      'limit=101', // au-dela du plafond
      'limit=1.5', // limite decimale
      'offset=-1', // decalage negatif
      'categoryId=pas-un-uuid', // categorie mal formee
      'categorie=fruits', // critere inconnu
    ] as const)('renvoie 400 pour « ?%s »', async (parametres) => {
      await request(app.getHttpServer())
        .get(`${API_ROOT}/food/items?${parametres}`)
        .set(entetes)
        .expect(400);
    });
  });

  // ==========================================================================
  describe('INDEX DE RECHERCHE — il doit etre UTILISABLE', () => {
    it('PostgreSQL peut servir la recherche approchante par l’index GIN', async () => {
      // POURQUOI CE TEST EXISTE, ET POURQUOI IL DESACTIVE LE PARCOURS SEQUENTIEL
      //
      // Sur neuf lignes, PostgreSQL choisira TOUJOURS le parcours sequentiel :
      // il est moins couteux. Un `EXPLAIN` nu ne prouverait donc rien, et le
      // test passerait meme si l'index etait inutilisable - c'est exactement le
      // piege que l'etape 6 doit eviter, puisque l'expression du filtre doit
      // correspondre EXACTEMENT a celle de l'index.
      //
      // `enable_seqscan = off` ne force pas l'index : il le rend simplement si
      // couteux que PostgreSQL le prefere S'IL PEUT. Si l'expression du filtre
      // ne correspondait pas a celle de l'index, le plan resterait un parcours
      // sequentiel et ce test echouerait.
      //
      // `SET LOCAL` dans une transaction : le reglage est annule a la fin, donc
      // la connexion rendue au pool n'est pas polluee pour les autres tests.
      const plan = await dataSource.transaction(async (manager) => {
        await manager.query('SET LOCAL enable_seqscan = off');
        const lignes = await manager.query<{ 'QUERY PLAN': string }[]>(
          `EXPLAIN SELECT id FROM food_items
                    WHERE sans_accent(name) %> sans_accent($1)`,
          ['galete'],
        );
        return lignes.map((ligne) => ligne['QUERY PLAN']).join('\n');
      });

      expect(plan).toContain('food_items_name_trgm');
      expect(plan).not.toContain('Seq Scan');
    });

    it('le meme index sert aussi la recherche par fragment', async () => {
      const plan = await dataSource.transaction(async (manager) => {
        await manager.query('SET LOCAL enable_seqscan = off');
        const lignes = await manager.query<{ 'QUERY PLAN': string }[]>(
          `EXPLAIN SELECT id FROM food_items
                    WHERE sans_accent(name) ILIKE '%' || sans_accent($1) || '%'`,
          ['galette'],
        );
        return lignes.map((ligne) => ligne['QUERY PLAN']).join('\n');
      });

      expect(plan).toContain('food_items_name_trgm');
    });
  });

  // ==========================================================================
  describe('IMPORT — idempotence et unicite', () => {
    it('le premier import cree les deux categories et les neuf aliments', () => {
      // La branche « creation » de l'import. Elle n'est atteignable que parce
      // que le jeu d'essai est marque par execution : avec un jeu fixe, cette
      // assertion n'aurait tenu qu'au tout premier passage sur une base neuve.
      expect(premierImport).toEqual({
        categoriesCreees: 2,
        categoriesExistantes: 0,
        alimentsCrees: NB_TOTAL,
        alimentsMisAJour: 0,
        // Ajoutes par la correction des allergenes. Zero ici : ce jeu d'essai
        // ne declare aucune composition, et l'import ne doit donc RIEN marquer
        // comme verifie - une fiche non renseignee doit rester « composition
        // inconnue », et surtout pas « aucun allergene ».
        compositionsEcrites: 0,
        allergenesLies: 0,
      });
    });

    it('un second import des memes donnees ne cree RIEN', async () => {
      // La propriete qui rend l'import rejouable sans danger : un referentiel
      // nutritionnel est reimporte a chaque mise a jour, et un import qui
      // dupliquerait les lignes rendrait le catalogue inutilisable.
      const import_ = moduleRef.get(CatalogueImportService, { strict: false });
      const resultat = await import_.importer(CATALOGUE);

      expect(resultat).toEqual({
        categoriesCreees: 0,
        categoriesExistantes: 2,
        alimentsCrees: 0,
        alimentsMisAJour: NB_TOTAL,
        // Ajoutes par la correction des allergenes. Zero ici : ce jeu d'essai
        // ne declare aucune composition, et l'import ne doit donc RIEN marquer
        // comme verifie - une fiche non renseignee doit rester « composition
        // inconnue », et surtout pas « aucun allergene ».
        compositionsEcrites: 0,
        allergenesLies: 0,
      });
    });

    it('le total reste inchange apres le second import', async () => {
      const page = await chercher('limit=100');
      expect(page.total).toBe(NB_TOTAL);
    });

    it('une source de casse differente designe LE MEME aliment', async () => {
      // L'index unique porte sur `(lower(name), lower(source))`. C'est une
      // correction apportee a cette etape : l'index initial etait sensible a la
      // casse de la source, donc « CIQUAL » et « ciqual » creaient deux fiches
      // pour le meme aliment, avec des valeurs potentiellement differentes.
      const import_ = moduleRef.get(CatalogueImportService, { strict: false });
      const resultat = await import_.importer({
        categories: [],
        items: [
          {
            name: 'GALETTE',
            categoryName: CAT_GALETTES,
            source: SOURCE.toUpperCase(),
            ...NUTRITION,
            caloriesPer100g: '111.00',
          },
        ],
      });

      expect(resultat.alimentsCrees).toBe(0);
      expect(resultat.alimentsMisAJour).toBe(1);

      // Et le nom comme la source conservent leur casse d'origine : la clause
      // `DO UPDATE` ne les reecrit pas, volontairement. Un import en majuscules
      // ne doit pas defigurer un libelle affiche a l'utilisateur.
      const page = await chercher('q=galette&limit=10');
      expect(noms(page)[0]).toBe('Galette');
      expect(page.items[0]?.source).toBe(SOURCE);
      expect(page.items[0]?.caloriesPer100g).toBe('111.00');
    });

    it('refuse un aliment qui reference une categorie inexistante', async () => {
      // Echec explicite plutot que creation implicite : une faute de frappe dans
      // le fichier creerait sinon une categorie fantome, et l'aliment serait
      // introuvable sous le bon filtre.
      const import_ = moduleRef.get(CatalogueImportService, { strict: false });

      await expect(
        import_.importer({
          categories: [],
          items: [
            {
              name: 'Aliment orphelin',
              categoryName: 'Categorie qui n’existe pas',
              source: SOURCE,
              ...NUTRITION,
            },
          ],
        }),
      ).rejects.toThrow(/n'existe ni dans le fichier ni en base/);
    });

    it('n’a laisse AUCUNE trace de l’aliment refuse', async () => {
      // L'import est une transaction unique. Sans elle, un fichier invalide
      // laisserait le catalogue a moitie importe - l'etat le plus difficile a
      // rattraper, puisque rien n'indiquerait ou l'import s'est arrete.
      const page = await chercher('q=orphelin');
      expect(page.items).toEqual([]);
    });
  });
});
