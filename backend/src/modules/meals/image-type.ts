import type { MEAL_IMAGE_ALLOWED_MIME_TYPES } from './entities/meal-image.entity.js';

/** Les types reellement acceptes, tels que le CHECK de la base les contraint. */
export type TypeImageAccepte = (typeof MEAL_IMAGE_ALLOWED_MIME_TYPES)[number];

/**
 * Nombre d'octets necessaires pour trancher.
 *
 * HEIC exige d'aller jusqu'a l'octet 11 inclus (la marque suit la boite
 * `ftyp`). 16 octets laissent une marge sans cout.
 */
export const OCTETS_NECESSAIRES_DETECTION = 16;

/**
 * Marques de format HEIC/HEIF rencontrees dans la boite `ftyp`.
 *
 * Un iPhone produit `heic` ou `heix` pour une photo simple, `mif1`/`msf1` pour
 * les variantes HEIF, et `hevc`/`hevx` pour une sequence. Les accepter toutes
 * evite de refuser une photo prise par le telephone de l'utilisateur selon le
 * reglage de son appareil - ce qui serait incomprehensible pour lui.
 */
const MARQUES_HEIF = [
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'hevm',
  'hevs',
  'mif1',
  'msf1',
] as const;

/**
 * Deduit le type reel d'une image a partir de ses PREMIERS OCTETS.
 *
 * @param octets debut du fichier recu ; au moins `OCTETS_NECESSAIRES_DETECTION`
 * @returns le type MIME reel s'il fait partie des types acceptes, sinon `null`
 *
 * ## POURQUOI CETTE FONCTION EXISTE — LE POINT DE SECURITE DE L'ETAPE 7
 *
 * Le type MIME transmis par un client est **declaratif** : c'est une chaine
 * dans un en-tete, que n'importe qui peut ecrire. Un fichier quelconque -
 * executable, archive, script - envoye avec `Content-Type: image/jpeg` serait
 * accepte par toute verification qui se contente de lire cet en-tete, et
 * entrerait dans le seau avec un type mensonger.
 *
 * Les consequences sont reelles et pas hypothetiques :
 *  - le CHECK `ck_meal_images_mime_type` de la base enregistrerait un type faux
 *    sans rien detecter, puisqu'il ne voit que la valeur qu'on lui donne ;
 *  - l'etape 8 enverrait ce contenu au moteur d'analyse comme s'il s'agissait
 *    d'une photo ;
 *  - une URL pre-signee le restituerait au navigateur avec le type annonce.
 *
 * C'est la raison pour laquelle l'envoi passe par l'API plutot que par une URL
 * pre-signee d'ecriture : **seul le serveur qui voit les octets peut verifier
 * qu'il s'agit d'une image.** Avec un depot direct vers le stockage, cette
 * fonction n'aurait aucun equivalent possible.
 *
 * ## CE QUE CETTE FONCTION NE FAIT PAS
 *
 * Elle reconnait une EN-TETE de format, pas une image valide. Un JPEG tronque
 * ou corrompu apres ses trois premiers octets passe ce controle. Aller plus
 * loin demanderait de decoder l'image, donc une bibliotheque de traitement
 * d'image - un choix qui appartient a l'etape 8, ou le decodage a de toute
 * facon lieu. Ce qui est garanti ici, et qui suffit a fermer le trou decrit
 * plus haut : le fichier commence comme une image d'un des quatre formats
 * acceptes, et le type enregistre en base est celui des octets, jamais celui
 * annonce par le client.
 */
export function detecterTypeImage(octets: Buffer): TypeImageAccepte | null {
  if (octets.byteLength < OCTETS_NECESSAIRES_DETECTION) {
    return null;
  }

  // JPEG : toujours FF D8 FF. Le quatrieme octet varie selon le marqueur
  // (E0 pour JFIF, E1 pour EXIF...), il n'est donc pas teste.
  if (octets[0] === 0xff && octets[1] === 0xd8 && octets[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG : signature de 8 octets, dont le 89 initial qui sert justement a
  // detecter une transmission ayant abime les octets de poids fort.
  if (octets.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }

  // WebP : conteneur RIFF. « RIFF » en 0-3, la taille en 4-7, « WEBP » en 8-11.
  // Tester « RIFF » seul ne suffirait pas : un WAV commence pareil.
  if (
    octets.subarray(0, 4).toString('latin1') === 'RIFF' &&
    octets.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // HEIC : conteneur ISO-BMFF. « ftyp » en 4-7, puis la marque en 8-11.
  if (octets.subarray(4, 8).toString('latin1') === 'ftyp') {
    const marque = octets.subarray(8, 12).toString('latin1');
    if ((MARQUES_HEIF as readonly string[]).includes(marque)) {
      return 'image/heic';
    }
  }

  return null;
}
