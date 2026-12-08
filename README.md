<<<<<<< HEAD
# SmartNutri AI

Application mobile de nutrition et de suivi du bien-etre.

## Organisation du mono-depot

| Dossier     | Contenu                                                        | Etat |
|-------------|----------------------------------------------------------------|------|
| `backend/`  | API REST NestJS + TypeScript + PostgreSQL + TypeORM            | En cours de developpement |
| `mobile/`   | Application Flutter (Android / iOS)                            | Emplacement reserve — non developpe ici |
| `image/`    | Ressources graphiques (logo, icones, visuels)                  | Existant |
| `docs/`     | Documentation technique, diagramme relationnel, decisions      | En cours |

Le backend est **totalement independant** du frontend : il ne communique avec
l'application mobile qu'a travers une API REST versionnee (`/api/v1`).

## Demarrage rapide

Voir [`backend/README.md`](backend/README.md).

## Avancement

Le projet suit un plan de developpement en 14 etapes (0 a 13).

- [x] **Etape 0** — Audit du projet
- [x] **Etape 1** — Initialisation NestJS, configuration, Swagger, endpoint `/api/v1/health`
- [ ] **Etape 2** — PostgreSQL, Docker Compose, TypeORM
- [ ] **Etape 3** — Modelisation des 20 tables
- [ ] **Etape 4** — Authentification (JWT, refresh tokens)
- [ ] **Etape 5** — Profils, consentements, parametres, allergies
- [ ] **Etape 6** — Catalogue alimentaire
- [ ] **Etape 7** — Repas et images
- [ ] **Etape 8** — Analyse par intelligence artificielle
- [ ] **Etape 9** — Activites physiques
- [ ] **Etape 10** — Objectifs et recommandations
- [ ] **Etape 11** — Suivi (mesures, hydratation, resumes quotidiens)
- [ ] **Etape 12** — Notifications
- [ ] **Etape 13** — Production et CI/CD
=======
# SmartNutri-IA
SmartNutri-IA
>>>>>>> 0b22f6d2c676a21f6a6a8579af47db8093559ef5
