import { SetMetadata, type CustomDecorator } from '@nestjs/common';

import { IS_PUBLIC_ROUTE } from '../auth.constants.js';

/**
 * Marque une route comme accessible sans authentification.
 *
 * ## Pourquoi un decorateur d'EXEMPTION, et non de protection
 *
 * `JwtAuthGuard` est enregistre globalement : **toute** route est protegee par
 * defaut, et ce decorateur est le seul moyen de s'en exempter.
 *
 * Le choix inverse - un `@Protected()` a poser sur chaque route - est
 * tentant parce qu'il est plus explicite a la lecture. Il est pourtant moins
 * sur : la consequence d'un oubli n'est pas la meme.
 *
 *  - Oublier `@Public()` : la route repond 401. Le defaut se voit au premier
 *    appel, et personne n'est expose.
 *  - Oublier `@Protected()` : la route est ouverte. Rien ne le signale, et
 *    elle peut rester ainsi jusqu'a ce que quelqu'un la trouve.
 *
 * Un oubli doit couter une erreur visible, jamais une fuite silencieuse.
 */
export function Public(): CustomDecorator<string> {
  return SetMetadata(IS_PUBLIC_ROUTE, true);
}
