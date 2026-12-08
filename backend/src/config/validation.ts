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
}
