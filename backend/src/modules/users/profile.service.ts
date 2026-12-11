import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { UserProfile } from './entities/user-profile.entity.js';
import { DATE_NAISSANCE_MIN, type ProfileDto, type ReplaceProfileDto } from './dto/profile.dto.js';

/**
 * Profil de l'utilisateur : prenom, nom, date de naissance, sexe, taille,
 * niveau d'activite.
 *
 * ROLE DE CETTE CLASSE
 * Elle lit, remplace et efface **la seule ligne de `user_profiles`
 * appartenant a l'utilisateur authentifie**. Toutes ses methodes recoivent
 * `userId` en premier parametre, et ce parametre vient toujours du jeton
 * verifie, jamais de la requete : voir `CurrentUser`.
 *
 * ## Il n'y a pas de ligne tant que l'utilisateur n'a rien renseigne
 *
 * L'inscription ne cree **pas** de profil vide (decision de l'etape 4). Une
 * ligne creee d'office ne permettrait plus de distinguer « jamais renseigne »
 * de « volontairement vide », et le §5.2 du cahier des charges rend ces
 * donnees facultatives.
 *
 * Consequence assumee pour le client : `GET` renvoie **404** avant le premier
 * enregistrement. Ce n'est pas une erreur a masquer, c'est une information -
 * l'application mobile sait qu'elle doit proposer le formulaire.
 */
@Injectable()
export class ProfileService {
  constructor(
    @InjectRepository(UserProfile)
    private readonly profiles: Repository<UserProfile>,
  ) {}

  /**
   * Lit le profil de l'utilisateur.
   *
   * @param userId identifiant issu du jeton verifie
   * @returns le profil
   * @throws {NotFoundException} aucun profil n'a encore ete enregistre
   *
   * La recherche porte sur `userId` et non sur l'identifiant du profil : il
   * n'existe donc aucune facon de demander le profil d'un autre utilisateur,
   * meme en connaissant son identifiant. C'est l'exigence du §9 obtenue par
   * construction plutot que par verification.
   */
  public async read(userId: string): Promise<ProfileDto> {
    const profil = await this.profiles.findOne({ where: { userId } });

    if (profil === null) {
      throw new NotFoundException("Aucun profil n'a encore ete enregistre pour ce compte.");
    }

    return this.versDto(profil);
  }

  /**
   * Remplace le profil, ou le cree s'il n'existe pas encore.
   *
   * @param userId identifiant issu du jeton verifie
   * @param dto le profil complet ; tout champ absent devient nul
   * @returns le profil enregistre
   * @throws {BadRequestException} date de naissance invraisemblable
   *
   * REMPLACEMENT, et non mise a jour partielle : la justification est dans
   * `ReplaceProfileDto`. Les champs absents sont explicitement mis a `null`,
   * et non laisses en place.
   *
   * ## Pourquoi un `upsert` plutot qu'un `findOne` suivi d'un `save`
   *
   * Deux requetes `PUT` simultanees du meme utilisateur - deux appareils, ou
   * un double appui - verraient toutes deux l'absence de profil et tenteraient
   * deux insertions. La seconde violerait l'unicite de `user_id`, et le client
   * recevrait une erreur 500 pour avoir simplement appuye deux fois.
   *
   * `upsert` confie l'arbitrage a PostgreSQL : la seconde requete met a jour
   * la ligne que la premiere vient de creer. Le resultat est le dernier des
   * deux corps envoyes, ce qui est le comportement attendu d'un remplacement.
   */
  public async replace(userId: string, dto: ReplaceProfileDto): Promise<ProfileDto> {
    this.verifierDateDeNaissance(dto.birthDate);

    await this.profiles.upsert(
      {
        userId,
        firstName: dto.firstName ?? null,
        lastName: dto.lastName ?? null,
        birthDate: dto.birthDate ?? null,
        sex: dto.sex ?? null,
        heightCm: dto.heightCm ?? null,
        activityLevel: dto.activityLevel ?? null,
      },
      { conflictPaths: ['userId'] },
    );

    // Relecture plutot que reconstruction depuis le DTO : `created_at`,
    // `updated_at` et `id` sont produits par la base, et c'est sa version des
    // faits qui doit etre renvoyee.
    return this.read(userId);
  }

  /**
   * Efface le profil, sans toucher au compte.
   *
   * @param userId identifiant issu du jeton verifie
   * @throws {NotFoundException} aucun profil a effacer
   *
   * ## Pourquoi cette route existe
   *
   * Elle permet de retirer ses informations personnelles - nom, date de
   * naissance, sexe - **tout en gardant son compte et son historique de
   * repas**. C'est un besoin distinct de la suppression du compte : vouloir
   * disparaitre des donnees nominatives n'oblige pas a perdre son suivi.
   *
   * La suppression est reelle (`DELETE`), conformement a D-014 : une
   * anonymisation laisserait une ligne de donnees de sante en base.
   *
   * 404 si aucun profil n'existe, plutot qu'un 204 complaisant : le client
   * doit savoir que sa demande ne portait sur rien, notamment s'il croyait
   * effacer des donnees qui se trouvaient ailleurs.
   */
  public async erase(userId: string): Promise<void> {
    const resultat = await this.profiles.delete({ userId });

    if ((resultat.affected ?? 0) === 0) {
      throw new NotFoundException("Aucun profil n'a encore ete enregistre pour ce compte.");
    }
  }

  /**
   * Verifie qu'une date de naissance est plausible.
   *
   * @param date date au format AAAA-MM-JJ, deja validee par le DTO, ou absente
   * @throws {BadRequestException} date impossible, trop ancienne ou future
   *
   * Le DTO verifie la FORME (`^\d{4}-\d{2}-\d{2}$`) ; une expression
   * reguliere ne sait pas qu'il n'existe pas de 31 fevrier. La contrainte
   * `ck_user_profiles_birth_date` porte la meme regle en base, mais elle
   * produirait une erreur 500 : ce controle sert a repondre 400 avec un
   * message utilisable. La base reste la derniere barriere, pas la premiere.
   */
  private verifierDateDeNaissance(date: string | undefined): void {
    if (date === undefined) {
      return;
    }

    const analysee = new Date(`${date}T00:00:00Z`);

    if (Number.isNaN(analysee.getTime())) {
      throw new BadRequestException(`La date de naissance « ${date} » n'existe pas.`);
    }

    // Date normalisee differente de l'entree : le 31 fevrier devient le 2 ou
    // le 3 mars selon l'annee, et `Date` ne signale rien.
    if (analysee.toISOString().slice(0, 10) !== date) {
      throw new BadRequestException(`La date de naissance « ${date} » n'existe pas.`);
    }

    if (analysee.getTime() >= Date.now()) {
      throw new BadRequestException('La date de naissance doit etre passee.');
    }

    if (date <= DATE_NAISSANCE_MIN) {
      throw new BadRequestException(
        `La date de naissance doit etre posterieure au ${DATE_NAISSANCE_MIN}.`,
      );
    }
  }

  /** Construit la reponse champ par champ : aucune colonne ne sort par defaut. */
  private versDto(profil: UserProfile): ProfileDto {
    return {
      id: profil.id,
      firstName: profil.firstName,
      lastName: profil.lastName,
      birthDate: profil.birthDate,
      sex: profil.sex,
      heightCm: profil.heightCm,
      activityLevel: profil.activityLevel,
      createdAt: profil.createdAt,
      updatedAt: profil.updatedAt,
    };
  }
}
