import { readFileSync } from 'node:fs';
import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { StorageService } from '../modules/storage/storage.service.js';
import { HealthResponseDto, type HealthStatus } from './dto/health-response.dto.js';
import type { LivenessResponseDto } from './dto/liveness-response.dto.js';

/** Nom du service tel qu'il apparait dans la reponse de supervision. */
const SERVICE_NAME = 'smartnutri-backend';

/** Version renvoyee lorsque package.json n'a pas pu etre lu. */
const UNKNOWN_VERSION = '0.0.0-unknown';

/**
 * Delai maximal accorde a la verification de la base, en millisecondes.
 *
 * Une sonde de disponibilite doit repondre vite : sans borne, une base
 * saturee ferait expirer la sonde elle-meme, et l'orchestrateur ne pourrait
 * pas distinguer « base lente » de « service mort ». On prefere un verdict
 * rapide et degrade a une absence de reponse.
 */
const DATABASE_CHECK_TIMEOUT_MS = 2_000;

/**
 * Lit la version applicative depuis package.json, une seule fois au
 * chargement du module.
 *
 * POURQUOI PAS `process.env.npm_package_version`
 * Cette variable n'est alimentee que lorsque le processus est lance par un
 * script npm. En production, le conteneur execute `node dist/main.js`
 * directement : la variable est alors absente et la version affichee serait
 * une valeur figee dans le code, donc fausse des la premiere montee de
 * version. On lit donc package.json, qui est la source unique de verite.
 *
 * Le chemin `../../package.json` est correct dans les deux cas, car la
 * profondeur est identique : `src/health/` en test et `dist/health/` apres
 * compilation.
 */
function readApplicationVersion(): string {
  try {
    const packageJsonUrl = new URL('../../package.json', import.meta.url);
    const parsed: unknown = JSON.parse(readFileSync(packageJsonUrl, 'utf8'));

    if (typeof parsed === 'object' && parsed !== null && 'version' in parsed) {
      // TypeScript a deja restreint le type via l'operateur `in` :
      // aucune assertion n'est necessaire.
      const { version } = parsed;
      if (typeof version === 'string' && version.length > 0) {
        return version;
      }
    }

    return UNKNOWN_VERSION;
  } catch {
    new Logger('HealthService').warn(
      'Impossible de lire la version depuis package.json ; valeur inconnue renvoyee.',
    );
    return UNKNOWN_VERSION;
  }
}

/** Version resolue une fois pour toutes : la lecture disque n'est pas refaite
    a chaque appel de l'endpoint de supervision. */
const APPLICATION_VERSION = readApplicationVersion();

/**
 * Service de supervision.
 *
 * ROLE
 * Construire l'etat de sante du backend et de ses dependances externes.
 *
 * DEUX SONDES, ET ELLES NE DISENT PAS LA MEME CHOSE
 *
 * | Sonde | Verifie | Ce qu'un echec doit declencher |
 * |---|---|---|
 * | `getHealth` (readiness) | PostgreSQL ET le stockage | retirer l'instance du trafic |
 * | `getLiveness` (liveness) | que le processus repond | redemarrer l'instance |
 *
 * La distinction, posee a l'etape 13, n'est pas cosmetique : brancher une
 * sonde de VIE sur une verification de la base fait redemarrer en boucle
 * toutes les instances pendant une panne de PostgreSQL - alors qu'elles sont
 * saines et qu'elles repartiront seules des que la base reviendra. Le
 * redemarrage, lui, vide les pools et allonge la panne.
 *
 * Le service IA n'est pas sonde : il n'existe pas de moteur reel a joindre,
 * la simulation vit dans le processus. Inventer une sonde pour elle
 * repondrait « ok » sans rien prouver.
 */
@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
  ) {}

  /**
   * Repond si le processus est vivant, sans toucher a aucune dependance.
   *
   * @returns l'etat du processus et sa duree de fonctionnement
   *
   * Volontairement sans acces reseau ni requete : c'est ce qui la rend
   * utilisable comme sonde de VIE. Si cette methode repond, le processus Node
   * tourne et sa boucle d'evenements n'est pas bloquee - ce qui est
   * exactement la question a laquelle une sonde de vie doit repondre.
   */
  public getLiveness(): LivenessResponseDto {
    return {
      status: 'ok',
      service: SERVICE_NAME,
      version: APPLICATION_VERSION,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Construit l'etat de sante courant du service.
   *
   * @returns un objet conforme a `HealthResponseDto`
   *
   * Aucune exception n'est levee volontairement : un endpoint de supervision
   * qui echoue avec une erreur 500 ne permet pas de distinguer « le service
   * est tombe » de « la verification elle-meme est cassee ». On renvoie donc
   * toujours une reponse, en degradant le statut si necessaire.
   */
  public async getHealth(): Promise<HealthResponseDto> {
    const dependencies = await this.checkDependencies();

    return {
      status: this.aggregateStatus(dependencies),
      service: SERVICE_NAME,
      version: APPLICATION_VERSION,
      // process.uptime() renvoie des secondes decimales ; on arrondit pour
      // eviter une valeur du type 128.4729999 dans la reponse.
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      dependencies,
    };
  }

  /**
   * Verifie l'etat des dependances externes.
   *
   * @returns un etat par dependance
   *
   * Les verifications sont lancees en parallele : l'endpoint doit repondre
   * dans le temps de la plus lente, et non dans la somme des temps.
   */
  private async checkDependencies(): Promise<Record<string, HealthStatus>> {
    const [database, storage] = await Promise.all([this.checkDatabase(), this.checkStorage()]);

    return { database, storage };
  }

  /**
   * Verifie que le stockage des images repond et que le seau existe.
   *
   * @returns `ok` si le seau est joignable, `error` sinon
   *
   * Le §9 interdit de ranger les images dans PostgreSQL : le stockage est donc
   * une dependance aussi necessaire que la base. Un service qui se declare
   * pret alors que le seau est injoignable accepte des repas, lance des
   * analyses, et echoue a la seule etape qui compte - le depot de la photo.
   */
  private async checkStorage(): Promise<HealthStatus> {
    return (await this.storage.verifierAcces()) ? 'ok' : 'error';
  }

  /**
   * Verifie que PostgreSQL repond reellement a une requete.
   *
   * @returns `ok` si la base repond, `error` sinon
   *
   * POURQUOI UNE REQUETE ET NON `dataSource.isInitialized`
   * `isInitialized` indique seulement que TypeORM a ouvert un pool au
   * demarrage. Il reste vrai alors que la base est devenue injoignable, que
   * le reseau est coupe ou que PostgreSQL refuse de nouvelles connexions. Un
   * `SELECT 1` est la seule verification qui prouve que le trajet complet
   * — pool, reseau, serveur — fonctionne a cet instant.
   *
   * `SELECT 1` ne lit aucune table : la verification ne depend donc pas du
   * schema et fonctionnera a l'identique apres l'etape 3.
   */
  private async checkDatabase(): Promise<HealthStatus> {
    if (!this.dataSource.isInitialized) {
      this.logger.error("La source de donnees PostgreSQL n'est pas initialisee.");
      return 'error';
    }

    try {
      // Course entre la requete et un delai maximal : sans cela, une base
      // saturee ferait expirer la sonde de l'orchestrateur elle-meme.
      await Promise.race([
        this.dataSource.query('SELECT 1'),
        new Promise((_resolve, reject) => {
          setTimeout(
            () => reject(new Error('delai de verification depasse')),
            DATABASE_CHECK_TIMEOUT_MS,
          ).unref();
        }),
      ]);

      return 'ok';
    } catch (error) {
      // Le detail est journalise cote serveur uniquement : il contient
      // l'hote et le nom de la base, qui ne doivent pas sortir par un
      // endpoint public.
      this.logger.error(
        'Verification de PostgreSQL en echec.',
        error instanceof Error ? error.message : String(error),
      );
      return 'error';
    }
  }

  /**
   * Agrege les etats de dependances en un etat global.
   *
   * Regle appliquee :
   * - une seule dependance en `error` rend le service `error` ;
   * - sinon, une dependance `degraded` rend le service `degraded` ;
   * - sinon le service est `ok`.
   *
   * La dependance la plus degradee determine l'etat global : c'est la
   * convention attendue par les sondes de disponibilite, qui doivent reagir
   * au pire cas et non a une moyenne.
   */
  private aggregateStatus(dependencies: Record<string, HealthStatus>): HealthStatus {
    const statuses = Object.values(dependencies);

    if (statuses.includes('error')) {
      return 'error';
    }
    if (statuses.includes('degraded')) {
      return 'degraded';
    }
    return 'ok';
  }
}
