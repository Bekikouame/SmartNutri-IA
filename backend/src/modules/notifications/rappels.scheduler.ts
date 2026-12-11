import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';

import { APP_CONFIG, type AppConfiguration } from '../../config/configuration.js';
import { RappelsService } from './rappels.service.js';

/**
 * La minuterie qui declenche les passes de rappels.
 *
 * ## POURQUOI PAS `@nestjs/schedule`
 *
 * Meme raison que pour `@nestjs/throttler` a l'etape 13, et c'est une leçon
 * payee : un paquet publie en CommonJS qui importe `@nestjs/common` - en ESM
 * dans NestJS 12 - fait echouer le chargement sous le registre de modules de
 * Jest, et **toutes** les suites de bout en bout tombent d'un coup. Avant
 * d'ajouter cette dependance, il faudrait le verifier ; et pour un seul
 * `setInterval`, l'enjeu ne vaut pas le risque.
 *
 * Ce que `@nestjs/schedule` apporterait de reel - une syntaxe cron - n'est pas
 * utile ici : la passe ne s'execute pas « a 15 heures », elle balaye
 * regulierement et c'est **l'heure locale de chaque compte** qui decide. Un
 * cron unique ne pourrait pas servir deux utilisateurs dans deux fuseaux.
 *
 * ## CE QUI EMPECHE CETTE CLASSE DE NUIRE
 *
 * | Garde-fou | Effet |
 * |---|---|
 * | `REMINDERS_ENABLED` faux par defaut | rien ne demarre, et c'est le cas normal |
 * | `isTest` | aucune minuterie pendant les tests : ils appellent `passe()` directement, et une minuterie de fond ecrirait des notifications au milieu des assertions des autres suites |
 * | `unref()` | la minuterie ne retient pas la boucle d'evenements : le processus peut s'arreter |
 * | garde de reentrance | une passe lente ne peut pas en declencher une seconde en parallele |
 * | `onApplicationShutdown` | la minuterie est arretee a l'extinction |
 *
 * ## AUCUNE PASSE AU DEMARRAGE
 *
 * La premiere a lieu apres un intervalle complet. Demarrer par une passe
 * ferait partir une salve de rappels a chaque redeploiement - et un
 * redeploiement n'est pas un evenement qui concerne l'utilisateur.
 */
@Injectable()
export class RappelsScheduler implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RappelsScheduler.name);
  private minuterie: NodeJS.Timeout | null = null;
  private enCours = false;

  constructor(
    private readonly rappels: RappelsService,
    @Inject(APP_CONFIG) private readonly config: AppConfiguration,
  ) {}

  public onModuleInit(): void {
    const { enabled, scanIntervalMinutes } = this.config.reminders;

    if (!enabled) {
      // Journalise l'etat eteint : sans cette ligne, un proprietaire qui a
      // oublie la variable chercherait pourquoi aucun rappel n'arrive.
      this.logger.log(
        'Rappels programmes ETEINTS (REMINDERS_ENABLED=false). Aucune passe ne sera executee.',
      );
      return;
    }

    if (this.config.isTest) {
      this.logger.log('Rappels programmes : minuterie desactivee en test.');
      return;
    }

    const periodeMs = scanIntervalMinutes * 60_000;
    this.minuterie = setInterval(() => {
      void this.executerUnePasse();
    }, periodeMs);

    // La minuterie ne doit pas empecher le processus de s'arreter : sans
    // `unref`, un arret propre attendrait la prochaine passe.
    this.minuterie.unref();

    this.logger.log(
      `Rappels programmes ALLUMES : une passe toutes les ${String(scanIntervalMinutes)} minutes.`,
    );
  }

  public onApplicationShutdown(): void {
    if (this.minuterie !== null) {
      clearInterval(this.minuterie);
      this.minuterie = null;
    }
  }

  /**
   * Execute une passe, sans jamais laisser une erreur remonter.
   *
   * Une exception echappee d'un rappel de `setInterval` n'a aucun appelant pour
   * l'attraper : elle terminerait le processus. Un balayage de rappels qui
   * echoue ne doit pas faire tomber l'API.
   *
   * Le garde `enCours` protege du cas ou une passe dure plus longtemps que
   * l'intervalle : sans lui, les passes se chevaucheraient, et la seconde
   * trouverait le verrou pris - donc ne ferait rien, mais tiendrait une
   * connexion pour le decouvrir.
   */
  private async executerUnePasse(): Promise<void> {
    if (this.enCours) {
      this.logger.warn('Passe de rappels precedente encore en cours : celle-ci est sautee.');
      return;
    }

    this.enCours = true;
    try {
      await this.rappels.passe();
    } catch (erreur: unknown) {
      this.logger.error(
        'La passe de rappels a echoue. Les rappels non ecrits le seront a la passe suivante.',
        erreur instanceof Error ? erreur.stack : undefined,
      );
    } finally {
      this.enCours = false;
    }
  }
}
