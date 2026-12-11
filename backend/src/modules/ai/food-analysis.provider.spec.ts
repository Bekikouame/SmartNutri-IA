import {
  DETECTIONS_MAX,
  QUANTITE_DETECTEE_MAX,
  foodAnalysisResultSchema,
} from './food-analysis.provider.js';

/**
 * Validation de la reponse d'un moteur d'analyse.
 *
 * ## POURQUOI CES TESTS COMPTENT PLUS QU'IL N'Y PARAIT
 *
 * Le §8 exige une « validation des reponses ». Le fournisseur reel sera un
 * service exterieur, « un service Python independant » dit le cahier des
 * charges : sa reponse est une entree **non fiable**, au meme titre qu'un corps
 * de requete HTTP venu d'un client.
 *
 * Les bornes testees ici sont exactement celles des CHECK de la base. Si elles
 * divergeaient, une reponse acceptee par ce schema serait refusee par
 * PostgreSQL, et l'utilisateur recevrait une 500 au lieu d'une analyse `failed`
 * motivee. Chaque borne est donc verifiee des deux cotes : la valeur limite
 * acceptee, et la premiere valeur au-dela refusee.
 */
describe('Contrat de reponse d’un moteur d’analyse', () => {
  const detection = { name: 'poulet', confidence: 0.93 };

  /** Analyse le resultat et renvoie les chemins en faute, ou un tableau vide. */
  function fautes(donnees: unknown): string[] {
    const resultat = foodAnalysisResultSchema.safeParse(donnees);
    return resultat.success ? [] : resultat.error.issues.map((souci) => souci.path.join('.'));
  }

  describe('Ce qui est accepte', () => {
    it('une reponse complete', () => {
      expect(
        fautes({
          detectedFoods: [
            {
              name: 'poulet',
              confidence: 0.98,
              estimatedQuantityGrams: 180,
              boundingBox: { x: 10, y: 20, width: 100, height: 80 },
            },
          ],
          overallConfidence: 0.95,
        }),
      ).toEqual([]);
    });

    it('une reponse SANS confiance globale', () => {
      // `ai_analyses.confidence_score` est nullable pour cette raison : tous les
      // moteurs n'en produisent pas.
      expect(fautes({ detectedFoods: [detection] })).toEqual([]);
    });

    it('une detection SANS quantite estimee', () => {
      // Estimer un poids depuis une photo est bien moins fiable que reconnaitre
      // un aliment. Un moteur honnete doit pouvoir s'en abstenir plutot que
      // d'inventer, et le schema doit le lui permettre.
      expect(fautes({ detectedFoods: [{ name: 'riz', confidence: 0.5 }] })).toEqual([]);
    });

    it('AUCUNE detection — « rien de reconnu » est un resultat, pas un echec', () => {
      // La distinction est tout l'objet du contrat de `analyzeFoodImage` : un
      // tableau vide signifie que le moteur n'a rien reconnu ; une erreur levee
      // signifie qu'il est tombe. Les deux ne se soignent pas de la meme facon.
      expect(fautes({ detectedFoods: [] })).toEqual([]);
    });

    it('une boite englobante de forme LIBRE', () => {
      // La forme depend du moteur, et le backend ne calcule pas dessus.
      expect(
        fautes({
          detectedFoods: [
            {
              ...detection,
              boundingBox: {
                polygone: [
                  [0, 0],
                  [1, 1],
                ],
                score: 0.4,
              },
            },
          ],
        }),
      ).toEqual([]);
    });

    it('les bornes exactes de la confiance : 0 et 1', () => {
      expect(fautes({ detectedFoods: [{ name: 'a', confidence: 0 }] })).toEqual([]);
      expect(fautes({ detectedFoods: [{ name: 'a', confidence: 1 }] })).toEqual([]);
    });

    it(`la quantite maximale exacte : ${String(QUANTITE_DETECTEE_MAX)} g`, () => {
      expect(
        fautes({
          detectedFoods: [{ ...detection, estimatedQuantityGrams: QUANTITE_DETECTEE_MAX }],
        }),
      ).toEqual([]);
    });

    it(`exactement ${String(DETECTIONS_MAX)} detections`, () => {
      const pile = Array.from({ length: DETECTIONS_MAX }, () => detection);
      expect(fautes({ detectedFoods: pile })).toEqual([]);
    });

    it('un nom entoure d’espaces, qui sont retires', () => {
      const resultat = foodAnalysisResultSchema.parse({
        detectedFoods: [{ name: '  poulet  ', confidence: 0.9 }],
      });
      expect(resultat.detectedFoods[0]?.name).toBe('poulet');
    });
  });

  describe('Ce qui est refuse', () => {
    it('une confiance hors bornes', () => {
      // Au-dela de 1, le CHECK `ck_detected_foods_confidence_score` refuserait
      // l'ecriture : l'erreur doit arriver ici, avec un message lisible.
      expect(fautes({ detectedFoods: [{ name: 'a', confidence: 1.01 }] })).toEqual([
        'detectedFoods.0.confidence',
      ]);
      expect(fautes({ detectedFoods: [{ name: 'a', confidence: -0.01 }] })).toEqual([
        'detectedFoods.0.confidence',
      ]);
    });

    it('une detection sans confiance', () => {
      // NOT NULL en base : une detection sans score ne peut pas etre presentee
      // honnetement a l'utilisateur, qui doit savoir a quel point elle est sure.
      expect(fautes({ detectedFoods: [{ name: 'a' }] })).toEqual(['detectedFoods.0.confidence']);
    });

    it('un nom vide ou fait d’espaces', () => {
      expect(fautes({ detectedFoods: [{ name: '', confidence: 0.5 }] })).toEqual([
        'detectedFoods.0.name',
      ]);
      expect(fautes({ detectedFoods: [{ name: '   ', confidence: 0.5 }] })).toEqual([
        'detectedFoods.0.name',
      ]);
    });

    it('une quantite nulle ou negative', () => {
      // Le CHECK en base exige `> 0` : zero gramme mange n'est pas une portion.
      expect(fautes({ detectedFoods: [{ ...detection, estimatedQuantityGrams: 0 }] })).toEqual([
        'detectedFoods.0.estimatedQuantityGrams',
      ]);
      expect(fautes({ detectedFoods: [{ ...detection, estimatedQuantityGrams: -10 }] })).toEqual([
        'detectedFoods.0.estimatedQuantityGrams',
      ]);
    });

    it(`une quantite au-dela de ${String(QUANTITE_DETECTEE_MAX)} g`, () => {
      expect(
        fautes({
          detectedFoods: [{ ...detection, estimatedQuantityGrams: QUANTITE_DETECTEE_MAX + 1 }],
        }),
      ).toEqual(['detectedFoods.0.estimatedQuantityGrams']);
    });

    it(`plus de ${String(DETECTIONS_MAX)} detections`, () => {
      const trop = Array.from({ length: DETECTIONS_MAX + 1 }, () => detection);
      expect(fautes({ detectedFoods: trop })).toEqual(['detectedFoods']);
    });

    it('une reponse sans le tableau de detections', () => {
      expect(fautes({ overallConfidence: 0.9 })).toEqual(['detectedFoods']);
    });

    it('une reponse qui n’est pas un objet', () => {
      expect(fautes('poulet')).not.toEqual([]);
      expect(fautes(null)).not.toEqual([]);
      expect(fautes([detection])).not.toEqual([]);
    });

    it('une confiance transmise en CHAINE', () => {
      // Le point compte : un moteur ecrit dans un autre langage pourrait
      // serialiser ses nombres en chaines. Le schema ne convertit PAS en
      // silence, parce qu'une conversion implicite masquerait une incomprehension
      // du contrat cote moteur.
      expect(fautes({ detectedFoods: [{ name: 'a', confidence: '0.9' }] })).toEqual([
        'detectedFoods.0.confidence',
      ]);
    });

    it('une confiance NaN ou infinie', () => {
      expect(fautes({ detectedFoods: [{ name: 'a', confidence: Number.NaN }] })).not.toEqual([]);
      expect(
        fautes({ detectedFoods: [{ name: 'a', confidence: Number.POSITIVE_INFINITY }] }),
      ).not.toEqual([]);
    });
  });

  describe('Ce que le schema laisse passer, et ce qui s’en charge', () => {
    it('ignore les champs supplementaires d’un moteur', () => {
      // Volontaire, et different du `forbidNonWhitelisted` des DTO d'entree :
      // un moteur a le droit d'enrichir sa reponse, et refuser une analyse
      // parce qu'un champ inconnu est apparu serait une panne auto-infligee a
      // chaque mise a jour du moteur. Les champs inconnus sont simplement
      // ecartes - et la reponse brute reste conservee en `jsonb`.
      const resultat = foodAnalysisResultSchema.parse({
        detectedFoods: [{ ...detection, segmentationMask: 'base64...' }],
        overallConfidence: 0.9,
        modelLatencyMs: 42,
      });

      expect(resultat.detectedFoods[0]).toEqual(detection);
      expect(resultat).not.toHaveProperty('modelLatencyMs');
    });

    it('n’impose AUCUN rapprochement au catalogue', () => {
      // Le moteur nomme dans son propre vocabulaire ; le rapprochement est le
      // travail du backend (§7 : « lorsque cela est possible »). Un schema qui
      // exigerait un identifiant de catalogue rendrait impossible l'usage d'un
      // moteur generique.
      expect(fautes({ detectedFoods: [{ name: 'gratin dauphinois', confidence: 0.6 }] })).toEqual(
        [],
      );
    });
  });
});
