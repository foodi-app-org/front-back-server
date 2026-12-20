// ESLint 9 (configuración plana). Reutiliza .eslintrc.js sin cambiar ni desactivar reglas:
// FlatCompat traduce el formato heredado (extends, plugins, overrides, settings).
import { createRequire } from 'node:module'

import { FlatCompat } from '@eslint/eslintrc'
import js from '@eslint/js'

const require = createRequire(import.meta.url)
const legacy = require('./.eslintrc.js')
const compat = new FlatCompat({ baseDirectory: import.meta.dirname, recommendedConfig: js.configs.recommended })

export default [
  // Antes en .eslintignore e ignorePatterns.
  { ignores: ['build/**', 'dist/**', 'node_modules/**', 'coverage/**', '**/*.js', '**/*.mjs', '**/*.cjs'] },
  ...compat.config(legacy).map(config => ({ files: ['**/*.ts'], ...config }))
]
