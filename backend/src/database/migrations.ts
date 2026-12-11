import { SchemaInitial1796702265124 } from './migrations/1796702265124-SchemaInitial.js';
import { RefreshTokens1796704670928 } from './migrations/1796704670928-RefreshTokens.js';
import { CatalogueRecherche1796720487110 } from './migrations/1796720487110-CatalogueRecherche.js';
import { Allergenes1796908432574 } from './migrations/1796908432574-Allergenes.js';
import { FibreFacultative1796980327436 } from './migrations/1796980327436-FibreFacultative.js';
import { SuiviEtActivites1797006234830 } from './migrations/1797006234830-SuiviEtActivites.js';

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
export const MIGRATIONS = [
  SchemaInitial1796702265124,
  RefreshTokens1796704670928,
  CatalogueRecherche1796720487110,
  Allergenes1796908432574,
  FibreFacultative1796980327436,
  SuiviEtActivites1797006234830,
] as const;
