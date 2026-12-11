import { PasswordService } from './password.service.js';
import {
  ARGON2_MEMORY_COST_KIB,
  ARGON2_PARALLELISM,
  ARGON2_TIME_COST,
  DUMMY_PASSWORD_HASH,
} from './auth.constants.js';

/**
 * Tests du hachage des mots de passe.
 *
 * Perimetre : scenario normal, mot de passe incorrect, empreinte corrompue,
 * cas limites (mot de passe vide, caracteres non latins, longueur maximale),
 * et verification que les parametres annonces sont bien ceux appliques.
 */
describe('PasswordService', () => {
  const service = new PasswordService();

  // argon2 avec m = 19 MiB est volontairement lent (~50 ms par appel) : la
  // valeur par defaut de Jest, 5 s, ne suffit pas pour les tests qui enchainent
  // plusieurs hachages.
  const DELAI = 30_000;

  describe('scenario normal', () => {
    it(
      'produit une empreinte verifiable',
      async () => {
        const empreinte = await service.hashPassword('un cheval bleu mange');

        await expect(service.verifyPassword(empreinte, 'un cheval bleu mange')).resolves.toBe(true);
      },
      DELAI,
    );

    it(
      "l'empreinte declare les parametres reellement appliques",
      async () => {
        const empreinte = await service.hashPassword('un cheval bleu mange');

        // C'est ce test qui garantit que `ARGON2_ALGORITHM_ARGON2ID = 2`
        // designe bien argon2id. La constante est un nombre faute de pouvoir
        // lire l'enumeration de la bibliotheque ; si sa numerotation changeait,
        // on basculerait sur argon2i ou argon2d sans rien remarquer. Ici, la
        // base de comparaison est la chaine produite par argon2 lui-meme.
        expect(empreinte.startsWith('$argon2id$')).toBe(true);
        expect(empreinte).toContain(
          `m=${String(ARGON2_MEMORY_COST_KIB)},` +
            `t=${String(ARGON2_TIME_COST)},` +
            `p=${String(ARGON2_PARALLELISM)}`,
        );
      },
      DELAI,
    );

    it(
      'deux empreintes du MEME mot de passe sont differentes',
      async () => {
        const [a, b] = await Promise.all([
          service.hashPassword('un cheval bleu mange'),
          service.hashPassword('un cheval bleu mange'),
        ]);

        // Sel aleatoire par appel. Sans lui, une copie de la base revelerait
        // quels comptes partagent un mot de passe, et une table precalculee
        // suffirait a les casser en masse.
        expect(a).not.toBe(b);
      },
      DELAI,
    );

    it(
      "l'empreinte ne contient jamais le mot de passe",
      async () => {
        const empreinte = await service.hashPassword('motdepasse-reconnaissable');

        expect(empreinte).not.toContain('motdepasse-reconnaissable');
      },
      DELAI,
    );
  });

  describe('mot de passe incorrect', () => {
    it(
      'refuse un mot de passe different',
      async () => {
        const empreinte = await service.hashPassword('un cheval bleu mange');

        await expect(service.verifyPassword(empreinte, 'un cheval bleu mangea')).resolves.toBe(
          false,
        );
      },
      DELAI,
    );

    it(
      'la comparaison est sensible a la casse',
      async () => {
        const empreinte = await service.hashPassword('un cheval bleu mange');

        await expect(service.verifyPassword(empreinte, 'Un Cheval Bleu Mange')).resolves.toBe(
          false,
        );
      },
      DELAI,
    );
  });

  describe('cas limites', () => {
    it.each([
      ['chaine vide', ''],
      ['caracteres non latins', 'mot de passe 密码 пароль كلمة'],
      ['emoji', 'cheval-bleu-🐴-mange-🌿-vite'],
      ['128 caracteres', 'a'.repeat(128)],
      ['espaces en bordure', '  mot de passe avec espaces  '],
    ])(
      'traite correctement : %s',
      async (_libelle, motDePasse) => {
        const empreinte = await service.hashPassword(motDePasse);

        // Les espaces de bordure ne sont volontairement PAS retires : un mot
        // de passe est une suite d'octets, pas un champ a normaliser. Le
        // couper reduirait silencieusement l'espace des mots de passe.
        await expect(service.verifyPassword(empreinte, motDePasse)).resolves.toBe(true);
        await expect(service.verifyPassword(empreinte, motDePasse.trim())).resolves.toBe(
          motDePasse === motDePasse.trim(),
        );
      },
      DELAI,
    );
  });

  describe('empreinte corrompue', () => {
    it.each([
      ['chaine vide', ''],
      ['texte quelconque', 'pas-une-empreinte'],
      ['prefixe plausible mais tronque', '$argon2id$v=19$m=19456'],
      ['algorithme inconnu', '$inconnu$v=19$m=19456,t=2,p=1$c2VsMTIzNDU2Nzg$ZmF1eA'],
    ])(
      'renvoie false sans lever : %s',
      async (_libelle, empreinte) => {
        // Une empreinte illisible rend le compte inaccessible, ce qui est le
        // comportement sur. Laisser l'exception remonter donnerait une 500 et
        // apprendrait au client que ce compte precis a un probleme.
        await expect(service.verifyPassword(empreinte, 'un cheval bleu mange')).resolves.toBe(
          false,
        );
      },
      DELAI,
    );
  });

  describe('egalisation du temps de reponse', () => {
    it(
      "l'empreinte factice est une empreinte argon2id valide",
      async () => {
        // Si elle etait malformee, `verify` leverait, l'erreur serait capturee
        // et journalisee a chaque tentative sur une adresse inconnue : le
        // journal se remplirait d'alertes et le cout ne serait plus celui d'une
        // verification reelle.
        expect(DUMMY_PASSWORD_HASH.startsWith('$argon2id$')).toBe(true);
        await expect(
          service.verifyPassword(DUMMY_PASSWORD_HASH, 'nimporte quel mot de passe'),
        ).resolves.toBe(false);
      },
      DELAI,
    );

    it(
      'consumeEquivalentTime ne leve pas et ne renvoie rien',
      async () => {
        await expect(
          service.consumeEquivalentTime('un cheval bleu mange'),
        ).resolves.toBeUndefined();
      },
      DELAI,
    );
  });
});
