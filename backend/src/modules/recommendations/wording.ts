/**
 * Discipline de formulation des recommandations.
 *
 * ## POURQUOI CE FICHIER EXISTE
 *
 * Le §5.16 impose que les recommandations « restent equilibrees, non
 * culpabilisantes et non medicales ». C'est une exigence de **texte**, et un
 * texte ne se verifie pas par relecture : il suffit qu'un developpeur ajoute
 * une regle six mois plus tard avec « vous devez manger moins » pour que la
 * garantie tombe, sans qu'aucun test ne rougisse.
 *
 * Ce fichier transforme donc l'exigence en **controle execute**. Chaque texte
 * produit par le moteur passe par `verifierFormulation` avant d'etre inscrit en
 * base. Un texte en faute n'est pas corrige automatiquement : il est **ecarte**
 * et journalise en erreur, les autres recommandations partant normalement. Une
 * recommandation manquante est un defaut ; une recommandation culpabilisante
 * sur des donnees de sante en est un autre, bien plus grave.
 *
 * ## CE QUE CE CONTROLE NE PEUT PAS FAIRE
 *
 * Il ne juge pas le ton d'une phrase, seulement la presence de termes. C'est
 * pourquoi il n'est **pas** la garantie principale. La garantie principale est
 * structurelle, et tient en une phrase :
 *
 *   **le moteur ne suggere aucun aliment.**
 *
 * Il ne lit jamais `food_items.name`, et ne nomme donc jamais un plat. Deux
 * consequences, toutes deux verifiees par des tests :
 *
 *  1. Aucune recommandation ne peut entrer en conflit avec une allergie
 *     declaree, puisque aucune ne propose d'aliment. C'est ainsi que le §9 est
 *     tenu honnetement - et non par un rapprochement de noms, qui ne voit pas
 *     le lait dans la creme fraiche (mesure a l'etape 8).
 *  2. Aucune recommandation ne peut constituer une restriction alimentaire au
 *     sens du §5.3, puisque aucune ne parle d'aliment.
 *
 * Le moteur rapporte des observations sur les donnees de l'utilisateur, et
 * l'invite a agir. Il ne prescrit rien.
 */

/**
 * Termes bannis parce qu'ils **culpabilisent**.
 *
 * Les formes imperatives (« vous devez », « il faut ») sont incluses : une
 * injonction sur un comportement alimentaire ou sportif est la definition meme
 * d'un conseil culpabilisant, meme quand l'intention est bonne.
 */
export const TERMES_CULPABILISANTS: readonly string[] = [
  'vous devez',
  'vous devriez',
  'il faut que vous',
  'il faudrait que vous',
  'vous auriez du',
  'vous n’avez pas respecte',
  'vous n’avez pas tenu',
  'echec',
  'rate',
  // Une seule forme suffit : le motif est ancre au debut du mot et ouvert a la
  // fin, donc « mauvais » attrape aussi « mauvaise » et « mauvaises ».
  'mauvais',
  'coupable',
  'faute',
  'decevant',
  'insuffisant',
  'paresse',
  'manque de volonte',
  'manque de discipline',
  'sans excuse',
  'trop gras',
  'trop sucre',
  // Trouves par un test de l'etape 10 : la liste bannissait « trop gras » mais
  // laissait passer « vous avez trop mange », qui est le meme reproche en plus
  // direct. « mangez » est banni sous toutes ses formes : l'application n'a pas
  // a donner d'ordre alimentaire, ce que le §5.3 interdit explicitement.
  'trop mange',
  'mal mange',
  'mangez',
  'excessif',
  'exces',
];

/**
 * Termes bannis parce qu'ils relevent du **medical**.
 *
 * Nommer une pathologie, un symptome, une carence ou un traitement fait sortir
 * l'application de son role. Le §5.16 l'interdit, et pour une raison solide :
 * l'application n'a ni les donnees ni la qualification pour le faire, et un
 * utilisateur lirait un diagnostic la ou il n'y a qu'une statistique.
 *
 * `imc` et `metabolisme de base` figurent ici parce qu'ils seraient des
 * chiffres **derives du corps** : le serveur refuse deja de les calculer
 * (§5.3), il n'a donc aucune raison de les nommer.
 */
export const TERMES_MEDICAUX: readonly string[] = [
  'diagnostic',
  'diagnostique',
  'symptome',
  'pathologie',
  'maladie',
  'carence',
  'deficience',
  'traitement',
  'prescription',
  'prescrire',
  'posologie',
  'dose',
  'medicament',
  'obesite',
  'obese',
  'denutrition',
  'anorexie',
  'boulimie',
  'diabete',
  'cholesterol',
  'hypertension',
  'imc',
  'indice de masse corporelle',
  'metabolisme de base',
  'jeune intermittent',
  'regime',
];

/**
 * Termes bannis parce qu'ils **rassurent sur un allergene**.
 *
 * Le §9 est explicite : « Une simple detection visuelle ne suffit jamais a
 * confirmer l'absence d'allergenes. » Une recommandation peut donc **alerter**,
 * jamais rassurer. Ces formulations n'apparaissent dans aucune alerte legitime :
 * elles ne peuvent etre qu'une affirmation d'innocuite.
 *
 * La tournure inverse - « une analyse d'image ne peut jamais confirmer qu'un
 * plat est sans danger » - est un avertissement, et reste donc autorisee : le
 * controle porte sur les affirmations d'absence, pas sur le mot « allergene ».
 */
export const TERMES_RASSURANTS: readonly string[] = [
  'sans allergene',
  'aucun allergene',
  'exempt d’allergene',
  'exempt d’allergenes',
  'sans danger',
  'sans risque',
  'garanti',
  'vous pouvez consommer',
  'vous pouvez manger sans',
];

/** Les trois familles, pour les tests et pour le message d'erreur. */
export const FAMILLES_INTERDITES = {
  culpabilisant: TERMES_CULPABILISANTS,
  medical: TERMES_MEDICAUX,
  rassurant: TERMES_RASSURANTS,
} as const;

export type FamilleInterdite = keyof typeof FAMILLES_INTERDITES;

/** Ce qu'un controle en echec rapporte. */
export interface FormulationEnFaute {
  readonly famille: FamilleInterdite;
  readonly terme: string;
}

/**
 * Replie un texte pour la comparaison : minuscules, sans accent, apostrophes
 * normalisees.
 *
 * Fait en TypeScript et non par `sans_accent` de PostgreSQL : le controle doit
 * s'executer **avant** toute requete d'ecriture, pour que le texte en faute
 * n'atteigne jamais la base.
 *
 * `normalize('NFD')` decompose les caracteres accentues en lettre + accent, et
 * la plage `̀-ͯ` retire les accents ainsi isoles. C'est la methode
 * standard, et elle traite « é » comme « e » sans table de correspondance.
 */
function replier(texte: string): string {
  return (
    texte
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      // Les deux apostrophes sont ramenees a la typographique, celle employee
      // dans les listes ci-dessus : sans cela, « n'avez » et « n’avez »
      // passeraient l'un et pas l'autre.
      .replace(/'/g, '’')
  );
}

/** Echappe les metacaracteres pour construire un motif a partir d'un terme. */
function echapper(terme: string): string {
  return terme.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Motif de recherche d'un terme : ancre au DEBUT du mot, ouvert a la fin.
 *
 * ## LES TROIS FORMES ENVISAGEES
 *
 * | Forme | Probleme |
 * |---|---|
 * | `includes(terme)` | « rate » se trouve dans « pirate ». Faux positifs. |
 * | `\bterme\b` | « insuffisant » ne correspond pas a « insuffisants ». Faux negatifs sur chaque pluriel et chaque accord. |
 * | `\bterme\w*` | Retenue. |
 *
 * Mesure pendant l'ecriture de ces tests : la deuxieme forme laissait passer
 * « Vos apports sont insuffisants », qui est exactement le reproche que le
 * §5.16 interdit. Enumerer a la main le masculin, le feminin et les deux
 * pluriels de chaque terme serait une liste qu'on oublie de completer.
 *
 * L'ancre au debut du mot suffit a ecarter les faux positifs qui comptaient :
 * « pirate » ne commence pas par « rate ». La fin ouverte attrape en revanche
 * les derives du meme radical - « exces » attrape « excessif », et c'est
 * voulu.
 *
 * Le cout assume : un mot etranger partageant un radical interdit serait
 * refuse, par exemple « dosette » a cause de « dose ». La consequence est
 * qu'une recommandation serait ecartee et l'incident journalise en erreur, ce
 * qui se corrige ; l'inverse - un reproche livre a un utilisateur - ne se
 * corrige pas.
 *
 * L'apostrophe typographique n'est pas un caractere de mot, donc l'ancre tombe
 * correctement sur « d’allergene ».
 */
function motifDe(terme: string): RegExp {
  return new RegExp(`\\b${echapper(replier(terme))}\\w*`);
}

/**
 * Cherche un terme interdit dans un texte.
 *
 * @param texte le contenu ou le motif d'une recommandation
 * @returns le premier terme en faute, ou `null` si le texte est acceptable
 *
 * La recherche porte sur le texte replie, donc « Vous Devez » et « vous devez »
 * sont traites identiquement, accents compris.
 */
export function chercherTermeInterdit(texte: string): FormulationEnFaute | null {
  const replie = replier(texte);

  for (const [famille, termes] of Object.entries(FAMILLES_INTERDITES) as [
    FamilleInterdite,
    readonly string[],
  ][]) {
    for (const terme of termes) {
      if (motifDe(terme).test(replie)) {
        return { famille, terme };
      }
    }
  }

  return null;
}

/**
 * Verifie le contenu ET le motif d'une recommandation.
 *
 * @returns le premier terme en faute, ou `null`
 *
 * Le motif (`reason`) est verifie au meme titre que le contenu, alors qu'il
 * n'est pas destine a l'affichage : il est lisible par un support, exporte dans
 * une demande d'acces aux donnees personnelles, et de toute facon renvoye par
 * l'API. Un motif culpabilisant resterait un texte culpabilisant ecrit sur un
 * utilisateur.
 */
export function verifierFormulation(contenu: string, motif: string): FormulationEnFaute | null {
  return chercherTermeInterdit(contenu) ?? chercherTermeInterdit(motif);
}
