import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type { AllergySeverity } from '../users/users.enums.js';
import type {
  AlertOrigin,
  AllergenAlertDto,
  AllergenDto,
  CompositionStatus,
  FoodAlertsDto,
  FoodAllergensDto,
} from './dto/allergen.dto.js';
import { Allergen } from './entities/allergen.entity.js';
import { AllergenPresence } from './food.enums.js';

/** Un aliment à examiner : son identifiant de fiche, et les noms à examiner. */
export interface AlimentAExaminer {
  /** Fiche du catalogue, ou `null` pour une détection non rapprochée. */
  readonly foodItemId: string | null;
  /** Nom tel qu'il sera montré : nom de la fiche, ou étiquette du moteur. */
  readonly nom: string;
  /**
   * Autres noms désignant le même aliment, à examiner aussi.
   *
   * Le cas qui l'exige vient de l'étape 8 : le moteur peut dire « riz » quand
   * la fiche rapprochée s'appelle « Riz au lait ». C'est alors la **fiche**
   * qui porte l'allergène, et ne regarder que l'étiquette du moteur manquerait
   * l'alerte.
   *
   * Les noms sont concaténés avant la comparaison. C'est correct avec
   * `word_similarity`, qui cherche la meilleure correspondance **par mot**
   * dans le texte visé : ajouter un nom ne peut donc que révéler une
   * correspondance, jamais en masquer une.
   */
  readonly nomsAlternatifs?: readonly string[];
}

/** Ligne brute de composition : la fiche, et un allergène déclaré ou rien. */
interface LigneComposition {
  readonly allergens_reviewed_at: Date | null;
  readonly code: string | null;
  readonly label_fr: string | null;
  readonly is_regulated: boolean | null;
  readonly presence: string | null;
  readonly source: string | null;
}

/** Ligne brute d'alerte telle que la requête la renvoie. */
interface LigneAlerte {
  readonly cle: string;
  readonly declared_as: string;
  readonly severity: AllergySeverity;
  readonly origin: AlertOrigin;
  readonly allergen_code: string | null;
  readonly allergen_label: string | null;
  readonly presence: AllergenPresence | null;
  readonly source: string | null;
}

/**
 * Calcul des alertes d'allergie — un seul endroit, trois chemins.
 *
 * ## LE DÉFAUT CORRIGÉ
 *
 * L'alerte se faisait sur le **nom** de l'aliment, par similarité trigramme.
 * Mesure en SQL sur le catalogue réel :
 *
 *     word_similarity('lait', 'riz au lait')            = 1,000
 *     word_similarity('lait', 'creme fraiche epaisse')  = 0,000
 *
 * Le nom d'un plat ne nomme pas ses ingrédients. La composition, elle, les
 * nomme — et c'est ce que `food_item_allergens` apporte.
 *
 * ## POURQUOI UN SERVICE, ET NON TROIS REQUÊTES
 *
 * Trois chemins ont besoin de cette alerte : l'ajout d'un aliment à un repas,
 * la lecture d'une fiche, et les détections d'une analyse de photo. Écrire le
 * calcul trois fois garantirait qu'un jour l'un des trois diverge — et une
 * divergence sur une alerte d'allergie se paie en consultation aux urgences,
 * pas en ticket de bug.
 *
 * ## LES DEUX ORIGINES SE CUMULENT, ET NE SE REMPLACENT PAS
 *
 * | Origine | Obtention | Couvre |
 * |---|---|---|
 * | `composition` | jointure **exacte** `food_item_allergens` → `allergens` ← `user_allergies.allergen_id` | une fiche dont la composition est renseignée, pour une allergie reconnue dans la référence |
 * | `name` | similarité trigramme entre le nom affiché et le texte déclaré | une détection non rapprochée, une fiche sans composition, une allergie hors des 14 (« fraise ») |
 *
 * Aucune des deux ne suffit seule. La composition ne dit rien d'une allergie
 * à la fraise ; le nom ne dit rien du lait dans la crème fraîche.
 *
 * Quand les deux visent la **même déclaration**, la composition gagne : elle
 * est exacte et porte le niveau de présence. Le doublon est écarté, pas
 * additionné — deux lignes pour un même risque feraient croire à deux risques.
 *
 * ## CE QUE CE SERVICE NE FAIT JAMAIS
 *
 * Il ne répond jamais « aucun allergène » : il répond `compositionStatus`,
 * qui vaut `unknown` tant que personne n'a renseigné la fiche. L'absence
 * d'alerte n'est pas une absence d'allergène, et c'est le §9 qui l'impose :
 * « Une simple détection visuelle ne suffit jamais à confirmer l'absence
 * d'allergènes. »
 */
@Injectable()
export class AllergenAlertsService {
  constructor(
    @InjectRepository(Allergen)
    private readonly allergens: Repository<Allergen>,
  ) {}

  /**
   * Donne la liste de référence complète.
   *
   * @returns les allergènes, par libellé
   *
   * Lecture seule : aucune route n'écrit cette table, pour la raison établie
   * à l'étape 6 pour le catalogue — `users` n'a pas de colonne de rôle, et un
   * allergène renommé changerait les alertes de tous les utilisateurs.
   */
  public async reference(): Promise<AllergenDto[]> {
    const lignes = await this.allergens.find({ order: { labelFr: 'ASC' } });

    return lignes.map((ligne) => ({
      code: ligne.code,
      labelFr: ligne.labelFr,
      isRegulated: ligne.isRegulated,
    }));
  }

  /**
   * Donne la composition declaree d'une fiche, independamment de tout
   * utilisateur.
   *
   * @param foodItemId fiche visee
   * @returns l'etat de sa composition et les allergenes declares
   *
   * Sert la lecture d'une fiche du catalogue : le client doit pouvoir montrer
   * « contient du lait » a quelqu'un qui n'a declare aucune allergie, ne
   * serait-ce que pour cuisiner pour un autre.
   *
   * `allergens_reviewed_at` est lue dans la meme requete que la composition :
   * deux requetes laisseraient une fenetre ou l'une est a jour et l'autre pas,
   * et la reponse pourrait dire « verifie » avec une liste d'un autre instant.
   */
  public async compositionDe(foodItemId: string): Promise<FoodAllergensDto> {
    const lignes = await this.allergens.manager.query<LigneComposition[]>(
      `SELECT f.allergens_reviewed_at,
              a.code,
              a.label_fr,
              a.is_regulated,
              fia.presence::text AS presence,
              fia.source
         FROM food_items f
         LEFT JOIN food_item_allergens fia ON fia.food_item_id = f.id
         LEFT JOIN allergens a ON a.id = fia.allergen_id
        WHERE f.id = $1
        ORDER BY fia.presence, a.label_fr`,
      [foodItemId],
    );

    const premiere = lignes[0];
    const revueLe = premiere?.allergens_reviewed_at ?? null;

    return {
      compositionStatus: revueLe === null ? 'unknown' : 'reviewed',
      reviewedAt: revueLe,
      allergens: lignes
        .filter((ligne): ligne is LigneComposition & { code: string } => ligne.code !== null)
        .map((ligne) => ({
          code: ligne.code,
          labelFr: ligne.label_fr ?? '',
          isRegulated: ligne.is_regulated ?? true,
          presence: ligne.presence as AllergenPresence,
          source: ligne.source ?? '',
        })),
    };
  }

  /**
   * Calcule les alertes pour une liste d'aliments.
   *
   * @param userId propriétaire, dont on lit les allergies déclarées
   * @param aliments les aliments à examiner, fiche et nom affiché
   * @returns une entrée par aliment, dans l'ordre reçu
   *
   * ## POURQUOI LA CLÉ EST LA POSITION, ET NON L'IDENTIFIANT DE FICHE
   *
   * Une analyse peut porter deux détections sans fiche (`foodItemId` nul), et
   * deux détections de la même fiche. Indexer par `foodItemId` perdrait les
   * premières et fusionnerait les secondes. La position dans la liste reçue
   * est le seul identifiant qui existe toujours.
   *
   * ## UNE SEULE REQUÊTE, DEUX SOURCES
   *
   * `unnest(... ) WITH ORDINALITY` transforme les deux tableaux reçus en une
   * table de travail, que les deux `UNION ALL` interrogent. Une requête par
   * aliment donnerait N+1 appels pour afficher un repas.
   */
  public async pourAliments(
    userId: string,
    aliments: readonly AlimentAExaminer[],
  ): Promise<FoodAlertsDto[]> {
    if (aliments.length === 0) {
      return [];
    }

    const cles = aliments.map((_, index) => String(index));
    const fiches = aliments.map((aliment) => aliment.foodItemId);
    const noms = aliments.map((aliment) =>
      [aliment.nom, ...(aliment.nomsAlternatifs ?? [])].filter((nom) => nom.length > 0).join(' '),
    );

    const [lignes, etats] = await Promise.all([
      this.allergens.manager.query<LigneAlerte[]>(
        `WITH cibles AS (
           SELECT c.cle, c.food_item_id, c.nom
             FROM unnest($2::text[], $3::uuid[], $4::text[]) AS c(cle, food_item_id, nom)
         ),
         par_composition AS (
           SELECT c.cle,
                  ua.allergy_name AS declared_as,
                  ua.severity,
                  'composition'::text AS origin,
                  a.code  AS allergen_code,
                  a.label_fr AS allergen_label,
                  fia.presence::text AS presence,
                  fia.source
             FROM cibles c
             JOIN food_item_allergens fia ON fia.food_item_id = c.food_item_id
             JOIN allergens a ON a.id = fia.allergen_id
             JOIN user_allergies ua
               ON ua.allergen_id = fia.allergen_id
              AND ua.user_id = $1
         ),
         par_nom AS (
           SELECT c.cle,
                  ua.allergy_name AS declared_as,
                  ua.severity,
                  'name'::text AS origin,
                  NULL::text AS allergen_code,
                  NULL::text AS allergen_label,
                  NULL::text AS presence,
                  NULL::text AS source
             FROM cibles c
             JOIN user_allergies ua ON ua.user_id = $1
            WHERE sans_accent(c.nom) %> sans_accent(ua.allergy_name)
         )
         SELECT * FROM par_composition
         UNION ALL
         SELECT * FROM par_nom`,
        [userId, cles, fiches, noms],
      ),
      this.allergens.manager.query<{ id: string; allergens_reviewed_at: Date | null }[]>(
        `SELECT id, allergens_reviewed_at FROM food_items WHERE id = ANY($1::uuid[])`,
        [fiches.filter((fiche): fiche is string => fiche !== null)],
      ),
    ]);

    const revueParFiche = new Map(etats.map((etat) => [etat.id, etat.allergens_reviewed_at]));

    return aliments.map((aliment, index) => {
      const cle = String(index);
      const miennes = lignes.filter((ligne) => ligne.cle === cle);

      // La composition l'emporte sur le nom pour une MEME declaration : deux
      // lignes pour un seul risque feraient croire a deux risques.
      const parDeclaration = new Map<string, LigneAlerte>();
      for (const ligne of miennes) {
        const existante = parDeclaration.get(ligne.declared_as);
        if (existante === undefined || ligne.origin === 'composition') {
          parDeclaration.set(ligne.declared_as, ligne);
        }
      }

      return {
        compositionStatus: this.etatDeComposition(aliment.foodItemId, revueParFiche),
        alerts: [...parDeclaration.values()]
          .map((ligne) => versAlerte(ligne))
          .sort(ordreDesAlertes),
      };
    });
  }

  /**
   * Dit si la composition d'une fiche a été renseignée.
   *
   * Une détection sans fiche est `unknown` : le moteur a vu quelque chose
   * qu'aucune fiche ne décrit, donc aucune composition n'existe. C'est la
   * réponse honnête, et elle n'a rien de rassurant — c'est voulu.
   */
  private etatDeComposition(
    foodItemId: string | null,
    revueParFiche: Map<string, Date | null>,
  ): CompositionStatus {
    if (foodItemId === null) {
      return 'unknown';
    }

    return revueParFiche.get(foodItemId) != null ? 'reviewed' : 'unknown';
  }
}

/** Traduit une ligne en alerte. */
function versAlerte(ligne: LigneAlerte): AllergenAlertDto {
  return {
    declaredAs: ligne.declared_as,
    severity: ligne.severity,
    origin: ligne.origin,
    allergenCode: ligne.allergen_code,
    allergenLabel: ligne.allergen_label,
    presence: ligne.presence,
    source: ligne.source,
  };
}

/**
 * Les alertes les plus sûres d'abord : composition avant nom, puis
 * « contient » avant « peut contenir », puis par ordre alphabétique.
 *
 * L'ordre n'est pas cosmétique : un client qui n'affiche que la première
 * alerte doit montrer la plus solide, pas la plus récente ou la plus courte.
 */
function ordreDesAlertes(a: AllergenAlertDto, b: AllergenAlertDto): number {
  if (a.origin !== b.origin) {
    return a.origin === 'composition' ? -1 : 1;
  }
  if (a.presence !== b.presence) {
    return a.presence === AllergenPresence.Contains ? -1 : 1;
  }

  return a.declaredAs.localeCompare(b.declaredAs);
}
