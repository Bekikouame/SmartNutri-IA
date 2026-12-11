import { chercherTermeInterdit } from '../recommendations/wording.js';
import { NotificationType } from './notifications.enums.js';
import {
  GABARITS_REPRESENTATIFS,
  TITRE_LONGUEUR_MAX,
  gabaritAnalyseInterrompue,
  gabaritAnalysePrete,
} from './templates.js';

/**
 * Les textes que l'application peut envoyer — etape 12.
 *
 * ## CE QUE CE FICHIER EMPECHE
 *
 * Une notification est un texte **pousse** vers l'utilisateur : il ne l'a pas
 * demande, et il le lira peut-etre sur un ecran verrouille. Le controle de
 * formulation de l'etape 10 s'y applique donc avec plus de force encore qu'aux
 * recommandations, qu'on consulte en ouvrant un ecran.
 *
 * Le test parcourt `GABARITS_REPRESENTATIFS`, et non une liste ecrite ici : un
 * gabarit ajoute plus tard sans etre inscrit dans cette liste serait sans
 * test, mais un gabarit inscrit et fautif echoue immediatement.
 */
describe('Gabarits de notification', () => {
  describe('le controle de formulation s’applique a TOUS les textes', () => {
    it.each(GABARITS_REPRESENTATIFS.map((g) => [g.title, g] as const))(
      'le titre et le message de « %s » sont acceptables',
      (_titre, gabarit) => {
        expect(chercherTermeInterdit(gabarit.title)).toBeNull();
        expect(chercherTermeInterdit(gabarit.message)).toBeNull();
      },
    );

    it('le controle n’est pas complaisant : il refuse bien ce qu’il doit refuser', () => {
      // Sans ce test, les quatre precedents pourraient passer parce que le
      // controle ne fonctionne plus, et non parce que les textes sont bons.
      expect(chercherTermeInterdit('Vous devez boire plus d’eau')).not.toBeNull();
      expect(chercherTermeInterdit('Analyse en échec')).not.toBeNull();
    });
  });

  describe('les titres tiennent dans le CHECK de la base', () => {
    it.each(GABARITS_REPRESENTATIFS.map((g) => [g.title] as const))(
      '« %s » fait entre 1 et 150 caracteres',
      (titre) => {
        expect(titre.length).toBeGreaterThanOrEqual(1);
        expect(titre.length).toBeLessThanOrEqual(TITRE_LONGUEUR_MAX);
      },
    );
  });

  describe('gabaritAnalysePrete', () => {
    it('dit qu’aucun aliment n’a ete reconnu, quand c’est le cas', () => {
      const gabarit = gabaritAnalysePrete(0);

      expect(gabarit.message).toContain('aucun aliment');
      // Pas de « 0 aliment » : un chiffre a zero se lit comme une erreur
      // d'affichage.
      expect(gabarit.message).not.toContain('0 aliment');
    });

    it('accorde le singulier', () => {
      expect(gabaritAnalysePrete(1).message).toContain('1 aliment.');
    });

    it('accorde le pluriel', () => {
      expect(gabaritAnalysePrete(4).message).toContain('4 aliments.');
    });

    it('rappelle la frontiere du §9 : rien n’est compte avant confirmation', () => {
      // C'est le seul endroit, hors de l'ecran d'analyse, ou l'utilisateur lit
      // cette limite. La perdre reviendrait a laisser croire qu'une detection
      // d'IA compte deja dans ses totaux.
      expect(gabaritAnalysePrete(3).message).toContain('confirmation');
      expect(gabaritAnalysePrete(0).message).toContain('confirmer');
    });

    it('porte le type `analysis_ready`', () => {
      expect(gabaritAnalysePrete(2).notificationType).toBe(NotificationType.AnalysisReady);
    });
  });

  describe('gabaritAnalyseInterrompue', () => {
    it('ne reproche rien a l’utilisateur', () => {
      const message = gabaritAnalyseInterrompue().message;

      expect(chercherTermeInterdit(message)).toBeNull();
      expect(message.toLowerCase()).not.toContain('échec');
      expect(message.toLowerCase()).not.toContain('raté');
    });

    it('dit ce qui est CONSERVE et ce qui reste possible', () => {
      // Un message qui annonce une interruption sans dire que la photo est
      // gardee pousse l'utilisateur a tout refaire.
      const message = gabaritAnalyseInterrompue().message;

      expect(message).toContain('conservés');
      expect(message).toContain('relancer');
    });

    it('ne laisse filtrer aucun detail technique', () => {
      // L'etape 8 retire les URL pre-signees des messages d'erreur conserves
      // en base. Un gabarit qui recopierait la cause technique annulerait
      // cette precaution - et une URL pre-signee donne acces a la photo.
      const message = gabaritAnalyseInterrompue().message;

      expect(message).not.toMatch(/https?:\/\//);
      expect(message.toLowerCase()).not.toContain('timeout');
      expect(message.toLowerCase()).not.toContain('exception');
    });
  });
});
