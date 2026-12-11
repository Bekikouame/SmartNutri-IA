import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import {
  ActivityLevel,
  AllergySeverity,
  ConsentType,
  GoalStatus,
  GoalType,
  Sex,
  Theme,
} from '../users.enums.js';
import { CreateAllergyDto, NOM_ALLERGIE_MAX, UpdateAllergyDto } from './allergy.dto.js';
import { RecordConsentDto } from './consent.dto.js';
import {
  CIBLE_CALORIES_MAX,
  CIBLE_CALORIES_MIN,
  CIBLE_POIDS_MAX,
  CIBLE_POIDS_MIN,
  CreateGoalDto,
  FORMAT_DATE,
  STATUTS_DEMANDABLES,
  UpdateGoalDto,
  UpdateGoalStatusDto,
} from './goal.dto.js';
import { SearchGoalsDto } from './search-goals.dto.js';
import { ReplaceProfileDto, TAILLE_CM_MAX, TAILLE_CM_MIN } from './profile.dto.js';
import { UpdateSettingsDto } from './settings.dto.js';

/**
 * Validation des donnees entrantes des quatre ressources de l'etape 5.
 *
 * Les options reproduisent celles du `ValidationPipe` global de `main.ts` :
 * `whitelist` et `forbidNonWhitelisted`. Sans elles, ces tests passeraient
 * alors que la validation reelle, plus stricte, refuserait la requete - ou
 * l'inverse, ce qui est plus grave.
 */
describe('Validation des DTO — profils, reglages, allergies, consentements', () => {
  const OPTIONS = { whitelist: true, forbidNonWhitelisted: true } as const;

  function erreurs<T extends object>(
    classe: new () => T,
    donnees: Record<string, unknown>,
  ): string[] {
    const instance = plainToInstance(classe, donnees, { enableImplicitConversion: true });
    return validateSync(instance, OPTIONS).map((erreur) => erreur.property);
  }

  // ==========================================================================
  describe('ReplaceProfileDto', () => {
    it('accepte un profil complet', () => {
      expect(
        erreurs(ReplaceProfileDto, {
          firstName: 'Alice',
          lastName: 'Martin',
          birthDate: '1990-05-17',
          sex: Sex.Female,
          heightCm: 172,
          activityLevel: ActivityLevel.Moderate,
        }),
      ).toEqual([]);
    });

    it('accepte un corps VIDE', () => {
      // Tous les champs du profil sont facultatifs : le §5.2 les rend
      // optionnels. Un corps vide est donc valide - et videra le profil, le
      // `PUT` etant un remplacement. C'est documente dans Swagger.
      expect(erreurs(ReplaceProfileDto, {})).toEqual([]);
    });

    it.each([
      ['format americain', '05/17/1990'],
      ['format avec heure', '1990-05-17T00:00:00Z'],
      ['annee sur deux chiffres', '90-05-17'],
      ['mois sur un chiffre', '1990-5-17'],
      ['texte libre', 'le printemps 1990'],
    ])('refuse une date de naissance au %s', (_libelle, birthDate) => {
      expect(erreurs(ReplaceProfileDto, { birthDate })).toContain('birthDate');
    });

    it('accepte une date BIEN FORMEE mais impossible, car le DTO ne juge que la forme', () => {
      // Le 31 fevrier passe ici : une expression reguliere ne connait pas le
      // calendrier. C'est `ProfileService` qui le refuse, et un test de bout
      // en bout le verifie. Ce test fixe la frontiere entre les deux
      // responsabilites, pour qu'un futur lecteur ne croie pas a un oubli.
      expect(erreurs(ReplaceProfileDto, { birthDate: '2000-02-31' })).toEqual([]);
    });

    it.each([
      ['en dessous de la borne basse', TAILLE_CM_MIN - 1],
      ['au dessus de la borne haute', TAILLE_CM_MAX + 1],
      ['negative', -10],
      ['zero', 0],
      ['decimale', 172.5],
    ])('refuse une taille %s', (_libelle, heightCm) => {
      // Memes bornes que le CHECK `ck_user_profiles_height_cm`. Sans cette
      // duplication, une taille de 500 cm donnerait une erreur 500 venue de
      // PostgreSQL au lieu d'un 400 explicite.
      expect(erreurs(ReplaceProfileDto, { heightCm })).toContain('heightCm');
    });

    it.each([TAILLE_CM_MIN, TAILLE_CM_MAX])('accepte la taille limite %i cm', (heightCm) => {
      expect(erreurs(ReplaceProfileDto, { heightCm })).toEqual([]);
    });

    it('refuse un prenom vide', () => {
      // Une chaine vide n'est pas « non renseigne » : pour effacer son prenom,
      // il faut retirer le champ, le `PUT` etant un remplacement.
      expect(erreurs(ReplaceProfileDto, { firstName: '' })).toContain('firstName');
    });

    it('refuse un sexe hors enumeration', () => {
      expect(erreurs(ReplaceProfileDto, { sex: 'autre_chose' })).toContain('sex');
    });

    it.each([
      ['poids, qui appartient a weight_records', { weightKg: 70 }],
      ['identifiant impose par le client', { id: 'quelque-chose' }],
      ['userId impose par le client', { userId: 'un-autre-utilisateur' }],
    ])('refuse un champ inconnu : %s', (_libelle, champ) => {
      // `userId` est le plus important des trois : le laisser passer
      // permettrait de designer un autre compte. Il n'est pas simplement
      // ignore, il est REFUSE - une requete qui tente de le poser est une
      // requete a rejeter, pas a servir silencieusement.
      expect(erreurs(ReplaceProfileDto, champ).length).toBeGreaterThan(0);
    });
  });

  // ==========================================================================
  describe('UpdateSettingsDto', () => {
    it('accepte un corps vide', () => {
      expect(erreurs(UpdateSettingsDto, {})).toEqual([]);
    });

    it('accepte les quatre reglages ensemble', () => {
      expect(
        erreurs(UpdateSettingsDto, {
          language: 'en',
          theme: Theme.Dark,
          notificationsEnabled: false,
          timezone: 'Europe/Paris',
        }),
      ).toEqual([]);
    });

    it.each([
      ['inexistant', 'Europe/Pariss'],
      ['de forme valide mais inconnu', 'Mars/Olympus'],
      ['un decalage numerique', '+01:00'],
      ['vide', ''],
      ['avec un espace', 'Europe/Paris '],
    ])('refuse un fuseau %s', (_libelle, timezone) => {
      // Deux controles, et chacun attrape ce que l'autre laisse passer :
      // « Mars/Olympus » a la bonne FORME mais n'existe pas, et « +01:00 »
      // existe pour `Intl` mais serait refuse par le CHECK de la base.
      expect(erreurs(UpdateSettingsDto, { timezone })).toContain('timezone');
    });

    it.each(['UTC', 'Etc/UTC', 'Europe/Paris', 'America/Los_Angeles', 'Africa/Abidjan'])(
      'accepte le fuseau %s',
      (timezone) => {
        expect(erreurs(UpdateSettingsDto, { timezone })).toEqual([]);
      },
    );

    it.each([
      ['en majuscules', 'FR'],
      ['sur trois lettres', 'fra'],
      ['sur une lettre', 'f'],
      ['avec un chiffre', 'f1'],
      ['avec une region', 'fr-FR'],
      ['vide', ''],
    ])('refuse un code de langue %s', (_libelle, language) => {
      // Meme regle que le CHECK `ck_user_settings_language` : deux lettres
      // minuscules, ISO 639-1.
      expect(erreurs(UpdateSettingsDto, { language })).toContain('language');
    });

    it('refuse un theme hors enumeration', () => {
      expect(erreurs(UpdateSettingsDto, { theme: 'sombre' })).toContain('theme');
    });

    it('refuse un champ inconnu', () => {
      expect(erreurs(UpdateSettingsDto, { couleur: 'bleu' }).length).toBeGreaterThan(0);
    });
  });

  // ==========================================================================
  describe('CreateAllergyDto', () => {
    it('accepte une declaration complete', () => {
      expect(
        erreurs(CreateAllergyDto, {
          allergyName: 'Arachide',
          severity: AllergySeverity.Anaphylactic,
          notes: 'Reaction cutanee en moins de dix minutes.',
        }),
      ).toEqual([]);
    });

    it('accepte une declaration sans note', () => {
      expect(
        erreurs(CreateAllergyDto, { allergyName: 'Gluten', severity: AllergySeverity.Mild }),
      ).toEqual([]);
    });

    it('EXIGE la gravite', () => {
      // Le point le plus important de ce DTO. Une valeur par defaut
      // enregistrerait une allergie anaphylactique comme legere si le client
      // omettait le champ, et l'alerte de l'etape 10 cesserait d'etre
      // bloquante. Mieux vaut un 400 sur une donnee de sante.
      expect(erreurs(CreateAllergyDto, { allergyName: 'Arachide' })).toContain('severity');
    });

    it('refuse une gravite hors enumeration', () => {
      expect(
        erreurs(CreateAllergyDto, { allergyName: 'Arachide', severity: 'tres_grave' }),
      ).toContain('severity');
    });

    it.each([
      ['vide', ''],
      ['trop long', 'a'.repeat(NOM_ALLERGIE_MAX + 1)],
    ])('refuse un nom %s', (_libelle, allergyName) => {
      expect(erreurs(CreateAllergyDto, { allergyName, severity: AllergySeverity.Mild })).toContain(
        'allergyName',
      );
    });

    it('accepte un nom a la longueur limite', () => {
      expect(
        erreurs(CreateAllergyDto, {
          allergyName: 'a'.repeat(NOM_ALLERGIE_MAX),
          severity: AllergySeverity.Mild,
        }),
      ).toEqual([]);
    });
  });

  describe('UpdateAllergyDto', () => {
    it('accepte la modification du seul nom, sans repeter la gravite', () => {
      // La gravite est obligatoire a la creation mais facultative ici :
      // l'exiger empecherait de corriger une faute de frappe sans la repeter.
      expect(erreurs(UpdateAllergyDto, { allergyName: 'Arachides' })).toEqual([]);
    });

    it('accepte notes: null, qui efface la note', () => {
      expect(erreurs(UpdateAllergyDto, { notes: null })).toEqual([]);
    });
  });

  // ==========================================================================
  describe('RecordConsentDto', () => {
    it.each(Object.values(ConsentType))('accepte le type %s', (consentType) => {
      expect(erreurs(RecordConsentDto, { consentType, isGranted: true })).toEqual([]);
    });

    it('accepte un RETRAIT, y compris de la politique de confidentialite', () => {
      // Un retrait doit pouvoir etre enregistre : l'utilisateur en a le droit,
      // et un journal qui refuse un acte ne reflete plus la realite. Que ce
      // retrait n'ait encore aucune CONSEQUENCE est un manque signale, pas une
      // raison de refuser l'acte.
      expect(
        erreurs(RecordConsentDto, { consentType: ConsentType.PrivacyPolicy, isGranted: false }),
      ).toEqual([]);
    });

    it('refuse un type inconnu', () => {
      expect(erreurs(RecordConsentDto, { consentType: 'cookies', isGranted: true })).toContain(
        'consentType',
      );
    });

    it('EXIGE isGranted : il n y a pas de decision par defaut', () => {
      expect(erreurs(RecordConsentDto, { consentType: ConsentType.Analytics })).toContain(
        'isGranted',
      );
    });

    it('refuse une date imposee par le client', () => {
      // `granted_at` est pose par la base (`default now()`). Laisser le client
      // le choisir permettrait d'antidater un consentement.
      expect(
        erreurs(RecordConsentDto, {
          consentType: ConsentType.Analytics,
          isGranted: true,
          grantedAt: '2020-01-01T00:00:00Z',
        }).length,
      ).toBeGreaterThan(0);
    });
  });

  describe('Objectifs personnels (etape 10)', () => {
    const VALIDE = { goalType: GoalType.WeightLoss, startDate: '2026-12-01' };

    it('accepte un objectif minimal : type et date de debut', () => {
      // Les deux cibles sont facultatives : un objectif de bien-etre general
      // n'a ni poids ni calories a viser.
      expect(erreurs(CreateGoalDto, VALIDE)).toEqual([]);
    });

    it('accepte un objectif complet', () => {
      expect(
        erreurs(CreateGoalDto, {
          ...VALIDE,
          targetWeightKg: 68,
          targetCalories: 2000,
          endDate: '2027-03-01',
        }),
      ).toEqual([]);
    });

    it('exige un type', () => {
      expect(erreurs(CreateGoalDto, { startDate: '2026-12-01' })).toEqual(['goalType']);
    });

    it('exige une date de debut', () => {
      expect(erreurs(CreateGoalDto, { goalType: GoalType.Maintenance })).toEqual(['startDate']);
    });

    it('REFUSE que le client impose le statut', () => {
      // Un objectif nait toujours `active`. Laisser choisir permettrait de
      // creer directement un objectif « atteint », donc de fabriquer un
      // historique.
      expect(erreurs(CreateGoalDto, { ...VALIDE, status: GoalStatus.Achieved })).toEqual([
        'status',
      ]);
    });

    it('REFUSE toute liste d\u2019aliments, interdits comme conseilles', () => {
      // \u00a75.3 : « Ne transforme pas automatiquement un objectif en prescription
      // medicale ou en restriction alimentaire. » Un objectif dit ce que
      // l'utilisateur vise, pas ce qu'il a le droit de manger.
      for (const champ of ['forbiddenFoods', 'allowedFoods', 'recommendedFoods', 'excludedFoodIds'])
        expect(erreurs(CreateGoalDto, { ...VALIDE, [champ]: ['01a2'] })).toEqual([champ]);
    });

    it('REFUSE un userId, qui ne vient que du jeton', () => {
      expect(
        erreurs(CreateGoalDto, { ...VALIDE, userId: '01a25ed6-3e10-78c6-966f-2054e27fcd78' }),
      ).toEqual(['userId']);
    });

    it.each([
      [CIBLE_CALORIES_MIN - 1, 'sous la borne'],
      [CIBLE_CALORIES_MAX + 1, 'au-dessus de la borne'],
    ])('refuse une cible de %s kcal (%s)', (targetCalories) => {
      expect(erreurs(CreateGoalDto, { ...VALIDE, targetCalories })).toEqual(['targetCalories']);
    });

    it('accepte exactement les deux bornes caloriques', () => {
      // Les bornes du CHECK doivent passer : une inegalite stricte de trop
      // interdirait une valeur que la base accepte.
      expect(erreurs(CreateGoalDto, { ...VALIDE, targetCalories: CIBLE_CALORIES_MIN })).toEqual([]);
      expect(erreurs(CreateGoalDto, { ...VALIDE, targetCalories: CIBLE_CALORIES_MAX })).toEqual([]);
    });

    it.each([CIBLE_POIDS_MIN - 1, CIBLE_POIDS_MAX + 1])(
      'refuse un poids cible de %s kg',
      (targetWeightKg) => {
        expect(erreurs(CreateGoalDto, { ...VALIDE, targetWeightKg })).toEqual(['targetWeightKg']);
      },
    );

    it('refuse une date mal formee', () => {
      expect(erreurs(CreateGoalDto, { ...VALIDE, startDate: '01/12/2026' })).toEqual(['startDate']);
    });

    it('ne garantit PAS que la date existe, et c\u2019est attendu', () => {
      // Le format est syntaxique. Le 30 fevrier le respecte, et c'est le
      // service qui le refuse.
      expect(FORMAT_DATE.test('2026-02-30')).toBe(true);
    });

    describe('UpdateGoalDto', () => {
      it('accepte un corps vide', () => {
        expect(erreurs(UpdateGoalDto, {})).toEqual([]);
      });

      it('REFUSE de changer le type d\u2019objectif', () => {
        // Un changement de nature est un nouvel objectif, pas une correction :
        // sinon l'historique perdrait la trace qu'un objectif a existe puis a
        // ete remplace.
        expect(erreurs(UpdateGoalDto, { goalType: GoalType.MuscleGain })).toEqual(['goalType']);
      });

      it('REFUSE de changer la date de debut', () => {
        expect(erreurs(UpdateGoalDto, { startDate: '2026-11-01' })).toEqual(['startDate']);
      });

      it('applique les memes bornes qu\u2019a la creation', () => {
        expect(erreurs(UpdateGoalDto, { targetCalories: CIBLE_CALORIES_MIN - 1 })).toEqual([
          'targetCalories',
        ]);
      });
    });

    describe('UpdateGoalStatusDto', () => {
      it.each(STATUTS_DEMANDABLES)('accepte %s', (status) => {
        expect(erreurs(UpdateGoalStatusDto, { status })).toEqual([]);
      });

      it.each([GoalStatus.Active, GoalStatus.Expired])('REFUSE %s', (status) => {
        // `active` est l'etat de naissance. `expired` n'est jamais pose, ni par
        // le client ni par le serveur : decider ce qu'est devenu un objectif
        // dont l'echeance est passee inventerait une information sur la sante
        // de l'utilisateur.
        expect(erreurs(UpdateGoalStatusDto, { status })).toEqual(['status']);
      });

      it('refuse un statut inconnu', () => {
        expect(erreurs(UpdateGoalStatusDto, { status: 'presque' })).toEqual(['status']);
      });
    });

    describe('SearchGoalsDto', () => {
      it('accepte l\u2019absence de critere', () => {
        expect(erreurs(SearchGoalsDto, {})).toEqual([]);
      });

      it.each(Object.values(GoalStatus))('accepte le filtre de statut %s', (status) => {
        // Filtre de LECTURE : les quatre statuts sont acceptes ici,
        // contrairement a la route de cloture qui n'en accepte que deux.
        expect(erreurs(SearchGoalsDto, { status })).toEqual([]);
      });

      it('REFUSE un critere userId', () => {
        expect(erreurs(SearchGoalsDto, { userId: '01a25ed6-3e10-78c6-966f-2054e27fcd78' })).toEqual(
          ['userId'],
        );
      });
    });
  });
});
