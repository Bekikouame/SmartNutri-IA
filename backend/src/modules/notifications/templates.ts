import { NotificationType } from './notifications.enums.js';

/**
 * Gabarits des notifications que le serveur sait produire.
 *
 * ## POURQUOI DES GABARITS, ET PAS DU TEXTE ECRIT SUR PLACE
 *
 * Une notification est un texte adresse a l'utilisateur, donc soumis au meme
 * controle de formulation que les recommandations de l'etape 10 : ni reproche,
 * ni affirmation medicale, ni assurance sur un allergene. Un controle ne vaut
 * que s'il est systematique ; des textes eparpilles dans les services
 * echapperaient a toute verification groupee.
 *
 * Reunis ici, ils sont enumerables - `GABARITS_REPRESENTATIFS` plus bas - donc
 * un seul test passe le controle sur **tous** les textes que l'application
 * peut produire, variantes de pluriel comprises. Un gabarit ajoute sans test
 * serait attrape par ce test-la.
 *
 * ## CE QUE LES GABARITS NE CONTIENNENT JAMAIS
 *
 * Aucun detail technique : ni message d'erreur du moteur, ni identifiant, ni
 * URL. L'etape 8 retire deja les URL pre-signees des messages d'erreur
 * conserves en base ; les recopier dans une notification destinee a etre
 * affichee - et potentiellement poussee plus tard sur un ecran verrouille -
 * annulerait cette precaution.
 */

/**
 * Longueur maximale d'un titre.
 *
 * Reprend le CHECK `ck_notifications_title` de l'entite, pose a l'etape 3 :
 * `length(title) BETWEEN 1 AND 150`. La constante le redit ici pour que le
 * service puisse refuser un titre hors bornes AVANT l'insertion, et rendre un
 * motif lisible plutot qu'une violation de contrainte en 500.
 */
export const TITRE_LONGUEUR_MAX = 150;

/** Ce qu'il faut pour ecrire une ligne de `notifications`. */
export interface GabaritNotification {
  readonly notificationType: NotificationType;
  readonly title: string;
  readonly message: string;
}

/**
 * Analyse de photo terminee : les detections attendent une confirmation.
 *
 * @param nombreDeDetections ce que le moteur a reconnu, eventuellement zero
 *
 * Le message rappelle que rien n'est compte avant confirmation. Ce n'est pas
 * une politesse : c'est la frontiere du §9, et c'est le seul endroit ou
 * l'utilisateur la lit en dehors de l'ecran d'analyse.
 */
export function gabaritAnalysePrete(nombreDeDetections: number): GabaritNotification {
  const corps =
    nombreDeDetections === 0
      ? 'L’analyse de votre photo n’a reconnu aucun aliment. Vous pouvez ajouter les ' +
        'aliments de ce repas vous-même, puis le confirmer.'
      : `L’analyse de votre photo propose ${String(nombreDeDetections)} ` +
        `${nombreDeDetections > 1 ? 'aliments' : 'aliment'}. Rien n’est compté dans vos ` +
        'totaux avant votre confirmation.';

  return {
    notificationType: NotificationType.AnalysisReady,
    title: 'Analyse de photo terminée',
    message: corps,
  };
}

/**
 * Analyse de photo interrompue.
 *
 * Le mot « echec » est **banni** par `wording.ts`, famille culpabilisante, et
 * c'est bien tombe ici : un moteur qui ne repond pas n'est pas un echec de
 * l'utilisateur. Le texte dit ce qui est conserve et ce qui reste possible.
 */
export function gabaritAnalyseInterrompue(): GabaritNotification {
  return {
    notificationType: NotificationType.AnalysisReady,
    title: 'Analyse de photo interrompue',
    message:
      'L’analyse de votre photo n’a pas abouti. Votre photo et votre repas sont ' +
      'conservés : vous pouvez relancer une analyse, ou ajouter les aliments vous-même.',
  };
}

/**
 * Rappel : aucune prise d'eau enregistree aujourd'hui.
 *
 * ## LE TEXTE PARLE D'ENREGISTREMENT, PAS DE BOIRE
 *
 * Et ce n'est pas une precaution de style : le serveur ne sait pas si
 * l'utilisateur a bu, seulement s'il l'a **note**. Ecrire « pensez a boire »
 * affirmerait un fait que la base ne porte pas - et donnerait un ordre de
 * sante, ce que le §5.3 interdit. « Rien d'enregistre » est verifiable ;
 * « vous n'avez pas bu » ne l'est pas.
 *
 * Aucun terme de `wording.ts` n'y figure, et un test le verifie par le meme
 * controle que les recommandations.
 */
export function gabaritRappelHydratation(): GabaritNotification {
  return {
    notificationType: NotificationType.HydrationReminder,
    title: 'Hydratation : rien d’enregistré aujourd’hui',
    message:
      'Aucune prise d’eau n’est notée pour votre journée. Si vous souhaitez la suivre, ' +
      'vous pouvez l’ajouter en quelques secondes — et ce rappel se désactive dans vos ' +
      'réglages.',
  };
}

/**
 * Rappel : aucun repas confirme aujourd'hui.
 *
 * Meme regle que ci-dessus : le texte constate une absence de SAISIE. Il ne
 * dit pas a l'utilisateur de manger, ni quoi, ni quand.
 *
 * « Confirme » et non « cree » : un repas en brouillon ou en attente de
 * confirmation ne compte dans aucun total (frontiere du §9), donc le rappel
 * doit se taire des qu'un repas est confirme, et parler tant qu'il n'y en a
 * aucun.
 */
export function gabaritRappelRepas(): GabaritNotification {
  return {
    notificationType: NotificationType.MealReminder,
    title: 'Journal des repas : rien de confirmé aujourd’hui',
    message:
      'Aucun repas confirmé ne figure dans votre journée. Vos repas en cours de saisie, ' +
      's’il y en a, sont conservés : ils comptent dans vos totaux dès que vous les ' +
      'confirmez.',
  };
}

/**
 * Rappel : aucune seance enregistree depuis plusieurs jours.
 *
 * @param joursSansSeance le nombre de jours ecoules, tel que la base le dit
 *
 * Le nombre vient d'une MESURE, pas d'un reglage : c'est le seuil qui est
 * configurable, pas le chiffre annonce. Annoncer le seuil plutot que l'ecart
 * reel dirait « 3 jours » a quelqu'un qui n'a rien note depuis trois semaines.
 *
 * Le texte ne recommande aucune activite et n'en juge aucune : §5.17 interdit
 * les objectifs de variation automatiques et les messages culpabilisants.
 */
export function gabaritRappelActivite(joursSansSeance: number): GabaritNotification {
  return {
    notificationType: NotificationType.ActivityReminder,
    title: 'Activité : rien d’enregistré récemment',
    message:
      `Votre dernière séance notée date d’il y a ${String(joursSansSeance)} ` +
      `${joursSansSeance > 1 ? 'jours' : 'jour'}. Si vous bougez sans le noter, vos ` +
      'totaux ne le voient pas — vous pouvez ajouter une séance passée à sa date réelle.',
  };
}

/**
 * Un exemplaire de chaque gabarit, variantes comprises.
 *
 * Les trois valeurs de `gabaritAnalysePrete` sont la parce que les branches du
 * pluriel produisent des textes DIFFERENTS : n'en controler qu'un laisserait
 * les deux autres sans verification.
 */
export const GABARITS_REPRESENTATIFS: readonly GabaritNotification[] = [
  gabaritAnalysePrete(0),
  gabaritAnalysePrete(1),
  gabaritAnalysePrete(4),
  gabaritAnalyseInterrompue(),
  gabaritRappelHydratation(),
  gabaritRappelRepas(),
  // Les deux branches du pluriel, pour la meme raison que `gabaritAnalysePrete`.
  gabaritRappelActivite(1),
  gabaritRappelActivite(3),
];
