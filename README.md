# SmartNutri AI

Application mobile de nutrition et de suivi du bien-etre.

## Organisation du mono-depot

| Dossier     | Contenu                                                        | Etat |
|-------------|----------------------------------------------------------------|------|
| `backend/`  | API REST NestJS + TypeScript + PostgreSQL + TypeORM            | En cours de developpement |
| `mobile/`   | Application Flutter (Android / iOS)                            | Emplacement reserve — non developpe ici |
| `image/`    | Ressources graphiques (logo, icones, visuels)                  | Existant |
| `docs/`     | Documentation technique, modele de donnees, decisions, securite, deploiement | A jour |
| `.github/`  | Integration continue — controles, tests, construction de l'image | Active |

Le backend est **totalement independant** du frontend : il ne communique avec
l'application mobile qu'a travers une API REST versionnee (`/api/v1`).

## Demarrage rapide

Voir [`backend/README.md`](backend/README.md).

## Documentation

| Document | Contenu |
|---|---|
| [`docs/decisions.md`](docs/decisions.md) | Toutes les decisions techniques, numerotees D-001 a D-024, avec leurs raisons et ce qu'elles coutent |
| [`docs/modele-de-donnees.md`](docs/modele-de-donnees.md) | Les 21 tables, leurs contraintes, et ce que chacune refuse |
| [`docs/securite.md`](docs/securite.md) | Audit des 13 exigences de securite du cahier des charges, et ce qui reste ouvert |
| [`docs/deploiement.md`](docs/deploiement.md) | Configuration de production, ordre des operations, liste de controle |

**Aucun deploiement n'a ete effectue.** Le backend est pret a etre deploye ; le
faire demande une decision du proprietaire du projet.

## Avancement

Le projet suit un plan de developpement en 14 etapes (0 a 13).

- [x] **Etape 0** — Audit du projet
- [x] **Etape 1** — Initialisation NestJS, configuration, Swagger, endpoint `/api/v1/health`
- [x] **Etape 2** — PostgreSQL, Docker Compose, TypeORM
- [x] **Etape 3** — Modelisation des 20 tables
- [x] **Etape 4** — Authentification (JWT, refresh tokens)
- [x] **Etape 5** — Profils, consentements, parametres, allergies
- [x] **Etape 6** — Catalogue alimentaire (recherche insensible aux accents et tolerante aux fautes)
- [x] **Etape 7** — Repas et images (calcul nutritionnel, photos dans un stockage S3)
- [x] **Etape 8** — Analyse par intelligence artificielle (fournisseur simule, detections, validation utilisateur)
- [x] **Etape 9** — Activites physiques (catalogue, seances, historique, estimation des calories)
- [x] **Etape 10** — Objectifs et recommandations (objectif actif unique, moteur a cinq regles, controle de formulation)
- [x] **Etape 11** — Suivi (mesures, hydratation, resumes quotidiens, statistiques, recalcul idempotent)
- [x] **Etape 12** — Notifications (creation interne, consultation, lecture, historique)
- [x] **Etape 13** — Production et CI/CD (image Docker, GitHub Actions, audit de securite, preparation du deploiement)

### Phase de finalisation

Le plan en 14 etapes est acheve. Les corrections ci-dessous reprennent les
points bloquants releves par l'audit, du plus grave au moins grave.

- [x] **Allergenes** — la composition des aliments remplace le rapprochement par le nom (D-025)
- [~] **Donnees personnelles** — suppression d'un compte livree (D-027) ; retrait de consentement effectif pour `photo_storage` et `ai_photo_analysis` (D-032) ; reste l'effet des trois autres
- [~] **Authentification** — mecanisme de verification livre (D-028) ; envoi simule, fournisseur reel a choisir
- [x] **Catalogue** — 25 222 fiches reelles Open Food Facts (16 656 a composition verifiee), valeurs inventees supprimees, fibre facultative (D-026)
- [~] **Intelligence artificielle** — EN ATTENTE DU MODELE (decision du proprietaire, 2026-12-11) : le modele est en conception dans un projet separe et sera integre quand il sera pret. Le backend l'attend derriere `FoodAnalysisProvider` : une classe et une ligne de liaison dans `ai.module.ts`
- [x] **Suivi et activites** — fuseau par utilisateur, MET par activite, poids utilise conserve, rattrapage des estimations (D-030)
- [~] **Notifications** — les trois rappels sont produits par une passe periodique, ETEINTE par defaut (D-033) ; l'envoi push reste a faire
- [ ] **Production** — deploiement, sauvegardes, revue de securite par un tiers
