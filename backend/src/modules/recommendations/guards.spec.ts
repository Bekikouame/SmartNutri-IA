import { evaluerAvecGardes, type Journal } from './recommendations.service.js';
import { RecommendationType } from './recommendations.enums.js';
import { REGLES, type ConseilPropose, type Regle } from './rules.js';
import type { Observations } from './observations.service.js';

/**
 * Les deux filets de securite de la generation.
 *
 * ## POURQUOI CE FICHIER EXISTE
 *
 * Mesure de couverture : ces deux branches n'etaient atteintes par AUCUN test,
 * ni unitaire ni de bout en bout. C'est normal - elles ne se declenchent que si
 * une regle est defectueuse, et aucune des cinq ne l'est. Mais un filet de
 * securite jamais eprouve n'est pas un filet de securite : c'est une intention.
 *
 * La methode privee a donc ete sortie en fonction de module pour pouvoir lui
 * passer des regles volontairement fautives.
 */
describe('evaluerAvecGardes — les filets de securite de la generation', () => {
  /** Observations vides : les regles d'essai ne les lisent pas. */
  const FAITS = {} as unknown as Observations;

  interface Incident {
    readonly message: string;
    readonly pile?: string;
  }

  /** Journal d'essai : il retient ce qu'on lui a signale. */
  function journalEspion(): { journal: Journal; incidents: Incident[] } {
    const incidents: Incident[] = [];
    return {
      incidents,
      journal: {
        error: (message: string, pile?: string): void => {
          incidents.push({ message, pile });
        },
      },
    };
  }

  const regle = (code: string, evaluer: Regle['evaluer']): Regle => ({
    code,
    type: RecommendationType.General,
    evaluer,
  });

  const conseil = (content: string, reason: string): ConseilPropose => ({
    type: RecommendationType.General,
    content,
    reason,
  });

  describe('une regle qui leve', () => {
    const quiLeve = regle('regle-cassee', () => {
      throw new Error('division par zero dans la regle');
    });

    it('n’emporte pas la generation', () => {
      const { journal } = journalEspion();

      expect(evaluerAvecGardes(quiLeve, FAITS, [], journal)).toBeNull();
    });

    it('est journalisee en ERREUR, avec son code et sa pile', () => {
      // Sans le code, personne ne saurait quelle regle corriger.
      const { journal, incidents } = journalEspion();

      evaluerAvecGardes(quiLeve, FAITS, [], journal);

      expect(incidents).toHaveLength(1);
      expect(incidents[0]?.message).toContain('regle-cassee');
      expect(incidents[0]?.pile).toContain('division par zero');
    });

    it('est signalee a l’utilisateur dans les motifs ecartes', () => {
      // Le client voit qu'un conseil manque. Il ne voit pas l'exception : le
      // detail d'implementation ne lui apprendrait rien et pourrait renseigner
      // un attaquant.
      const ignorees: string[] = [];
      const { journal } = journalEspion();

      evaluerAvecGardes(quiLeve, FAITS, ignorees, journal);

      expect(ignorees).toEqual(["regle-cassee : erreur d'evaluation"]);
      expect(ignorees.join(' ')).not.toContain('division par zero');
    });

    it('ne leve pas, meme si la regle jette une valeur qui n’est pas une Error', () => {
      // `erreur instanceof Error` est faux ici : la branche doit tenir.
      const grossiere = regle('regle-grossiere', () => {
        // La regle est volontairement grossiere : c'est tout l'objet du test.
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'une chaine nue';
      });
      const { journal, incidents } = journalEspion();

      expect(evaluerAvecGardes(grossiere, FAITS, [], journal)).toBeNull();
      expect(incidents[0]?.pile).toBeUndefined();
    });
  });

  describe('une regle au vocabulaire fautif', () => {
    it('est ECARTEE, et non corrigee', () => {
      // §5.16 : « non culpabilisantes ». Corriger automatiquement produirait
      // une phrase que personne n'a relue.
      const culpabilisante = regle('regle-culpabilisante', () =>
        conseil('Vos apports sont insuffisants.', 'Motif.'),
      );
      const { journal } = journalEspion();

      expect(evaluerAvecGardes(culpabilisante, FAITS, [], journal)).toBeNull();
    });

    it.each([
      ['culpabilisant', 'Vous avez mal mange cette semaine.'],
      ['medical', 'Vous presentez une carence en fer.'],
      ['rassurant', 'Ce plat est sans allergene.'],
    ])('refuse un texte %s et nomme la famille en faute', (famille, texte) => {
      const fautive = regle('regle-fautive', () => conseil(texte, 'Motif.'));
      const ignorees: string[] = [];
      const { journal, incidents } = journalEspion();

      expect(evaluerAvecGardes(fautive, FAITS, ignorees, journal)).toBeNull();
      expect(ignorees[0]).toContain(famille);
      expect(incidents[0]?.message).toContain('rules.ts');
    });

    it('controle AUSSI le motif, pas seulement le contenu affiche', () => {
      // Le motif est rendu au client par l'API : il est lu lui aussi.
      const motifFautif = regle('regle-motif', () =>
        conseil('Texte convenable.', 'Vous presentez une carence.'),
      );
      const { journal } = journalEspion();

      expect(evaluerAvecGardes(motifFautif, FAITS, [], journal)).toBeNull();
    });

    it('dit explicitement qu’il s’agit d’un DEFAUT a corriger', () => {
      // Le message ne doit pas se lire comme un evenement normal : sinon
      // personne ne le traitera.
      const fautive = regle('regle-fautive', () => conseil('Vous avez trop mange.', 'Motif.'));
      const { journal, incidents } = journalEspion();

      evaluerAvecGardes(fautive, FAITS, [], journal);

      expect(incidents[0]?.message).toContain('pas une situation normale');
    });
  });

  describe('une regle correcte', () => {
    it('passe sans rien journaliser ni ecarter', () => {
      const saine = regle('regle-saine', () =>
        conseil('Vos repas sont enregistres sur six journees.', 'Motif chiffre : 6 journees.'),
      );
      const ignorees: string[] = [];
      const { journal, incidents } = journalEspion();

      const propose = evaluerAvecGardes(saine, FAITS, ignorees, journal);

      expect(propose?.content).toContain('six journees');
      expect(ignorees).toHaveLength(0);
      expect(incidents).toHaveLength(0);
    });

    it('rend le silence d’une regle sans rien signaler', () => {
      // Une regle qui se tait est le cas le plus FREQUENT, pas une anomalie.
      const muette = regle('regle-muette', () => null);
      const ignorees: string[] = [];
      const { journal, incidents } = journalEspion();

      expect(evaluerAvecGardes(muette, FAITS, ignorees, journal)).toBeNull();
      expect(ignorees).toHaveLength(0);
      expect(incidents).toHaveLength(0);
    });

    it('laisse passer les cinq regles reelles telles qu’elles sont ecrites', () => {
      // Le garde ne doit pas se declencher sur la production. Les regles sont
      // evaluees sur des observations vides, donc la plupart se taisent ; ce
      // qui compte est qu'aucune ne soit ECARTEE pour sa formulation.
      const ignorees: string[] = [];
      const { journal } = journalEspion();

      for (const reelle of REGLES) {
        evaluerAvecGardes(reelle, {} as unknown as Observations, ignorees, journal);
      }

      expect(ignorees.filter((m) => m.includes('formulation'))).toHaveLength(0);
    });
  });
});
