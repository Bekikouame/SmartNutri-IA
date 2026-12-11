# =============================================================================
# SmartNutri AI — backend : image de production
# -----------------------------------------------------------------------------
#   docker build -t smartnutri-backend:local .
#   docker run --rm -p 3000:3000 --env-file .env.docker smartnutri-backend:local
#
# Trois etapes, et chacune a une raison :
#
#   1. « deps »    installe TOUTES les dependances, y compris de developpement,
#                  parce que la compilation en a besoin ;
#   2. « build »   compile TypeScript vers dist/ ;
#   3. « runtime » repart d'une image vierge et ne recoit que dist/, les
#                  dependances de PRODUCTION et package.json.
#
# L'interet n'est pas la taille : c'est que le compilateur TypeScript, le CLI
# NestJS, ESLint et les 900 tests ne sont PAS dans l'image qui tourne. Moins de
# code expose, et aucun outil de developpement a disposition d'un attaquant qui
# obtiendrait une execution de commande.
# =============================================================================

# Version epinglee a l'exact, et identique a .nvmrc : une image « 24 » suivrait
# les montees de mineure, et un correctif de Node pourrait arriver en
# production sans qu'aucun commit ne le dise.
ARG NODE_VERSION=24.23.0

# -----------------------------------------------------------------------------
# 1. Dependances completes
# -----------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS deps

WORKDIR /app

# Les deux fichiers de verrouillage SEULS, avant le code : tant qu'ils ne
# changent pas, Docker reutilise cette couche et l'installation n'est pas
# refaite. Copier tout le projet ici invaliderait le cache a chaque ligne de
# code modifiee.
COPY package.json package-lock.json ./

# `npm ci` et non `npm install` : il installe EXACTEMENT ce que le verrou
# decrit, et echoue si package.json et package-lock.json divergent. Une
# construction ne doit jamais choisir une version elle-meme.
RUN npm ci

# -----------------------------------------------------------------------------
# 2. Compilation
# -----------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS build

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src

RUN npm run build

# -----------------------------------------------------------------------------
# 3. Image d'execution
# -----------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS runtime

# `production` conditionne le comportement de certaines bibliotheques, et
# l'application s'en sert pour refuser les configurations dangereuses (voir
# src/config/validation.ts). Elle reste surchargeable par l'orchestrateur.
ENV NODE_ENV=production

# Pas de fichier .env dans l'image : la configuration vient de
# l'orchestrateur. `ignoreEnvFile` est d'ailleurs actif en production, donc un
# .env copie ici serait ignore - et resterait lisible par qui obtient l'image.
WORKDIR /app

# Dependances de production uniquement. `npm ci --omit=dev` repart du verrou,
# donc les versions sont celles qui ont ete compilees et testees.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist

# package.json est deja la, et il doit y rester : `HealthService` y lit la
# version applicative au demarrage. Sans lui, la supervision annoncerait
# « 0.0.0-unknown ».

# L'utilisateur `node` existe dans l'image officielle, sans mot de passe et
# sans shell de connexion. Tourner en root dans un conteneur reste une
# elevation offerte en cas d'evasion ; rien ici n'a besoin de privileges.
# Les fichiers restent la propriete de root, donc en lecture seule pour le
# processus : il n'ecrit rien sur son disque.
USER node

EXPOSE 3000

# La sonde interroge la route de VIE, pas celle de disponibilite : un echec de
# HEALTHCHECK fait redemarrer le conteneur, et une panne de PostgreSQL ne doit
# pas provoquer des redemarrages en boucle d'un processus sain. La readiness,
# elle, est l'affaire du repartiteur de charge.
#
# `fetch` est natif depuis Node 18 : aucun curl, aucun wget a installer.
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/v1/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

# `--enable-source-maps` : une pile d'appels de production doit pointer les
# lignes du TypeScript, sinon un incident se diagnostique sur du code compile.
# Le cout est une lecture de fichier au demarrage.
#
# Forme « exec » (sans shell) : le processus Node est PID 1 et recoit donc
# directement le SIGTERM de l'orchestrateur, ce qui declenche l'arret propre
# active par `enableShutdownHooks` dans main.ts. Avec un shell intermediaire,
# le signal serait avale et l'arret se terminerait par un SIGKILL, connexions
# PostgreSQL ouvertes comprises.
CMD ["node", "--enable-source-maps", "dist/main.js"]
