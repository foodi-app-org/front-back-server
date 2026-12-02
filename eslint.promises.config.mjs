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
  },
  // R9.09 (MON-3): archivos de dinero sin parseFloat/toFixed; usar el motor (exact-cart-totals).
  {
    files: [
      'src/modules/pos_print_core/domain/services/receipt-totals.ts',
      'src/modules/pos_print_core/application/*totals*.ts',
      'src/modules/status_order/application/order-total.ts'
    ],
    ignores: ['src/**/*.test.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: "CallExpression[callee.name='parseFloat']", message: 'Dinero: usa el motor (exact-cart-totals), no parseFloat.' },
        { selector: "CallExpression[callee.property.name='parseFloat']", message: 'Dinero: usa el motor (exact-cart-totals), no parseFloat.' },
        { selector: "CallExpression[callee.property.name='toFixed']", message: 'Dinero: usa formatMinor/moneyNumber del motor, no toFixed.' }
      ]
    }
  }
]
