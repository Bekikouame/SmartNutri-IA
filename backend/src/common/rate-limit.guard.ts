import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { APP_CONFIG, type AppConfiguration } from '../config/configuration.js';
import { CompteurDeDebit } from './rate-limit.counter.js';
import { estRouteExemptee, estRouteSensible } from './rate-limit.js';

/**
 * Limitation de debit — garde global de l'etape 13, exige par le §9.
 *
 * ## POURQUOI CE GARDE EST ECRIT ICI, ET NON PRIS DANS UN PAQUET
 *
 * `@nestjs/throttler` a ete installe, branche, puis **retire**. Il est publie
 * en CommonJS et importe `@nestjs/common`, qui est en ESM dans NestJS 12 :
 * sous le registre de modules de Jest, le chargement echoue avec
 *
 *     Cannot require() ES Module @nestjs/common/index.js in a cycle
 *     (from @nestjs/throttler/dist/throttler.decorator.js)
 *
 * Mesure pendant l'etape : **les treize suites de bout en bout** sont tombees
 * d'un coup, puisqu'elles chargent toutes `AppModule`. Le paquet fonctionne
 * en execution reelle - il a ete charge avec succes par Node -, mais une
 * dependance qui rend toute la suite de tests inexecutable ne peut pas rester
 * dans ce projet : le §11 interdit de declarer une fonctionnalite validee
 * sans tests executes, et il n'y aurait plus eu de tests du tout.
 *
 * Le remplacement tient en deux fichiers : le comptage, pur et teste au
 * nombre pres (`rate-limit.counter.ts`), et ce garde, qui traduit une requete
 * HTTP en cle et en limite.
 *
 * ## DEUX LIMITES, PARCE QU'ELLES PROTEGENT DEUX CHOSES
 *
 * | Groupe | Limite | Ce qu'elle protege |
 * |---|---|---|
 * | Routes marquees `@LimiteStricte()` | `RATE_LIMIT_AUTH_MAX` | les COMPTES, contre la force brute |
 * | Tout le reste | `RATE_LIMIT_MAX` | le serveur et la base |
 * | Routes marquees `@SansLimiteDeDebit()` | aucune | sondes de l'orchestrateur |
 *
 * Les deux groupes ont des compteurs **separes** : une navigation normale ne
 * doit pas consommer le budget des tentatives de connexion, et surtout
 * l'inverse - un attaquant qui epuise la limite d'authentification ne doit
 * pas priver l'utilisateur de la consultation de ses donnees.
 *
 * ## CE QUE CE GARDE NE FAIT PAS
 *
 * Son compteur vit dans la memoire du processus. Deux instances derriere un
 * repartiteur comptent donc chacune de son cote, et la limite effective est
 * multipliee par leur nombre. Une limite reellement partagee demande un
 * magasin commun - Redis -, donc un service et une dependance de plus :
 * c'est une decision du proprietaire du projet, signalee dans
 * `docs/securite.md` plutot que tranchee ici.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly logger = new Logger(RateLimitGuard.name);
  private readonly compteur = new CompteurDeDebit();

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfiguration) {}

  /**
   * Autorise ou refuse la requete selon le debit deja consomme.
   *
   * @param context contexte d'execution fourni par NestJS
   * @returns vrai si la requete passe
   * @throws {HttpException} 429 avec un en-tete `Retry-After` quand la limite
   *   est atteinte
   *
   * Le refus porte un `Retry-After` en secondes : sans lui, un client bien
   * ecrit ne peut que deviner, et un client mal ecrit reessaie en boucle - ce
   * qui transforme la protection en amplificateur de charge.
   */
  public canActivate(context: ExecutionContext): boolean {
    if (estRouteExemptee(context)) {
      return true;
    }

    const sensible = estRouteSensible(context);
    const limite = sensible ? this.config.rateLimit.authMax : this.config.rateLimit.max;
    const fenetreMs = this.config.rateLimit.ttlSeconds * 1000;

    const requete = context.switchToHttp().getRequest<Request>();
    const cle = `${sensible ? 'auth' : 'api'}:${this.adresseDe(requete)}`;

    const verdict = this.compteur.autoriser(cle, limite, fenetreMs, Date.now());

    if (verdict.autorise) {
      return true;
    }

    const reponse = context.switchToHttp().getResponse<Response>();
    reponse.setHeader('Retry-After', String(verdict.secondesAvantReprise));

    // Journalise en AVERTISSEMENT et non en erreur : un 429 est le
    // fonctionnement normal de la protection, pas une panne du service. Le
    // groupe est cite parce qu'un depassement sur « auth » merite un regard,
    // alors qu'un depassement sur « api » est le plus souvent un client
    // maladroit.
    this.logger.warn(
      `Debit depasse pour ${cle} : ${String(verdict.compte)} requetes pour une limite de ` +
        `${String(limite)} par ${String(this.config.rateLimit.ttlSeconds)} s.`,
    );

    throw new HttpException(
      'Trop de requetes. Reessayez dans un instant.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /**
   * Donne l'adresse a laquelle imputer la requete.
   *
   * @param requete requete Express
   * @returns l'adresse du client, ou `inconnue` si elle manque
   *
   * `requete.ip` respecte le reglage `trust proxy` pose dans `main.ts` : sans
   * mandataire de confiance c'est l'adresse de la connexion TCP, et derriere
   * un repartiteur declare, l'adresse reelle du client extraite de
   * `X-Forwarded-For`. C'est pour cela que `TRUST_PROXY_HOPS` existe : sans
   * lui, toutes les requetes partageraient l'adresse du repartiteur et donc
   * un seul compteur.
   *
   * L'absence d'adresse ne doit pas ouvrir une porte : toutes les requetes
   * sans adresse partagent alors la meme cle, et sont limitees ensemble.
   */
  private adresseDe(requete: Request): string {
    return requete.ip ?? 'inconnue';
  }
}
