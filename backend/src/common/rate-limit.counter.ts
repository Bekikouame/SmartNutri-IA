/**
 * Compteur de debit a fenetre fixe — etape 13.
 *
 * ## ROLE
 *
 * Compter les requetes d'une meme cle dans une fenetre de temps, et dire si
 * la suivante est autorisee. Cette classe ne connait ni HTTP, ni NestJS, ni
 * l'horloge : le temps lui est **passe en parametre**.
 *
 * C'est ce qui la rend verifiable. Un limiteur qui lit `Date.now()`
 * lui-meme ne se teste qu'en attendant reellement la fin de la fenetre -
 * donc avec des tests lents, et faux des que la machine est chargee. Ici, le
 * passage d'une fenetre a l'autre se teste en avancant un nombre.
 *
 * ## FENETRE FIXE, ET NON GLISSANTE
 *
 * Une fenetre fixe compte les requetes entre deux instants, puis remet le
 * compteur a zero. Sa faiblesse est connue : un client peut envoyer la limite
 * entiere a la fin d'une fenetre et de nouveau au debut de la suivante, soit
 * le double en un court instant.
 *
 * C'est accepte, et voici pourquoi. Une fenetre glissante exige de conserver
 * l'horodatage de **chaque** requete, donc une liste par cle qui grandit avec
 * le trafic - precisement ce qu'un limiteur doit eviter, puisqu'il est sur le
 * chemin de toutes les requetes, attaques comprises. La fenetre fixe garde
 * deux nombres par cle. Contre ce que la limitation protege ici - une force
 * brute sur un mot de passe, un client emballe - le facteur deux ne change
 * rien.
 *
 * ## LA MEMOIRE EST BORNEE, ET C'EST ESSENTIEL
 *
 * Une table qui garde une entree par adresse IP est une fuite de memoire
 * offerte a l'attaquant : il suffit de varier l'adresse source. Les entrees
 * expirees sont donc purgees, et le nombre de cles est **plafonne**. Au
 * plafond, le compteur refuse de retenir une cle nouvelle plutot que de
 * grossir : voir `purger`.
 */

/** Verdict rendu pour une requete. */
export interface Verdict {
  /** Vrai si la requete passe. */
  readonly autorise: boolean;
  /** Requetes deja comptees dans la fenetre, celle-ci comprise. */
  readonly compte: number;
  /** Secondes avant la remise a zero, arrondies au superieur. Pour `Retry-After`. */
  readonly secondesAvantReprise: number;
}

/** Etat retenu pour une cle. Deux nombres, pas une liste d'horodatages. */
interface Fenetre {
  compte: number;
  /** Instant de fin de la fenetre, en millisecondes. */
  finMs: number;
}

/**
 * Nombre maximal de cles retenues simultanement.
 *
 * Dimensionne pour un service qui voit quelques milliers de clients
 * distincts par fenetre. Au-dela, une purge est tentee ; si elle ne libere
 * rien, les cles nouvelles ne sont plus comptees - choix explique dans
 * `autoriser`.
 */
export const CLES_MAX = 10_000;

export class CompteurDeDebit {
  private readonly fenetres = new Map<string, Fenetre>();

  /** Nombre de cles actuellement retenues. Expose pour les tests et la mesure. */
  public get taille(): number {
    return this.fenetres.size;
  }

  /**
   * Compte une requete et dit si elle est autorisee.
   *
   * @param cle identifiant du client ET du groupe de routes concerne
   * @param limite nombre de requetes autorisees par fenetre
   * @param fenetreMs duree de la fenetre, en millisecondes
   * @param maintenantMs instant courant, fourni par l'appelant
   * @returns le verdict, avec le delai avant reprise
   *
   * ## CE QUI SE PASSE AU PLAFOND DE CLES
   *
   * Si le plafond est atteint et qu'aucune entree n'a pu etre purgee, une cle
   * **inconnue** est autorisee sans etre retenue. Les deux autres conduites
   * possibles sont pires :
   *
   *  - refuser les cles inconnues rendrait le service indisponible pour tout
   *    nouveau client des qu'un attaquant a sature la table ;
   *  - retenir quand meme ferait grossir la memoire sans borne, ce qui finit
   *    par tuer le processus.
   *
   * Les cles **deja connues** continuent d'etre comptees normalement : une
   * force brute en cours reste donc limitee. L'incident est mesurable par
   * `taille`.
   */
  public autoriser(cle: string, limite: number, fenetreMs: number, maintenantMs: number): Verdict {
    const existante = this.fenetres.get(cle);

    if (existante !== undefined && existante.finMs > maintenantMs) {
      existante.compte += 1;

      return {
        autorise: existante.compte <= limite,
        compte: existante.compte,
        secondesAvantReprise: Math.ceil((existante.finMs - maintenantMs) / 1000),
      };
    }

    if (existante === undefined && this.fenetres.size >= CLES_MAX) {
      this.purger(maintenantMs);

      if (this.fenetres.size >= CLES_MAX) {
        return { autorise: true, compte: 1, secondesAvantReprise: 0 };
      }
    }

    this.fenetres.set(cle, { compte: 1, finMs: maintenantMs + fenetreMs });

    return {
      autorise: 1 <= limite,
      compte: 1,
      secondesAvantReprise: Math.ceil(fenetreMs / 1000),
    };
  }

  /**
   * Supprime les fenetres terminees.
   *
   * @param maintenantMs instant courant, en millisecondes
   * @returns le nombre d'entrees supprimees
   *
   * Appelee a l'approche du plafond plutot que par un minuteur periodique :
   * un minuteur tournerait indefiniment dans un processus au repos, et
   * empecherait un arret propre tant qu'il n'est pas annule.
   */
  public purger(maintenantMs: number): number {
    let supprimees = 0;

    for (const [cle, fenetre] of this.fenetres) {
      if (fenetre.finMs <= maintenantMs) {
        this.fenetres.delete(cle);
        supprimees += 1;
      }
    }

    return supprimees;
  }

  /** Oublie tout. Utile aux tests, et a un redemarrage logique. */
  public vider(): void {
    this.fenetres.clear();
  }
}
