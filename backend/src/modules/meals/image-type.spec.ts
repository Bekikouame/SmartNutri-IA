import {
  heicReel,
  jpegReel,
  pasUneImage,
  pngReel,
  webpEnTete,
} from '../../../test/image-fixtures.js';
import { detecterTypeImage, OCTETS_NECESSAIRES_DETECTION } from './image-type.js';

/**
 * Detection du type reel d'une image.
 *
 * ## POURQUOI CES TESTS SONT UNITAIRES, ET NON SEULEMENT DE BOUT EN BOUT
 *
 * `test/meals.e2e-spec.ts` verifie qu'un faux fichier recoit un 415. Mais un
 * 415 ne dit pas POURQUOI il a ete refuse, et surtout il ne permet pas
 * d'eprouver les cas limites : une en-tete tronquee, un WAV qui commence comme
 * un WebP, une marque HEIF inhabituelle. Chacun de ces cas demanderait un envoi
 * complet, un compte, un repas - pour tester une fonction pure de trente
 * lignes.
 *
 * C'est la fonction la plus sensible de l'etape 7 : elle est le seul obstacle
 * entre un fichier quelconque et le seau. Elle merite d'etre eprouvee
 * directement.
 *
 * Les fixtures sont partagees avec la suite de bout en bout, pour que les deux
 * niveaux portent sur les MEMES octets.
 */
describe('detecterTypeImage — le type vient des octets, jamais du client', () => {
  // ==========================================================================
  describe('les quatre formats acceptes', () => {
    it('reconnait un PNG', () => {
      expect(detecterTypeImage(pngReel())).toBe('image/png');
    });

    it('reconnait un JPEG', () => {
      expect(detecterTypeImage(jpegReel())).toBe('image/jpeg');
    });

    it('reconnait un HEIC', () => {
      expect(detecterTypeImage(heicReel())).toBe('image/heic');
    });

    it('reconnait un WebP', () => {
      expect(detecterTypeImage(webpEnTete())).toBe('image/webp');
    });
  });

  // ==========================================================================
  describe('ce qui doit etre refuse', () => {
    it('refuse un script shell', () => {
      // Le cas qui justifie toute la fonction. Envoye avec
      // « Content-Type: image/jpeg », ce fichier passerait toute verification
      // fondee sur l'en-tete declare par le client.
      expect(detecterTypeImage(pasUneImage())).toBeNull();
    });

    it('refuse un fichier vide', () => {
      expect(detecterTypeImage(Buffer.alloc(0))).toBeNull();
    });

    it(`refuse un fichier de moins de ${String(OCTETS_NECESSAIRES_DETECTION)} octets`, () => {
      // Meme s'il COMMENCE comme un JPEG. Sans ce controle, la lecture des
      // octets 4 a 11 pour HEIC sortirait du tampon : `subarray` ne leve pas,
      // elle rend un tampon plus court, et la comparaison deviendrait
      // imprevisible plutot que fausse.
      const troisOctetsDeJpeg = Buffer.from([0xff, 0xd8, 0xff]);

      expect(troisOctetsDeJpeg.byteLength).toBeLessThan(OCTETS_NECESSAIRES_DETECTION);
      expect(detecterTypeImage(troisOctetsDeJpeg)).toBeNull();
    });

    it('refuse un PDF', () => {
      // « %PDF-1.7 » : un format binaire plausible qu'un client pourrait
      // envoyer par erreur depuis un selecteur de fichiers mal filtre.
      const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n', 'latin1'), Buffer.alloc(16)]);

      expect(detecterTypeImage(pdf)).toBeNull();
    });

    it('refuse un GIF, format image mais NON accepte', () => {
      // Distinction importante : ce n'est pas « pas une image », c'est « une
      // image d'un format que la base refuse ». Le CHECK
      // `ck_meal_images_mime_type` ne connait que quatre types, et accepter un
      // GIF ici produirait une violation de contrainte, donc une 500.
      const gif = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(16)]);

      expect(detecterTypeImage(gif)).toBeNull();
    });
  });

  // ==========================================================================
  describe('les pieges de chaque format', () => {
    it('ne prend pas un WAV pour un WebP', () => {
      // Les deux sont des conteneurs RIFF et commencent par les MEMES quatre
      // octets. Tester « RIFF » seul suffirait a faire entrer un fichier audio
      // dans le seau en tant qu'image. C'est la marque en 8-11 qui tranche.
      const wav = Buffer.concat([
        Buffer.from('RIFF', 'latin1'),
        Buffer.alloc(4),
        Buffer.from('WAVE', 'latin1'),
        Buffer.alloc(8),
      ]);

      expect(wav.subarray(0, 4).toString('latin1')).toBe('RIFF');
      expect(detecterTypeImage(wav)).toBeNull();
    });

    it('accepte un JPEG quel que soit son quatrieme octet', () => {
      // FF D8 FF est la signature ; le quatrieme octet est le marqueur de
      // segment, et il varie - E0 pour JFIF, E1 pour EXIF (le cas d'une photo
      // de telephone), DB pour un flux sans en-tete d'application. Le tester
      // refuserait des JPEG parfaitement valides.
      for (const marqueur of [0xe0, 0xe1, 0xdb, 0xee]) {
        const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, marqueur]), Buffer.alloc(16)]);

        expect(detecterTypeImage(jpeg)).toBe('image/jpeg');
      }
    });

    it('reconnait les autres marques HEIF produites par un iPhone', () => {
      // Selon son reglage, un iPhone ecrit « heic », « heix », « mif1 » ou
      // « msf1 ». Refuser l'une d'elles serait incomprehensible pour
      // l'utilisateur : sa photo serait rejetee sans qu'il ait rien fait de
      // different.
      for (const marque of ['heic', 'heix', 'mif1', 'msf1', 'hevc']) {
        const heif = Buffer.concat([
          Buffer.alloc(4),
          Buffer.from('ftyp', 'latin1'),
          Buffer.from(marque, 'latin1'),
          Buffer.alloc(8),
        ]);

        expect(detecterTypeImage(heif)).toBe('image/heic');
      }
    });

    it('refuse une boite ftyp dont la marque est inconnue', () => {
      // « qt  » est un film QuickTime : meme conteneur ISO-BMFF que HEIC, meme
      // boite `ftyp`. Seule la marque le distingue d'une photo.
      const quicktime = Buffer.concat([
        Buffer.alloc(4),
        Buffer.from('ftyp', 'latin1'),
        Buffer.from('qt  ', 'latin1'),
        Buffer.alloc(8),
      ]);

      expect(detecterTypeImage(quicktime)).toBeNull();
    });

    it('refuse un PNG dont la signature a ete abimee', () => {
      // Le 0x89 initial du PNG existe precisement pour detecter une
      // transmission qui aurait mis les octets de poids fort a zero. Ce test
      // verifie que la signature est comparee en entier, et pas seulement sur
      // « PNG ».
      const abime = pngReel();
      abime[0] = 0x09;

      expect(detecterTypeImage(abime)).toBeNull();
    });
  });
});
