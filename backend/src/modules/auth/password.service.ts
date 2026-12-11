import { Injectable, Logger } from '@nestjs/common';
import { hash, verify, type Algorithm } from '@node-rs/argon2';

import {
  ARGON2_ALGORITHM_ARGON2ID,
  ARGON2_MEMORY_COST_KIB,
  ARGON2_PARALLELISM,
  ARGON2_TIME_COST,
  DUMMY_PASSWORD_HASH,
} from './auth.constants.js';

/**
 * Hachage et verification des mots de passe.
 *
 * ROLE DE CETTE CLASSE
 * Concentrer en un seul endroit tout ce qui touche au mot de passe en clair.
 * Aucun autre fichier du projet ne manipule un mot de passe : si un jour il
 * faut changer d'algorithme ou de parametres, c'est ici, et nulle part
 * ailleurs.
 *
 * REGLE DE SECURITE PORTEE PAR CETTE CLASSE
 * Un mot de passe en clair n'est jamais journalise, jamais renvoye, jamais
 * place dans un message d'erreur. Les seules methodes publiques le prennent en
 * entree et ne le ressortent sous aucune forme.
 */
@Injectable()
export class PasswordService {
  private readonly logger = new Logger(PasswordService.name);

  /** Options argon2id, construites une fois. Voir `auth.constants.ts` pour la
   *  justification de chaque valeur. */
  private readonly options = {
    // La conversion est necessaire parce que `Algorithm` est un `const enum`
    // ambiant, illisible sous `isolatedModules`. Voir `auth.constants.ts`.
    algorithm: ARGON2_ALGORITHM_ARGON2ID as unknown as Algorithm,
    memoryCost: ARGON2_MEMORY_COST_KIB,
    timeCost: ARGON2_TIME_COST,
    parallelism: ARGON2_PARALLELISM,
  } as const;

  /**
   * Calcule l'empreinte argon2id d'un mot de passe.
   *
   * @param plainPassword mot de passe en clair, deja valide par le DTO
   * @returns l'empreinte complete, parametres et sel inclus
   *
   * Le sel est tire aleatoirement par argon2 a chaque appel : deux empreintes
   * du MEME mot de passe sont differentes. C'est ce qui empeche de reperer,
   * dans une copie de la base, les comptes partageant un mot de passe.
   *
   * L'empreinte produite mesure environ 97 caracteres et contient ses propres
   * parametres, ce qui rend les anciennes empreintes verifiables apres une
   * augmentation du cout.
   */
  public async hashPassword(plainPassword: string): Promise<string> {
    return hash(plainPassword, this.options);
  }

  /**
   * Verifie un mot de passe contre une empreinte.
   *
   * @param storedHash empreinte lue en base
   * @param plainPassword mot de passe presente par le client
   * @returns true si le mot de passe correspond
   *
   * Une empreinte illisible - colonne corrompue, migration manquee, valeur
   * ecrite a la main - fait lever argon2. L'erreur est capturee et traduite en
   * `false` : le compte devient inaccessible, ce qui est le comportement sur,
   * alors que laisser l'exception remonter donnerait une 500 et revelerait au
   * client que ce compte a un probleme.
   *
   * L'incident est journalise SANS l'empreinte ni le mot de passe : seul le
   * fait est consigne, pour qu'il soit diagnosticable sans rien divulguer.
   */
  public async verifyPassword(storedHash: string, plainPassword: string): Promise<boolean> {
    try {
      return await verify(storedHash, plainPassword);
    } catch {
      this.logger.error(
        'Empreinte de mot de passe illisible : verification refusee. ' +
          'Verifiez la colonne users.password_hash de ce compte.',
      );
      return false;
    }
  }

  /**
   * Consomme le meme temps de calcul qu'une verification reelle, sans qu'aucun
   * compte ne soit en jeu.
   *
   * @param plainPassword mot de passe presente par le client
   *
   * Appelee lorsque l'adresse presentee a la connexion ne correspond a aucun
   * compte. Sans cet appel, le temps de reponse revelerait l'existence du
   * compte : reponse immediate pour une adresse inconnue, ~50 ms pour une
   * adresse connue. Voir `DUMMY_PASSWORD_HASH`.
   *
   * Le resultat est volontairement ignore : il vaut toujours false.
   */
  public async consumeEquivalentTime(plainPassword: string): Promise<void> {
    await this.verifyPassword(DUMMY_PASSWORD_HASH, plainPassword);
  }
}
