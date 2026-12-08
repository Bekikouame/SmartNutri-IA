import { SchemaInitial1796702265124 } from './migrations/1796702265124-SchemaInitial.js';

/**
 * Les migrations du projet, dans l'ordre d'application.
 *
 * Liste explicite pour les memes raisons que `entities.ts` : un glob visant
 * `dist/**.js` fonctionne pour la CLI, qui tourne sur le build, mais renvoie
 * une liste VIDE quand les tests tournent sur les sources. Un test verifiant
 * qu'« aucune migration n'est en attente » passerait alors sans rien prouver,
 * puisqu'il comparerait une liste vide a une liste vide.
 *
 * L'ordre est celui des horodatages, et TypeORM l'applique dans cet ordre.
 */
export const MIGRATIONS = [SchemaInitial1796702265124] as const;
