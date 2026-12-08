import { PrimaryColumn } from 'typeorm';

/**
 * Cle primaire commune aux 20 tables : `uuid NOT NULL DEFAULT uuidv7()`.
 *
 * Trois raisons a ce choix, toutes verifiees sur PostgreSQL 18.7 a l'etape 3 :
 *
 * 1. **Non enumerable.** Un identifiant sequentiel permet a un utilisateur de
 *    deviner les identifiants voisins ; combine a une faille d'autorisation,
 *    il transforme une erreur en fuite de donnees de sante.
 * 2. **Chronologique.** `uuidv7()` encode l'horodatage dans ses premiers bits :
 *    deux appels successifs produisent des valeurs croissantes, ce qui evite la
 *    fragmentation d'index propre a l'UUID v4. `uuid_extract_timestamp()`
 *    permet meme de relire la date de creation.
 * 3. **Genere par la base.** `uuidv7()` est une fonction native de
 *    PostgreSQL 18 : aucune bibliotheque npm, une seule source de generation.
 *    Un `INSERT` ecrit a la main produit donc le meme format que l'application.
 *
 * `@PrimaryGeneratedColumn('uuid')` de TypeORM n'est volontairement pas
 * utilise : il impose `gen_random_uuid()`, c'est-a-dire de l'UUID v4, et perd
 * les proprietes 2 et 3.
 */
export function PrimaryUuidColumn(): PropertyDecorator {
  return PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' });
}
