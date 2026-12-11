import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/jwt-payload.js';
import { MealImageDto, MealImageUrlDto } from './dto/meal-image.dto.js';
import { MEAL_IMAGE_MAX_FILE_SIZE } from './entities/meal-image.entity.js';
import { type FichierRecu, MealImagesService } from './meal-images.service.js';

/** Nom du champ multipart attendu. Repris dans Swagger et dans les tests. */
export const CHAMP_FICHIER = 'file';

/**
 * Photos d'un repas, sous `/api/v1/meals/:mealId/images`.
 *
 * ## LE FICHIER PASSE PAR L'API, ET NON PAR UNE URL PRE-SIGNEE D'ECRITURE
 *
 * L'autre conception possible serait de renvoyer au telephone une URL
 * pre-signee et de le laisser deposer directement dans le seau. Ce serait plus
 * leger pour le serveur, et c'est pour cela qu'elle est courante.
 *
 * Elle a ete ecartee pour une raison precise : **seul le serveur qui voit les
 * octets peut verifier qu'il s'agit d'une image.** Avec un depot direct, le
 * type enregistre serait celui que le client annonce, et un fichier quelconque
 * renomme entrerait dans le seau - puis serait transmis au moteur d'analyse a
 * l'etape 8, et restitue au navigateur avec un type mensonger.
 *
 * Le cout est assume : jusqu'a 15 Mo traversent le processus Node a chaque
 * envoi. La LECTURE, elle, ne passe pas par l'API - une URL pre-signee suffit,
 * puisqu'il n'y a rien a verifier dans ce sens.
 *
 * ## LE FICHIER EST GARDE EN MEMOIRE, PAS SUR DISQUE
 *
 * `FileInterceptor` sans `dest` utilise le stockage memoire de multer : le
 * fichier arrive dans un `Buffer` et repart vers S3 sans jamais toucher le
 * disque du serveur. C'est volontaire - un fichier temporaire sur disque
 * survivrait a un plantage, et contiendrait une donnee personnelle (§9).
 *
 * La limite de taille est posee ICI, dans l'intercepteur : multer interrompt
 * la lecture des le depassement, au lieu de charger 500 Mo en memoire avant de
 * les refuser.
 */
@ApiTags('Repas — photos')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Jeton absent, invalide ou expire.' })
@Controller({ path: 'meals/:mealId/images', version: '1' })
export class MealImagesController {
  constructor(private readonly images: MealImagesService) {}

  @Get()
  @ApiOperation({
    summary: 'Lister les photos d’un repas',
    description:
      'Metadonnees seulement. Aucune URL n’est emise ici : une liste de photos ' +
      'produirait autant d’URL signees que d’entrees, dont le client n’affichera ' +
      'peut-etre qu’une. Les URL se demandent photo par photo.',
  })
  @ApiOkResponse({ type: [MealImageDto] })
  @ApiNotFoundResponse({ description: 'Aucun repas de cet identifiant sur ce compte.' })
  public async list(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('mealId', ParseUUIDPipe) mealId: string,
  ): Promise<MealImageDto[]> {
    return this.images.list(utilisateur.id, mealId);
  }

  @Post()
  @UseInterceptors(
    FileInterceptor(CHAMP_FICHIER, {
      limits: {
        fileSize: MEAL_IMAGE_MAX_FILE_SIZE,
        // Une seule partie de fichier et aucun champ de texte : la route ne
        // consomme rien d'autre. Sans ces bornes, un corps multipart pourrait
        // porter des milliers de parties et occuper le processus pour rien.
        files: 1,
        fields: 0,
      },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: [CHAMP_FICHIER],
      properties: {
        [CHAMP_FICHIER]: {
          type: 'string',
          format: 'binary',
          description: 'La photo. JPEG, PNG, WebP ou HEIC, 15 Mo au maximum.',
        },
      },
    },
  })
  @ApiOperation({
    summary: 'Envoyer une photo de repas',
    description:
      'Le type enregistre est DEDUIT DES PREMIERS OCTETS du fichier, pas du ' +
      '`Content-Type` annonce par le client — celui-ci n’est utilise nulle part. ' +
      'L’objet est depose dans le stockage AVANT la ligne en base : en cas d’echec ' +
      'd’insertion, l’objet est retire. Un objet orphelin est inoffensif, une ligne ' +
      'sans objet donnerait une image cassee.',
  })
  @ApiCreatedResponse({ type: MealImageDto })
  @ApiBadRequestResponse({
    description: 'Aucun fichier, fichier vide, ou quota de photos atteint.',
  })
  @ApiPayloadTooLargeResponse({ description: 'Fichier au-dela de 15 Mo.' })
  @ApiUnsupportedMediaTypeResponse({
    description: 'Les octets du fichier ne correspondent a aucun des quatre formats acceptes.',
  })
  @ApiNotFoundResponse({ description: 'Aucun repas de cet identifiant sur ce compte.' })
  @ApiConflictResponse({ description: 'Repas fige : il n’accepte plus de photo.' })
  public async upload(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('mealId', ParseUUIDPipe) mealId: string,
    @UploadedFile() fichier: FichierRecu | undefined,
  ): Promise<MealImageDto> {
    return this.images.upload(utilisateur.id, mealId, fichier);
  }

  @Get(':imageId/url')
  @ApiOperation({
    summary: 'Obtenir une URL de lecture temporaire',
    description:
      'Le seau n’est jamais public : c’est le seul chemin de lecture. L’URL est signee ' +
      'et expire — une fois emise, elle donne acces a la photo sans jeton jusqu’a son ' +
      'expiration, d’ou une duree courte. Le client doit la redemander, pas la ' +
      'conserver.',
  })
  @ApiOkResponse({ type: MealImageUrlDto })
  @ApiNotFoundResponse({ description: 'Repas inconnu, ou photo absente de ce repas.' })
  public async readUrl(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('mealId', ParseUUIDPipe) mealId: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
  ): Promise<MealImageUrlDto> {
    return this.images.readUrl(utilisateur.id, mealId, imageId);
  }

  @Delete(':imageId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Supprimer une photo',
    description:
      'La ligne en base est supprimee AVANT l’objet. Si le retrait de l’objet echoue, ' +
      'l’operation reussit quand meme : la ligne est deja partie, et une erreur ' +
      'laisserait croire que la photo existe encore.',
  })
  @ApiNoContentResponse({ description: 'Photo supprimee.' })
  @ApiNotFoundResponse({ description: 'Repas inconnu, ou photo absente de ce repas.' })
  @ApiConflictResponse({ description: 'Repas fige : ses photos ne sont plus modifiables.' })
  public async remove(
    @CurrentUser() utilisateur: AuthenticatedUser,
    @Param('mealId', ParseUUIDPipe) mealId: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
  ): Promise<void> {
    await this.images.remove(utilisateur.id, mealId, imageId);
  }
}
