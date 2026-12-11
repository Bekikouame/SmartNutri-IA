import { stdout } from 'node:process';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module.js';
import { StorageService } from '../modules/storage/storage.service.js';

/**
 * Commande de creation du seau d'images.
 *
 *   npm run storage:init
 *   npm run storage:init:test
 *
 * ## POURQUOI UNE COMMANDE, ET NON UNE CREATION AU DEMARRAGE
 *
 * Creer un seau demande des droits d'administration sur le stockage. Les
 * accorder au processus applicatif de production serait un privilege dont il
 * n'a aucun besoin en fonctionnement : il depose, lit et supprime des objets,
 * il ne gere pas l'infrastructure. Une application qui cree son propre seau
 * est aussi une application qui peut en creer d'autres par erreur de
 * configuration.
 *
 * ## POURQUOI PAS `MINIO_DEFAULT_BUCKETS` DANS compose.yaml
 *
 * Ce mecanisme de l'image Bitnami s'appuie sur le client `mc`, qui n'est PAS
 * present dans l'image utilisee - verifie : le repertoire de donnees reste
 * vide. La variable serait donc silencieusement ignoree, et l'echec
 * n'apparaitrait qu'au premier envoi de photo. Mieux vaut une commande qui dit
 * ce qu'elle fait.
 *
 * La commande est **idempotente** : relancee, elle ne fait rien et le dit.
 */
async function principal(): Promise<void> {
  // `createApplicationContext` et non `create` : aucun serveur HTTP n'est
  // demarre, seuls les fournisseurs sont instancies.
  const contexte = await NestFactory.createApplicationContext(AppModule, {
    logger: ['log', 'error', 'warn'],
  });

  try {
    const stockage = contexte.get(StorageService);
    const cree = await stockage.creerLeSeauSiAbsent();

    stdout.write(
      cree
        ? `\nSeau « ${stockage.nomDuSeau} » cree.\n`
        : `\nSeau « ${stockage.nomDuSeau} » deja present : rien a faire.\n`,
    );
  } finally {
    // Toujours fermer : sinon le processus reste suspendu sur les connexions
    // PostgreSQL et les sockets du stockage.
    await contexte.close();
  }
}

await principal();
