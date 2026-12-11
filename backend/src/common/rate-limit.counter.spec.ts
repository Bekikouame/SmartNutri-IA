import { CLES_MAX, CompteurDeDebit } from './rate-limit.counter.js';

/**
 * Le comptage du debit — etape 13.
 *
 * ## LE TEMPS EST UN PARAMETRE, PAS UNE ATTENTE
 *
 * Aucun `setTimeout`, aucune attente reelle : la fin d'une fenetre se teste en
 * avancant un nombre. Un test qui attendrait soixante secondes pour verifier
 * une remise a zero serait soit interminable, soit regle sur une fenetre si
 * courte qu'il ne prouverait rien du reglage reel.
 */
describe('CompteurDeDebit', () => {
  const FENETRE_MS = 60_000;
  const T0 = 1_796_000_000_000;

  let compteur: CompteurDeDebit;

  beforeEach(() => {
    compteur = new CompteurDeDebit();
  });

  describe('dans une fenetre', () => {
    it('autorise jusqu’a la limite incluse', () => {
      const verdicts = [1, 2, 3].map(() => compteur.autoriser('ip', 3, FENETRE_MS, T0));

      expect(verdicts.map((v) => v.autorise)).toEqual([true, true, true]);
      expect(verdicts.map((v) => v.compte)).toEqual([1, 2, 3]);
    });

    it('refuse la requete qui DEPASSE la limite', () => {
      for (let i = 0; i < 3; i += 1) {
        compteur.autoriser('ip', 3, FENETRE_MS, T0);
      }

      const verdict = compteur.autoriser('ip', 3, FENETRE_MS, T0);

      expect(verdict.autorise).toBe(false);
      expect(verdict.compte).toBe(4);
    });

    it('continue de compter au-dela de la limite', () => {
      // Le compte sert au journal : « 400 requetes pour une limite de 10 »
      // n'est pas la meme information que « limite atteinte ».
      for (let i = 0; i < 10; i += 1) {
        compteur.autoriser('ip', 2, FENETRE_MS, T0);
      }

      expect(compteur.autoriser('ip', 2, FENETRE_MS, T0).compte).toBe(11);
    });

    it('refuse tout des la premiere requete si la limite est nulle', () => {
      // Cas impossible par la validation de l'environnement, qui exige au
      // moins 1. Verifie quand meme : la classe ne doit pas supposer que son
      // appelant l'a protegee.
      expect(compteur.autoriser('ip', 0, FENETRE_MS, T0).autorise).toBe(false);
    });

    it('compte chaque cle separement', () => {
      compteur.autoriser('api:1.2.3.4', 1, FENETRE_MS, T0);

      expect(compteur.autoriser('api:5.6.7.8', 1, FENETRE_MS, T0).autorise).toBe(true);
      expect(compteur.autoriser('auth:1.2.3.4', 1, FENETRE_MS, T0).autorise).toBe(true);
      expect(compteur.autoriser('api:1.2.3.4', 1, FENETRE_MS, T0).autorise).toBe(false);
    });
  });

  describe('le passage d’une fenetre a l’autre', () => {
    it('remet le compteur a zero quand la fenetre est terminee', () => {
      compteur.autoriser('ip', 1, FENETRE_MS, T0);
      expect(compteur.autoriser('ip', 1, FENETRE_MS, T0).autorise).toBe(false);

      expect(compteur.autoriser('ip', 1, FENETRE_MS, T0 + FENETRE_MS).autorise).toBe(true);
    });

    it('ne remet PAS a zero une seconde avant la fin', () => {
      compteur.autoriser('ip', 1, FENETRE_MS, T0);

      expect(compteur.autoriser('ip', 1, FENETRE_MS, T0 + FENETRE_MS - 1).autorise).toBe(false);
    });

    it('annonce le delai avant reprise, arrondi au superieur', () => {
      // Arrondi au superieur : annoncer 0 inviterait a reessayer
      // immediatement, et le client recevrait un second 429.
      compteur.autoriser('ip', 1, FENETRE_MS, T0);
      const verdict = compteur.autoriser('ip', 1, FENETRE_MS, T0 + 59_500);

      expect(verdict.secondesAvantReprise).toBe(1);
    });

    it('annonce la fenetre entiere a la premiere requete', () => {
      expect(compteur.autoriser('ip', 5, FENETRE_MS, T0).secondesAvantReprise).toBe(60);
    });
  });

  describe('la memoire reste bornee', () => {
    it('purge les fenetres terminees', () => {
      compteur.autoriser('a', 5, FENETRE_MS, T0);
      compteur.autoriser('b', 5, FENETRE_MS, T0);
      compteur.autoriser('c', 5, FENETRE_MS, T0 + 30_000);

      expect(compteur.taille).toBe(3);
      expect(compteur.purger(T0 + FENETRE_MS)).toBe(2);
      expect(compteur.taille).toBe(1);
    });

    it('ne purge rien si aucune fenetre n’est terminee', () => {
      compteur.autoriser('a', 5, FENETRE_MS, T0);

      expect(compteur.purger(T0 + 1)).toBe(0);
      expect(compteur.taille).toBe(1);
    });

    it('ne depasse JAMAIS le plafond de cles', () => {
      // Une table qui garde une entree par adresse est une fuite de memoire
      // offerte a l'attaquant : il suffit de varier l'adresse source.
      for (let i = 0; i <= CLES_MAX + 500; i += 1) {
        compteur.autoriser(`ip-${String(i)}`, 5, FENETRE_MS, T0);
      }

      expect(compteur.taille).toBeLessThanOrEqual(CLES_MAX);
    });

    it('au plafond, continue de compter les cles DEJA connues', () => {
      // Le point qui compte : une force brute en cours ne doit pas etre
      // liberee par la saturation de la table.
      compteur.autoriser('victime', 2, FENETRE_MS, T0);
      compteur.autoriser('victime', 2, FENETRE_MS, T0);

      for (let i = 0; i < CLES_MAX + 10; i += 1) {
        compteur.autoriser(`ip-${String(i)}`, 5, FENETRE_MS, T0);
      }

      expect(compteur.autoriser('victime', 2, FENETRE_MS, T0).autorise).toBe(false);
    });

    it('au plafond, laisse passer une cle INCONNUE plutot que de bloquer', () => {
      // Refuser les cles inconnues rendrait le service indisponible pour tout
      // nouveau client des qu'un attaquant a sature la table : la protection
      // deviendrait l'attaque.
      for (let i = 0; i < CLES_MAX; i += 1) {
        compteur.autoriser(`ip-${String(i)}`, 5, FENETRE_MS, T0);
      }

      expect(compteur.autoriser('nouvelle', 5, FENETRE_MS, T0).autorise).toBe(true);
    });

    it('le plafond se libere quand les fenetres expirent', () => {
      for (let i = 0; i < CLES_MAX; i += 1) {
        compteur.autoriser(`ip-${String(i)}`, 5, FENETRE_MS, T0);
      }

      // Une requete apres la fin de la fenetre declenche la purge.
      compteur.autoriser('apres', 5, FENETRE_MS, T0 + FENETRE_MS + 1);

      expect(compteur.taille).toBeLessThan(CLES_MAX);
    });

    it('vider oublie tout', () => {
      compteur.autoriser('a', 1, FENETRE_MS, T0);
      compteur.vider();

      expect(compteur.taille).toBe(0);
      expect(compteur.autoriser('a', 1, FENETRE_MS, T0).autorise).toBe(true);
    });
  });
});
