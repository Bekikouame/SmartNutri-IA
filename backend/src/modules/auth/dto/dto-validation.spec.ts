import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../auth.constants.js';
import { LoginDto } from './login.dto.js';
import { RefreshTokenDto } from './refresh.dto.js';
import { RegisterDto } from './register.dto.js';

/**
 * Tests de la validation des donnees entrantes.
 *
 * Ils appliquent les memes options que le `ValidationPipe` global declare dans
 * `main.ts` : `whitelist` et `forbidNonWhitelisted`. Sans ces options, les
 * tests passeraient alors que la validation reelle, plus stricte, refuserait
 * la requete - ou l'inverse.
 */
describe('Validation des DTO', () => {
  const OPTIONS = { whitelist: true, forbidNonWhitelisted: true } as const;

  /** Renvoie la liste des proprietes en erreur. */
  function erreurs<T extends object>(
    classe: new () => T,
    donnees: Record<string, unknown>,
  ): string[] {
    const instance = plainToInstance(classe, donnees, { enableImplicitConversion: true });
    return validateSync(instance, OPTIONS).map((erreur) => erreur.property);
  }

  const INSCRIPTION_VALIDE = {
    email: 'alice.martin@example.com',
    password: 'un cheval bleu mange',
    acceptTermsOfService: true,
    acceptPrivacyPolicy: true,
  };

  describe('RegisterDto — scenario normal', () => {
    it('accepte une inscription complete', () => {
      expect(erreurs(RegisterDto, INSCRIPTION_VALIDE)).toEqual([]);
    });
  });

  describe('RegisterDto — adresse e-mail', () => {
    it.each([
      ['sans arobase', 'pas-une-adresse'],
      ['sans domaine', 'alice@'],
      ['sans partie locale', '@example.com'],
      ['avec un espace', 'alice martin@example.com'],
      ['chaine vide', ''],
      ['plus de 254 caracteres', `${'a'.repeat(250)}@example.com`],
    ])('refuse une adresse %s', (_libelle, email) => {
      expect(erreurs(RegisterDto, { ...INSCRIPTION_VALIDE, email })).toContain('email');
    });

    it('accepte une adresse en majuscules', () => {
      // L'unicite etant insensible a la casse en base, refuser ici serait
      // incoherent : c'est au stockage de normaliser la comparaison, pas a la
      // validation de refuser une saisie legitime.
      expect(erreurs(RegisterDto, { ...INSCRIPTION_VALIDE, email: 'Alice@Example.COM' })).toEqual(
        [],
      );
    });
  });

  describe('RegisterDto — politique de mot de passe', () => {
    it(`refuse un mot de passe de ${String(PASSWORD_MIN_LENGTH - 1)} caracteres`, () => {
      expect(
        erreurs(RegisterDto, {
          ...INSCRIPTION_VALIDE,
          password: 'a'.repeat(PASSWORD_MIN_LENGTH - 1),
        }),
      ).toContain('password');
    });

    it(`accepte un mot de passe de ${String(PASSWORD_MIN_LENGTH)} caracteres`, () => {
      expect(
        erreurs(RegisterDto, { ...INSCRIPTION_VALIDE, password: 'a'.repeat(PASSWORD_MIN_LENGTH) }),
      ).toEqual([]);
    });

    it(`accepte un mot de passe de ${String(PASSWORD_MAX_LENGTH)} caracteres`, () => {
      expect(
        erreurs(RegisterDto, { ...INSCRIPTION_VALIDE, password: 'a'.repeat(PASSWORD_MAX_LENGTH) }),
      ).toEqual([]);
    });

    it(`refuse un mot de passe de ${String(PASSWORD_MAX_LENGTH + 1)} caracteres`, () => {
      // La borne haute protege le serveur : argon2 hache son entree quelle que
      // soit sa taille, et une entree de plusieurs megaoctets saturerait le
      // processeur.
      expect(
        erreurs(RegisterDto, {
          ...INSCRIPTION_VALIDE,
          password: 'a'.repeat(PASSWORD_MAX_LENGTH + 1),
        }),
      ).toContain('password');
    });

    it.each([
      ['sans majuscule', 'un cheval bleu mange'],
      ['sans chiffre', 'correct cheval batterie agrafe'],
      ['sans caractere special', 'phrasedepasselongue'],
      ['entierement en chiffres', '928374650192'],
    ])('ACCEPTE un mot de passe %s', (_libelle, password) => {
      // Aucune regle de composition n'est imposee, conformement au NIST
      // SP 800-63B : elles produisent des mots de passe previsibles du type
      // « Password1! » et poussent les gens a les noter. Seule la longueur est
      // exigee. Ces tests fixent ce choix pour qu'il ne soit pas « corrige »
      // par inadvertance.
      expect(erreurs(RegisterDto, { ...INSCRIPTION_VALIDE, password })).toEqual([]);
    });
  });

  describe('RegisterDto — consentements obligatoires', () => {
    it.each(['acceptTermsOfService', 'acceptPrivacyPolicy'])(
      'refuse une inscription ou %s vaut false',
      (champ) => {
        expect(erreurs(RegisterDto, { ...INSCRIPTION_VALIDE, [champ]: false })).toContain(champ);
      },
    );

    it.each(['acceptTermsOfService', 'acceptPrivacyPolicy'])(
      'refuse une inscription ou %s est absent',
      (champ) => {
        const donnees: Record<string, unknown> = { ...INSCRIPTION_VALIDE };
        delete donnees[champ];

        expect(erreurs(RegisterDto, donnees)).toContain(champ);
      },
    );
  });

  describe('RegisterDto — champs non declares', () => {
    it.each([
      ['status', { status: 'active' }],
      ['id', { id: '01a25353-2533-72e0-bdba-f603a65dfb45' }],
      ['passwordHash', { passwordHash: '$argon2id$...' }],
      ['role', { role: 'admin' }],
    ])('refuse la requete contenant %s', (_libelle, extra) => {
      // `forbidNonWhitelisted` fait echouer la requete au lieu de retirer le
      // champ en silence. La difference compte : un client qui croit avoir
      // defini `status: 'active'` doit etre detrompe, pas ignore.
      expect(erreurs(RegisterDto, { ...INSCRIPTION_VALIDE, ...extra })).not.toEqual([]);
    });
  });

  describe('LoginDto', () => {
    it('accepte des identifiants bien formes', () => {
      expect(
        erreurs(LoginDto, { email: 'alice@example.com', password: 'un cheval bleu mange' }),
      ).toEqual([]);
    });

    it('ACCEPTE un mot de passe court a la connexion', () => {
      // Volontaire. Refuser a 400 pour « trop court » apprendrait a un
      // attaquant que sa tentative n'a meme pas ete comparee, et empecherait un
      // compte cree avant un durcissement de se connecter. Toute tentative est
      // verifiee, puis refusee avec le meme message.
      expect(erreurs(LoginDto, { email: 'alice@example.com', password: 'a' })).toEqual([]);
    });

    it('refuse un mot de passe vide', () => {
      expect(erreurs(LoginDto, { email: 'alice@example.com', password: '' })).toContain('password');
    });

    it('conserve la borne HAUTE', () => {
      expect(
        erreurs(LoginDto, {
          email: 'alice@example.com',
          password: 'a'.repeat(PASSWORD_MAX_LENGTH + 1),
        }),
      ).toContain('password');
    });
  });

  describe('RefreshTokenDto', () => {
    // 43 caracteres : longueur exacte de 32 octets encodes en base64url.
    const JETON_VALIDE = 'a'.repeat(43);

    it('accepte un jeton de 43 caracteres', () => {
      expect(erreurs(RefreshTokenDto, { refreshToken: JETON_VALIDE })).toEqual([]);
    });

    it.each([
      ['trop court', 'a'.repeat(42)],
      ['vide', ''],
      ['demesurement long', 'a'.repeat(513)],
    ])('refuse un jeton %s', (_libelle, refreshToken) => {
      expect(erreurs(RefreshTokenDto, { refreshToken })).toContain('refreshToken');
    });

    it('refuse un jeton absent', () => {
      expect(erreurs(RefreshTokenDto, {})).toContain('refreshToken');
    });
  });
});
