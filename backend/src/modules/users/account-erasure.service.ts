import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { PasswordService } from '../auth/password.service.js';
import { StorageService } from '../storage/storage.service.js';
import { User } from './entities/user.entity.js';

/** Ce que l'effacement a réellement détruit. */
export interface ResultatEffacement {
  /** Photos supprimées du stockage. */
  readonly photosSupprimees: number;
  /** Photos que le stockage a refusé de supprimer : elles restent orphelines. */
  readonly photosOrphelines: number;
}

/**
 * Effacement d'un compte — option A, autorisée le 2026-12-11.
 *
 * ## CE QUE « EFFACER » VEUT DIRE ICI
 *
 * Une **suppression réelle**, pas un indicateur « supprimé ». C'est la
 * décision D-014 du 2026-12-08, et le schéma l'anticipait déjà : les treize
 * clés étrangères vers `users` sont en `CASCADE`, et le sous-arbre d'un repas
 * aussi. Un seul `DELETE FROM users` vide donc PostgreSQL :
 *
 *     users
 *       ├── user_profiles, user_settings, user_allergies, user_consents, user_goals
 *       ├── refresh_tokens
 *       ├── weight_records, water_intake, daily_summaries
 *       ├── activity_sessions, recommendations, notifications
 *       └── meals ──> meal_items, meal_images, ai_analyses ──> detected_foods
 *
 * ## LE DECLENCHEUR DE `user_consents` A UNE ECHAPPATOIRE, ET IL FAUT LA POSER
 *
 * La table est en ajout seul : un déclencheur refuse tout `UPDATE` et tout
 * `DELETE`. Il laisse pourtant passer un `DELETE` lorsque la transaction porte
 * le drapeau `smartnutri.effacement_compte` — échappatoire posée à l'étape 5
 * pour ce cas précis, et pour lui seul.
 *
 * `SET LOCAL` et non `SET` : le drapeau meurt avec la transaction. Posé
 * globalement, il désarmerait la protection pour toute la connexion, donc pour
 * les requêtes suivantes du pool.
 *
 * ## LE STOCKAGE EST VIDE **AVANT** LA BASE — EXCEPTION ASSUMEE
 *
 * L'étape 7 a posé la règle inverse : « ligne d'abord, objet ensuite », parce
 * qu'un objet orphelin est invisible et inoffensif alors qu'une ligne sans
 * objet casse l'affichage.
 *
 * **Pour un effacement, cette règle ne tient plus.** Un orphelin est ici une
 * photo de repas, donc une donnée personnelle, qui resterait dans le seau sans
 * aucune trace de son existence : plus aucune ligne ne porterait sa clé, et
 * personne ne pourrait plus la retrouver pour la supprimer. Une ligne sans
 * objet, à l'inverse, ne gêne qu'un compte qui est en train de disparaître.
 *
 * L'ordre est donc : clés lues, objets supprimés, puis base. Un échec de
 * suppression d'objet est **journalisé avec sa clé** et rendu dans le résultat,
 * pour qu'une reprise soit possible — c'est la reprise par journalisation
 * retenue avec le propriétaire du projet, plutôt qu'une table de reprise.
 *
 * ## LE MOT DE PASSE EST EXIGE, ET CE N'EST PAS DU CONFORT
 *
 * Un jeton d'accès vit quinze minutes et n'est pas révocable. S'il suffisait à
 * détruire un compte, un jeton volé suffirait à détruire le compte. La
 * ré-authentification est la seule barrière qui demande quelque chose que le
 * voleur n'a pas.
 */
@Injectable()
export class AccountErasureService {
  private readonly logger = new Logger(AccountErasureService.name);

  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
    private readonly motsDePasse: PasswordService,
    private readonly stockage: StorageService,
  ) {}

  /**
   * Efface définitivement un compte et tout ce qui lui appartient.
   *
   * @param userId identifiant issu du jeton vérifié
   * @param motDePasse le mot de passe du compte, exigé en clair
   * @returns le nombre de photos supprimées, et celles restées orphelines
   * @throws {NotFoundException} compte inexistant — déjà effacé, par exemple
   * @throws {ForbiddenException} mot de passe faux
   *
   * ## CE QUI NE PEUT PAS ETRE DEFAIT
   *
   * Rien n'est conservé : ni les repas, ni les photos, ni les analyses, ni le
   * poids, ni les objectifs, ni **le journal des consentements**. L'adresse
   * e-mail redevient libre, puisque son unicité porte sur `lower(email)` et
   * que la ligne disparaît.
   *
   * La conséquence à connaître : vous perdez la preuve qu'un consentement
   * avait été donné. C'est le choix de l'option A, assumé — il ne reste aucune
   * donnée à justifier.
   */
  public async erase(userId: string, motDePasse: string): Promise<ResultatEffacement> {
    const compte = await this.users
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('u.id = :userId', { userId })
      .getOne();

    if (compte === null) {
      throw new NotFoundException("Ce compte n'existe pas.");
    }

    const valide = await this.motsDePasse.verifyPassword(compte.passwordHash, motDePasse);
    if (!valide) {
      // Message volontairement identique à celui de la connexion : il n'y a
      // rien à apprendre ici d'un mot de passe refusé.
      throw new ForbiddenException('Mot de passe incorrect.');
    }

    // --- 1. Les clés des photos, AVANT toute suppression ------------------
    const photos = await this.users.manager.query<{ storage_key: string }[]>(
      `SELECT mi.storage_key
         FROM meal_images mi
         JOIN meals m ON m.id = mi.meal_id
        WHERE m.user_id = $1`,
      [userId],
    );
    const cles = photos.map((photo) => photo.storage_key);

    // --- 2. Le stockage d'abord ------------------------------------------
    const echecs = cles.length === 0 ? [] : await this.stockage.supprimerPlusieurs(cles);

    if (echecs.length > 0) {
      // Journalisé avec les clés : c'est la seule trace qui permettra une
      // reprise, puisque les lignes qui les portaient vont disparaître.
      this.logger.error(
        `Effacement du compte ${userId} : ${String(echecs.length)} objet(s) non supprime(s) du ` +
          `stockage, et les lignes qui les designaient vont disparaitre. ` +
          `Cles a reprendre a la main : ${echecs.join(', ')}`,
      );
    }

    // --- 3. La base ensuite, en une transaction ---------------------------
    await this.users.manager.transaction(async (manager) => {
      // Sans ce drapeau, le declencheur « ajout seul » de `user_consents`
      // refuse la cascade et toute la transaction echoue. `SET LOCAL` le
      // limite a cette transaction.
      await manager.query(`SET LOCAL smartnutri.effacement_compte = 'on'`);

      const [lignes] = await manager.query<[{ id: string }[], number]>(
        `DELETE FROM users WHERE id = $1 RETURNING id`,
        [userId],
      );

      if (lignes[0] === undefined) {
        // Course improbable : le compte a disparu entre la lecture et ici.
        // Lever annule la transaction, donc rien n'est a moitie fait.
        throw new NotFoundException("Ce compte n'existe plus.");
      }
    });

    this.logger.log(
      `Compte ${userId} efface : ${String(cles.length - echecs.length)} photo(s) supprimee(s) ` +
        `du stockage, ${String(echecs.length)} orpheline(s).`,
    );

    return {
      photosSupprimees: cles.length - echecs.length,
      photosOrphelines: echecs.length,
    };
  }
}
