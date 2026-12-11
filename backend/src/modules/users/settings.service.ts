import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type { SettingsDto, UpdateSettingsDto } from './dto/settings.dto.js';
import { UserSettings } from './entities/user-settings.entity.js';

/**
 * Reglages de l'utilisateur : langue, theme, notifications.
 *
 * ROLE DE CETTE CLASSE
 * Lire et modifier la ligne de `user_settings` de l'utilisateur authentifie.
 *
 * ## Deux operations seulement, et c'est deliberé
 *
 * | Operation | Existe ? | Pourquoi |
 * |---|---|---|
 * | Lire | oui | |
 * | Modifier | oui, partiellement | voir `UpdateSettingsDto` |
 * | Creer | **non** | la ligne est creee par l'inscription, dans la meme transaction que le compte |
 * | Supprimer | **non** | l'application n'aurait plus ni langue ni theme ; « revenir aux valeurs par defaut » est une modification, pas une suppression |
 *
 * La ligne existe donc toujours. Son absence serait une incoherence de la
 * base, pas un cas d'usage - et c'est traite comme tel.
 */
@Injectable()
export class SettingsService {
  constructor(
    @InjectRepository(UserSettings)
    private readonly settings: Repository<UserSettings>,
  ) {}

  /**
   * Lit les reglages de l'utilisateur.
   *
   * @param userId identifiant issu du jeton verifie
   * @returns les reglages
   * @throws {InternalServerErrorException} la ligne est absente
   *
   * L'absence n'est pas un 404 : ce serait dire au client « vous n'avez pas de
   * reglages », alors que tout compte en a par construction. C'est une
   * incoherence de la base - inscription incomplete, ou suppression manuelle -
   * et un 500 est la reponse honnete. Un 404 inviterait le client a creer la
   * ligne, ce qu'aucune route ne permet.
   */
  public async read(userId: string): Promise<SettingsDto> {
    return this.versDto(await this.lireOuEchouer(userId));
  }

  /**
   * Modifie partiellement les reglages.
   *
   * @param userId identifiant issu du jeton verifie
   * @param dto les seuls reglages a changer ; un corps vide ne change rien
   * @returns les reglages apres modification
   * @throws {InternalServerErrorException} la ligne est absente
   *
   * La mise a jour porte sur `user_id`, jamais sur l'identifiant de la ligne :
   * un utilisateur ne peut donc pas modifier les reglages d'un autre, meme en
   * connaissant son identifiant.
   *
   * Les champs absents du DTO ne figurent pas dans le `UPDATE` : TypeORM
   * ignore les proprietes `undefined`. Un corps vide produit un `UPDATE` sans
   * colonne, que TypeORM n'envoie pas - d'ou la relecture systematique, qui
   * renvoie dans tous les cas l'etat reel.
   */
  public async update(userId: string, dto: UpdateSettingsDto): Promise<SettingsDto> {
    const aModifier = {
      ...(dto.language !== undefined && { language: dto.language }),
      ...(dto.theme !== undefined && { theme: dto.theme }),
      ...(dto.notificationsEnabled !== undefined && {
        notificationsEnabled: dto.notificationsEnabled,
      }),
      ...(dto.timezone !== undefined && { timezone: dto.timezone }),
    };

    if (Object.keys(aModifier).length > 0) {
      await this.settings.update({ userId }, aModifier);
    }

    return this.read(userId);
  }

  /** Lit la ligne, ou signale une incoherence de la base. */
  private async lireOuEchouer(userId: string): Promise<UserSettings> {
    const reglages = await this.settings.findOne({ where: { userId } });

    if (reglages === null) {
      throw new InternalServerErrorException(
        'Les reglages de ce compte sont introuvables, alors que tout compte doit en avoir.',
      );
    }

    return reglages;
  }

  private versDto(reglages: UserSettings): SettingsDto {
    return {
      id: reglages.id,
      language: reglages.language,
      theme: reglages.theme,
      notificationsEnabled: reglages.notificationsEnabled,
      timezone: reglages.timezone,
      createdAt: reglages.createdAt,
      updatedAt: reglages.updatedAt,
    };
  }
}
