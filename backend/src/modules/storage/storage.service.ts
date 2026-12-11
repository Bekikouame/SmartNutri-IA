import { randomBytes } from 'node:crypto';

import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';

import { APP_CONFIG, type AppConfiguration } from '../../config/configuration.js';

/** Ce qu'on sait d'un objet deja depose. Sert aux verifications. */
export interface ObjetStocke {
  readonly tailleOctets: number;
  readonly typeMime: string;
}

/**
 * Stockage des images de repas, par l'interface S3.
 *
 * ## POURQUOI CE SERVICE EXISTE, ET POURQUOI IL N'Y A PAS D'INTERFACE
 *
 * Le §9 du cahier des charges impose : « Les images ne doivent pas etre
 * stockees directement dans PostgreSQL. Utilise un service de stockage de
 * fichiers independant, compatible avec S3. »
 *
 * Le cahier des charges prevoit explicitement une **interface** pour le moteur
 * d'analyse (`FoodAnalysisProvider`, etape 8), parce que deux implementations
 * sont annoncees : une simulee, puis une reelle. Rien de tel ici : il n'y a
 * qu'une implementation, S3, et le §10 demande de ne pas multiplier les
 * abstractions inutilement. Une interface plus un jeton d'injection plus une
 * seule classe serait trois fichiers pour un seul comportement.
 *
 * Ce qui compte est respecte autrement : **aucun autre service du projet
 * n'importe le SDK S3**. Toute la dependance est enfermee ici, donc changer de
 * fournisseur ne touche qu'a ce fichier. Le jour ou une seconde
 * implementation sera reellement necessaire, l'interface sera extraite a ce
 * moment-la, avec un cas d'usage pour la justifier.
 *
 * ## ORDRE DES OPERATIONS : LA PARTIE QUI COMPTE VRAIMENT
 *
 * PostgreSQL et le stockage d'objets sont deux systemes distincts : il n'existe
 * aucune transaction commune. Une panne entre les deux laisse forcement une
 * incoherence, et le seul choix reel est **laquelle**.
 *
 * | Incoherence | Consequence |
 * |---|---|
 * | objet orphelin, sans ligne en base | invisible, inoffensive, recuperable par un balayage |
 * | ligne en base sans objet | image cassee cote client, et l'etape 8 echouerait a l'analyser |
 *
 * La seconde est bien pire. D'ou les deux regles appliquees par
 * `MealImagesService`, et la raison pour laquelle elles sont ecrites ici :
 *
 *  - **DEPOT** : l'objet d'abord, la ligne ensuite. Si l'insertion echoue, on
 *    tente de supprimer l'objet - et si cette suppression echoue a son tour,
 *    il reste un orphelin, ce qui est le moindre mal.
 *  - **SUPPRESSION** : la ligne d'abord, l'objet ensuite. Meme raisonnement en
 *    miroir.
 *
 * ## LES URL PRE-SIGNEES, ET CE QU'ELLES IMPLIQUENT
 *
 * Le seau n'est jamais public. La lecture passe par une URL pre-signee de
 * courte duree (`STORAGE_URL_TTL_SECONDS`, 5 minutes par defaut).
 *
 * Le choix n'est pas gratuit : **une fois emise, cette URL donne acces a la
 * photo sans jeton**, jusqu'a son expiration. L'alternative - faire transiter
 * les octets par l'API - garderait le controle sur chaque lecture, mais ferait
 * passer jusqu'a 15 Mo par image dans un processus Node dont ce n'est pas le
 * role, pour chaque affichage. La duree courte est la contrepartie assumee.
 */
@Injectable()
export class StorageService implements OnModuleDestroy {
  private readonly logger = new Logger(StorageService.name);
  private readonly client: S3Client;
  private readonly seau: string;
  private readonly dureeUrlSecondes: number;

  constructor(@Inject(APP_CONFIG) config: AppConfiguration) {
    this.seau = config.storage.bucket;
    this.dureeUrlSecondes = config.storage.urlTtlSeconds;

    this.client = new S3Client({
      endpoint: config.storage.endpoint,
      region: config.storage.region,
      // MinIO attend `http://hote/seau/cle` ; AWS prefere
      // `https://seau.s3.region.amazonaws.com/cle`. Le reglage vient donc de
      // la configuration, et non d'une constante.
      forcePathStyle: config.storage.forcePathStyle,
      credentials: {
        accessKeyId: config.storage.accessKey,
        secretAccessKey: config.storage.secretKey,
      },
    });
  }

  /**
   * Ferme le client a l'arret de l'application.
   *
   * Sans cela, les sockets ouvertes vers le stockage retiennent la boucle
   * d'evenements et la suite de tests ne se termine pas - meme defaut que les
   * connexions PostgreSQL laissees ouvertes a l'etape 2.
   */
  public onModuleDestroy(): void {
    this.client.destroy();
  }

  /** Nom du seau en vigueur. Utile aux tests et au journal de demarrage. */
  public get nomDuSeau(): string {
    return this.seau;
  }

  /**
   * Duree de validite d'une URL pre-signee, en secondes.
   *
   * Exposee parce que le client doit la connaitre : une URL de lecture expire,
   * et sans cette valeur dans la reponse il n'aurait aucun moyen de savoir
   * quand la redemander - il la garderait en cache et afficherait une image
   * cassee au bout de quelques minutes.
   */
  public get dureeDeValiditeUrl(): number {
    return this.dureeUrlSecondes;
  }

  /**
   * Construit la cle d'un objet.
   *
   * @param mealId identifiant du repas auquel la photo appartient
   * @param extension extension du fichier, sans le point
   * @returns une cle de la forme `meals/<mealId>/<alea>.<extension>`
   *
   * POURQUOI UN COMPOSANT ALEATOIRE
   *
   * La cle n'a pas besoin d'etre secrete - l'acces passe par une URL
   * pre-signee - mais 16 octets d'alea coutent une ligne et ferment une classe
   * entiere d'erreurs : deux envois simultanes sur le meme repas ne peuvent pas
   * produire la meme cle, donc aucun envoi n'ecrase silencieusement l'autre.
   * L'index unique sur `storage_key` le garantirait en base, mais l'objet
   * S3, lui, aurait deja ete remplace.
   *
   * L'identifiant de l'utilisateur n'apparait PAS dans la cle : une cle qui
   * fuite ne doit rien apprendre sur qui que ce soit.
   */
  public construireCle(mealId: string, extension: string): string {
    return `meals/${mealId}/${randomBytes(16).toString('hex')}.${extension}`;
  }

  /**
   * Depose un objet.
   *
   * @param cle cle complete, telle que `construireCle` la produit
   * @param octets contenu du fichier, deja verifie par l'appelant
   * @param typeMime type reel, DEDUIT DES OCTETS et non declare par le client
   * @throws l'erreur du SDK si le depot echoue, sans la traduire : l'appelant
   *   doit decider quoi faire de l'echec, et le masquer ici ferait croire a un
   *   succes.
   */
  public async deposer(cle: string, octets: Buffer, typeMime: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.seau,
        Key: cle,
        Body: octets,
        ContentType: typeMime,
        // Repete la taille : le SDK la calculerait, mais l'ecrire rend
        // l'intention explicite et evite un envoi en morceaux inutile.
        ContentLength: octets.byteLength,
      }),
    );
  }

  /**
   * Supprime un objet.
   *
   * @param cle cle de l'objet
   *
   * Ne leve PAS si l'objet est deja absent : S3 traite la suppression d'une
   * cle inexistante comme un succes, et c'est le comportement souhaite. Cette
   * methode est appelee en compensation d'un echec, ou apres la suppression de
   * la ligne en base : dans les deux cas, « l'objet n'est plus la » est
   * exactement le resultat voulu.
   */
  public async supprimer(cle: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.seau, Key: cle }));
  }

  /**
   * Supprime plusieurs objets, en signalant les echecs sans interrompre.
   *
   * @param cles cles a supprimer
   * @returns les cles dont la suppression a echoue
   *
   * POURQUOI NE PAS S'ARRETER A LA PREMIERE ERREUR
   *
   * Cette methode sert a nettoyer le stockage apres la suppression d'un repas,
   * dont les lignes `meal_images` ont deja disparu par `ON DELETE CASCADE`. Les
   * cles ne sont donc plus referencees nulle part : si l'on s'arretait a la
   * premiere erreur, les suivantes deviendraient des orphelins **que plus rien
   * ne permettrait de retrouver**. On tente donc toutes les suppressions, et
   * on journalise ce qui a echoue.
   */
  public async supprimerPlusieurs(cles: readonly string[]): Promise<string[]> {
    const echecs: string[] = [];

    for (const cle of cles) {
      try {
        await this.supprimer(cle);
      } catch (erreur) {
        echecs.push(cle);
        this.logger.error(
          `Suppression de l'objet « ${cle} » impossible : il reste orphelin dans le seau ` +
            `« ${this.seau} ». ${erreur instanceof Error ? erreur.message : String(erreur)}`,
        );
      }
    }

    return echecs;
  }

  /**
   * Emet une URL de lecture temporaire.
   *
   * @param cle cle de l'objet
   * @returns une URL signee, valable `STORAGE_URL_TTL_SECONDS` secondes
   *
   * Le seau n'etant jamais public, c'est le seul chemin de lecture. Voir le
   * commentaire de classe pour ce que cela implique.
   */
  public async urlDeLecture(cle: string): Promise<string> {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.seau, Key: cle }), {
      expiresIn: this.dureeUrlSecondes,
    });
  }

  /**
   * Lit les metadonnees d'un objet, ou `null` s'il n'existe pas.
   *
   * @param cle cle de l'objet
   * @returns taille et type reels tels que le stockage les connait, ou `null`
   *
   * Sert aux tests - verifier qu'un objet a bien ete depose, et qu'il a bien
   * disparu - et au diagnostic. Aucune route ne l'expose : la taille et le
   * type sont deja en base, et interroger le stockage a chaque lecture
   * doublerait les appels reseau sans rien apporter.
   */
  public async decrire(cle: string): Promise<ObjetStocke | null> {
    try {
      const reponse = await this.client.send(
        new HeadObjectCommand({ Bucket: this.seau, Key: cle }),
      );

      return {
        tailleOctets: reponse.ContentLength ?? 0,
        typeMime: reponse.ContentType ?? 'application/octet-stream',
      };
    } catch (erreur) {
      if (this.estAbsent(erreur)) {
        return null;
      }
      throw erreur;
    }
  }

  /**
   * Cree le seau s'il n'existe pas.
   *
   * @returns true si le seau a ete cree, false s'il existait deja
   *
   * POURQUOI CETTE METHODE N'EST PAS APPELEE AU DEMARRAGE
   *
   * Creer un seau demande des droits d'administration sur le stockage. Les
   * donner au processus applicatif de production serait un privilege dont il
   * n'a aucun besoin en fonctionnement normal. Cette methode est donc appelee
   * par la commande `npm run storage:init`, et par la suite de tests, qui doit
   * pouvoir se suffire a elle-meme apres un `docker compose down -v`.
   */
  public async creerLeSeauSiAbsent(): Promise<boolean> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.seau }));
      return false;
    } catch (erreur) {
      if (!this.estAbsent(erreur)) {
        throw erreur;
      }
    }

    await this.client.send(new CreateBucketCommand({ Bucket: this.seau }));
    this.logger.log(`Seau « ${this.seau} » cree.`);
    return true;
  }

  /**
   * Dit si le seau est joignable et accessible — sonde de supervision.
   *
   * @returns vrai si le stockage repond et que le seau existe
   *
   * Ajoutee a l'etape 13. `HeadBucketCommand` est la requete la moins
   * couteuse qui prouve le trajet complet : reseau, identifiants, existence
   * du seau. Elle n'ecrit rien et ne cree rien, contrairement a
   * `creerLeSeauSiAbsent` - une sonde de disponibilite ne doit jamais
   * modifier l'etat du systeme qu'elle observe.
   *
   * Aucune exception n'est propagee : la sonde doit rendre un verdict, pas
   * faire echouer l'endpoint de supervision. La cause est journalisee.
   */
  public async verifierAcces(): Promise<boolean> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.seau }));
      return true;
    } catch (erreur) {
      this.logger.error(
        `Stockage injoignable ou seau « ${this.seau} » inaccessible : ` +
          `${erreur instanceof Error ? erreur.message : String(erreur)}`,
      );
      return false;
    }
  }

  /**
   * Reconnait un « cet objet ou ce seau n'existe pas » parmi les erreurs S3.
   *
   * @param erreur erreur remontee par le SDK
   * @returns true s'il s'agit bien d'une absence, et non d'une autre panne
   *
   * POURQUOI CE N'EST PAS UN SIMPLE TEST SUR LE NOM
   *
   * Une absence doit etre distinguee d'un refus d'acces ou d'un stockage
   * injoignable - les traiter pareil ferait croire qu'un objet a disparu alors
   * que les identifiants sont faux, et `creerLeSeauSiAbsent` tenterait alors
   * une creation vouee a l'echec, masquant la vraie cause.
   *
   * Le SDK n'est pas homogene : selon la commande, l'absence arrive sous le nom
   * `NotFound`, `NoSuchKey` ou `NoSuchBucket`. Le code HTTP 404 est le seul
   * critere commun, et il est verifie en priorite.
   */
  private estAbsent(erreur: unknown): boolean {
    if (erreur instanceof S3ServiceException) {
      if (erreur.$metadata.httpStatusCode === 404) {
        return true;
      }
      return ['NotFound', 'NoSuchKey', 'NoSuchBucket'].includes(erreur.name);
    }
    return false;
  }
}
