import { Module } from '@nestjs/common';

import { StorageService } from './storage.service.js';

/**
 * Stockage de fichiers compatible S3.
 *
 * Module volontairement minuscule : il ne contient qu'un service, et aucune
 * route. Le stockage n'est jamais atteint directement par un client - il l'est
 * par les services de l'etape 7, qui y ajoutent le controle d'acces.
 *
 * `AppConfigModule` n'est pas importe ici : il est global, et c'est de lui que
 * vient le jeton `APP_CONFIG` dont depend `StorageService`.
 */
@Module({
  providers: [StorageService],
  exports: [StorageService],
})
export class StorageModule {}
