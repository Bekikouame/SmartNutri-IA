import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager } from 'typeorm';
import { Repository } from 'typeorm';

import { StorageService } from '../storage/storage.service.js';
import type { MealImageDto, MealImageUrlDto } from './dto/meal-image.dto.js';
import {
  MEAL_IMAGE_ALLOWED_MIME_TYPES,
  MEAL_IMAGE_MAX_FILE_SIZE,
  MealImage,
} from './entities/meal-image.entity.js';
import { detecterTypeImage, type TypeImageAccepte } from './image-type.js';
import { ImageProcessingStatus } from './meals.enums.js';
import { MealsService } from './meals.service.js';
import { ConsentsService } from '../users/consents.service.js';
import { ConsentType } from '../users/users.enums.js';

/** Extension de fichier associee a chaque type accepte. */
const EXTENSIONS: Record<TypeImageAccepte, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
};

/** Nombre maximal de photos par repas. Voir `exigerPlaceDisponible`. */
export const PHOTOS_MAX_PAR_REPAS = 5;

/**
 * Le fichier recu, tel que multer le presente.
 *
 * Declare localement plutot qu'importe depuis `Express.Multer.File` : seules
 * ces trois proprietes sont utilisees, et un type restreint rend visible le
 * fait que `mimetype` et `originalname` - les deux champs CONTROLES PAR LE
 * CLIENT - ne servent a rien d'autre qu'a des messages d'erreur.
 */
export interface FichierRecu {
  readonly buffer: Buffer;
  readonly size: number;
  readonly originalname: string;
}

/**
 * Photos d'un repas : envoi, consultation, suppression.
 *
 * ## LE TYPE MIME EST DEDUIT DES OCTETS, JAMAIS DU CLIENT
 *
 * C'est la decision de securite de l'etape 7, et la raison pour laquelle
 * l'envoi passe par l'API plutot que par une URL pre-signee d'ecriture.
 *
 * Le `Content-Type` d'une partie multipart est une chaine que l'emetteur
 * choisit. Un fichier quelconque annonce `image/jpeg` passerait toute
 * verification fondee sur cet en-tete, et serait enregistre avec un type
 * mensonger - que le CHECK de la base accepterait, puisqu'il ne voit que la
 * valeur fournie.
 *
 * Le type stocke est donc celui que `detecterTypeImage` lit dans les premiers
 * octets du fichier. Le `mimetype` annonce n'est utilise NULLE PART.
 *
 * ## L'ORDRE DES ECRITURES ENTRE POSTGRESQL ET LE STOCKAGE
 *
 * Les deux systemes n'ont pas de transaction commune : une panne entre les deux
 * laisse forcement une incoherence, et le seul choix est laquelle. Un objet
 * orphelin est invisible et inoffensif ; une ligne sans objet donne une image
 * cassee et ferait echouer l'analyse de l'etape 8.
 *
 *  - **envoi** : objet d'abord, ligne ensuite. Si l'insertion echoue, l'objet
 *    est supprime en compensation ;
 *  - **suppression** : ligne d'abord, objet ensuite.
 *
 * Le raisonnement complet est dans `StorageService`.
 */
@Injectable()
export class MealImagesService {
  private readonly logger = new Logger(MealImagesService.name);

  constructor(
    @InjectRepository(MealImage)
    private readonly images: Repository<MealImage>,
    private readonly meals: MealsService,
    private readonly stockage: StorageService,
    // Correction des consentements : une photo de repas est une donnee
    // personnelle, souvent prise chez soi. L'enregistrer sans accord explicite
    // serait exactement ce que le §9 interdit.
    private readonly consentements: ConsentsService,
  ) {}

  /**
   * Liste les photos d'un repas, metadonnees seulement.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @returns les photos, de la plus ancienne a la plus recente
   * @throws {NotFoundException} si le repas n'existe pas ou appartient a autrui
   *
   * Aucune URL n'est emise ici : une liste de dix photos produirait dix URL
   * signees dont le client n'affichera peut-etre qu'une. Les URL se demandent
   * photo par photo, au moment de l'affichage.
   */
  public async list(userId: string, mealId: string): Promise<MealImageDto[]> {
    await this.meals.exigerRepasAccessible(userId, mealId);

    const lignes = await this.images.find({
      where: { mealId },
      order: { uploadedAt: 'ASC', id: 'ASC' },
    });

    return lignes.map((ligne) => this.versDto(ligne));
  }

  /**
   * Envoie une photo et l'attache au repas.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @param fichier fichier recu en multipart
   * @returns les metadonnees de la photo enregistree
   * @throws {NotFoundException} si le repas n'existe pas ou appartient a autrui
   * @throws {ConflictException} si le repas est fige
   * @throws {BadRequestException} si aucun fichier n'a ete transmis
   * @throws {PayloadTooLargeException} si le fichier depasse la taille maximale
   * @throws {UnsupportedMediaTypeException} si les octets ne sont pas une image
   */
  public async upload(
    userId: string,
    mealId: string,
    fichier: FichierRecu | undefined,
  ): Promise<MealImageDto> {
    // AVANT toute autre verification, et avant que l'octet le plus
    // insignifiant de la photo ne quitte la requete pour le stockage.
    await this.consentements.exigerAccord(
      userId,
      ConsentType.PhotoStorage,
      'Enregistrer une photo de repas',
    );

    await this.meals.exigerRepasModifiable(userId, mealId);

    if (fichier === undefined) {
      throw new BadRequestException(
        'Aucun fichier recu. Envoyez la photo dans un corps multipart/form-data, ' +
          'sous le champ « file ».',
      );
    }

    if (fichier.size <= 0) {
      throw new BadRequestException('Le fichier recu est vide.');
    }

    // Double controle de taille : multer en pose un (limits.fileSize) et le
    // refus arriverait donc avant ici. Celui-ci couvre le cas ou le service
    // serait appele autrement - par un test, ou par une future route - et
    // garantit la coherence avec le CHECK de la base.
    if (fichier.size > MEAL_IMAGE_MAX_FILE_SIZE) {
      throw new PayloadTooLargeException(
        `Le fichier fait ${String(fichier.size)} octets, au-dela de la limite de ` +
          `${String(MEAL_IMAGE_MAX_FILE_SIZE)} octets.`,
      );
    }

    await this.exigerPlaceDisponible(mealId);

    const typeReel = detecterTypeImage(fichier.buffer);

    if (typeReel === null) {
      throw new UnsupportedMediaTypeException(
        `Le fichier « ${fichier.originalname} » n'est pas une image reconnue. ` +
          `Formats acceptes : ${MEAL_IMAGE_ALLOWED_MIME_TYPES.join(', ')}. ` +
          'Le type est deduit du contenu du fichier, pas de ce que le client annonce.',
      );
    }

    const cle = this.stockage.construireCle(mealId, EXTENSIONS[typeReel]);

    // ETAPE 1 — l'objet. Si cet appel echoue, rien n'a ete ecrit nulle part et
    // l'erreur remonte telle quelle.
    await this.stockage.deposer(cle, fichier.buffer, typeReel);

    // ETAPE 2 — la ligne. En cas d'echec, l'objet vient d'etre depose et il
    // faut le retirer : sinon il reste dans le seau sans que rien n'y renvoie.
    try {
      const enregistree = await this.images.save(
        this.images.create({
          mealId,
          storageKey: cle,
          mimeType: typeReel,
          fileSize: fichier.size,
        }),
      );

      return this.versDto(enregistree);
    } catch (erreur) {
      await this.compenser(cle, erreur);
      throw erreur;
    }
  }

  /**
   * Emet une URL de lecture temporaire pour une photo.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @param imageId identifiant de la photo
   * @returns l'URL signee et sa duree de validite
   * @throws {NotFoundException} si le repas ou la photo n'existe pas
   *
   * Le seau n'est jamais public : c'est le seul chemin de lecture. L'URL
   * expire, et le client doit la redemander - d'ou `expiresInSeconds` dans la
   * reponse.
   */
  public async readUrl(userId: string, mealId: string, imageId: string): Promise<MealImageUrlDto> {
    await this.meals.exigerRepasAccessible(userId, mealId);
    const ligne = await this.lireOuEchouer(mealId, imageId);

    return {
      url: await this.stockage.urlDeLecture(ligne.storageKey),
      expiresInSeconds: this.stockage.dureeDeValiditeUrl,
    };
  }

  /**
   * Change l'etat de traitement d'une photo depuis l'interieur du backend
   * (etape 8).
   *
   * @param imageId photo visee
   * @param statut nouvel etat de traitement
   * @param manager transaction en cours, si l'appelant en tient une
   *
   * ## POURQUOI CETTE COLONNE EST TENUE A JOUR
   *
   * `meal_images.processing_status` existe depuis l'etape 3 et vaut `uploaded`
   * a l'envoi. Sans cette methode, elle garderait cette valeur pour toujours et
   * serait une colonne decorative - le genre de champ qu'un ecran de
   * supervision afficherait en donnant une information fausse.
   *
   * Elle est volontairement **distincte** de `ai_analyses.status`, et l'etape 3
   * l'avait deja note : une image peut etre stockee sans qu'aucune analyse
   * n'ait ete demandee, et une image peut avoir ete analysee plusieurs fois.
   * Cette colonne dit l'etat de LA PHOTO ; l'autre dit l'etat d'UNE tentative.
   *
   * Aucune verification d'appartenance ici : l'appelant l'a deja faite, et une
   * seconde lecture du meme repas ne prouverait rien de plus.
   */
  public async appliquerStatutTraitementInterne(
    imageId: string,
    statut: ImageProcessingStatus,
    manager?: EntityManager,
  ): Promise<void> {
    const depot = manager === undefined ? this.images : manager.getRepository(MealImage);
    await depot.update({ id: imageId }, { processingStatus: statut });
  }

  /**
   * Supprime une photo : la ligne, puis l'objet.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @param imageId identifiant de la photo
   * @throws {NotFoundException} si le repas ou la photo n'existe pas
   * @throws {ConflictException} si le repas est fige
   *
   * L'echec de la suppression de l'objet ne fait PAS echouer l'operation : la
   * ligne est deja partie, et renvoyer une erreur laisserait croire au client
   * que la photo existe encore, alors que plus rien ne la designe. L'orphelin
   * est journalise.
   */
  public async remove(userId: string, mealId: string, imageId: string): Promise<void> {
    await this.meals.exigerRepasModifiable(userId, mealId);
    const ligne = await this.lireOuEchouer(mealId, imageId);

    await this.images.delete({ id: imageId, mealId });

    try {
      await this.stockage.supprimer(ligne.storageKey);
    } catch (erreur) {
      this.logger.error(
        `Photo ${imageId} supprimee en base, mais l'objet « ${ligne.storageKey} » est ` +
          `reste dans le seau : il est orphelin. ` +
          `${erreur instanceof Error ? erreur.message : String(erreur)}`,
      );
    }
  }

  /**
   * Refuse un envoi si le repas a deja atteint son quota de photos.
   *
   * @param mealId identifiant du repas
   * @throws {BadRequestException} si le quota est atteint
   *
   * ## POURQUOI UN QUOTA, ALORS QUE LE CAHIER DES CHARGES N'EN DEMANDE PAS
   *
   * Sans plafond, un compte authentifie peut deposer autant de fichiers de
   * 15 Mo qu'il le souhaite sur un seul repas : c'est un remplissage de
   * stockage a cout nul pour lui. Le projet n'a pas encore de limitation de
   * debit - manque signale depuis l'etape 4 - donc ce plafond est la seule
   * borne existante.
   *
   * Cinq photos par repas est genereux pour l'usage decrit (photographier son
   * assiette), et la valeur est une constante exportee pour que le test et la
   * documentation ne puissent pas la contredire.
   */
  private async exigerPlaceDisponible(mealId: string): Promise<void> {
    const existantes = await this.images.count({ where: { mealId } });

    if (existantes >= PHOTOS_MAX_PAR_REPAS) {
      throw new BadRequestException(
        `Ce repas porte deja ${String(existantes)} photos, soit le maximum de ` +
          `${String(PHOTOS_MAX_PAR_REPAS)}. Supprimez-en une avant d'en ajouter.`,
      );
    }
  }

  /**
   * Retire un objet depose dont l'enregistrement en base a echoue.
   *
   * @param cle cle de l'objet a retirer
   * @param cause erreur qui a provoque la compensation, pour le journal
   *
   * Si la compensation echoue a son tour, l'objet reste orphelin. C'est
   * assume : c'est le moindre mal, et l'erreur d'origine doit continuer a
   * remonter - masquer l'echec d'insertion derriere un echec de nettoyage
   * ferait croire a un succes.
   */
  private async compenser(cle: string, cause: unknown): Promise<void> {
    try {
      await this.stockage.supprimer(cle);
      this.logger.warn(
        `Enregistrement de la photo impossible ; l'objet « ${cle} » a ete retire du seau. ` +
          `Cause : ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    } catch (echecDuNettoyage) {
      this.logger.error(
        `Enregistrement de la photo impossible ET nettoyage impossible : l'objet ` +
          `« ${cle} » reste orphelin dans le seau. ` +
          `${echecDuNettoyage instanceof Error ? echecDuNettoyage.message : String(echecDuNettoyage)}`,
      );
    }
  }

  /**
   * Lit une photo du repas, ou echoue.
   *
   * @param mealId repas auquel la photo doit appartenir
   * @param imageId identifiant de la photo
   * @returns la ligne complete, cle de stockage comprise
   * @throws {NotFoundException} si aucune ligne ne correspond au COUPLE
   *
   * Le filtre porte sur `(id, meal_id)` : une photo d'un autre repas ne peut
   * pas etre atteinte en changeant l'identifiant dans l'URL, meme si l'autre
   * repas appartient au meme utilisateur.
   */
  private async lireOuEchouer(mealId: string, imageId: string): Promise<MealImage> {
    const ligne = await this.images.findOne({ where: { id: imageId, mealId } });

    if (ligne === null) {
      throw new NotFoundException(`Aucune photo ${imageId} sur le repas ${mealId}.`);
    }
    return ligne;
  }

  /**
   * Traduit une ligne en DTO.
   *
   * `storageKey` est volontairement ABSENTE du resultat : voir le commentaire
   * de `MealImageDto`.
   */
  private versDto(ligne: MealImage): MealImageDto {
    return {
      id: ligne.id,
      mealId: ligne.mealId,
      mimeType: ligne.mimeType,
      fileSize: ligne.fileSize,
      processingStatus: ligne.processingStatus,
      uploadedAt: ligne.uploadedAt.toISOString(),
    };
  }
}
