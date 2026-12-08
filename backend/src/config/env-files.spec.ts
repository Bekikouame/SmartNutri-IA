import { DEFAULT_ENV_FILES, TEST_ENV_FILE, resolveEnvFilePaths } from './env-files.js';

/**
 * Tests de la selection du fichier d'environnement.
 *
 * POURQUOI CES TESTS EXISTENT
 * Un defaut REEL a ete constate a l'etape 2 : avec une liste de priorite
 * fixe `['.env.test', '.env.local', '.env']`, le fichier `.env.test` etait
 * charge en permanence des lors qu'il existait. L'application de
 * developpement demarrait donc sur `smartnutri_test`, la base que la suite
 * de tests efface, et les commandes de migration visaient la mauvaise base.
 * Le tout sans aucune erreur visible.
 *
 * Ces tests verrouillent la regle : `.env.test` n'est accessible QUE sous
 * NODE_ENV=test.
 */
describe('resolveEnvFilePaths', () => {
  describe('environnement de test', () => {
    it('charge uniquement .env.test', () => {
      expect(resolveEnvFilePaths('test')).toEqual([TEST_ENV_FILE]);
    });

    it("n'expose aucun autre fichier en test", () => {
      // Si `.env` etait aussi consulte, une variable oubliee dans
      // `.env.test` serait silencieusement reprise de l'environnement de
      // developpement.
      expect(resolveEnvFilePaths('test')).toHaveLength(1);
    });
  });

  describe('NON-REGRESSION : hors test, .env.test est inaccessible', () => {
    it.each(['development', 'production', 'staging', '', undefined])(
      'NODE_ENV=%p ne charge jamais .env.test',
      (nodeEnv) => {
        expect(resolveEnvFilePaths(nodeEnv)).not.toContain(TEST_ENV_FILE);
      },
    );

    it('traite une valeur approchante comme non-test', () => {
      // La comparaison est stricte : « testing » ou « TEST » ne doivent pas
      // ouvrir l'acces au fichier de test.
      for (const nodeEnv of ['testing', 'TEST', 'Test', ' test']) {
        expect(resolveEnvFilePaths(nodeEnv)).not.toContain(TEST_ENV_FILE);
      }
    });
  });

  describe('environnement courant', () => {
    it('consulte .env.local avant .env', () => {
      // L'ordre permet une surcharge locale non versionnee par-dessus le
      // fichier partage.
      expect(resolveEnvFilePaths('development')).toEqual([...DEFAULT_ENV_FILES]);
      expect(resolveEnvFilePaths('development')).toEqual(['.env.local', '.env']);
    });

    it('applique la meme liste lorsque NODE_ENV est absent', () => {
      expect(resolveEnvFilePaths(undefined)).toEqual([...DEFAULT_ENV_FILES]);
    });

    it('renvoie une copie modifiable, et non la constante partagee', () => {
      const premier = resolveEnvFilePaths('development');
      premier.push('.env.parasite');

      expect(resolveEnvFilePaths('development')).toEqual(['.env.local', '.env']);
    });
  });
});
