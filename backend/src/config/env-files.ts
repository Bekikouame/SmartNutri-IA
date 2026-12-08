/**
 * Selection du fichier d'environnement a charger.
 *
 * POURQUOI CE FICHIER EXISTE — defaut constate et corrige a l'etape 2
 *
 * La configuration utilisait une liste de priorite FIXE :
 *     ['.env.test', '.env.local', '.env']
 * L'intention etait d'empecher une suite de tests d'atteindre la base de
 * developpement. L'effet reel etait l'inverse du besoin : des lors que le
 * fichier `.env.test` existait sur la machine, il etait charge EN
 * PERMANENCE. `npm run start:dev` demarrait donc en NODE_ENV=test, sur le
 * port 3001, Swagger desactive, et surtout connecte a `smartnutri_test` —
 * la base que la suite de tests efface. Une commande de migration visait
 * elle aussi la base de test en croyant toucher celle de developpement.
 *
 * Le defaut etait SILENCIEUX : aucune erreur, seulement un backend qui
 * travaillait sur la mauvaise base.
 *
 * Le fichier est donc choisi d'apres NODE_ENV, et non par ordre de priorite.
 * Jest definit `NODE_ENV=test` de lui-meme : les tests obtiennent
 * `.env.test` sans intervention, et rien d'autre ne l'obtient.
 */

/** Fichier d'environnement reserve aux tests. */
export const TEST_ENV_FILE = '.env.test';

/**
 * Fichiers consultes hors test, par ordre de priorite.
 * `.env.local` permet une surcharge locale non versionnee par-dessus `.env`.
 */
export const DEFAULT_ENV_FILES = ['.env.local', '.env'] as const;

/**
 * Determine les fichiers d'environnement a charger.
 *
 * @param nodeEnv valeur brute de `NODE_ENV`, possiblement absente
 * @returns la liste des fichiers a consulter, par ordre de priorite
 *
 * Une seule regle, sans exception : `NODE_ENV=test` donne `.env.test`, et
 * uniquement lui. Toute autre valeur — y compris `NODE_ENV` absent — ne voit
 * JAMAIS `.env.test`. C'est ce qui garantit qu'un demarrage de
 * developpement ne peut pas basculer en configuration de test.
 */
export function resolveEnvFilePaths(nodeEnv: string | undefined): string[] {
  if (nodeEnv === 'test') {
    return [TEST_ENV_FILE];
  }

  return [...DEFAULT_ENV_FILES];
}
