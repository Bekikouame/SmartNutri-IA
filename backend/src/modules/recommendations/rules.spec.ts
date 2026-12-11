import type { Observations } from './observations.service.js';
import { RecommendationType } from './recommendations.enums.js';
import {
  AGE_COMPTE_MIN_JOURS,
  COUVERTURE_EAU_FENETRE_MIN,
  COUVERTURE_EAU_HABITUDE_MIN,
  COUVERTURE_REPAS_MIN,
  ECART_CALORIQUE_SEUIL_PCT,
  RATIO_HYDRATATION_SEUIL_PCT,
  REGLES,
  SEANCES_HABITUDE_MIN,
} from './rules.js';
import { GoalType } from '../users/users.enums.js';

/**
 * Les regles du moteur — etape 10.
 *
 * ## CE QUE CES TESTS VERIFIENT EN PRIORITE : LES SILENCES
 *
 * Qu'une regle se declenche quand elle doit est la partie facile. Ce qui
 * compte davantage, sur une application de nutrition, est qu'elle **se taise**
 * quand les donnees ne permettent pas de conclure. Annoncer a quelqu'un qui a
 * enregistre deux journees sur sept qu'il est tres loin de sa cible est a la
 * fois faux et blessant - exactement ce que le §5.16 interdit.
 *
 * Chaque regle a donc au moins autant de tests de silence que de declenchement.
 *
 * Les regles sont des fonctions pures sur des observations : elles se testent
 * sans base de donnees. La justesse des observations elles-memes, qui sont du
 * SQL, se verifie dans la suite de bout en bout.
 */
describe('Regles de recommandation', () => {
  /** Observations d'un compte neuf et vide : aucune regle ne doit parler. */
  const VIDE: Observations = {
    joursAvecRepas: 0,
    kcalParJourSuivi: null,
    premierJourSuivi: null,
    dernierJourSuivi: null,
    seancesFenetre: 0,
    seancesAvantFenetre: 0,
    derniereSeance: null,
    joursAvecEauFenetre: 0,
    mlParJourFenetre: null,
    joursAvecEauHabitude: 0,
    mlParJourHabitude: null,
    ecartCaloriquePct: null,
    ratioHydratationPct: null,
    objectifId: null,
    objectifType: null,
    objectifCibleCalories: null,
    objectifFin: null,
    allergiesDeclarees: 0,
    analysesPhotoFenetre: 0,
    ageDuCompteJours: 0,
  };

  /** Construit des observations a partir du vide. */
  const avec = (modifications: Partial<Observations>): Observations => ({
    ...VIDE,
    ...modifications,
  });

  /** Une date au format AAAA-MM-JJ, decalee de `jours` par rapport a aujourd'hui. */
  const dans = (jours: number): string =>
    new Date(Date.now() + jours * 86_400_000).toISOString().slice(0, 10);

  /**
   * Ramene les espaces fines insecables a des espaces ordinaires.
   *
   * `toLocaleString('fr-FR')` separe les milliers par U+202F, l'espace fine
   * insecable. C'est correct en typographie francaise, mais invisible a la
   * lecture : sans cette normalisation, `toContain('1 600')` echoue sur un
   * texte qui affiche bel et bien « 1 600 ». Mesure, pas devine.
   */
  const espacesNormales = (texte: string): string => texte.replace(/[\u202f\u00a0]/g, ' ');

  const regle = (code: string) => {
    const trouvee = REGLES.find((r) => r.code === code);
    if (trouvee === undefined) {
      throw new Error(`Regle « ${code} » introuvable.`);
    }
    return trouvee;
  };

  it('aucune regle ne parle sur un compte vide', () => {
    // Le test le plus important du fichier. Un moteur bavard sur un compte
    // neuf est un moteur qui invente.
    for (const r of REGLES) {
      expect(r.evaluer(VIDE)).toBeNull();
    }
  });

  it('les codes des regles sont uniques', () => {
    const codes = REGLES.map((r) => r.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('les quatre types du cahier des charges sont couverts', () => {
    // §5.16 enumere nutrition, hydration, activity, general.
    expect(new Set(REGLES.map((r) => r.type))).toEqual(
      new Set([
        RecommendationType.Nutrition,
        RecommendationType.Hydration,
        RecommendationType.Activity,
        RecommendationType.General,
      ]),
    );
  });

  it('chaque regle annonce le type qu’elle produit', () => {
    // Le service se fie a `regle.type` pour l'anti-repetition : une regle qui
    // produirait un autre type que celui annonce casserait ce comptage.
    const tout = avec({
      joursAvecRepas: 6,
      kcalParJourSuivi: '1430.00',
      ecartCaloriquePct: '-28.5',
      objectifCibleCalories: 2000,
      objectifId: 'un-objectif',
      objectifType: GoalType.WeightLoss,
      objectifFin: dans(2),
      seancesAvantFenetre: 5,
      derniereSeance: new Date('2026-11-20T06:00:00Z'),
      ageDuCompteJours: 40,
      joursAvecEauFenetre: 5,
      joursAvecEauHabitude: 18,
      mlParJourFenetre: '700',
      mlParJourHabitude: '1600',
      ratioHydratationPct: '44',
      allergiesDeclarees: 2,
      analysesPhotoFenetre: 1,
    });

    for (const r of REGLES) {
      const propose = r.evaluer(tout);
      expect(propose).not.toBeNull();
      expect(propose?.type).toBe(r.type);
    }
  });

  describe('ecart-calorique', () => {
    const base = {
      joursAvecRepas: COUVERTURE_REPAS_MIN,
      kcalParJourSuivi: '1430.00',
      objectifCibleCalories: 2000,
      premierJourSuivi: '2026-12-04',
      dernierJourSuivi: '2026-12-09',
    };

    it('se declenche au-dela du seuil', () => {
      const propose = regle('ecart-calorique').evaluer(
        avec({ ...base, ecartCaloriquePct: '-28.5' }),
      );

      expect(propose?.type).toBe(RecommendationType.Nutrition);
      expect(propose?.content).toContain('28,5 %');
      expect(propose?.content).toContain('en dessous');
    });

    it('se declenche aussi au-DESSUS de la cible', () => {
      // La regle n'est pas la pour surveiller une sous-consommation : elle
      // signale un ECART, dans les deux sens.
      const propose = regle('ecart-calorique').evaluer(
        avec({ ...base, kcalParJourSuivi: '2600.00', ecartCaloriquePct: '30.0' }),
      );

      expect(propose?.content).toContain('au-dessus');
    });

    it('se tait en dessous du seuil', () => {
      expect(
        regle('ecart-calorique').evaluer(
          avec({ ...base, ecartCaloriquePct: String(ECART_CALORIQUE_SEUIL_PCT - 1) }),
        ),
      ).toBeNull();
    });

    it('SE TAIT quand la couverture est insuffisante, meme si l’ecart est enorme', () => {
      // Le garde-fou essentiel : avec deux journees enregistrees sur sept, un
      // ecart de 60 % ne dit rien d'autre que « vous n'avez pas tout
      // enregistre ».
      expect(
        regle('ecart-calorique').evaluer(
          avec({
            ...base,
            joursAvecRepas: COUVERTURE_REPAS_MIN - 1,
            ecartCaloriquePct: '-60.0',
          }),
        ),
      ).toBeNull();
    });

    it('se tait sans cible : le serveur n’en invente pas', () => {
      // §5.3 : le serveur ne calcule jamais une cible calorique a partir du
      // corps. Sans cible fournie, il n'y a rien a comparer.
      expect(
        regle('ecart-calorique').evaluer(
          avec({ ...base, objectifCibleCalories: null, ecartCaloriquePct: null }),
        ),
      ).toBeNull();
    });

    it('offre d’ajuster la CIBLE, et pas seulement les repas', () => {
      // Traduction directe du §5.3 : un objectif n'est pas une prescription,
      // donc il peut etre le mauvais terme de la comparaison.
      const propose = regle('ecart-calorique').evaluer(
        avec({ ...base, ecartCaloriquePct: '-28.5' }),
      );

      expect(propose?.content).toContain('ajuster votre cible');
    });

    it('porte les chiffres ET les seuils dans son motif', () => {
      const propose = regle('ecart-calorique').evaluer(
        avec({ ...base, ecartCaloriquePct: '-28.5' }),
      );

      expect(propose?.reason).toContain('1430.00');
      expect(propose?.reason).toContain('2000');
      expect(propose?.reason).toContain('-28.5');
      expect(propose?.reason).toContain(String(ECART_CALORIQUE_SEUIL_PCT));
    });
  });

  describe('activite-interrompue', () => {
    const base = {
      seancesFenetre: 0,
      seancesAvantFenetre: SEANCES_HABITUDE_MIN,
      derniereSeance: new Date('2026-11-20T06:00:00Z'),
      ageDuCompteJours: AGE_COMPTE_MIN_JOURS,
      objectifType: GoalType.WeightLoss,
    };

    it('se declenche quand une habitude s’interrompt', () => {
      const propose = regle('activite-interrompue').evaluer(avec(base));

      expect(propose?.type).toBe(RecommendationType.Activity);
      expect(propose?.content).toContain('2026-11-20');
    });

    it('se tait si une seance a ete enregistree dans la fenetre', () => {
      expect(
        regle('activite-interrompue').evaluer(avec({ ...base, seancesFenetre: 1 })),
      ).toBeNull();
    });

    it('SE TAIT si l’utilisateur n’a jamais enregistre de seance', () => {
      // La condition qui distingue une observation d'une injonction. Sans
      // elle, la regle dirait « bougez » a quelqu'un qui n'a jamais demande
      // cette partie de l'application.
      expect(
        regle('activite-interrompue').evaluer(
          avec({ ...base, seancesAvantFenetre: SEANCES_HABITUDE_MIN - 1 }),
        ),
      ).toBeNull();
    });

    it('se tait sur un compte trop neuf', () => {
      expect(
        regle('activite-interrompue').evaluer(
          avec({ ...base, ageDuCompteJours: AGE_COMPTE_MIN_JOURS - 1 }),
        ),
      ).toBeNull();
    });

    it('se tait sans objectif actif', () => {
      expect(
        regle('activite-interrompue').evaluer(avec({ ...base, objectifType: null })),
      ).toBeNull();
    });

    it('se tait pour un objectif de bien-etre general', () => {
      // Quelqu'un qui vise le « bien-etre general » n'a pas demande un suivi
      // sportif : le relancer sur ses seances serait hors sujet.
      expect(
        regle('activite-interrompue').evaluer(
          avec({ ...base, objectifType: GoalType.GeneralWellbeing }),
        ),
      ).toBeNull();
    });

    it('n’emploie aucun imperatif', () => {
      const propose = regle('activite-interrompue').evaluer(avec(base));

      expect(propose?.content).not.toMatch(/bougez|faites|devez/i);
      expect(propose?.content).toContain('vous pouvez');
    });
  });

  describe('hydratation-en-baisse', () => {
    const base = {
      joursAvecEauFenetre: COUVERTURE_EAU_FENETRE_MIN,
      joursAvecEauHabitude: COUVERTURE_EAU_HABITUDE_MIN,
      mlParJourFenetre: '700',
      mlParJourHabitude: '1600',
      ratioHydratationPct: '44',
    };

    it('se declenche sur une baisse nette', () => {
      const propose = regle('hydratation-en-baisse').evaluer(avec(base));

      expect(propose?.type).toBe(RecommendationType.Hydration);
      expect(propose?.content).toContain('700');
      expect(espacesNormales(propose?.content ?? '')).toContain('1 600');
    });

    it('se tait si la baisse est trop faible', () => {
      expect(
        regle('hydratation-en-baisse').evaluer(
          avec({ ...base, ratioHydratationPct: String(RATIO_HYDRATATION_SEUIL_PCT + 1) }),
        ),
      ).toBeNull();
    });

    it('se tait sans assez de jours dans la fenetre', () => {
      expect(
        regle('hydratation-en-baisse').evaluer(
          avec({ ...base, joursAvecEauFenetre: COUVERTURE_EAU_FENETRE_MIN - 1 }),
        ),
      ).toBeNull();
    });

    it('SE TAIT sans habitude etablie a quoi comparer', () => {
      expect(
        regle('hydratation-en-baisse').evaluer(
          avec({ ...base, joursAvecEauHabitude: COUVERTURE_EAU_HABITUDE_MIN - 1 }),
        ),
      ).toBeNull();
    });

    it('ne cite AUCUNE norme de consommation', () => {
      // Comparer a une reference de population demanderait des donnees que le
      // profil n'a pas toujours, et releverait du propos medical (§5.16).
      const propose = regle('hydratation-en-baisse').evaluer(avec(base));

      expect(propose?.content).not.toMatch(/recommand|norme|devrait|1,5 l|2 l/i);
      expect(propose?.reason).toContain('sans référence à aucune norme');
    });
  });

  describe('objectif-a-echeance', () => {
    const base = { objectifId: 'un-objectif', objectifType: GoalType.WeightLoss };

    it('se declenche avant l’echeance', () => {
      const propose = regle('objectif-a-echeance').evaluer(avec({ ...base, objectifFin: dans(2) }));

      expect(propose?.type).toBe(RecommendationType.General);
      expect(propose?.content).toContain('arrive à échéance');
    });

    it('se declenche aussi apres l’echeance, en changeant de temps', () => {
      const propose = regle('objectif-a-echeance').evaluer(
        avec({ ...base, objectifFin: dans(-5) }),
      );

      expect(propose?.content).toContain('a atteint son échéance');
      expect(propose?.reason).toContain('déjà passée');
    });

    it('se tait quand l’echeance est loin', () => {
      expect(
        regle('objectif-a-echeance').evaluer(avec({ ...base, objectifFin: dans(60) })),
      ).toBeNull();
    });

    it('se tait pour un objectif sans date de fin', () => {
      expect(regle('objectif-a-echeance').evaluer(avec({ ...base, objectifFin: null }))).toBeNull();
    });

    it('rappelle que le serveur ne cloture pas a la place de l’utilisateur', () => {
      // La contrepartie du refus documente dans `GoalsService` : le serveur ne
      // devine pas si un objectif a ete atteint ou abandonne.
      const propose = regle('objectif-a-echeance').evaluer(avec({ ...base, objectifFin: dans(2) }));

      expect(propose?.content).toContain('seul à pouvoir dire');
      expect(propose?.reason).toContain('ne clôture jamais');
    });
  });

  describe('rappel-allergenes', () => {
    it('se declenche avec une allergie declaree et une analyse recente', () => {
      const propose = regle('rappel-allergenes').evaluer(
        avec({ allergiesDeclarees: 1, analysesPhotoFenetre: 1 }),
      );

      expect(propose?.type).toBe(RecommendationType.General);
      expect(propose?.content).toContain('jamais');
    });

    it('se tait sans allergie declaree', () => {
      expect(
        regle('rappel-allergenes').evaluer(
          avec({ allergiesDeclarees: 0, analysesPhotoFenetre: 3 }),
        ),
      ).toBeNull();
    });

    it('SE TAIT quand l’analyse photo n’a pas servi recemment', () => {
      // Un avertissement de securite repete indefiniment devient du bruit, et
      // le bruit est ce qui fait ignorer les avertissements.
      expect(
        regle('rappel-allergenes').evaluer(
          avec({ allergiesDeclarees: 2, analysesPhotoFenetre: 0 }),
        ),
      ).toBeNull();
    });

    it('ALERTE sans jamais rassurer', () => {
      // §9 : « Une simple detection visuelle ne suffit jamais a confirmer
      // l'absence d'allergenes. »
      const propose = regle('rappel-allergenes').evaluer(
        avec({ allergiesDeclarees: 2, analysesPhotoFenetre: 1 }),
      );

      expect(propose?.content).not.toMatch(/sans allerg|aucun allerg|sans risque|detect/i);
      expect(propose?.content).toContain('ne permet jamais');
    });

    it('ne compare AUCUN aliment a AUCUNE allergie, et le dit', () => {
      // Le rapprochement par le nom ne voit pas le lait dans la creme fraiche
      // (mesure a l'etape 8). Un controle qui rate un cas sur deux, presente
      // comme un filet de securite, serait plus dangereux que pas de controle.
      const propose = regle('rappel-allergenes').evaluer(
        avec({ allergiesDeclarees: 2, analysesPhotoFenetre: 1 }),
      );

      expect(propose?.reason).toContain('Aucun rapprochement');
    });

    it('accorde le singulier et le pluriel', () => {
      const une = regle('rappel-allergenes').evaluer(
        avec({ allergiesDeclarees: 1, analysesPhotoFenetre: 1 }),
      );
      const plusieurs = regle('rappel-allergenes').evaluer(
        avec({ allergiesDeclarees: 3, analysesPhotoFenetre: 2 }),
      );

      expect(une?.content).toContain('1 allergie ou intolérance,');
      expect(plusieurs?.content).toContain('3 allergies ou intolérances,');
    });
  });

  describe('Ordre de priorite', () => {
    it('place l’echeance d’objectif avant le rappel allergenes', () => {
      // Les deux sont de type `general`, et le service n'en cree qu'un par
      // type. L'echeance est ACTIONNABLE - elle demande une decision dont
      // depend la creation du prochain objectif - le rappel est informatif et
      // reviendra.
      const codes = REGLES.map((r) => r.code);
      expect(codes.indexOf('objectif-a-echeance')).toBeLessThan(codes.indexOf('rappel-allergenes'));
    });
  });
});
