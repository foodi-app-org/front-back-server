// Type-aware check kept apart from .eslintrc.js (legacy format, not loaded by
// ESLint 9). An un-awaited promise that rejects is an unhandledRejection.
import tsPlugin from '@typescript-eslint/eslint-plugin'
import tsParser from '@typescript-eslint/parser'

export default [
  { ignores: ['**/*.js', 'build/**', 'dist/**'] },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/**/*.test.ts', 'src/**/__tests__/**', 'src/generated/**'],
    languageOptions: {
      parser: tsParser,
      parserOptions: { project: './tsconfig.json', tsconfigRootDir: import.meta.dirname }
    },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    plugins: { '@typescript-eslint': tsPlugin },
    rules: {
      '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: true }]
    }
  }
]
