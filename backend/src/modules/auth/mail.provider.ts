/**
 * Envoi d'e-mail : l'interface, et elle seule.
 *
 * ## POURQUOI UNE INTERFACE, ET NON UN CLIENT SMTP
 *
 * Même raisonnement qu'à l'étape 8 pour le moteur d'analyse d'images (D-019) :
 * le projet n'a **aucun fournisseur d'e-mail**, et en inventer un serait
 * exactement ce que le §9 interdit — « N'invente pas une API inexistante ».
 *
 * La vérification d'adresse a pourtant besoin d'exister : sans elle, n'importe
 * qui peut s'inscrire avec l'adresse d'un autre. Le mécanisme est donc écrit
 * en entier, derrière cette interface, et l'implémentation livrée **journalise
 * au lieu d'envoyer** — en le disant.
 *
 * Le jour où un fournisseur est choisi — SMTP, Postmark, SES —, une classe est
 * écrite et **une seule ligne change** : la liaison du jeton dans
 * `auth.module.ts`. Aucun service, aucun contrôleur, aucun test de
 * comportement n'a à bouger.
 */

/** Jeton d'injection : un `interface` TypeScript n'existe pas à l'exécution. */
export const MAIL_PROVIDER = Symbol('MAIL_PROVIDER');

/** Un message à remettre. */
export interface MailAEnvoyer {
  readonly to: string;
  readonly subject: string;
  /** Corps en texte brut. Pas de HTML : rien ici n'en a besoin, et un corps
   *  HTML demanderait un gabarit, un échappement et une politique d'images. */
  readonly text: string;
}

/** Ce qu'un envoi rapporte. */
export interface ResultatEnvoi {
  /** Faux quand rien n'a réellement quitté le serveur. */
  readonly envoye: boolean;
  /** Nom de l'implémentation, repris dans les journaux et les réponses. */
  readonly fournisseur: string;
}

/**
 * Ce que tout fournisseur doit savoir faire.
 *
 * Une seule méthode, et elle ne lève pas : un e-mail qui ne part pas ne doit
 * pas faire échouer l'inscription. L'appelant lit `envoye` et agit en
 * conséquence.
 */
export interface MailProvider {
  /** Nom de l'implémentation, pour les journaux. */
  readonly nom: string;
  envoyer(message: MailAEnvoyer): Promise<ResultatEnvoi>;
}
