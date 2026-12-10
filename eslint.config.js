// eslint.config.js
import eslintJs from '@eslint/js';
import tseslint from 'typescript-eslint';
import importPlugin from 'eslint-plugin-import';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import jestPlugin from 'eslint-plugin-jest';
import prettierPlugin from 'eslint-plugin-prettier';
import eslintConfigPrettier from 'eslint-config-prettier';
import unicorn from 'eslint-plugin-unicorn';
import globals from 'globals';

export default [
  {
    ignores: [
      'dist/**',
      '**/dist/**',
      'build/**',
      'coverage/**',
      '.history',
      'packages/graphqlPlugins/gql-codegen-smart-enum/examples/generated/**',
      // Verbatim plugin output; plugin.test.ts asserts it matches byte-for-byte.
      'packages/graphqlPlugins/gql-codegen-smart-enum/test/fixtures/literalPropsEnums.ts',
      'packages/graphqlPlugins/gql-codegen-smart-enum-type-policies/examples/generated/**',
      'eslint.config.js',
      'jest.config.js',
      'jest.config.cjs',
    ],
  },

  eslintJs.configs.recommended,

  ...tseslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,

  // add unicorn's recommended ruleset
  unicorn.configs['recommended'],

  {
    files: ['**/*.{ts,tsx,js,jsx}'],
    languageOptions: {
      parserOptions: {
        project: [
          './packages/core/tsconfig.json',
          './packages/knex/tsconfig.json',
          './packages/graphqlPlugins/gql-codegen-smart-enum/tsconfig.json',
          './packages/graphqlPlugins/gql-codegen-smart-enum/tsconfig.tests.json',
          './packages/graphqlPlugins/gql-codegen-smart-enum-type-policies/tsconfig.json',
          './packages/graphqlPlugins/gql-codegen-smart-enum-type-policies/tsconfig.tests.json',
        ],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      import: importPlugin,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      'jsx-a11y': jsxA11y,
      jest: jestPlugin,
      prettier: prettierPlugin,
    },
    rules: {
      // TS idioms
      '@typescript-eslint/consistent-type-definitions': ['error', 'type'],
      '@typescript-eslint/no-explicit-any': 'warn',

      // Imports & a11y
      'import/order': ['warn', { 'newlines-between': 'always' }],
      'jsx-a11y/alt-text': 'warn',

      // Unicorn tweaks (their recommended config is strict)
      'unicorn/prevent-abbreviations': 'off', // too noisy for many projects
      'unicorn/filename-case': 'off', // if you don’t want to enforce kebab/pascal
      'unicorn/no-array-reduce': 'off',
      'unicorn/prefer-object-from-entries': 'off',

      // Prettier
      'prettier/prettier': 'warn',
    },
  },

  {
    files: [
      'packages/graphqlPlugins/gql-codegen-smart-enum-type-policies/src/index.ts',
    ],
    rules: {
      'unicorn/prefer-single-call': 'off',
    },
  },

  {
    files: ['**/*.{test,spec}.{ts,tsx,js,jsx}'],
    languageOptions: {
      globals: { ...globals.jest },
    },
    rules: {
      'jest/no-disabled-tests': 'warn',
      'jest/no-focused-tests': 'error',
      // Relax TypeScript rules for test files
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unnecessary-type-assertion': 'warn',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      'prettier/prettier': 'error',
    },
  },

  eslintConfigPrettier,
];
