import { Logger } from '@nestjs/common';
import { jest } from '@jest/globals';
import type { Repository } from 'typeorm';

import { DailySummariesService } from './daily-summaries.service.js';
import type { DailySummary } from './entities/daily-summary.entity.js';

/**
 * Le filet de securite du recalcul.
 *
 * ## POURQUOI CE FICHIER EXISTE
 *
 * Mesure de couverture : la branche qui rattrape l'echec d'un recalcul
 * n'etait atteinte par AUCUN test, ni unitaire ni de bout en bout. C'est
 * normal - elle ne se declenche que si la base devient indisponible entre
 * l'ecriture de l'utilisateur et le recalcul de sa journee, ce qu'une suite de
 * tests ne provoque pas.
 *
 * Mais un filet de securite jamais eprouve n'est pas un filet de securite :
 * c'est une intention. Meme constat qu'a l'etape 10 pour les gardes des regles
 * de recommandation.
 *
 * ## CE QUE LA BRANCHE DOIT GARANTIR
 *
 * Quand elle s'execute, l'ecriture de l'appelant est **deja validee** : la
 * prise d'eau est enregistree, le repas est confirme. Propager l'echec
 * rendrait un 500 pour une operation reussie, et le client referait sa saisie -
 * creant un vrai doublon par peur d'un faux.
 */
describe('DailySummariesService — le recalcul tolerant', () => {
  const UTILISATEUR = '01a25ed6-3e10-78c6-966f-2054e27fcd78';

  /**
   * Un depot dont la transaction echoue toujours.
   *
   * Seul `manager.transaction` est fourni : c'est tout ce que `recalculate`
   * utilise. Un faux depot complet donnerait l'illusion de tester plus.
   */
  function depotEnPanne(cause: unknown): Repository<DailySummary> {
    return {
      manager: {
        // Le rejet porte volontairement une valeur quelconque : l'un des
        // tests passe une chaine nue, pour eprouver la branche ou
        // `erreur instanceof Error` est faux.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        transaction: (): Promise<never> => Promise.reject(cause),
      },
    } as unknown as Repository<DailySummary>;
  }

  let incidents: { message: string; pile?: string }[];

  beforeEach(() => {
    incidents = [];
    jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation((message: unknown, pile?: unknown): void => {
        incidents.push({ message: String(message), pile: pile as string | undefined });
      });
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('NE PROPAGE PAS l’echec : l’ecriture de l’appelant est deja validee', async () => {
    const service = new DailySummariesService(depotEnPanne(new Error('base indisponible')));

    await expect(
      service.recalculerJoursSansEchouer(UTILISATEUR, ['2026-12-10']),
    ).resolves.toBeUndefined();
  });

  it('journalise l’incident en ERREUR, avec les journees et la pile', async () => {
    // Sans journal, un resume perime resterait perime sans que personne ne le
    // sache.
    const service = new DailySummariesService(depotEnPanne(new Error('base indisponible')));

    await service.recalculerJoursSansEchouer(UTILISATEUR, ['2026-12-09', '2026-12-10']);

    expect(incidents).toHaveLength(1);
    expect(incidents[0]?.message).toContain('2026-12-09');
    expect(incidents[0]?.message).toContain('2026-12-10');
    expect(incidents[0]?.pile).toContain('base indisponible');
  });

  it('dit que la SAISIE est conservee et que le resume est reparable', async () => {
    // Le message doit permettre de decider quoi faire. « Erreur de recalcul »
    // ne le permettrait pas.
    const service = new DailySummariesService(depotEnPanne(new Error('panne')));

    await service.recalculerJoursSansEchouer(UTILISATEUR, ['2026-12-10']);

    expect(incidents[0]?.message).toContain('saisie est conservee');
    expect(incidents[0]?.message).toContain('perime');
  });

  it('tient meme si l’echec n’est pas une Error', async () => {
    // `erreur instanceof Error` est faux ici : la branche doit survivre.
    const service = new DailySummariesService(depotEnPanne('une chaine nue'));

    await expect(
      service.recalculerJoursSansEchouer(UTILISATEUR, ['2026-12-10']),
    ).resolves.toBeUndefined();
    expect(incidents[0]?.pile).toBeUndefined();
  });

  it('PROPAGE l’echec quand le recalcul est demande EXPLICITEMENT', async () => {
    // La route de recalcul, elle, doit echouer franchement : son appelant n'a
    // rien ecrit d'autre, et un succes silencieux lui ferait croire que ses
    // resumes sont a jour. Les deux comportements coexistent a bon droit.
    const service = new DailySummariesService(depotEnPanne(new Error('base indisponible')));

    await expect(service.recalculate(UTILISATEUR, { from: '2026-12-10' })).rejects.toThrow(
      'base indisponible',
    );
  });

  it('ne recalcule qu’UNE FOIS une journee donnee deux fois', async () => {
    // Un deplacement d'instant qui ne change pas de journee passe deux fois la
    // meme date. Le `Set` evite un second recalcul inutile - et, pour une
    // journee devenue vide, une seconde suppression qui ne trouverait rien.
    let appels = 0;
    const depot = {
      manager: {
        transaction: (): Promise<never> => {
          appels += 1;
          return Promise.reject(new Error('panne'));
        },
      },
    } as unknown as Repository<DailySummary>;

    await new DailySummariesService(depot).recalculerJoursSansEchouer(UTILISATEUR, [
      '2026-12-10',
      '2026-12-10',
    ]);

    expect(appels).toBe(1);
  });
});
