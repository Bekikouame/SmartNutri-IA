# Préparation du déploiement — SmartNutri AI backend

> Établi à l'étape 13, le 2026-12-10.
>
> **Aucun déploiement n'a été effectué.** Le cahier des charges est explicite :
> « Aucun déploiement réel sans autorisation. » Ce document décrit ce qui est
> prêt, ce qu'il faut fournir, dans quel ordre agir — et ce qui n'est pas prêt.

---

## 1. Ce qui est livré

| Élément | Fichier | État |
|---|---|---|
| Image de production | `backend/Dockerfile` | construite et **démarrée réellement** ; sondes vérifiées |
| Exécution de production | `backend/compose.prod.yaml` | décrite, jamais lancée en production |
| Intégration continue | `.github/workflows/ci.yml` | contrôles, tests, audit, construction de l'image — **aucune publication** |
| Audit de sécurité | `docs/securite.md` | les 13 exigences du §9, point par point |
| Configuration | `backend/.env.example` | toutes les variables, commentées |

L'image est en **trois étapes**. L'intérêt n'est pas la taille (588 Mo) : c'est
que le compilateur NestJS, ESLint, Jest et les 1 752 tests ne sont pas dans
l'image qui tourne. Vérifié dans le conteneur : `jest`, `eslint` et
`@nestjs/cli` sont absents.

---

## 2. Ce qu'il faut fournir

### 2.1 Trois services, et aucun n'est dans `compose.prod.yaml`

| Service | Exigence | Pourquoi il n'est pas fourni |
|---|---|---|
| **PostgreSQL 18.7 ou plus** | `uuidv7()` native, utilisée par toutes les tables | Une base de production demande des sauvegardes vérifiées, une restauration éprouvée, un chiffrement au repos et des montées de version planifiées. Un conteneur à côté de l'application ne donne rien de cela, et donne l'illusion du contraire. |
| **Un stockage compatible S3** | seau privé, accès par clé | L'image MinIO utilisée en développement est une **archive** qui ne reçoit plus de correctif de sécurité (D-018). Elle ne doit pas tourner en production. |
| **Une terminaison TLS** | répartiteur de charge ou reverse proxy | L'application écoute en clair sur 127.0.0.1:3000 : c'est l'amont qui publie le service et termine TLS. |

### 2.2 Les variables d'environnement

En production, elles viennent de l'orchestrateur. `ignoreEnvFile` est actif
quand `NODE_ENV=production` : un fichier `.env` déposé dans l'image serait
**ignoré** — et resterait lisible par qui obtient l'image.

| Variable | Valeur de production | Pourquoi |
|---|---|---|
| `NODE_ENV` | `production` | Active les sept refus de configuration dangereuse (voir `docs/securite.md` §3). |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Dans un conteneur, l'isolation vient du réseau, pas de l'interface d'écoute. |
| `CORS_ORIGINS` | les origines réelles du client | `*` **empêche le démarrage**. |
| `SWAGGER_ENABLED` | `false` | Expose sinon la carte complète de l'API. Avertissement au démarrage, pas un refus. |
| `LOG_LEVEL` | `log` | `debug` fait écrire des requêtes contenant des données personnelles. |
| `DATABASE_HOST` … `DATABASE_NAME` | la base gérée | Aucune valeur par défaut : absente, l'application s'arrête en la nommant. |
| `DATABASE_SSL` | `true` | **Obligatoire** : `false` empêche le démarrage. |
| `DATABASE_LOGGING` | `false` | **Obligatoire** : les requêtes contiennent des données personnelles. |
| `DATABASE_POOL_MAX` | 10, à ajuster | PostgreSQL accepte 100 connexions par défaut : `instances × poolMax` doit rester bien en dessous. |
| `JWT_SECRET` | `openssl rand -base64 48` | Les valeurs d'exemple du dépôt sont refusées, et un secret à faible entropie aussi. |
| `JWT_ACCESS_TTL_SECONDS` | 900 | Un jeton d'accès n'est pas révocable. |
| `JWT_REFRESH_TTL_SECONDS` | 2592000 | Révocable, donc une durée longue n'affaiblit pas la déconnexion. |
| `STORAGE_ENDPOINT` | le vrai S3, en **https** | `http` empêche le démarrage : une photo de repas est une donnée personnelle. |
| `STORAGE_FORCE_PATH_STYLE` | `false` pour AWS S3 | `true` ne vaut que pour un serveur qui attend `http://hôte/seau/clé`. |
| `STORAGE_URL_TTL_SECONDS` | 300 | Une URL pré-signée donne accès à la photo sans jeton : le temps d'afficher un écran, pas de partager un lien. |
| `TRUST_PROXY_HOPS` | **1 derrière un répartiteur**, 0 en exposition directe | À 0 derrière un répartiteur, toutes les requêtes sont comptées ensemble et le premier client emballé fait répondre 429 aux autres. Trop haut, un client falsifie son adresse et contourne la limite. |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_AUTH_MAX` | 120 / 10 par minute | Avec N instances, la limite réelle est N × ces valeurs : le compteur est en mémoire. |

### 2.3 Un piège mesuré : `docker compose` lit le `.env` du dossier

Compose résout les `${VARIABLE}` en lisant **automatiquement** le fichier `.env`
du dossier courant. Mesuré depuis `backend/` sur un poste de développement :

```
docker compose -f compose.prod.yaml config
  -> DATABASE_HOST: localhost
  -> SWAGGER_ENABLED: "true"
```

Une « exécution de production » partait donc sur la base locale du développeur
et publiait la documentation, **sans qu'aucun refus ne se déclenche** : les
`${VAR:?}` étaient satisfaits par le `.env`.

Toujours invoquer :

```bash
docker compose --env-file /dev/null -f compose.prod.yaml …
```

Avec cette option, Compose refuse et nomme chaque variable manquante.

---

## 3. L'ordre des opérations

### 3.1 Les migrations sont une étape séparée, avant la bascule

```bash
cd backend
docker compose --env-file /dev/null -f compose.prod.yaml run --rm migrations
```

**Pourquoi pas au démarrage de l'application.** Avec deux instances ou plus,
chacune tenterait de migrer en même temps : au mieux l'une attend un verrou, au
pire deux migrations concurrentes laissent le schéma dans un état qu'aucune
version du code n'attend. Et un échec de migration empêcherait l'application de
démarrer, donc de servir, alors que l'ancienne version fonctionnait.

Pour voir l'état sans rien appliquer :

```bash
docker compose --env-file /dev/null -f compose.prod.yaml run --rm \
  migrations npm run migration:show:dist
```

`synchronize` est **désactivé** dans toutes les configurations : TypeORM ne
modifie jamais le schéma de lui-même. Les trois migrations du projet sont
versionnées dans `src/database/migrations/`.

### 3.2 Séquence complète

1. **Construire** l'image à partir du commit à livrer, et la marquer avec ce
   commit — pas `latest`, qui ne dit pas ce qui tourne.
2. **Sauvegarder** la base (voir §4). Avant la migration, pas après.
3. **Jouer les migrations**, et lire le résultat.
4. **Démarrer une instance** de la nouvelle version, sans trafic.
5. **Vérifier la disponibilité** : `GET /api/v1/health` doit répondre
   `{"status":"ok","dependencies":{"database":"ok","storage":"ok"}}`.
6. **Basculer le trafic** progressivement.
7. **Surveiller** les journaux : un `WARN` de limitation de débit en rafale, ou
   un `ERROR` de stockage, se voit dans les premières minutes.

### 3.3 Le premier déploiement demande deux étapes de plus

Elles ne sont faites par **aucune** route de l'API, volontairement : `users`
n'a pas de colonne de rôle, donc une route d'écriture serait ouverte à tout
compte authentifié (D-017, D-020).

```bash
# Le seau : demande des droits d'administration sur le stockage, que le
# processus applicatif n'a pas en fonctionnement normal.
npm run storage:init

# Le catalogue alimentaire et le catalogue d'activités.
npm run catalogue:import -- catalogue.json
npm run activites:import -- activites.json
```

**Les fichiers d'exemple du dépôt ne sont PAS utilisables en production** : les
six aliments de `catalogue-exemple.json` portent des valeurs nutritionnelles
**inventées**, signalées par un champ `_avertissement`. Il faut un export réel —
CIQUAL ou USDA. C'est une décision ouverte depuis l'étape 6.

### 3.4 Revenir en arrière

| Ce qui a échoué | Conduite |
|---|---|
| La nouvelle image ne démarre pas | Elle n'a jamais reçu de trafic : remettre l'ancienne. Le message d'arrêt nomme la cause (variable manquante, configuration refusée). |
| L'application démarre mais se comporte mal | Remettre l'ancienne image. **Attention** : si une migration a modifié le schéma, l'ancien code peut ne plus fonctionner dessus. |
| Une migration a échoué | `migration:revert` annule la **dernière**, une à la fois. À n'utiliser qu'après avoir lu ce qu'elle défait : une migration qui supprime une colonne ne restitue pas les données en revenant. |

C'est pour cela que la sauvegarde de l'étape 2 précède la migration de
l'étape 3, et non l'inverse.

---

## 4. Sauvegardes — deux systèmes à coordonner

**Une sauvegarde de la base ne contient pas les photos.** Le §9 interdit de
ranger les images dans PostgreSQL : elles vivent dans le stockage S3, et
`meal_images` n'en garde que la clé. Restaurer la base sans restaurer le seau
donne une application dont chaque photo est un lien mort.

| Système | Quoi | Remarque |
|---|---|---|
| PostgreSQL | `pg_dump` complet | Contient tout : comptes, repas, analyses, consentements. |
| Stockage S3 | le seau des photos | Versionnement et rétention côté fournisseur. |

Les deux doivent être pris **à des instants proches**, et la restauration doit
avoir été **essayée au moins une fois**. Une sauvegarde jamais restaurée est une
intention.

À décider avec l'hébergeur : fréquence, rétention, et **chiffrement au repos** —
les photos de repas et les allergies déclarées sont des données de santé.

---

## 5. Supervision

### 5.1 Deux sondes, qui ne disent pas la même chose

| Sonde | Vérifie | Un échec doit déclencher |
|---|---|---|
| `GET /api/v1/health/live` | que le processus répond | un **redémarrage** |
| `GET /api/v1/health` | PostgreSQL **et** le stockage | le **retrait du trafic**, pas un redémarrage |

La distinction n'est pas cosmétique : brancher le redémarrage sur l'état de la
base ferait redémarrer en boucle toutes les instances pendant une panne de
PostgreSQL — alors qu'elles sont saines et repartiront seules. Le redémarrage,
lui, vide les pools et allonge la panne.

Le `HEALTHCHECK` de l'image interroge donc la route de **vie**. La disponibilité
est l'affaire du répartiteur.

Aucune des deux n'expose d'information exploitable : ni hôte, ni nom de base, ni
version de PostgreSQL. Elles sont les seules routes exemptées de limitation de
débit — une sonde limitée recevrait 429, et l'orchestrateur redémarrerait un
service sain.

### 5.2 Journaux

Ils partent sur la sortie standard, au format texte de NestJS, et c'est
l'orchestrateur qui les collecte. Ce qui mérite une alerte :

| Motif | Ce que cela signifie |
|---|---|
| `ERROR` + `Stockage injoignable` | les envois de photo échouent |
| `WARN` + `Debit depasse` + `auth:` en rafale | tentative de force brute |
| `WARN` + `Reutilisation d'un jeton de rafraichissement` | jeton volé ; la lignée a été révoquée |
| `ERROR` + `ecartee : terme` | un texte de recommandation ou de notification a été refusé par le contrôle de formulation : défaut de code à corriger |
| `ERROR` + `Reglages introuvables` | incohérence de la base |

---

## 6. Liste de contrôle avant déploiement

**Secrets et configuration**

- [ ] `JWT_SECRET` généré aléatoirement, jamais celui du dépôt
- [ ] Mot de passe PostgreSQL et clés S3 propres à la production
- [ ] Secrets fournis par l'orchestrateur, pas par un fichier dans l'image
- [ ] `CORS_ORIGINS` = les origines réelles, sans `*`
- [ ] `SWAGGER_ENABLED=false`
- [ ] `DATABASE_SSL=true`, `DATABASE_LOGGING=false`
- [ ] `STORAGE_ENDPOINT` en `https`
- [ ] `TRUST_PROXY_HOPS` réglé selon l'architecture réelle
- [ ] `DATABASE_POOL_MAX` × nombre d'instances bien en dessous de `max_connections`

**Infrastructure**

- [ ] PostgreSQL 18.7+ avec `uuidv7()` disponible
- [ ] Stockage S3 réel, seau **privé** — pas l'image MinIO archivée
- [ ] TLS terminé en amont ; l'API n'est pas joignable en clair depuis
      l'extérieur
- [ ] Sauvegarde de la base **et** du seau, et une restauration déjà essayée
- [ ] Chiffrement au repos décidé et contractualisé

**Application**

- [ ] Migrations jouées comme étape séparée, avant la bascule
- [ ] Seau créé (`storage:init`)
- [ ] Catalogue alimentaire **réel** importé — pas le fichier d'exemple
- [ ] Catalogue d'activités importé
- [ ] `GET /api/v1/health` répond `ok` sur les deux dépendances
- [ ] Sonde de **vie** branchée sur `/health/live`, disponibilité sur `/health`

**À savoir avant d'ouvrir au public** — repris de `docs/securite.md` §5

- [ ] Les alertes d'allergènes reposent sur le **nom** : « crème fraîche » ne
      déclenche pas d'alerte au lait. Pour un utilisateur anaphylactique, c'est
      la limite la plus sérieuse du projet.
- [ ] **Aucun compte ne peut être supprimé** : aucun droit à l'effacement n'est
      exerçable aujourd'hui.
- [ ] Retirer un consentement n'a aucune conséquence.
- [ ] Aucune vérification d'adresse e-mail.
- [ ] L'analyse de photo est une **simulation** (`simulation-interne`), qui ne
      reconnaît rien de réel et le dit dans chaque réponse.
- [ ] La limitation de débit n'est pas partagée entre instances.
- [ ] Ni test d'intrusion, ni revue de sécurité par un tiers.

---

## 7. Ce qui n'est pas prêt, et n'a pas été fait

| Sujet | Pourquoi |
|---|---|
| **Le déploiement lui-même** | Interdit sans votre autorisation. Aucun hébergeur n'a été contacté, aucune image n'a été publiée, aucun secret de production n'existe. |
| **Un registre d'images** | Publier une image est un acte de déploiement. La CI construit, charge, teste — et ne pousse pas. |
| **Un moteur d'IA réel** — **mis de côté par le propriétaire le 2026-12-11** | Le modèle est en conception dans un projet séparé ; il sera intégré quand il sera prêt. Seule la simulation existe d'ici là, derrière une interface prévue pour la remplacer en une ligne (`ai.module.ts`). **Ce n'est donc plus un point bloquant du backend**, mais la mise en service avec la simulation doit être un choix conscient : les analyses ne reconnaissent rien. |
| ~~**Un ordonnanceur**~~ — **LIVRÉ le 2026-12-11, ÉTEINT par défaut** | Les trois rappels ont un producteur : une passe périodique, sans dépendance ajoutée, avec un verrou consultatif PostgreSQL contre le doublon multi-instances et le fuseau de chaque compte. **`REMINDERS_ENABLED=false` par défaut** : à allumer quand vous avez relu les heures et les textes. Voir D-033. |
| **L'envoi push** | Les rappels écrivent des lignes de `notifications`, que l'utilisateur voit en ouvrant son écran. Un push demande une table `device_tokens`, un fournisseur réel (APNs/FCM), et ferait du consentement `push_notifications` son verrou. Rien n'est simulé à sa place. |
| **Des métriques** | Pas de `/metrics`, pas de traces. Les journaux et les deux sondes sont tout ce qu'il y a. |
| **Un déploiement sans interruption documenté** | La séquence du §3.2 suppose un répartiteur qui sait retirer une instance. Les détails dépendent de l'hébergeur retenu. |
