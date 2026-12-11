import { deflateSync } from 'node:zlib';

/**
 * Fichiers d'image utilises par la suite de l'etape 7.
 *
 * ## CE QUI EST UNE VRAIE IMAGE ICI, ET CE QUI NE L'EST PAS
 *
 * Soyons precis, parce que la distinction compte pour savoir ce que les tests
 * prouvent reellement :
 *
 * | Fixture | Nature |
 * |---|---|
 * | `pngReel()`  | **vraie image** PNG, construite ici par `zlib` : en-tete, IHDR, IDAT compresse, IEND |
 * | `jpegReel()` | **vrai fichier** JPEG de 857 octets, produit par `sips` et encode en base64 |
 * | `heicReel()` | **vrai fichier** HEIC de 488 octets, meme provenance |
 * | `webpEnTete()` | conteneur RIFF/WEBP **conforme**, mais charge VP8L non decodable |
 * | `pasUneImage()` | script shell, pour le cas du faux |
 *
 * Le WebP est le seul a n'etre qu'un en-tete, et c'est assume : aucun encodeur
 * WebP n'existe sur la machine de developpement ni dans les dependances du
 * projet, et en ajouter une pour fabriquer une fixture serait disproportionne.
 *
 * Cette limite est SANS PORTEE sur ce que les tests verifient :
 * `detecterTypeImage` lit une en-tete de format et ne decode rien - c'est
 * ecrit dans son propre commentaire. Le jour ou l'etape 8 decodera vraiment les
 * images, il faudra une vraie fixture WebP, et ce commentaire le rappelle.
 */

/**
 * Construit un VRAI fichier PNG.
 *
 * @param cote cote de l'image carree, en pixels
 * @returns les octets d'un PNG valide, decodable par n'importe quel lecteur
 *
 * Le PNG est le seul format que l'on puisse produire sans dependance : sa
 * structure est documentee, son seul filtre obligatoire est « aucun », et
 * `zlib` est dans Node. Les trois morceaux obligatoires sont ecrits a la main,
 * avec leur CRC32.
 */
export function pngReel(cote = 8): Buffer {
  const morceau = (type: string, donnees: Buffer): Buffer => {
    const taille = Buffer.alloc(4);
    taille.writeUInt32BE(donnees.byteLength);
    const corps = Buffer.concat([Buffer.from(type, 'latin1'), donnees]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(corps));
    return Buffer.concat([taille, corps, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(cote, 0);
  ihdr.writeUInt32BE(cote, 4);
  ihdr[8] = 8; // 8 bits par composante
  ihdr[9] = 2; // couleur vraie, sans canal alpha
  // Les trois octets suivants - compression, filtre, entrelacement - restent a
  // zero : ce sont les seules valeurs que la specification autorise.

  // Chaque ligne est precedee de son octet de filtre, a zero.
  const ligne = Buffer.concat([Buffer.from([0]), Buffer.alloc(cote * 3, 0x80)]);
  const brut = Buffer.concat(Array.from({ length: cote }, () => ligne));

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    morceau('IHDR', ihdr),
    morceau('IDAT', deflateSync(brut)),
    morceau('IEND', Buffer.alloc(0)),
  ]);
}

/** CRC32 des morceaux PNG. Table calculee une fois, au chargement du module. */
const TABLE_CRC32 = Array.from({ length: 256 }, (_, octet) => {
  let valeur = octet;
  for (let bit = 0; bit < 8; bit += 1) {
    valeur = (valeur & 1) === 1 ? 0xedb88320 ^ (valeur >>> 1) : valeur >>> 1;
  }
  return valeur >>> 0;
});

function crc32(donnees: Buffer): number {
  let reste = 0xffffffff;
  for (const octet of donnees) {
    reste = TABLE_CRC32[(reste ^ octet) & 0xff] ^ (reste >>> 8);
  }
  return (reste ^ 0xffffffff) >>> 0;
}

/**
 * Un VRAI fichier JPEG de 857 octets, produit par `sips` depuis un PNG 64x64.
 *
 * ## POURQUOI DU BASE64 DANS LE CODE, ET NON UN FICHIER A COTE
 *
 * Un fichier binaire dans le depot devrait etre produit par un outil. `sips`
 * est propre a macOS ; en CI sous Linux, il n'existe pas. La suite serait donc
 * verte ici et rouge ailleurs, pour une raison sans rapport avec le code.
 *
 * Encode ici, le fichier est le MEME partout et la suite n'a besoin d'aucun
 * outil d'image. 857 octets coutent 1,1 ko de source : c'est le bon echange.
 */
const JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAA' +
  'EAAKACAAQAAAABAAAAQKADAAQAAAABAAAAQAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUA' +
  'AAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAQABAAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQ' +
  'YHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYX' +
  'GBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6' +
  'Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEB' +
  'AQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQ' +
  'kjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWG' +
  'h4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v' +
  '/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8P' +
  'D//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB' +
  'AQEP/dAAQABP/aAAwDAQACEQMRAD8A7Ciiiv5LP7ICiiigAooooAKKKKAP/9DsKKKK/ks/sgKKKKACiiigAooooA//' +
  '0ewooor+Sz+yAooooAKKKKACiiigD//S7Ciiiv5LP7ICiiigAooooAKKKKAP/9k=';

/** Un VRAI fichier HEIC de 488 octets, meme provenance. Il verifie la marque
 *  `ftyp`/`heic`, que les trois autres formats ne couvrent pas. */
const HEIC_BASE64 =
  'AAAAJGZ0eXBoZWljAAAAAG1pZjFNaVBybWlhZk1pSEJoZWljAAABhW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3' +
  'QAAAAAAAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAADnBpdG0AAAAAAAEAAAAj' +
  'aWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAOVpcHJwAAAAxGlwY28AAAATY29scm5jbHgAAgACAAaAAA' +
  'AADGNsbGkAywBAAAAAFGlzcGUAAAAAAAAAQAAAAEAAAAAJaXJvdAAAAAAQcGl4aQAAAAADCAgIAAAAcGh2Y0MBA3AA' +
  'AACwAAAAAAAe8AD8/fj4AAALA6AAAQAXQAEMAf//A3AAAAMAsAAAAwAAAwAecCShAAEAIkIBAQNwAAADALAAAAMAAA' +
  'MAHqAUIEHBj4h7kWVTcCAgYAiiAAEACUQBwGFyyERTZAAAABlpcG1hAAAAAAAAAAEAAQaBAgMFhoQAAAAeaWxvYwAA' +
  'AABEAAABAAEAAAABAAABuQAAAC8AAAABbWRhdAAAAAAAAAA/AAAAKygBr6L2RoF8xfYzf/9yv7L4JVPsNr/+BE/vjQ' +
  'v/8VBP6f/QPm4HCZqbVH4=';

/** Les octets du vrai fichier JPEG. */
export function jpegReel(): Buffer {
  return Buffer.from(JPEG_BASE64, 'base64');
}

/** Les octets du vrai fichier HEIC. */
export function heicReel(): Buffer {
  return Buffer.from(HEIC_BASE64, 'base64');
}

/**
 * Conteneur RIFF/WEBP conforme, charge NON decodable.
 *
 * `RIFF` en 0-3, la taille en 4-7, `WEBP` en 8-11, puis un morceau `VP8L`.
 * Suffisant pour la detection de format, et uniquement pour cela - voir le
 * commentaire de tete.
 */
export function webpEnTete(): Buffer {
  const charge = Buffer.concat([Buffer.from([0x2f]), Buffer.alloc(11)]);
  const tailleCharge = Buffer.alloc(4);
  tailleCharge.writeUInt32LE(charge.byteLength);

  const corps = Buffer.concat([
    Buffer.from('WEBP', 'latin1'),
    Buffer.from('VP8L', 'latin1'),
    tailleCharge,
    charge,
  ]);

  const tailleFichier = Buffer.alloc(4);
  tailleFichier.writeUInt32LE(corps.byteLength);

  return Buffer.concat([Buffer.from('RIFF', 'latin1'), tailleFichier, corps]);
}

/**
 * Un fichier qui n'est pas une image : un script shell.
 *
 * C'est le cas qui justifie toute la detection par octets. Envoye avec
 * `Content-Type: image/jpeg`, il serait accepte par n'importe quelle
 * verification fondee sur l'en-tete declare.
 */
export function pasUneImage(): Buffer {
  return Buffer.from('#!/bin/sh\necho "je ne suis pas une image"\n', 'utf8');
}
