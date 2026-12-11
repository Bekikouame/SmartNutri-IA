import { Injectable, Logger } from '@nestjs/common';

import type { MailAEnvoyer, MailProvider, ResultatEnvoi } from './mail.provider.js';

/** Nom de ce fournisseur, repris dans les journaux et dans les réponses d'API. */
export const FOURNISSEUR_SIMULE = 'journal-interne';

/**
 * Fournisseur d'e-mail **simulé** : il journalise, il n'envoie rien.
 *
 * ## CE N'EST PAS UN ENVOI, ET CE FICHIER LE DIT PARTOUT
 *
 * Le §13 du cahier des charges est explicite : « Ne remplace jamais un vrai
 * traitement par une simulation sans le signaler. » Ce fournisseur est donc
 * signalé trois fois :
 *
 *  1. son nom, `journal-interne`, apparaît dans chaque réponse d'API qui le
 *     concerne ;
 *  2. `envoye` vaut **faux**, toujours ;
 *  3. chaque message journalisé commence par « AUCUN E-MAIL N'A ETE ENVOYE ».
 *
 * Un fournisseur qui renverrait `envoye: true` serait un mensonge que le
 * client propagerait — « votre e-mail est parti » affiché à un utilisateur qui
 * ne recevra jamais rien.
 *
 * ## POURQUOI JOURNALISER LE CORPS ENTIER
 *
 * Pour que la vérification soit utilisable en développement : le lien complet
 * est dans les journaux, donc copiable. C'est le seul moyen d'éprouver la
 * chaîne de bout en bout sans fournisseur réel.
 *
 * **Conséquence à connaître, et c'est pourquoi ce fournisseur ne doit jamais
 * tourner en production** : un lien de vérification journalisé est un lien
 * exploitable par quiconque lit les journaux. En production, le jeton de
 * vérification serait ainsi exposé à l'exploitant.
 */
@Injectable()
export class LoggedMailProvider implements MailProvider {
  private readonly logger = new Logger(LoggedMailProvider.name);

  public readonly nom = FOURNISSEUR_SIMULE;

  public async envoyer(message: MailAEnvoyer): Promise<ResultatEnvoi> {
    this.logger.warn(
      `AUCUN E-MAIL N'A ETE ENVOYE — fournisseur « ${FOURNISSEUR_SIMULE} ». ` +
        `Destinataire : ${message.to}. Objet : ${message.subject}.\n${message.text}`,
    );

    // `await` sans objet : la signature est asynchrone parce qu'un vrai
    // fournisseur le sera, et changer la signature plus tard toucherait tous
    // les appelants.
    return Promise.resolve({ envoye: false, fournisseur: FOURNISSEUR_SIMULE });
  }
}
