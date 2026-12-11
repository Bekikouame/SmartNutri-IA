import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { argv, exit, stdout } from 'node:process';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module.js';
import {
  type CatalogueAImporter,
  CatalogueImportService,
} from '../modules/food/catalogue-import.service.js';

/**
 * Commande d'import du catalogue alimentaire.
 *
 *   npm run catalogue:import -- chemin/vers/catalogue.json
 *   NODE_ENV=test npm run catalogue:import -- chemin/vers/catalogue.json
 *
 * ## POURQUOI UNE COMMANDE ET NON UNE ROUTE
 *
 * `food_categories` et `food_items` sont partagees par tous les utilisateurs,
 * et le projet n'a pas de systeme de role. Une route d'ecriture ouverte a tout
 * compte authentifie laisserait n'importe qui modifier les valeurs
 * nutritionnelles pour tout le monde. Une commande exige un acces au serveur :
 * c'est le controle d'acces le plus simple et le plus solide disponible tant
 * que la question du role n'est pas tranchee. Voir D-017.
 *
 * ## CE FICHIER NE CONTIENT AUCUNE DONNEE NUTRITIONNELLE
 *
 * Il lit un fichier fourni. Embarquer un catalogue pre-rempli de valeurs
 * plausibles mais inventees reviendrait a presenter des donnees fabriquees
 * comme des donnees de reference, dans une application de sante.
 *
 * Format attendu : voir `catalogue-exemple.json`.
 */
async function principal(): Promise<void> {
  // `argv[2]` : node, le script, puis le premier argument.
  const chemin = argv[2];

  if (chemin === undefined) {
    stdout.write(
      'Usage : npm run catalogue:import -- <fichier.json>\n' +
        'Format attendu : voir backend/catalogue-exemple.json\n',
    );
    exit(1);
  }

  const absolu = resolve(chemin);
  const brut = await readFile(absolu, 'utf8');

  let catalogue: CatalogueAImporter;
  try {
    catalogue = JSON.parse(brut) as CatalogueAImporter;
  } catch (erreur: unknown) {
    stdout.write(`Le fichier « ${absolu} » n'est pas un JSON valide.\n`);
    throw erreur;
  }

  if (!Array.isArray(catalogue.categories) || !Array.isArray(catalogue.items)) {
    // Verification minimale faite ICI et non dans le service : un fichier mal
    // forme doit etre refuse avant d'ouvrir une connexion a la base.
    stdout.write(
      'Le fichier doit contenir deux tableaux : « categories » et « items ».\n' +
        'Format attendu : voir backend/catalogue-exemple.json\n',
    );
    exit(1);
  }

  // `NestFactory.createApplicationContext` et non `create` : aucun serveur HTTP
  // n'est demarre, seuls les fournisseurs sont instancies.
  const contexte = await NestFactory.createApplicationContext(AppModule, {
    logger: ['log', 'error', 'warn'],
  });

  try {
    const service = contexte.get(CatalogueImportService);
    const resultat = await service.importer(catalogue);

    stdout.write(
      `\nImport termine.\n` +
        `  categories creees     : ${String(resultat.categoriesCreees)}\n` +
        `  categories existantes : ${String(resultat.categoriesExistantes)}\n` +
        `  aliments crees        : ${String(resultat.alimentsCrees)}\n` +
        `  aliments mis a jour   : ${String(resultat.alimentsMisAJour)}\n`,
    );
  } finally {
    // Toujours fermer, meme en cas d'echec : sinon le processus reste suspendu
    // sur les connexions PostgreSQL ouvertes.
    await contexte.close();
  }
}

await principal();
