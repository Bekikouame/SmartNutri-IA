import { Intensity } from './activities.enums.js';
import {
  METHODE_ESTIMATION,
  MET_PAR_INTENSITE,
  expressionEstimationSql,
  sousRequetePoidsSql,
} from './calories-estimation.js';

/**
 * Methode d'estimation des calories — etape 9.
 *
 * ## CE QUE CES TESTS PEUVENT ET NE PEUVENT PAS VERIFIER
 *
 * Ils ne verifient PAS que l'estimation est juste : personne ne peut le faire
 * sans calorimetre. Ils verifient que la methode est **celle qui est
 * documentee**, et qu'elle ne peut pas deriver en silence :
 *
 *  - les trois coefficients MET restent dans leur bande ACSM ;
 *  - les trois bandes de l'enumeration ont toutes un coefficient ;
 *  - les fragments SQL mentionnent chacun de leurs parametres.
 *
 * Le calcul lui-meme est execute par PostgreSQL, donc verifie par les tests de
 * bout en bout, sur de vraies lignes - pas ici.
 */
describe('Estimation des calories depensees', () => {
  describe('Coefficients MET', () => {
    it('couvre les trois bandes de l’enumeration, sans en oublier aucune', () => {
      // Si une quatrieme intensite etait ajoutee a l'enumeration sans
      // coefficient, l'expression SQL produirait `NULL` pour elle - donc une
      // estimation absente, en silence. Ce test est le garde-fou.
      expect(Object.keys(MET_PAR_INTENSITE).sort()).toEqual(Object.values(Intensity).sort());
    });

    it('place « low » sous 3,0 MET, la borne basse du modere selon l’ACSM', () => {
      expect(MET_PAR_INTENSITE[Intensity.Low]).toBeLessThan(3.0);
      expect(MET_PAR_INTENSITE[Intensity.Low]).toBeGreaterThanOrEqual(1.6);
    });

    it('place « moderate » dans la bande 3,0–5,9 MET', () => {
      expect(MET_PAR_INTENSITE[Intensity.Moderate]).toBeGreaterThanOrEqual(3.0);
      expect(MET_PAR_INTENSITE[Intensity.Moderate]).toBeLessThan(6.0);
    });

    it('place « high » a 6,0 MET ou au-dela', () => {
      expect(MET_PAR_INTENSITE[Intensity.High]).toBeGreaterThanOrEqual(6.0);
    });

    it('ordonne strictement les trois bandes', () => {
      // Une inversion ferait qu'une seance intense serait estimee moins
      // depensiere qu'une seance legere, sans qu'aucun autre test ne le voie.
      expect(MET_PAR_INTENSITE[Intensity.Low]).toBeLessThan(MET_PAR_INTENSITE[Intensity.Moderate]);
      expect(MET_PAR_INTENSITE[Intensity.Moderate]).toBeLessThan(MET_PAR_INTENSITE[Intensity.High]);
    });

    it('reste dans des valeurs physiologiquement possibles', () => {
      // Les activites les plus intenses du Compendium plafonnent vers 23 MET
      // (course a 22 km/h). Un coefficient au-dela signalerait une erreur de
      // saisie, pas un choix.
      for (const met of Object.values(MET_PAR_INTENSITE)) {
        expect(met).toBeGreaterThan(1);
        expect(met).toBeLessThan(23);
      }
    });
  });

  describe('Nom de la methode', () => {
    it('est versionne', () => {
      // Sans version, deux chiffres obtenus par deux methodes differentes
      // seraient melanges sans qu'on puisse les separer apres coup.
      expect(METHODE_ESTIMATION).toMatch(/\/\d+\.\d+\.\d+$/);
    });

    it('nomme la methode effectivement appliquee', () => {
      expect(METHODE_ESTIMATION).toContain('met');
    });
  });

  describe('Fragment SQL de calcul', () => {
    it('place ses trois operandes dans l’expression', () => {
      const sql = expressionEstimationSql('$1', '$2', '$3');

      expect(sql).toContain('$1');
      expect(sql).toContain('$2');
      expect(sql).toContain('$3');
    });

    it('divise la duree par 60, la formule etant en heures', () => {
      expect(expressionEstimationSql('$1', '$2', '$3')).toContain('/ 60');
    });

    it('arrondit a deux decimales, l’echelle de la colonne', () => {
      // `numeric(8,2)` arrondirait de toute facon, mais un `round` explicite
      // rend l'intention lisible et evite de dependre du cast implicite.
      expect(expressionEstimationSql('$1', '$2', '$3')).toMatch(/^round\(/);
      expect(expressionEstimationSql('$1', '$2', '$3')).toMatch(/, 2\)$/);
    });

    it('caste la duree en numeric, et non l’inverse', () => {
      // Sans ce cast, `$2 / 60` serait une division ENTIERE si le pilote
      // deduisait un type entier : 45 minutes donneraient 0 heure.
      expect(expressionEstimationSql('$poids', '$duree', '$met')).toContain('$duree::numeric');
    });
  });

  describe('Sous-requete du poids retenu', () => {
    const sql = sousRequetePoidsSql('$1', 's.performed_at');

    it('lit weight_records, cloisonne sur l’utilisateur', () => {
      expect(sql).toContain('FROM weight_records');
      expect(sql).toContain('w.user_id = $1');
    });

    it('retient UN seul releve', () => {
      expect(sql).toContain('LIMIT 1');
    });

    it('ordonne par ecart ABSOLU a la seance, dans les deux sens', () => {
      // `abs` est ce qui distingue « le plus proche » de « le dernier
      // anterieur ». Sans lui, une seance saisie apres coup par un compte
      // neuf n'aurait aucun poids, donc aucune estimation.
      expect(sql).toContain('abs(extract(epoch FROM (w.recorded_at - s.performed_at)))');
    });

    it('rend l’ordre deterministe en cas d’egalite de distance', () => {
      expect(sql).toContain('w.recorded_at DESC, w.id DESC');
    });

    it('ne filtre PAS sur une anteriorite a la seance', () => {
      // Garde-fou contre un retour en arriere vers « le dernier releve
      // anterieur », qui rendrait NULL dans le cas le plus courant.
      expect(sql).not.toContain('<=');
      expect(sql).not.toMatch(/recorded_at\s*</);
    });
  });
});
