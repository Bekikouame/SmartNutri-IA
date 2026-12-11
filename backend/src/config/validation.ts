import { z } from 'zod';

/**
 * Validation des variables d'environnement.
 *
 * ROLE
 * Garantir qu'au demarrage, toute variable dont l'application depend existe
 * et possede un type exploitable. Un processus Node lit les variables
 * d'environnement sous forme de chaines de caracteres : sans validation,
 * `PORT=abc` donne un port `NaN` et `SWAGGER_ENABLED=false` est une chaine
 * non vide donc evaluee comme vraie. Ces deux erreurs sont silencieuses.
 *
 * REGLE DE SECURITE
 * On echoue au demarrage (« fail fast ») plutot que de retomber sur des
 * valeurs par defaut en production. Un backend qui demarre avec une
 * configuration incomplete est plus dangereux qu'un backend qui ne demarre
 * pas : l'incident est alors detecte en production et non au deploiement.
 */

/** Separateur utilise pour les listes de valeurs dans une variable unique. */
const LIST_SEPARATOR = ',';

/** Valeurs textuelles acceptees pour un booleen d'environnement. */
const BOOLEAN_LITERALS = ['true', 'false', '1', '0'] as const;

/**
 * Construit un schema de booleen lisible depuis l'environnement.
 *
 * @param defaultValue valeur retenue lorsque la variable est absente
 *
 * POURQUOI CE DETOUR
 * `process.env` ne contient que des chaines. La chaine « false » est non
 * vide, donc evaluee comme VRAIE par JavaScript : `Boolean('false') === true`.
 * Sans conversion explicite, `SWAGGER_ENABLED=false` exposerait la
 * documentation en production. On n'accepte donc que quatre valeurs, et toute
 * autre saisie fait echouer le demarrage au lieu d'etre interpretee.
 */
const booleanFromEnv = (defaultValue: boolean) =>
  z
    .string()
    .optional()
    .transform((value) => (value ?? String(defaultValue)).trim().toLowerCase())
    .refine(
      (value): value is (typeof BOOLEAN_LITERALS)[number] =>
        (BOOLEAN_LITERALS as readonly string[]).includes(value),
      {
        message: `doit valoir ${BOOLEAN_LITERALS.join(', ')}`,
      },
    )
    .transform((value) => value === 'true' || value === '1');

/**
 * Construit un schema de liste lue depuis une variable unique.
 *
 * @param defaultValue liste par defaut, sous sa forme « a,b,c »
 *
 * Les entrees vides sont supprimees : « a,,b » donnerait sinon une origine
 * CORS vide, acceptee par certains navigateurs.
 */
const stringListFromEnv = (defaultValue: string) =>
  z
    .string()
    .optional()
    .transform((value) =>
      (value ?? defaultValue)
        .split(LIST_SEPARATOR)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    );

/** Niveaux de journalisation acceptes par le logger de NestJS. */
export const LOG_LEVELS = ['error', 'warn', 'log', 'debug', 'verbose'] as const;

/** Environnements d'execution reconnus. */
export const NODE_ENVIRONMENTS = ['development', 'test', 'production'] as const;

/**
 * Schema complet de l'environnement attendu.
 *
 * Toute variable ajoutee ici devient OBLIGATOIRE au demarrage, sauf si elle
 * recoit une valeur par defaut. C'est voulu : une variable facultative que le
 * code utilise reellement est une panne differee.
 */
export const environmentSchema = z.object({
  NODE_ENV: z.enum(NODE_ENVIRONMENTS).default('development'),

  /** `coerce` convertit la chaine en nombre ; `int` rejette « 3000.5 ». */
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  HOST: z.string().min(1).default('0.0.0.0'),

  CORS_ORIGINS: stringListFromEnv('http://localhost:3000'),

  SWAGGER_ENABLED: booleanFromEnv(true),

  LOG_LEVEL: z.enum(LOG_LEVELS).default('debug'),

  /* --- PostgreSQL ---------------------------------------------------------
     Aucune valeur par defaut pour l'hote, l'utilisateur, le mot de passe et
     le nom de la base : ces quatre variables doivent etre fournies
     explicitement. Un defaut du type « localhost / postgres / postgres »
     ferait qu'un deploiement de production mal configure tenterait de se
     connecter a une base inattendue au lieu d'echouer franchement.          */
  DATABASE_HOST: z.string().min(1, { message: 'est obligatoire' }),
  DATABASE_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  DATABASE_USER: z.string().min(1, { message: 'est obligatoire' }),
  DATABASE_PASSWORD: z.string().min(1, { message: 'est obligatoire' }),
  DATABASE_NAME: z.string().min(1, { message: 'est obligatoire' }),

  /** Journalisation des requetes SQL emises par TypeORM. */
  DATABASE_LOGGING: booleanFromEnv(false),

  /** Taille maximale du pool de connexions. */
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

  /** Chiffrement TLS de la connexion a PostgreSQL. */
  DATABASE_SSL: booleanFromEnv(false),

  /* --- Authentification (etape 4) -----------------------------------------
     AUCUNE valeur par defaut pour le secret, deliberement. Un secret par
     defaut est pire qu'un secret absent : l'application demarrerait et
     signerait des jetons que n'importe qui connaissant le depot pourrait
     forger. Mieux vaut un refus de demarrer.

     32 octets minimum : HS256 utilise HMAC-SHA-256, dont la cle doit valoir au
     moins la taille du condensat pour que la signature ait la robustesse
     annoncee. Une cle plus courte reduit la securite reelle sans que rien ne
     le signale.                                                             */
  JWT_SECRET: z
    .string()
    .min(32, { message: 'doit faire au moins 32 caracteres (cle HMAC-SHA-256)' }),

  /** Duree de vie du jeton d'acces. Courte par construction : un jeton
   *  d'acces ne peut pas etre revoque, seul son expiration le neutralise. */
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),

  /** Duree de vie d'un jeton de rafraichissement. Celui-ci est revocable,
   *  donc sa duree peut etre longue sans affaiblir la deconnexion. */
  JWT_REFRESH_TTL_SECONDS: z.coerce.number().int().min(3600).max(31_536_000).default(2_592_000),

  /** Emetteur et destinataire inscrits dans le jeton. Verifies a la lecture :
   *  un jeton signe avec le meme secret mais destine a un autre service est
   *  alors refuse. */
  JWT_ISSUER: z.string().min(1).default('smartnutri-backend'),
  JWT_AUDIENCE: z.string().min(1).default('smartnutri-app'),

  /* --- Stockage des images, compatible S3 (etape 7) ---------------------
     Le §9 interdit de stocker les images dans PostgreSQL et impose un
     service de fichiers independant, compatible S3.

     Aucune valeur par defaut pour les identifiants ni pour le seau, pour la
     meme raison que la base de donnees : un defaut ferait qu'un deploiement
     mal configure ecrirait des photos de repas dans un seau inattendu, au
     lieu d'echouer franchement.

     STORAGE_ENDPOINT est l'URL du service. Elle est OBLIGATOIRE ici parce que
     le projet se developpe contre un MinIO local ; face a AWS S3 on y met
     l'URL regionale. STORAGE_FORCE_PATH_STYLE existe pour la meme raison :
     MinIO attend `http://hote/seau/cle`, alors qu'AWS prefere
     `https://seau.s3.region.amazonaws.com/cle`.                           */
  STORAGE_ENDPOINT: z
    .string()
    .url({ message: 'doit etre une URL valide' })
    /* `url()` seul ne suffit PAS, constate en ecrivant les tests : il accepte
       « localhost:9000 », que `new URL` analyse comme une URL de schema
       « localhost: ». Le SDK S3 echouerait alors au premier appel, avec un
       message sans rapport avec la cause. Le schema est donc contraint
       explicitement - ce qui ferme aussi la porte a `ftp://`, que `url()`
       accepte egalement. */
    .refine((valeur) => valeur.startsWith('http://') || valeur.startsWith('https://'), {
      message: 'doit commencer par http:// ou https://',
    }),
  STORAGE_REGION: z.string().min(1).default('us-east-1'),
  STORAGE_ACCESS_KEY: z.string().min(1, { message: 'est obligatoire' }),
  STORAGE_SECRET_KEY: z.string().min(1, { message: 'est obligatoire' }),
  STORAGE_BUCKET: z.string().min(1, { message: 'est obligatoire' }),
  STORAGE_FORCE_PATH_STYLE: booleanFromEnv(true),

  /* Duree de vie d'une URL pre-signee de LECTURE, en secondes. Courte par
     necessite : une fois emise, elle donne acces a la photo sans jeton. 60 a
     3600, defaut 300 (5 minutes) - le temps d'afficher un ecran, pas de
     partager un lien.                                                      */
  STORAGE_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(300),

  /* --- Moteur d'analyse d'images (etape 8) -------------------------------

     Il n'y a PAS de variable choisissant le fournisseur. Une seule
     implementation existe - la simulation - et une variable a valeur unique
     serait un reglage mort qui donnerait l'illusion d'un choix. Le jour ou un
     moteur reel existera, c'est la liaison du jeton dans `ai.module.ts` qui
     changera, a un seul endroit, et une variable sera ajoutee ici pour de
     bonnes raisons.

     AI_ANALYSIS_TIMEOUT_MS est le delai accorde a UNE analyse, exige par le
     §8. Le plancher de 100 ms evite un delai si court qu'aucun moteur ne
     pourrait repondre ; le plafond de 2 minutes evite qu'une requete HTTP
     reste suspendue indefiniment.                                          */
  AI_ANALYSIS_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(15_000),

  /* Latence artificielle du fournisseur simule. Zero par defaut : elle ne sert
     pas a « faire vrai », mais a rendre le timeout ci-dessus verifiable par un
     test qui demande plus de temps que le delai accorde.                    */
  AI_SIMULATED_LATENCY_MS: z.coerce.number().int().min(0).max(60_000).default(0),

  /* --- Limitation de debit (etape 13) ------------------------------------

     Le §9 exige un « rate limiting ». Trois variables plutot qu'une seule :
     la limite generale protege la base d'un client emballe, tandis que la
     limite des routes d'authentification protege les COMPTES d'une attaque
     par force brute. Les deux n'ont pas le meme ordre de grandeur - un ecran
     qui s'ouvre fait dix requetes legitimes, une connexion n'en fait qu'une.

     Les valeurs par defaut sont volontairement genereuses : une limite trop
     basse se remarque par des 429 chez des utilisateurs honnetes, ce qui est
     pire qu'inutile puisqu'on la relache alors sans mesure.                 */
  RATE_LIMIT_TTL_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(100_000).default(120),
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().min(1).max(10_000).default(10),

  /* --- Rappels programmes (correction, priorite 7) ---------------------

     Les trois rappels du §5.20 - repas, hydratation, activite - demandaient
     trois choses que l'etape 12 n'avait pas : un ordonnanceur, un verrou
     anti-doublon, et le FUSEAU de l'utilisateur. Le fuseau existe depuis la
     migration `SuiviEtActivites` ; les deux autres sont ecrits dans le projet.

     Ce qui reste ici, ce sont les SEULES decisions de produit du mecanisme :
     a quelle heure locale un rappel devient legitime, et au bout de combien de
     jours une absence de seance en merite un. Elles sont dans
     l'environnement, et non dans le code, pour que le proprietaire du projet
     puisse les changer sans qu'une ligne de TypeScript bouge - et pour qu'un
     reglage impose par moi ne passe pas pour une regle du domaine.          */

  /* Interrupteur general. FAUX par defaut, et c'est deliberé : un traitement
     de fond qui ECRIT des messages a des utilisateurs ne doit pas s'allumer
     parce qu'on a deploye. Il s'allume quand les heures et les textes ont ete
     relus.                                                                  */
  REMINDERS_ENABLED: booleanFromEnv(false),

  /* Periode de balayage. Quinze minutes : un rappel « a partir de 15 h »
     tombe donc entre 15 h 00 et 15 h 15 locales. Plus court multiplierait les
     requetes sans rien gagner - la precision utile d'un rappel quotidien
     n'est pas la minute.                                                    */
  REMINDERS_SCAN_INTERVAL_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),

  /* Nombre maximal de comptes traites par type et par passe. Une borne, pas
     une pagination : si elle est atteinte, les comptes restants seront vus a
     la passe suivante, et le journal le dit.                                */
  REMINDERS_BATCH_MAX: z.coerce.number().int().min(1).max(100_000).default(500),

  /* Heures LOCALES a partir desquelles chaque rappel devient legitime.
     Bornees a 0-23 : ce sont des heures, pas des decalages.                 */
  REMINDER_HYDRATION_HOUR: z.coerce.number().int().min(0).max(23).default(15),
  REMINDER_MEAL_HOUR: z.coerce.number().int().min(0).max(23).default(20),
  REMINDER_ACTIVITY_HOUR: z.coerce.number().int().min(0).max(23).default(18),

  /* Jours sans AUCUNE seance notee avant qu'un rappel d'activite soit
     legitime. Au moins 1 : a zero, le rappel partirait le jour meme, ce qui
     n'aurait aucun sens.                                                    */
  REMINDER_ACTIVITY_INACTIVE_DAYS: z.coerce.number().int().min(1).max(365).default(3),

  /* Nombre de mandataires de confiance devant l'application.

     Derriere un repartiteur de charge, toutes les requetes arrivent avec
     l'adresse du repartiteur : la limitation de debit compterait alors TOUS
     les utilisateurs ensemble, et le premier emballe ferait repondre 429 aux
     autres. Express ne lit `X-Forwarded-For` que si on le lui dit, et lui
     faire confiance sans mandataire reel permettrait a n'importe quel client
     de falsifier son adresse pour contourner la limite.

     0 par defaut : aucune confiance. C'est le reglage sur a changer
     explicitement au deploiement, et il est dans la liste de controle.      */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),

  /* --- Verification des adresses e-mail --------------------------------

     EMAIL_VERIFICATION_TTL_SECONDS borne la validite du lien. Court par
     necessite : le lien vaut activation du compte, et il circule dans une
     boite aux lettres qui n'est pas forcement la sienne - c'est tout l'objet
     de la verification. 10 minutes a 7 jours, defaut 24 heures.

     APP_PUBLIC_BASE_URL est l'adresse a laquelle le CLIENT est joignable, et
     non celle de l'API : le lien d'un e-mail doit ouvrir une page, pas une
     requete JSON. Aucune valeur par defaut sensee n'existe - un lien vers
     « localhost » dans un e-mail reel ne menerait nulle part -, mais une
     valeur est exigee pour que le lien soit formable.

     MAIL_FROM est l'adresse d'expedition annoncee. Elle n'a aucun effet avec
     le fournisseur simule ; elle en aura avec un vrai.                      */
  EMAIL_VERIFICATION_TTL_SECONDS: z.coerce.number().int().min(600).max(604_800).default(86_400),
  APP_PUBLIC_BASE_URL: z.string().url().default('http://localhost:8080'),
  MAIL_FROM: z.string().email().default('ne-pas-repondre@smartnutri.test'),
});

/** Environnement valide, type de facon stricte et utilisable sans conversion. */
export type ValidatedEnvironment = z.infer<typeof environmentSchema>;

/**
 * Valide l'environnement et interrompt le demarrage en cas d'erreur.
 *
 * @param rawEnvironment variables brutes, typiquement `process.env`
 * @returns l'environnement valide et converti
 * @throws {Error} message listant chaque variable fautive et la raison
 *
 * Cette fonction est branchee sur l'option `validate` de `ConfigModule`,
 * donc executee avant l'instanciation du moindre service.
 */
export function validateEnvironment(rawEnvironment: Record<string, unknown>): ValidatedEnvironment {
  const result = environmentSchema.safeParse(rawEnvironment);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => {
        const variableName = issue.path.join('.') || '(racine)';
        return `  - ${variableName} : ${issue.message}`;
      })
      .join('\n');

    throw new Error(
      `Configuration d'environnement invalide.\n${details}\n` +
        'Verifiez votre fichier .env (modele : .env.example).',
    );
  }

  assertProductionSafety(result.data);
  assertTestIsolation(result.data);

  return result.data;
}

/**
 * Nombre minimal de caracteres DISTINCTS exige d'un secret de signature en
 * production. La longueur seule ne mesure pas l'entropie : une chaine de 32
 * fois le meme caractere satisfait `min(32)` sans etre un secret.
 */
const MINIMUM_CARACTERES_DISTINCTS_SECRET = 12;

/**
 * Valeurs de secret publiees dans le depot, donc connues de tous.
 *
 * Elles sont utilisables en developpement et en test - ou aucune donnee reelle
 * n'existe - mais refusees en production.
 */
const SECRETS_INTERDITS = new Set([
  'changez-ce-secret-en-production-32-caracteres-minimum',
  'secret-de-test-uniquement-32-caracteres-minimum-ok',
  // Cles du stockage local, publiees dans .env.example et .env.test.
  'smartnutri_local_dev_storage',
  'cle-de-test-du-stockage-uniquement',
]);

/**
 * Refuse les configurations dangereuses en production.
 *
 * @param environment environnement deja valide syntaxiquement
 * @throws {Error} si une regle de securite de production est enfreinte
 *
 * Ces controles ne peuvent pas etre exprimes dans le schema zod, car ils
 * dependent de la combinaison de plusieurs variables.
 */
function assertProductionSafety(environment: ValidatedEnvironment): void {
  if (environment.NODE_ENV !== 'production') {
    return;
  }

  // Une origine « * » autorise n'importe quel site a appeler l'API avec les
  // identifiants de l'utilisateur.
  if (environment.CORS_ORIGINS.includes('*')) {
    throw new Error(
      'CORS_ORIGINS ne peut pas contenir « * » lorsque NODE_ENV=production. ' +
        'Listez explicitement les origines autorisees.',
    );
  }

  // Un secret de signature faible annule l'interet du JWT : quiconque le
  // devine peut forger un jeton pour n'importe quel utilisateur. La longueur
  // seule ne suffit pas a le garantir - « aaaa...a » fait 32 caracteres.
  const caracteresDistincts = new Set(environment.JWT_SECRET).size;
  if (caracteresDistincts < MINIMUM_CARACTERES_DISTINCTS_SECRET) {
    throw new Error(
      `JWT_SECRET ne comporte que ${String(caracteresDistincts)} caracteres distincts, ` +
        `alors que ${String(MINIMUM_CARACTERES_DISTINCTS_SECRET)} au moins sont attendus ` +
        'lorsque NODE_ENV=production. Generez-le aleatoirement, par exemple avec : ' +
        'openssl rand -base64 48',
    );
  }

  if (SECRETS_INTERDITS.has(environment.JWT_SECRET)) {
    throw new Error(
      "JWT_SECRET reprend une valeur d'exemple presente dans le depot. " +
        'Generez un secret propre a cet environnement : openssl rand -base64 48',
    );
  }

  // Sans TLS, les identifiants PostgreSQL et les donnees personnelles
  // circulent en clair sur le reseau.
  if (!environment.DATABASE_SSL) {
    throw new Error(
      'DATABASE_SSL doit valoir true lorsque NODE_ENV=production : sans TLS, ' +
        'les identifiants et les donnees personnelles circulent en clair.',
    );
  }

  // Les requetes SQL journalisees contiennent les valeurs des parametres,
  // donc des donnees de sante (allergies, poids) et des adresses e-mail.
  if (environment.DATABASE_LOGGING) {
    throw new Error(
      'DATABASE_LOGGING doit valoir false lorsque NODE_ENV=production : les ' +
        'requetes journalisees contiennent des donnees personnelles.',
    );
  }

  // Un seau d'images de repas contient des donnees personnelles (§9). Sans
  // TLS, la photo ET la cle secrete du stockage circulent en clair.
  if (!environment.STORAGE_ENDPOINT.startsWith('https://')) {
    throw new Error(
      `STORAGE_ENDPOINT vaut « ${environment.STORAGE_ENDPOINT} », qui n'est pas en ` +
        'https, alors que NODE_ENV=production. Les photos de repas sont des donnees ' +
        'personnelles : elles ne doivent pas circuler en clair.',
    );
  }

  if (SECRETS_INTERDITS.has(environment.STORAGE_SECRET_KEY)) {
    throw new Error(
      "STORAGE_SECRET_KEY reprend une valeur d'exemple presente dans le depot. " +
        'Generez une cle propre a cet environnement.',
    );
  }
}

/**
 * Empeche une suite de tests d'atteindre une base qui n'est pas de test.
 *
 * @param environment environnement deja valide syntaxiquement
 * @throws {Error} si NODE_ENV=test pointe vers une base non suffixee « _test »
 *
 * POURQUOI CE GARDE-FOU EST INDISPENSABLE
 * Les tests d'integration vident et recreent des tables. Une erreur de
 * configuration — un `.env` qui prend le pas, une variable oubliee en CI —
 * suffirait a DETRUIRE la base de developpement, voire de production. La
 * convention de nommage est verifiee au demarrage : c'est une protection
 * mecanique, qui ne repose pas sur la vigilance.
 */
function assertTestIsolation(environment: ValidatedEnvironment): void {
  const targetsTestDatabase = environment.DATABASE_NAME.endsWith('_test');

  // Sens 1 — une suite de tests ne doit jamais viser une base qui n'est pas
  // de test : les tests effacent des donnees.
  if (environment.NODE_ENV === 'test' && !targetsTestDatabase) {
    throw new Error(
      `Refus de demarrer : NODE_ENV=test mais DATABASE_NAME vaut ` +
        `« ${environment.DATABASE_NAME} », qui ne se termine pas par « _test ». ` +
        'Les tests effacent des donnees : ils ne doivent jamais viser une base ' +
        'de developpement ou de production.',
    );
  }

  // Sens 2 — reciproque, ajoutee apres un defaut REEL constate a l'etape 2 :
  // l'application de developpement demarrait sur la base de test parce que
  // `.env.test` etait charge en permanence. Le travail de developpement
  // etait alors efface au prochain lancement de la suite de tests. Ce
  // controle rend ce scenario impossible, quelle que soit la cause.
  if (environment.NODE_ENV !== 'test' && targetsTestDatabase) {
    throw new Error(
      `Refus de demarrer : DATABASE_NAME vaut « ${environment.DATABASE_NAME} », ` +
        `une base de TEST, alors que NODE_ENV vaut « ${environment.NODE_ENV} ». ` +
        'La suite de tests efface cette base : aucun autre environnement ne ' +
        'doit y travailler.',
    );
  }

  // Meme raisonnement pour le SEAU d'images, ajoute a l'etape 7. La suite de
  // tests depose et supprime de vrais objets : si elle visait le seau de
  // developpement, elle effacerait des photos de travail. Et dans l'autre
  // sens, l'application de developpement ecrirait dans un seau que les tests
  // vident.
  const targetsTestBucket = environment.STORAGE_BUCKET.endsWith('-test');

  if (environment.NODE_ENV === 'test' && !targetsTestBucket) {
    throw new Error(
      `Refus de demarrer : NODE_ENV=test mais STORAGE_BUCKET vaut ` +
        `« ${environment.STORAGE_BUCKET} », qui ne se termine pas par « -test ». ` +
        'La suite de tests supprime des objets : elle ne doit jamais viser un seau ' +
        'de developpement ou de production.',
    );
  }

  if (environment.NODE_ENV !== 'test' && targetsTestBucket) {
    throw new Error(
      `Refus de demarrer : STORAGE_BUCKET vaut « ${environment.STORAGE_BUCKET} », ` +
        `un seau de TEST, alors que NODE_ENV vaut « ${environment.NODE_ENV} ».`,
    );
  }
}
