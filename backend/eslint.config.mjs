// @ts-check
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';

/**
 * Configuration ESLint « flat config » du backend SmartNutri AI.
 *
 * Choix notables :
 * - `no-floating-promises` est une ERREUR et non un avertissement : une
 *   promesse non attendue dans un service NestJS provoque des ecritures
 *   silencieusement perdues et des transactions non terminees.
 * - `no-explicit-any` est une erreur : la consigne impose des types stricts.
 */
export default tseslint.config(
  {
    ignores: ['dist/**', 'coverage*/**', 'node_modules/**', 'eslint.config.mjs'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/explicit-member-accessibility': [
        'error',
        { accessibility: 'explicit', overrides: { constructors: 'no-public' } },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    // Les tests manipulent volontairement des objets partiels et des mocks.
    files: ['**/*.spec.ts', 'test/**/*.ts'],
    rules: {
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
    },
  },
);
