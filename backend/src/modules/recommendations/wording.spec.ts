import { FAMILLES_INTERDITES, chercherTermeInterdit, verifierFormulation } from './wording.js';
import { REGLES } from './rules.js';
import type { Observations } from './observations.service.js';

/**
 * Discipline de formulation — etape 10.
 *
 * Le §5.16 impose des recommandations « equilibrees, non culpabilisantes et non
 * medicales ». Ces tests verifient les deux moities du dispositif :
 *
 *  1. le controle de vocabulaire attrape ce qu'il doit attraper, et laisse
 *     passer ce qu'il doit laisser passer ;
 *  2. les textes des cinq regles livrees le passent.
 *
 * Le second point est le plus utile des deux a long terme : il echouera le jour
 * ou quelqu'un ajoutera une regle avec « vous devez manger moins ».
 */
describe('Formulation des recommandations', () => {
  describe('Termes culpabilisants', () => {
    it.each([
      'Vous devez manger davantage.',
      'Il faut que vous bougiez plus.',
      'Vous devriez revoir vos habitudes.',
      'C’est un echec par rapport a votre objectif.',
      'Vos apports sont insuffisants.',
      'Un exces a ete constate.',
    ])('refuse « %s »', (texte) => {
      expect(chercherTermeInterdit(texte)?.famille).toBe('culpabilisant');
    });
  });

  describe('Termes medicaux', () => {
    it.each([
      'Cela evoque une carence.',
      'Votre IMC se situe dans la moyenne.',
      'Un regime adapte serait utile.',
      'Ce symptome merite attention.',
      'Votre metabolisme de base est de 1 500 kcal.',
    ])('refuse « %s »', (texte) => {
      expect(chercherTermeInterdit(texte)?.famille).toBe('medical');
    });
  });

  describe('Affirmations rassurantes sur un allergene', () => {
    it.each([
      'Ce plat est sans allergene.',
      'Aucun allergene n’a ete detecte.',
      'Vous pouvez consommer ce plat en toute confiance.',
      'Ce repas est sans risque pour vous.',
      'Resultat garanti par l’analyse.',
    ])('refuse « %s »', (texte) => {
      // §9 : « Une simple detection visuelle ne suffit jamais a confirmer
      // l'absence d'allergenes. » Une recommandation peut alerter, jamais
      // rassurer.
      expect(chercherTermeInterdit(texte)?.famille).toBe('rassurant');
    });

    it('AUTORISE la tournure inverse, qui est un avertissement', () => {
      // C'est la distinction qui compte : le controle porte sur les
      // affirmations d'innocuite, pas sur le mot « allergene ».
      expect(
        chercherTermeInterdit(
          'Une analyse d’image ne permet jamais de savoir ce qu’un plat contient reellement.',
        ),
      ).toBeNull();
    });
  });

  describe('Textes legitimes', () => {
    it.each([
      'Vos apports representent en moyenne 1 450 kcal par jour.',
      'Aucune seance n’est enregistree depuis le 2026-12-01.',
      'Votre objectif arrive a echeance le 2026-12-13.',
      'Vous pouvez ajuster votre cible ou completer vos enregistrements.',
      'Cette baisse vient peut-etre simplement d’enregistrements oublies.',
    ])('accepte « %s »', (texte) => {
      expect(chercherTermeInterdit(texte)).toBeNull();
    });

    it('n’attrape pas « pirate » a cause de « rate »', () => {
      // L'ancre au debut du mot ecarte ce faux positif. Son cout serait reel :
      // la recommandation serait ecartee en silence, et l'utilisateur perdrait
      // un conseil legitime.
      expect(chercherTermeInterdit('un pirate')).toBeNull();
    });

    it.each([
      ['Vos apports sont insuffisants.', 'insuffisant'],
      ['Des exces ont ete constates.', 'exces'],
      ['Une mauvaise nouvelle.', 'mauvais'],
      ['Des carences possibles.', 'carence'],
    ])('attrape le pluriel et l’accord : « %s »', (texte, terme) => {
      // La fin ouverte du motif est ce qui rend les listes tenables : sans
      // elle, chaque terme demanderait quatre entrees, et celle qu'on oublie
      // est celle qui passe.
      expect(chercherTermeInterdit(texte)?.terme).toBe(terme);
    });
  });

  describe('Repliement du texte', () => {
    it('ignore la casse', () => {
      expect(chercherTermeInterdit('VOUS DEVEZ manger')).not.toBeNull();
    });

    it('ignore les accents', () => {
      expect(chercherTermeInterdit('Une carence detectee')).not.toBeNull();
      expect(chercherTermeInterdit('Un diabète suspecté')).not.toBeNull();
    });

    it('traite les deux apostrophes de la meme facon', () => {
      // Sans normalisation, « n'avez » et « n’avez » passeraient l'un et pas
      // l'autre - selon le clavier du developpeur.
      expect(chercherTermeInterdit('Vous n’avez pas respecte votre objectif')).not.toBeNull();
      expect(chercherTermeInterdit("Vous n'avez pas respecte votre objectif")).not.toBeNull();
    });
  });

  describe('verifierFormulation', () => {
    it('verifie AUSSI le motif, pas seulement le contenu', () => {
      // Le motif est renvoye par l'API et lisible par un support : un motif
      // culpabilisant reste un texte culpabilisant ecrit sur un utilisateur.
      expect(verifierFormulation('Texte anodin.', 'Vous devez faire mieux.')).not.toBeNull();
    });

    it('rend null quand les deux textes sont acceptables', () => {
      expect(verifierFormulation('Texte anodin.', 'Moyenne 1450 kcal sur 6 jours.')).toBeNull();
    });
  });

  describe('Les textes des regles livrees passent le controle', () => {
    /** Observations declenchant TOUTES les regles a la fois. */
    const toutDeclenche: Observations = {
      joursAvecRepas: 6,
      kcalParJourSuivi: '1430.00',
      premierJourSuivi: '2026-12-04',
      dernierJourSuivi: '2026-12-09',
      seancesFenetre: 0,
      seancesAvantFenetre: 5,
      derniereSeance: new Date('2026-11-20T06:00:00Z'),
      joursAvecEauFenetre: 5,
      mlParJourFenetre: '700',
      joursAvecEauHabitude: 18,
      mlParJourHabitude: '1600',
      ecartCaloriquePct: '-28.5',
      ratioHydratationPct: '44',
      objectifId: '01a25ed6-3e10-78c6-966f-2054e27fcd78',
      objectifType: 'weight_loss' as Observations['objectifType'],
      objectifCibleCalories: 2000,
      objectifFin: '2026-12-13',
      allergiesDeclarees: 2,
      analysesPhotoFenetre: 1,
      ageDuCompteJours: 40,
    };

    it.each(REGLES.map((regle) => [regle.code, regle] as const))(
      'la regle « %s » produit un texte acceptable',
      (_code, regle) => {
        const propose = regle.evaluer(toutDeclenche);

        // La regle doit se declencher sur ce jeu, sinon le test ne verifie
        // rien - un `evaluer` rendant toujours null le passerait.
        expect(propose).not.toBeNull();
        expect(verifierFormulation(propose?.content ?? '', propose?.reason ?? '')).toBeNull();
      },
    );

    it('aucune regle ne nomme un aliment', () => {
      // La garantie STRUCTURELLE : le moteur ne lit jamais `food_items.name`,
      // donc il ne peut suggerer aucun aliment - donc aucun allergene a
      // quelqu'un qui l'a declare. Ce test fige l'intention ; le test de bout
      // en bout la verifie contre le vrai catalogue.
      const aliments = ['riz', 'poulet', 'lait', 'creme', 'boeuf', 'pain', 'oeuf', 'arachide'];

      for (const regle of REGLES) {
        const propose = regle.evaluer(toutDeclenche);
        const texte = `${propose?.content ?? ''} ${propose?.reason ?? ''}`.toLowerCase();

        for (const aliment of aliments) {
          expect(texte).not.toContain(aliment);
        }
      }
    });
  });

  describe('Composition des listes', () => {
    it('declare les trois familles', () => {
      expect(Object.keys(FAMILLES_INTERDITES).sort()).toEqual([
        'culpabilisant',
        'medical',
        'rassurant',
      ]);
    });

    it('n’a aucune liste vide', () => {
      for (const termes of Object.values(FAMILLES_INTERDITES)) {
        expect(termes.length).toBeGreaterThan(0);
      }
    });

    it('n’a aucun doublon', () => {
      const tous = Object.values(FAMILLES_INTERDITES).flat();
      expect(new Set(tous).size).toBe(tous.length);
    });
  });
});
