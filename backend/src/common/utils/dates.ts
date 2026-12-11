import { BadRequestException } from '@nestjs/common';

/**
 * Verification des dates et des instants recus d'un client.
 *
 * ## POURQUOI CE FICHIER EXISTE
 *
 * A l'etape 11, c'etait la **troisieme** copie de la meme verification : une
 * dans les seances d'activite (etape 9), une dans les objectifs (etape 10), une
 * ici. Trois copies d'un controle subtil, c'est trois occasions pour l'une de
 * deriver - et la derive serait invisible, chaque copie restant coherente avec
 * elle-meme.
 *
 * Le savoir que ce fichier porte a ete acquis par la mesure, pas par la
 * relecture. Il est conserve en entier ci-dessous.
 */

/** Date la plus ancienne acceptee partout dans le projet. */
export const DATE_MIN = '1900-01-01';

/**
 * Tolerance sur un instant legerement futur, en minutes.
 *
 * L'horloge du telephone et celle du serveur ne sont jamais exactement
 * d'accord. Refuser un instant en avance de dix secondes rejetterait une
 * saisie parfaitement honnete.
 */
export const TOLERANCE_FUTUR_MINUTES = 5;

/**
 * Verifie que la date ECRITE dans la chaine existe au calendrier.
 *
 * @param brut une chaine commencant par AAAA-MM-JJ
 * @param champ le nom du champ, pour le message
 * @throws {BadRequestException} si le jour n'existe pas dans ce mois
 *
 * ## POURQUOI CETTE VERIFICATION NE PEUT PAS PASSER PAR `new Date`
 *
 * `new Date` REPORTE silencieusement une date impossible, meme au format
 * ISO-8601. Mesure sous Node 24 :
 *
 *     new Date('2026-02-30T06:00:00Z')  ->  2026-03-02T06:00:00.000Z
 *     new Date('2026-02-29T06:00:00Z')  ->  2026-03-01T06:00:00.000Z
 *     new Date('2026-13-01T06:00:00Z')  ->  Invalid Date
 *
 * Un mois inexistant est refuse, un JOUR inexistant est reporte. Une saisie au
 * 29 fevrier d'une annee non bissextile serait donc enregistree au 1er mars
 * sans que personne ne le voie.
 *
 * La premiere version de ce controle, a l'etape 9, comparait la date
 * reconstruite a une date recalculee par `Date.UTC`, qui applique EXACTEMENT le
 * meme report : les deux valeurs concordaient toujours, et le controle ne
 * detectait rien. Il a fallu l'essai reel pour s'en apercevoir, le DTO
 * acceptant `2026-02-30T06:00:00Z` avec un code 201.
 *
 * La comparaison porte donc sur les nombres **ecrits dans la chaine**, et non
 * sur une date derivee : c'est le seul terme de comparaison que le report ne
 * contamine pas.
 */
export function verifierDateCalendaire(brut: string, champ: string): void {
  const parties = /^(\d{4})-(\d{2})-(\d{2})/.exec(brut);

  if (parties === null) {
    return;
  }

  const [, annee, mois, jour] = parties;
  const reconstruite = new Date(Date.UTC(Number(annee), Number(mois) - 1, Number(jour)));

  if (
    reconstruite.getUTCFullYear() !== Number(annee) ||
    reconstruite.getUTCMonth() !== Number(mois) - 1 ||
    reconstruite.getUTCDate() !== Number(jour)
  ) {
    throw new BadRequestException(
      `${champ} : la date « ${annee}-${mois}-${jour} » n'existe pas, elle a ete ramenee ` +
        `au ${reconstruite.toISOString().slice(0, 10)}.`,
    );
  }
}

/**
 * Verifie une date nue, au format AAAA-MM-JJ.
 *
 * @param date la chaine, deja validee au format par le DTO
 * @param champ le nom du champ, pour le message
 * @throws {BadRequestException} date inexistante ou anterieure a `DATE_MIN`
 */
export function verifierDateNue(date: string, champ: string): void {
  verifierDateCalendaire(date, champ);

  if (Number.isNaN(new Date(`${date}T00:00:00Z`).getTime())) {
    throw new BadRequestException(`${champ} : la date « ${date} » n'existe pas.`);
  }

  // Comparaison de chaines volontaire : le format AAAA-MM-JJ est
  // lexicographiquement ordonne, donc la comparaison est exacte, et elle ne
  // construit aucune Date - donc aucun fuseau ne s'en mele.
  if (date < DATE_MIN) {
    throw new BadRequestException(`${champ} : la date « ${date} » est anterieure au ${DATE_MIN}.`);
  }
}

/**
 * Verifie un instant ISO-8601 recu du client.
 *
 * @param brut la chaine, deja validee au format par le DTO
 * @param champ le nom du champ, pour le message
 * @param options `futurAutorise` pour les bornes d'une recherche ; `motifFutur`
 *   pour expliquer au client pourquoi le futur est refuse ici
 * @returns l'instant analyse
 * @throws {BadRequestException} instant inexistant, trop ancien, ou futur
 */
export function verifierInstant(
  brut: string,
  champ: string,
  options?: { futurAutorise?: boolean; motifFutur?: string },
): Date {
  verifierDateCalendaire(brut, champ);

  const analyse = new Date(brut);

  if (Number.isNaN(analyse.getTime())) {
    throw new BadRequestException(`${champ} : l'instant « ${brut} » n'existe pas.`);
  }

  if (analyse.getTime() < Date.parse(`${DATE_MIN}T00:00:00Z`)) {
    throw new BadRequestException(`${champ} : l'instant « ${brut} » est anterieur au ${DATE_MIN}.`);
  }

  if (options?.futurAutorise !== true) {
    const limite = Date.now() + TOLERANCE_FUTUR_MINUTES * 60_000;

    if (analyse.getTime() > limite) {
      const motif = options?.motifFutur ?? 'Il ne peut pas etre dans le futur.';
      throw new BadRequestException(`${champ} : l'instant « ${brut} » est dans le futur. ${motif}`);
    }
  }

  return analyse;
}

/**
 * Le jour UTC en cours, au format AAAA-MM-JJ.
 *
 * `toISOString` rend toujours de l'UTC, quelle que soit la configuration de la
 * machine. C'est exactement ce qu'il faut ici : le decoupage journalier du
 * projet est en UTC, et il ne doit pas dependre du fuseau du serveur. Voir
 * `modules/tracking/jour.ts`.
 */
export const jourUtcAujourdHui = (): string => new Date().toISOString().slice(0, 10);

/** Le jour UTC decale de `jours`, au format AAAA-MM-JJ. */
export const jourUtcDecale = (jours: number): string =>
  new Date(Date.now() + jours * 86_400_000).toISOString().slice(0, 10);

/**
 * Nombre de journees d'une periode, bornes incluses.
 *
 * Les deux dates sont converties en instants UTC a minuit, donc la soustraction
 * ne rencontre aucun changement d'heure : un passage a l'heure d'ete rendrait
 * une journee de 23 heures et un arrondi faux.
 */
export function compterJours(de: string, a: string): number {
  const debut = Date.parse(`${de}T00:00:00Z`);
  const fin = Date.parse(`${a}T00:00:00Z`);
  return Math.round((fin - debut) / 86_400_000) + 1;
}
