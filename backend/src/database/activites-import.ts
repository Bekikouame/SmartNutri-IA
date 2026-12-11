import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { argv, exit, stdout } from 'node:process';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module.js';
import {
  ActivitiesImportService,
  type CatalogueActivitesAImporter,
} from '../modules/activities/activities-import.service.js';

/**
 * Commande d'import du catalogue d'activites.
 *
 *   npm run activites:import -- chemin/vers/activites.json
 *   NODE_ENV=test npm run activites:import -- chemin/vers/activites.json
 *
 * ## POURQUOI UNE COMMANDE ET NON UNE ROUTE
 *
 * `activities` est partagee par tous les utilisateurs, et le projet n'a pas de
 * systeme de role. Une route d'ecriture ouverte a tout compte authentifie
 * laisserait n'importe qui changer l'intensite d'une activite - donc le calcul
 * d'estimation des calories - pour tout le monde. Voir D-017 et D-020.
 *
 * Format attendu : voir `activites-exemple.json`.
 */
async function principal(): Promise<void> {
  // `argv[2]` : node, le script, puis le premier argument.
  const chemin = argv[2];

  if (chemin === undefined) {
    stdout.write(
      'Usage : npm run activites:import -- <fichier.json>\n' +
        'Format attendu : voir backend/activites-exemple.json\n',
    );
    exit(1);
  }

  const absolu = resolve(chemin);
  const brut = await readFile(absolu, 'utf8');

  let catalogue: CatalogueActivitesAImporter;
  try {
    catalogue = JSON.parse(brut) as CatalogueActivitesAImporter;
  } catch (erreur: unknown) {
    stdout.write(`Le fichier « ${absolu} » n'est pas un JSON valide.\n`);
    throw erreur;
  }

  if (!Array.isArray(catalogue.activities)) {
    // Verification minimale faite ICI et non dans le service : un fichier mal
    // forme doit etre refuse avant d'ouvrir une connexion a la base.
    stdout.write(
      'Le fichier doit contenir un tableau « activities ».\n' +
        'Format attendu : voir backend/activites-exemple.json\n',
    );
    exit(1);
  }

  // `createApplicationContext` et non `create` : aucun serveur HTTP n'est
  // demarre, seuls les fournisseurs sont instancies.
  const contexte = await NestFactory.createApplicationContext(AppModule, {
    logger: ['log', 'error', 'warn'],
  });

  try {
    const service = contexte.get(ActivitiesImportService);
    const resultat = await service.importer(catalogue);

    stdout.write(
      `\nImport termine.\n` +
        `  activites creees      : ${String(resultat.creees)}\n` +
        `  activites mises a jour : ${String(resultat.misesAJour)}\n`,
    );
  } finally {
    // Toujours fermer, meme en cas d'echec : sinon le processus reste suspendu
    // sur les connexions PostgreSQL ouvertes.
    await contexte.close();
  }
}

await principal();
