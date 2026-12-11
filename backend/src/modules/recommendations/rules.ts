import type { Observations } from './observations.service.js';
import { FENETRE_JOURS, HABITUDE_JOURS } from './observations.service.js';
import { RecommendationType } from './recommendations.enums.js';
import { GoalType } from '../users/users.enums.js';

/**
 * Les regles du moteur de recommandations.
 *
 * ## POURQUOI DES REGLES ECRITES, ET NON UN MODELE
 *
 * Le §5.16 impose que `reason` soit renseigne - la colonne est `NOT NULL` par
 * choix de l'etape 3 - et que les conseils restent « equilibres, non
 * culpabilisants et non medicaux ». Ces trois exigences imposent un moteur
 * **deterministe et auditable** :
 *
 *  - un conseil doit pouvoir etre explique par les chiffres qui l'ont
 *    declenche, et ces chiffres doivent figurer dans son motif ;
 *  - deux executions sur les memes donnees doivent produire le meme conseil,
 *    sinon un support ne peut rien verifier ;
 *  - le texte doit etre relisible a l'avance, une fois pour toutes.
 *
 * Un modele de langage ne remplit aucune des trois. Il n'y en a donc aucun
 * ici, et le cahier des charges ne le demande pas.
 *
 * ## CE QU'UNE REGLE PEUT DIRE, ET CE QU'ELLE NE PEUT PAS
 *
 * Une regle **rapporte une observation sur les donnees de l'utilisateur** et
 * l'invite a agir. Elle ne prescrit rien, ne nomme aucun aliment, et ne porte
 * aucun jugement.
 *
 * La difference est concrete. « Vous mangez trop peu, augmentez vos apports »
 * est une prescription doublee d'un reproche. « Vos apports des sept derniers
 * jours sont en moyenne 27 % sous la cible que vous vous etes fixee ; si cet
 * ecart ne correspond pas a ce que vous souhaitiez, vous pouvez ajuster la
 * cible ou vos enregistrements » est une observation suivie de deux options,
 * dont l'une est de changer l'objectif. Le §5.3 interdit de transformer un
 * objectif en prescription : offrir d'ajuster l'objectif lui-meme est la
 * traduction directe de cette regle.
 *
 * ## LA COUVERTURE AVANT LA CONCLUSION
 *
 * Aucune regle ne conclut sur des donnees trop rares. C'est le garde-fou le
 * plus important du fichier : sur une application de nutrition, annoncer a
 * quelqu'un qui a enregistre deux jours sur sept qu'il est « 60 % sous sa
 * cible » est a la fois faux et blessant. Chaque seuil de couverture ci-dessous
 * existe pour cette raison.
 */

/** Jours suivis minimum avant de conclure sur un apport moyen. */
export const COUVERTURE_REPAS_MIN = 5;

/** Ecart relatif a la cible, en points de pourcentage, au-dela duquel on parle. */
export const ECART_CALORIQUE_SEUIL_PCT = 20;

/** Seances enregistrees avant la fenetre, en dessous desquelles on se taait. */
export const SEANCES_HABITUDE_MIN = 3;

/** Age du compte en jours avant toute sollicitation sur l'activite. */
export const AGE_COMPTE_MIN_JOURS = 14;

/** Jours avec hydratation enregistree, dans chaque fenetre, avant de comparer. */
export const COUVERTURE_EAU_FENETRE_MIN = 3;
export const COUVERTURE_EAU_HABITUDE_MIN = 10;

/** En dessous de ce pourcentage de l'habitude, la baisse est signalee. */
export const RATIO_HYDRATATION_SEUIL_PCT = 70;

/** Jours avant l'echeance d'un objectif a partir desquels on la signale. */
export const ECHEANCE_PREAVIS_JOURS = 7;

/** Les types d'objectif pour lesquels un conseil d'activite a du sens. */
const OBJECTIFS_AVEC_ACTIVITE: readonly GoalType[] = [
  GoalType.WeightLoss,
  GoalType.WeightGain,
  GoalType.Maintenance,
  GoalType.MuscleGain,
];

/** Ce qu'une regle produit quand elle se declenche. */
export interface ConseilPropose {
  readonly type: RecommendationType;
  /** Le texte affiche a l'utilisateur. */
  readonly content: string;
  /** La justification, chiffres compris. Voir l'entite : non facultative. */
  readonly reason: string;
}

/** Une regle du moteur. */
export interface Regle {
  /**
   * Identifiant stable de la regle.
   *
   * Il ne figure PAS en base : `recommendations` n'a pas de colonne pour le
   * porter, et en ajouter une demanderait une migration. Il sert au
   * journal, aux tests et aux messages d'erreur. Voir D-021 pour ce que cette
   * absence coute.
   */
  readonly code: string;
  readonly type: RecommendationType;
  /** `null` quand les conditions ne sont pas reunies. */
  readonly evaluer: (observations: Observations) => ConseilPropose | null;
}

type NumericLike = string | number;

/**
 * Formate un entier a la francaise, par exemple mille-quatre-cent-cinquante.
 *
 * Le separateur de milliers pose par `toLocaleString('fr-FR')` est une
 * ESPACE FINE INSECABLE (U+202F), et non une espace ordinaire. La typographie
 * est correcte ; une comparaison de chaines naive, elle, echoue. Les tests
 * normalisent ce caractere avant de comparer.
 *
 * ATTENTION, verifie et non suppose : `toLocaleString('fr-FR')` separe les
 * milliers par une **espace fine insecable** (U+202F), et non par une espace
 * ordinaire. C'est la typographie francaise correcte, et le texte part tel quel
 * vers le client. Consequence pour quiconque compare ces chaines - un test, un
 * export, une recherche - : chercher « 1 600 » avec une espace ASCII ne
 * trouvera rien.
 */
function nombre(valeur: NumericLike): string {
  return Number(valeur).toLocaleString('fr-FR', { maximumFractionDigits: 0 });
}

/**
 * Formate un pourcentage a la francaise, UNE decimale : « 28,5 ».
 *
 * La precision est la meme que celle du motif, et ce n'est pas un detail : le
 * motif existe pour qu'on puisse refaire le calcul. Arrondir le contenu a
 * l'entier donnerait « 29 % » en face de « -28.5 % » dans le motif, et un
 * utilisateur attentif y verrait une incoherence - exactement ce que le motif
 * est cense dissiper.
 */
function pourcentage(valeur: NumericLike): string {
  return Number(valeur).toLocaleString('fr-FR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

/**
 * R1 — l'apport moyen s'ecarte de la cible que l'utilisateur s'est fixee.
 *
 * La comparaison porte sur **sa propre cible**, jamais sur une norme de
 * population : le projet n'a aucune raison de dire a quelqu'un combien il
 * devrait manger, et le §5.3 le lui interdit. Si l'utilisateur n'a pas fixe de
 * cible, la regle se tait.
 */
const ecartCalorique: Regle = {
  code: 'ecart-calorique',
  type: RecommendationType.Nutrition,
  evaluer: (o) => {
    if (
      o.objectifCibleCalories === null ||
      o.kcalParJourSuivi === null ||
      o.ecartCaloriquePct === null ||
      o.joursAvecRepas < COUVERTURE_REPAS_MIN
    ) {
      return null;
    }

    const ecart = Number(o.ecartCaloriquePct);
    if (Math.abs(ecart) < ECART_CALORIQUE_SEUIL_PCT) {
      return null;
    }

    const sens = ecart < 0 ? 'en dessous' : 'au-dessus';

    return {
      type: RecommendationType.Nutrition,
      content:
        `Sur les ${String(o.joursAvecRepas)} journées où vous avez enregistré des repas ` +
        `ces ${String(FENETRE_JOURS)} derniers jours, vos apports représentent en moyenne ` +
        `${nombre(o.kcalParJourSuivi)} kcal par jour, soit ${pourcentage(Math.abs(ecart))} % ` +
        `${sens} de la cible de ${nombre(o.objectifCibleCalories)} kcal que vous vous êtes ` +
        `fixée. Si cet écart ne correspond pas à ce que vous souhaitiez, vous pouvez ` +
        `ajuster votre cible ou compléter vos enregistrements.`,
      reason:
        `Apport moyen ${o.kcalParJourSuivi} kcal/jour sur ${String(o.joursAvecRepas)} ` +
        `journées enregistrées (du ${o.premierJourSuivi ?? '?'} au ` +
        `${o.dernierJourSuivi ?? '?'}), cible ${String(o.objectifCibleCalories)} kcal, ` +
        `écart ${o.ecartCaloriquePct} %. Seuil de déclenchement : ` +
        `${String(ECART_CALORIQUE_SEUIL_PCT)} %, couverture minimale ` +
        `${String(COUVERTURE_REPAS_MIN)} journées sur ${String(FENETRE_JOURS)}.`,
    };
  },
};

/**
 * R2 — l'utilisateur enregistrait des seances, et n'en a enregistre aucune.
 *
 * La condition `seancesAvantFenetre >= 3` est ce qui distingue une observation
 * d'une injonction. Sans elle, la regle dirait « bougez » a quelqu'un qui n'a
 * jamais utilise cette partie de l'application - c'est-a-dire a quelqu'un qui
 * ne l'a pas demandee. Avec elle, elle dit « vous le faisiez, vous ne le faites
 * plus », ce qui ne porte sur rien d'autre que ses propres habitudes.
 *
 * L'age minimum du compte evite de solliciter quelqu'un qui vient de
 * s'inscrire.
 */
const activiteInterrompue: Regle = {
  code: 'activite-interrompue',
  type: RecommendationType.Activity,
  evaluer: (o) => {
    if (
      o.seancesFenetre > 0 ||
      o.seancesAvantFenetre < SEANCES_HABITUDE_MIN ||
      o.ageDuCompteJours < AGE_COMPTE_MIN_JOURS ||
      o.objectifType === null ||
      !OBJECTIFS_AVEC_ACTIVITE.includes(o.objectifType) ||
      // Inatteignable par construction : compter trois seances anterieures
      // implique qu'il y en a une derniere. La condition est ici pour que le
      // type soit honnete, plutot qu'une date de repli « inconnue » qui
      // s'afficherait dans un conseil si l'impossible arrivait.
      o.derniereSeance === null
    ) {
      return null;
    }

    const derniere = o.derniereSeance.toISOString().slice(0, 10);

    return {
      type: RecommendationType.Activity,
      content:
        `Aucune séance n'est enregistrée depuis le ${derniere}, alors que vous en aviez ` +
        `enregistré ${String(o.seancesAvantFenetre)} auparavant. Si vous avez bougé sans ` +
        `le noter, vous pouvez toujours ajouter la séance.`,
      reason:
        `0 séance sur les ${String(FENETRE_JOURS)} derniers jours, ` +
        `${String(o.seancesAvantFenetre)} séances enregistrées avant cette période, ` +
        `dernière le ${derniere}. Objectif actif : ${String(o.objectifType)}. ` +
        `Seuil : ${String(SEANCES_HABITUDE_MIN)} séances antérieures et compte de plus de ` +
        `${String(AGE_COMPTE_MIN_JOURS)} jours (${String(o.ageDuCompteJours)} jours).`,
    };
  },
};

/**
 * R3 — l'hydratation enregistree baisse par rapport a **sa propre habitude**.
 *
 * Aucune norme n'est invoquee, et c'est deliberé. Les references de
 * consommation d'eau varient selon le sexe, l'age, le climat et l'activite ;
 * les appliquer demanderait des donnees que le profil n'a pas toujours, et
 * annoncer a quelqu'un qu'il boit « moins que la recommandation » serait un
 * propos a caractere medical que le §5.16 interdit.
 *
 * Comparer l'utilisateur a lui-meme evite les deux problemes : c'est exact, et
 * ce n'est pas un avis de sante.
 */
const hydratationEnBaisse: Regle = {
  code: 'hydratation-en-baisse',
  type: RecommendationType.Hydration,
  evaluer: (o) => {
    if (
      o.mlParJourFenetre === null ||
      o.mlParJourHabitude === null ||
      o.ratioHydratationPct === null ||
      o.joursAvecEauFenetre < COUVERTURE_EAU_FENETRE_MIN ||
      o.joursAvecEauHabitude < COUVERTURE_EAU_HABITUDE_MIN
    ) {
      return null;
    }

    if (Number(o.ratioHydratationPct) > RATIO_HYDRATATION_SEUIL_PCT) {
      return null;
    }

    return {
      type: RecommendationType.Hydration,
      content:
        `Vos enregistrements d'hydratation des ${String(FENETRE_JOURS)} derniers jours ` +
        `représentent en moyenne ${nombre(o.mlParJourFenetre)} ml par jour, contre ` +
        `${nombre(o.mlParJourHabitude)} ml sur les ${String(HABITUDE_JOURS)} jours ` +
        `précédents. Cette baisse vient peut-être simplement d'enregistrements oubliés.`,
      reason:
        `Moyenne ${o.mlParJourFenetre} ml/jour sur ${String(o.joursAvecEauFenetre)} ` +
        `journées enregistrées dans la fenêtre, contre ${o.mlParJourHabitude} ml/jour sur ` +
        `${String(o.joursAvecEauHabitude)} journées des ${String(HABITUDE_JOURS)} jours ` +
        `précédents, soit ${o.ratioHydratationPct} % de l'habitude. Seuil : ` +
        `${String(RATIO_HYDRATATION_SEUIL_PCT)} %. Comparaison à l'habitude de ` +
        `l'utilisateur, sans référence à aucune norme de consommation.`,
    };
  },
};

/**
 * R4 — l'objectif actif arrive a echeance, ou l'a depassee.
 *
 * Le serveur ne cloture pas l'objectif : il ne sait pas s'il a ete atteint ou
 * abandonne, et le deviner inscrirait une information fausse dans l'historique
 * (voir `GoalsService`). Cette recommandation est la contrepartie de ce
 * refus : elle porte l'information a la connaissance de l'utilisateur, qui
 * seul peut trancher.
 */
const objectifAEcheance: Regle = {
  code: 'objectif-a-echeance',
  type: RecommendationType.General,
  evaluer: (o) => {
    if (o.objectifId === null || o.objectifFin === null) {
      return null;
    }

    const limite = new Date(Date.now() + ECHEANCE_PREAVIS_JOURS * 86_400_000)
      .toISOString()
      .slice(0, 10);

    // Comparaison de chaines AAAA-MM-JJ : lexicographiquement ordonnee, donc
    // exacte, et sans construire de Date - donc sans fuseau qui s'en mele.
    if (o.objectifFin > limite) {
      return null;
    }

    const aujourdhui = new Date().toISOString().slice(0, 10);
    const passee = o.objectifFin < aujourdhui;

    return {
      type: RecommendationType.General,
      content:
        `Votre objectif ${passee ? 'a atteint son échéance le' : 'arrive à échéance le'} ` +
        `${o.objectifFin}. Vous êtes seul à pouvoir dire s'il a été atteint ou abandonné : ` +
        `le clôturer vous permettra d'en fixer un nouveau.`,
      reason:
        `Objectif ${o.objectifId} de type ${String(o.objectifType)}, toujours actif, ` +
        `date de fin ${o.objectifFin}${passee ? ' (déjà passée)' : ''}. Préavis de ` +
        `${String(ECHEANCE_PREAVIS_JOURS)} jours. Le serveur ne clôture jamais un ` +
        `objectif de lui-même.`,
    };
  },
};

/**
 * R5 — rappel sur les allergenes, pour qui en a declare et utilise la photo.
 *
 * ## C'EST UNE ALERTE, PAS UNE VERIFICATION
 *
 * Le §9 impose : « Une simple detection visuelle ne suffit jamais a confirmer
 * l'absence d'allergenes. » Cette regle ne verifie donc **rien** : elle ne
 * compare aucun nom d'aliment a aucune allergie, et pour une bonne raison - le
 * rapprochement par le nom ne voit pas le lait dans la creme fraiche, mesure a
 * l'etape 8. Un controle qui rate un cas sur deux presente comme un filet de
 * securite serait plus dangereux que pas de controle du tout.
 *
 * Elle porte l'avertissement, et rien d'autre.
 *
 * Elle est conditionnee aux analyses faites **dans la fenetre** et non depuis
 * toujours : un avertissement de securite repete indefiniment devient du
 * bruit, et le bruit est ce qui fait ignorer les avertissements.
 */
const rappelAllergenes: Regle = {
  code: 'rappel-allergenes',
  type: RecommendationType.General,
  evaluer: (o) => {
    if (o.allergiesDeclarees < 1 || o.analysesPhotoFenetre < 1) {
      return null;
    }

    return {
      type: RecommendationType.General,
      content:
        `Vous avez déclaré ${String(o.allergiesDeclarees)} ` +
        `${o.allergiesDeclarees > 1 ? 'allergies ou intolérances' : 'allergie ou intolérance'}, ` +
        `et ${String(o.analysesPhotoFenetre)} ` +
        `${o.analysesPhotoFenetre > 1 ? 'analyses de photo ont' : 'analyse de photo a'} été ` +
        `faite sur vos repas ces ${String(FENETRE_JOURS)} derniers jours. Une analyse ` +
        `d'image ne permet jamais de savoir ce qu'un plat contient réellement : seule la ` +
        `liste des ingrédients le dit.`,
      reason:
        `${String(o.allergiesDeclarees)} allergie(s) déclarée(s) et ` +
        `${String(o.analysesPhotoFenetre)} analyse(s) de photo sur les ` +
        `${String(FENETRE_JOURS)} derniers jours. Rappel du §9 du cahier des charges. ` +
        `Aucun rapprochement entre les aliments et les allergies n'est effectué : il ` +
        `serait incomplet, donc trompeur.`,
    };
  },
};

/**
 * Les regles, dans l'ordre de priorite.
 *
 * L'ordre compte : le service ne cree qu'une recommandation par type et par
 * tranche de 24 heures (voir `RecommendationsService`). Entre deux regles de
 * type `general`, c'est donc la premiere declenchee qui passe.
 *
 * `objectifAEcheance` est placee avant `rappelAllergenes` parce qu'elle est
 * **actionnable** : elle demande une decision que seul l'utilisateur peut
 * prendre, et dont depend la creation de son prochain objectif. Le rappel sur
 * les allergenes est important mais informatif, et il reviendra.
 */
export const REGLES: readonly Regle[] = [
  ecartCalorique,
  activiteInterrompue,
  hydratationEnBaisse,
  objectifAEcheance,
  rappelAllergenes,
];
