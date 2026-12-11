import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { APP_CONFIG, type AppConfiguration } from '../../config/configuration.js';
import type { NumericString } from '../../database/numeric.js';
import { AllergenAlertsService } from '../food/allergen-alerts.service.js';
import { FoodItemsService } from '../food/food-items.service.js';
import { MealImagesService } from '../meals/meal-images.service.js';
import { MealItemsService } from '../meals/meal-items.service.js';
import { ImageProcessingStatus, MealStatus } from '../meals/meals.enums.js';
import { MealsService } from '../meals/meals.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { gabaritAnalyseInterrompue, gabaritAnalysePrete } from '../notifications/templates.js';
import { AnalysisStatus } from './ai.enums.js';
import {
  AVERTISSEMENT_ALLERGIES,
  type AnalysisDetailDto,
  type AnalysisDto,
  type StartAnalysisDto,
} from './dto/analysis.dto.js';
import type { ConfirmAnalysisDto } from './dto/confirm-analysis.dto.js';
import type { DetectedFoodDto } from './dto/detected-food.dto.js';
import { AiAnalysis } from './entities/ai-analysis.entity.js';
import {
  FOOD_ANALYSIS_PROVIDER,
  type FoodAnalysisProvider,
  type FoodAnalysisResult,
  foodAnalysisResultSchema,
} from './food-analysis.provider.js';
import { ConsentsService } from '../users/consents.service.js';
import { ConsentType } from '../users/users.enums.js';

/** Nom de l'index unique partiel qui interdit deux analyses simultanees sur la
 *  meme photo. Pose par la migration initiale, exige par le §8. */
const INDEX_UNE_SEULE_EN_COURS = 'ai_analyses_une_seule_en_cours';

/** Longueur maximale d'un message d'erreur conserve en base. Un message plus
 *  long est tronque : il sert a diagnostiquer, pas a archiver une trace. */
const MESSAGE_ERREUR_MAX = 500;

/** Statuts de repas depuis lesquels une analyse peut etre lancee. Les memes que
 *  ceux qui autorisent une modification : un repas fige ne s'analyse plus. */
const STATUTS_ANALYSABLES: readonly MealStatus[] = [
  MealStatus.Draft,
  MealStatus.PendingConfirmation,
];

/** Ligne brute d'une analyse, telle que la requete commune la rend. */
interface LigneAnalyse {
  readonly id: string;
  readonly meal_id: string;
  readonly meal_image_id: string;
  readonly model_name: string;
  readonly model_version: string;
  readonly status: AnalysisStatus;
  readonly confidence_score: NumericString | null;
  readonly error_message: string | null;
  readonly analyzed_at: Date | null;
  readonly created_at: Date;
  readonly detection_count: string;
}

/** Ligne brute d'une detection, avec la fiche rapprochee et les allergies. */
interface LigneDetection {
  readonly id: string;
  readonly detected_name: string;
  readonly food_item_id: string | null;
  readonly food_item_name: string | null;
  readonly confidence_score: NumericString;
  readonly estimated_quantity_g: NumericString | null;
  readonly bounding_box: Record<string, unknown> | null;
  // `allergy_matches` a disparu de cette requete : les alertes sont desormais
  // calculees par `AllergenAlertsService`, qui lit la COMPOSITION de la fiche
  // en plus de son nom.
}

/**
 * Orchestration du flux d'analyse d'un repas (etape 8, §7 du cahier des
 * charges).
 *
 * ## CE QUE CE SERVICE GARANTIT, ET QUE LE FOURNISSEUR NE GARANTIT PAS
 *
 * Le §8 exige sept choses autour du moteur : timeout, gestion des erreurs,
 * validation des reponses, journalisation, version du modele, reanalyse,
 * protection contre les traitements en double. **Aucune** n'est confiee au
 * fournisseur :
 *
 * | Exigence | Ou elle est tenue |
 * |---|---|
 * | Timeout | `avecDelai`, ici |
 * | Gestion des erreurs | `terminerEnEchec`, ici |
 * | Validation des reponses | `foodAnalysisResultSchema`, applique ici |
 * | Journalisation | ce service, a chaque transition |
 * | Version du modele | lue sur le fournisseur, ecrite en base ici |
 * | Reanalyse | une ligne par tentative, jamais d'ecrasement |
 * | Anti-double-traitement | index unique partiel, en base |
 *
 * Un fournisseur qui oublierait l'une de ces precautions ne pourrait donc pas
 * affaiblir la garantie. C'est la raison d'etre de cette separation : le moteur
 * reel sera un service exterieur, peut-etre dans un autre langage, et sa
 * reponse est une entree non fiable comme n'importe quel corps de requete.
 *
 * ## L'ANALYSE EST SYNCHRONE, ET C'EST UN CHOIX A CONNAITRE
 *
 * `POST .../analyses` attend le resultat avant de repondre. Le cahier des
 * charges ne demande pas de file d'attente, et en ajouter une signifierait
 * ajouter Redis et un processus ouvrier - de l'infrastructure non demandee.
 *
 * La conception reste prete pour l'asynchrone : la colonne `status` traverse
 * reellement `pending` puis `processing`, et l'index anti-double-traitement
 * porte sur ces deux valeurs. Le jour ou une file sera introduite, la table
 * n'aura pas a changer ; seule cette methode se scindera en deux.
 *
 * Le defaut assume : une requete HTTP reste ouverte pendant toute l'analyse,
 * bornee par `AI_ANALYSIS_TIMEOUT_MS`.
 */
@Injectable()
export class AiAnalysesService {
  private readonly logger = new Logger(AiAnalysesService.name);
  private readonly delaiMs: number;

  constructor(
    @InjectRepository(AiAnalysis)
    private readonly analyses: Repository<AiAnalysis>,
    @Inject(FOOD_ANALYSIS_PROVIDER)
    private readonly moteur: FoodAnalysisProvider,
    @Inject(APP_CONFIG) config: AppConfiguration,
    private readonly meals: MealsService,
    private readonly images: MealImagesService,
    private readonly items: MealItemsService,
    private readonly catalogue: FoodItemsService,
    private readonly alertes: AllergenAlertsService,
    private readonly notifications: NotificationsService,
    // Correction des consentements : analyser la photo de quelqu'un est un
    // traitement, pas une lecture. Il exige un accord, et son retrait doit
    // l'arreter.
    private readonly consentements: ConsentsService,
  ) {
    this.delaiMs = config.ai.analysisTimeoutMs;
  }

  /**
   * Lance une analyse sur une photo du repas, et attend son resultat.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId repas vise
   * @param dto la photo a analyser
   * @returns l'analyse terminee, reussie OU en echec, avec ses detections
   * @throws {NotFoundException} si le repas ou la photo n'existe pas, ou
   *   appartient a autrui
   * @throws {ConflictException} si le repas est fige, ou si une analyse de
   *   cette photo est deja en cours
   *
   * ## POURQUOI UN ECHEC D'ANALYSE N'EST PAS UNE ERREUR HTTP
   *
   * Si le moteur tombe, cette methode ne leve pas : elle renvoie l'analyse avec
   * `status: "failed"` et son `errorMessage`. La demande, elle, a reussi - une
   * ligne a ete creee, horodatee et conservee dans l'historique, ce que le §8
   * exige.
   *
   * Lever une 502 detruirait exactement ce que l'etape doit produire : le
   * client n'aurait pas l'identifiant de l'analyse, ne pourrait pas afficher la
   * cause, et l'historique des echecs - le plus utile a diagnostiquer - serait
   * le seul a ne pas etre consultable.
   *
   * **Le risque est reel et il faut le nommer** : un client qui ignorerait
   * `status` croirait l'analyse reussie en lisant une reponse 201. C'est
   * pourquoi `status` n'est jamais facultatif dans le DTO, pourquoi
   * `detectedFoods` est alors vide, et pourquoi le repas ne passe PAS en
   * attente de confirmation.
   */
  public async start(
    userId: string,
    mealId: string,
    dto: StartAnalysisDto,
  ): Promise<AnalysisDetailDto> {
    // Le consentement AVANT tout : ni le moteur d'analyse ni le journal des
    // analyses ne doivent voir passer une demande que l'utilisateur a refusee.
    // Un 403 ici n'apprend rien a un tiers - il parle de SON compte, pas de
    // l'existence du repas.
    await this.consentements.exigerAccord(
      userId,
      ConsentType.AiPhotoAnalysis,
      'Lancer une analyse de photo',
    );

    // Le repas ensuite : il donne le 404 d'appartenance et le 409 de repas
    // fige. Verifier la photo avant apprendrait a un tiers qu'une photo
    // existe.
    await this.meals.exigerRepasModifiable(userId, mealId);

    // `readUrl` refait une verification d'acces au repas - une requete de plus,
    // assumee. L'alternative serait une methode interne sans controle, qui
    // ferait reposer la securite sur la discipline de l'appelant plutot que
    // sur le code.
    const { url } = await this.images.readUrl(userId, mealId, dto.mealImageId);

    const statutInitial = await this.lireStatutDuRepas(mealId);
    const analysisId = await this.creerLigneEnAttente(mealId, dto.mealImageId);

    await this.meals.appliquerStatutInterne(mealId, MealStatus.Analyzing, STATUTS_ANALYSABLES);
    await this.images.appliquerStatutTraitementInterne(
      dto.mealImageId,
      ImageProcessingStatus.Processing,
    );
    await this.analyses.update({ id: analysisId }, { status: AnalysisStatus.Processing });

    this.logger.log(
      `Analyse ${analysisId} : ${this.moteur.modelName} ${this.moteur.modelVersion} ` +
        `sur la photo ${dto.mealImageId} du repas ${mealId}.`,
    );

    let resultat: FoodAnalysisResult;

    try {
      const brut = await this.avecDelai(this.moteur.analyzeFoodImage(url));

      // La reponse du moteur est une entree non fiable : elle est validee avant
      // la moindre ecriture, sinon une detection hors bornes serait refusee par
      // un CHECK de la base et produirait une 500 au lieu d'un echec motive.
      resultat = foodAnalysisResultSchema.parse(brut);
    } catch (erreur) {
      await this.terminerEnEchec(analysisId, dto.mealImageId, mealId, statutInitial, erreur);

      // Etape 12 : la notification vient APRES l'enregistrement, et ne peut pas
      // le faire echouer. Elle ne reprend aucun detail technique de l'erreur -
      // l'etape 8 retire deja les URL pre-signees des messages conserves, les
      // recopier dans un texte affichable annulerait cette precaution.
      await this.notifications.notifierSansEchouer(userId, gabaritAnalyseInterrompue());

      return this.read(userId, mealId, analysisId);
    }

    await this.terminerEnSucces(analysisId, dto.mealImageId, mealId, resultat);

    // Meme ordre, meme raison. Le nombre de detections est repris du resultat
    // DEJA valide, pas d'un comptage separe en base : les deux pourraient
    // diverger, et c'est ce resultat-la que l'utilisateur va confirmer.
    await this.notifications.notifierSansEchouer(
      userId,
      gabaritAnalysePrete(resultat.detectedFoods.length),
    );

    return this.read(userId, mealId, analysisId);
  }

  /**
   * Historique des analyses d'un repas, la plus recente d'abord.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId repas vise
   * @returns toutes les tentatives, y compris celles en echec
   * @throws {NotFoundException} si le repas n'existe pas ou appartient a autrui
   *
   * Les echecs ne sont PAS filtres. C'est l'interet de l'historique : trois
   * echecs suivis d'un succes racontent quelque chose qu'une liste ne montrant
   * que le succes cacherait.
   *
   * Les detections ne sont pas incluses : une liste de dix analyses chargerait
   * des centaines de lignes dont le client n'affichera qu'une.
   */
  public async list(userId: string, mealId: string): Promise<AnalysisDto[]> {
    await this.meals.exigerRepasAccessible(userId, mealId);

    const lignes = await this.analyses.manager.query<LigneAnalyse[]>(
      `${this.selectionCommune()}
        WHERE a.meal_id = $1
        ORDER BY a.created_at DESC, a.id DESC`,
      [mealId],
    );

    return lignes.map((ligne) => this.versDto(ligne));
  }

  /**
   * Lit une analyse et ses detections.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId repas vise
   * @param analysisId analyse visee
   * @returns l'analyse, ses detections et l'avertissement sur les allergies
   * @throws {NotFoundException} si le repas ou l'analyse n'existe pas
   *
   * Le filtre porte sur le COUPLE `(id, meal_id)` : une analyse appartenant a
   * un autre repas donne 404, exactement comme un identifiant inexistant.
   */
  public async read(
    userId: string,
    mealId: string,
    analysisId: string,
  ): Promise<AnalysisDetailDto> {
    await this.meals.exigerRepasAccessible(userId, mealId);

    const lignes = await this.analyses.manager.query<LigneAnalyse[]>(
      `${this.selectionCommune()} WHERE a.meal_id = $1 AND a.id = $2`,
      [mealId, analysisId],
    );

    const ligne = lignes[0];

    if (ligne === undefined) {
      throw new NotFoundException(`Aucune analyse ${analysisId} pour le repas ${mealId}.`);
    }

    return {
      ...this.versDto(ligne),
      detectedFoods: await this.lireDetections(analysisId, userId),
      allergyNotice: AVERTISSEMENT_ALLERGIES,
    };
  }

  /**
   * Enregistre ce que l'utilisateur confirme avoir mange, et fige le repas.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId repas vise
   * @param analysisId analyse dont les resultats sont valides
   * @param dto les lignes retenues par l'utilisateur
   * @returns le nombre de lignes creees dans `meal_items`
   * @throws {NotFoundException} si le repas, l'analyse ou une fiche du
   *   catalogue n'existe pas
   * @throws {ConflictException} si le repas est deja fige, ou si l'analyse
   *   n'est pas terminee avec succes
   *
   * ## LES DETECTIONS NE SONT NI MODIFIEES NI SUPPRIMEES
   *
   * C'est le point central, et il vient du §9 : « Ne pas utiliser les
   * detections IA non validees pour alimenter les statistiques definitives. »
   *
   * Les lignes de `detected_foods` restent intactes - y compris celles que
   * l'utilisateur a rejetees. Elles disent ce que le moteur a propose ; les
   * lignes de `meal_items` disent ce que l'utilisateur declare avoir mange. Ce
   * sont deux faits differents, et les confondre rendrait impossible de mesurer
   * la qualite du moteur : sans la trace de ce qu'il a propose, on ne saurait
   * jamais a quelle frequence l'utilisateur le corrige.
   *
   * ## POURQUOI UNE TRANSACTION
   *
   * Deux ecritures doivent etre indivisibles : les lignes confirmees, et le
   * passage du repas a `confirmed`. Separees, un echec entre les deux laisserait
   * soit un repas modifiable deja rempli, soit un repas confirme et vide - qui
   * compterait pour zero calorie dans les resumes de l'etape 11.
   */
  public async confirm(
    userId: string,
    mealId: string,
    analysisId: string,
    dto: ConfirmAnalysisDto,
  ): Promise<{ created: number }> {
    await this.meals.exigerRepasModifiable(userId, mealId);

    const analyse = await this.read(userId, mealId, analysisId);

    if (analyse.status !== AnalysisStatus.Completed) {
      throw new ConflictException(
        `Cette analyse est « ${analyse.status} » : seuls les resultats d'une analyse ` +
          'terminee avec succes peuvent etre confirmes.',
      );
    }

    return this.analyses.manager.transaction(async (manager) => {
      const created = await this.items.addManyInTransaction(manager, mealId, dto.items);

      // Transition CONDITIONNELLE, dans la meme transaction : si une autre
      // requete a fige le repas entre-temps, zero ligne est affectee et tout
      // est annule. Une ecriture inconditionnelle laisserait passer une double
      // confirmation, donc des aliments comptes deux fois.
      const applique = await this.meals.appliquerStatutInterne(
        mealId,
        MealStatus.Confirmed,
        STATUTS_ANALYSABLES,
        manager,
      );

      if (!applique) {
        throw new ConflictException(
          'Ce repas a ete fige entre-temps : la confirmation a ete annulee en entier.',
        );
      }

      this.logger.log(
        `Analyse ${analysisId} confirmee : ${String(created)} aliment(s) ecrit(s) dans ` +
          `meal_items, repas ${mealId} fige.`,
      );

      return { created };
    });
  }

  /**
   * Cree la ligne d'analyse en attente.
   *
   * @param mealId repas vise
   * @param mealImageId photo visee
   * @returns l'identifiant de l'analyse creee
   * @throws {ConflictException} si une analyse de cette photo est deja en cours
   *
   * La protection contre le double traitement n'est PAS un verrou applicatif :
   * c'est l'index unique partiel `ai_analyses_une_seule_en_cours`, pose par la
   * migration. Un « lire puis ecrire » laisserait une fenetre entre les deux ou
   * deux requetes simultanees passeraient toutes les deux.
   *
   * Le nom et la version du moteur viennent du fournisseur, jamais du client :
   * sinon une simulation pourrait s'inscrire sous le nom d'un moteur reel.
   */
  private async creerLigneEnAttente(mealId: string, mealImageId: string): Promise<string> {
    try {
      const creee = this.analyses.create({
        mealId,
        mealImageId,
        modelName: this.moteur.modelName,
        modelVersion: this.moteur.modelVersion,
        status: AnalysisStatus.Pending,
      });

      return (await this.analyses.save(creee)).id;
    } catch (erreur) {
      if (this.estViolationDeLIndexEnCours(erreur)) {
        throw new ConflictException(
          'Une analyse de cette photo est deja en cours. Attendez son resultat avant ' +
            'd’en relancer une : une relance est permise des que la precedente est ' +
            'terminee, et elle ne remplacera pas son historique.',
        );
      }
      throw erreur;
    }
  }

  /**
   * Reconnait la violation de l'index anti-double-traitement parmi les erreurs
   * de PostgreSQL.
   *
   * @param erreur erreur remontee par le pilote
   * @returns true si c'est bien CET index qui a refuse l'ecriture
   *
   * Le test porte sur le CODE SQLSTATE et sur le NOM de l'index, pas sur le
   * texte du message : un message depend de la langue et de la version du
   * serveur. Et vérifier le nom compte autant que le code - une autre
   * contrainte unique violee ne doit pas etre traduite en « analyse deja en
   * cours », ce qui enverrait sur une fausse piste.
   */
  private estViolationDeLIndexEnCours(erreur: unknown): boolean {
    if (typeof erreur !== 'object' || erreur === null) {
      return false;
    }

    const detail = erreur as { code?: unknown; constraint?: unknown };

    return detail.code === '23505' && detail.constraint === INDEX_UNE_SEULE_EN_COURS;
  }

  /**
   * Borne l'attente du moteur.
   *
   * @param travail l'appel au moteur, deja lance
   * @returns le resultat du moteur s'il arrive a temps
   * @throws {Error} si le delai est depasse
   *
   * ## CE QUE CE TIMEOUT BORNE, ET CE QU'IL NE BORNE PAS
   *
   * Il borne **l'attente**, pas le travail du moteur. La signature imposee par
   * le §8 - `analyzeFoodImage(imageUrl)` - ne transporte pas de signal
   * d'annulation, donc un fournisseur deja parti continue son travail apres le
   * depassement.
   *
   * C'est sans consequence ici : un fournisseur ne fait que renvoyer une
   * valeur, et cette valeur est ignoree une fois le delai passe. Rien n'est
   * ecrit deux fois. Le jour ou un moteur reel appellera un service HTTP
   * distant, l'interface gagnera un `AbortSignal` pour interrompre vraiment la
   * requete - et ce sera une modification de l'interface, a faire sciemment.
   */
  private async avecDelai<T>(travail: Promise<T>): Promise<T> {
    let minuteur: NodeJS.Timeout | undefined;

    const expiration = new Promise<never>((_resoudre, rejeter) => {
      minuteur = setTimeout(() => {
        rejeter(
          new Error(
            `Le moteur n'a pas repondu dans le delai accorde de ${String(this.delaiMs)} ms.`,
          ),
        );
      }, this.delaiMs);
    });

    try {
      return await Promise.race([travail, expiration]);
    } finally {
      // Sans ce nettoyage, le minuteur retient la boucle d'evenements et la
      // suite de tests ne se termine pas - meme defaut que les connexions
      // laissees ouvertes a l'etape 2.
      clearTimeout(minuteur);
    }
  }

  /**
   * Enregistre un succes : les detections, puis l'analyse terminee.
   *
   * @param analysisId analyse concernee
   * @param mealImageId photo analysee
   * @param mealId repas concerne
   * @param resultat reponse du moteur, DEJA validee
   *
   * L'ordre compte : les detections d'abord, le statut `completed` ensuite. Une
   * analyse marquee terminee sans ses detections serait un mensonge que rien ne
   * signalerait ; l'inverse - des detections rattachees a une analyse encore en
   * cours - est visiblement incomplet et rattrapable.
   */
  private async terminerEnSucces(
    analysisId: string,
    mealImageId: string,
    mealId: string,
    resultat: FoodAnalysisResult,
  ): Promise<void> {
    await this.enregistrerDetections(analysisId, resultat);

    // Requete ecrite a la main plutot que `update()` : TypeORM ne sait pas
    // typer l'affectation d'un objet libre a une colonne `jsonb`, et le
    // contourner par une double assertion de type masquerait la conversion au
    // lieu de la rendre lisible. `$3::jsonb` la dit explicitement.
    //
    // La reponse brute est conservee : elle permet de rejouer une
    // interpretation sans redemander l'analyse, et de voir un ecart entre ce
    // que le moteur a renvoye et ce que l'application en a tire.
    await this.analyses.manager.query(
      `UPDATE ai_analyses
          SET status           = $2,
              confidence_score = $3::numeric,
              result_summary   = $4::jsonb,
              analyzed_at      = now()
        WHERE id = $1`,
      [
        analysisId,
        AnalysisStatus.Completed,
        resultat.overallConfidence?.toFixed(3) ?? null,
        JSON.stringify(resultat),
      ],
    );

    await this.images.appliquerStatutTraitementInterne(mealImageId, ImageProcessingStatus.Analyzed);

    // Le repas passe en ATTENTE de confirmation, pas en confirme. C'est la
    // frontiere du §9 : rien de ce que le moteur a produit ne compte avant que
    // l'utilisateur ne l'ait valide.
    await this.meals.appliquerStatutInterne(mealId, MealStatus.PendingConfirmation, [
      MealStatus.Analyzing,
    ]);

    this.logger.log(
      `Analyse ${analysisId} terminee : ${String(resultat.detectedFoods.length)} detection(s). ` +
        'Le repas attend une confirmation de l’utilisateur.',
    );
  }

  /**
   * Enregistre un echec, sans perdre la trace de la tentative.
   *
   * @param analysisId analyse concernee
   * @param mealImageId photo concernee
   * @param mealId repas concerne
   * @param statutInitial statut du repas AVANT l'analyse, a restaurer
   * @param erreur cause de l'echec
   *
   * Le repas retrouve son statut d'avant, et non `draft` d'office : s'il etait
   * deja en attente de confirmation grace a une analyse precedente reussie, le
   * ramener a `draft` effacerait ce fait et laisserait des detections
   * exploitables dans un repas qui pretend n'avoir rien.
   */
  private async terminerEnEchec(
    analysisId: string,
    mealImageId: string,
    mealId: string,
    statutInitial: MealStatus,
    erreur: unknown,
  ): Promise<void> {
    const message = this.messageDErreurSur(erreur);

    await this.analyses.update(
      { id: analysisId },
      { status: AnalysisStatus.Failed, errorMessage: message, analyzedAt: new Date() },
    );

    await this.images.appliquerStatutTraitementInterne(mealImageId, ImageProcessingStatus.Failed);
    await this.meals.appliquerStatutInterne(mealId, statutInitial, [MealStatus.Analyzing]);

    this.logger.error(`Analyse ${analysisId} en echec : ${message}`);
  }

  /**
   * Rend un message d'erreur conservable en base.
   *
   * @param erreur ce qui a ete leve
   * @returns un message borne, sans secret
   *
   * ## POURQUOI LES URL SONT RETIREES — C'EST UNE FUITE, PAS DU CONFORT
   *
   * Le moteur recoit une URL **pre-signee**, qui donne acces a la photo sans
   * jeton jusqu'a son expiration. Une erreur de telechargement contient
   * naturellement cette URL dans son message. La conserver telle quelle
   * l'ecrirait dans `ai_analyses.error_message`, donc dans la base, dans les
   * journaux, et dans la reponse de l'API - ou n'importe qui la lisant pourrait
   * recuperer l'image.
   *
   * Toute sous-chaine ressemblant a une URL est donc remplacee. Le diagnostic
   * reste possible : le code de statut et la nature de l'erreur sont conserves.
   */
  private messageDErreurSur(erreur: unknown): string {
    const brut =
      erreur instanceof Error ? erreur.message : `Erreur non standard : ${String(erreur)}`;

    return brut.replace(/https?:\/\/\S+/g, '[URL retiree]').slice(0, MESSAGE_ERREUR_MAX);
  }

  /**
   * Ecrit les detections d'une analyse, avec leur rapprochement au catalogue.
   *
   * @param analysisId analyse a laquelle les detections appartiennent
   * @param resultat reponse validee du moteur
   *
   * Le rapprochement est fait detection par detection, et volontairement :
   * chaque etiquette doit etre jugee seule, et une etiquette ambigue ne doit
   * pas etre rapprochee du tout. Grouper les requetes ferait gagner quelques
   * millisecondes pour au plus cinquante lignes, au prix d'une regle plus
   * difficile a verifier.
   */
  private async enregistrerDetections(
    analysisId: string,
    resultat: FoodAnalysisResult,
  ): Promise<void> {
    for (const detection of resultat.detectedFoods) {
      const fiche = await this.catalogue.rapprocherEtiquette(detection.name);

      await this.analyses.manager.query(
        `INSERT INTO detected_foods
                (analysis_id, food_item_id, detected_name, confidence_score,
                 estimated_quantity_g, bounding_box)
         VALUES ($1, $2, $3, $4::numeric, $5::numeric, $6::jsonb)`,
        [
          analysisId,
          fiche?.id ?? null,
          detection.name,
          detection.confidence.toFixed(3),
          detection.estimatedQuantityGrams?.toFixed(2) ?? null,
          detection.boundingBox === undefined ? null : JSON.stringify(detection.boundingBox),
        ],
      );
    }
  }

  /**
   * Lit les detections d'une analyse, en signalant les allergies declarees.
   *
   * @param analysisId analyse concernee
   * @param userId proprietaire, dont on lit les allergies declarees
   * @returns les detections, la plus sure d'abord
   *
   * ## LE RAPPROCHEMENT D'ALLERGIE EST FAIT PAR POSTGRESQL
   *
   * Et avec la meme mecanique que la recherche du catalogue :
   * `sans_accent(...)` plus `%>`. Une allergie declaree « lait » doit etre
   * signalee sur une detection « riz au lait », ce qu'une egalite de chaines ne
   * ferait pas. L'ordre des operandes de `%>` donne bien
   * `word_similarity(allergie, detection)` : c'est l'allergie qu'on cherche
   * DANS le nom detecte, et non l'inverse.
   *
   * Le nom detecte ET le nom de la fiche rapprochee sont examines : le moteur
   * peut dire « riz » quand la fiche s'appelle « Riz au lait », et c'est alors
   * la fiche qui porte l'allergene.
   */
  private async lireDetections(analysisId: string, userId: string): Promise<DetectedFoodDto[]> {
    const lignes = await this.analyses.manager.query<LigneDetection[]>(
      `SELECT d.id,
              d.detected_name,
              d.food_item_id,
              f.name AS food_item_name,
              d.confidence_score,
              d.estimated_quantity_g,
              d.bounding_box,
              d.bounding_box
         FROM detected_foods d
         LEFT JOIN food_items f ON f.id = d.food_item_id
        WHERE d.analysis_id = $1
        ORDER BY d.confidence_score DESC, d.detected_name, d.id`,
      [analysisId],
    );

    // Les alertes sont calculees par `AllergenAlertsService`, en UNE requete
    // pour toutes les detections. C'est le meme service que l'ajout d'un
    // aliment a un repas et que la lecture d'une fiche : la correction des
    // allergenes a reuni les trois chemins, qui en avaient chacun sa version.
    const alertes = await this.alertes.pourAliments(
      userId,
      lignes.map((ligne) => ({
        foodItemId: ligne.food_item_id,
        nom: ligne.detected_name,
        // Le nom de la fiche rapprochee est examine AUSSI : le moteur peut
        // dire « riz » quand la fiche s'appelle « Riz au lait », et c'est
        // alors la fiche qui porte l'allergene.
        nomsAlternatifs: ligne.food_item_name === null ? [] : [ligne.food_item_name],
      })),
    );

    return lignes.map((ligne, index) => {
      const pourCelle = alertes[index];

      return {
        id: ligne.id,
        detectedName: ligne.detected_name,
        foodItemId: ligne.food_item_id,
        foodItemName: ligne.food_item_name,
        confidenceScore: ligne.confidence_score,
        estimatedQuantityG: ligne.estimated_quantity_g,
        boundingBox: ligne.bounding_box,
        // Les textes declares, dedoublonnes : une meme allergie peut etre
        // trouvee par la composition ET par le nom, ce qui reste un seul
        // risque.
        allergyMatches: [
          ...new Set((pourCelle?.alerts ?? []).map((alerte) => alerte.declaredAs)),
        ].sort((a, b) => a.localeCompare(b)),
        allergyAlerts: pourCelle?.alerts ?? [],
        allergenCompositionStatus: pourCelle?.compositionStatus ?? 'unknown',
      };
    });
  }

  /** Lit le statut courant d'un repas dont l'acces est DEJA verifie. */
  private async lireStatutDuRepas(mealId: string): Promise<MealStatus> {
    const lignes = await this.analyses.manager.query<{ status: MealStatus }[]>(
      `SELECT status FROM meals WHERE id = $1`,
      [mealId],
    );

    const statut = lignes[0]?.status;

    if (statut === undefined) {
      throw new NotFoundException(`Aucun repas ${mealId}.`);
    }

    return statut;
  }

  /** Requete commune aux trois lectures, avec le compte des detections. */
  private selectionCommune(): string {
    return `
      SELECT a.id,
             a.meal_id,
             a.meal_image_id,
             a.model_name,
             a.model_version,
             a.status,
             a.confidence_score,
             a.error_message,
             a.analyzed_at,
             a.created_at,
             (SELECT count(*) FROM detected_foods d WHERE d.analysis_id = a.id)
               AS detection_count
        FROM ai_analyses a`;
  }

  /** Traduit une ligne de base en DTO. Le score reste une CHAINE : regle
   *  D-012. Seul le compte devient un nombre - c'est un entier, pas une
   *  mesure. */
  private versDto(ligne: LigneAnalyse): AnalysisDto {
    return {
      id: ligne.id,
      mealId: ligne.meal_id,
      mealImageId: ligne.meal_image_id,
      modelName: ligne.model_name,
      modelVersion: ligne.model_version,
      status: ligne.status,
      confidenceScore: ligne.confidence_score,
      errorMessage: ligne.error_message,
      analyzedAt: ligne.analyzed_at,
      createdAt: ligne.created_at,
      detectionCount: Number(ligne.detection_count),
    };
  }
}
