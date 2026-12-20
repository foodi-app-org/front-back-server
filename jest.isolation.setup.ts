/**
 * Aislamiento de TODAS las pruebas (setupFiles): corre antes de cargar cualquier módulo de la suite.
 * - No se carga el .env del desarrollador (POS_SKIP_DOTENV).
 * - Directorio autorizado = temporal del sistema; la base SQLite por defecto vive en un directorio exclusivo del
 *   proceso de Jest. tenant-sandbox crea su propio temporal dentro del mismo directorio autorizado.
 * - Una ruta fuera del directorio autorizado hace fallar la conexión antes de crear o abrir nada (db-isolation.ts).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(os.tmpdir())
process.env.POS_SKIP_DOTENV = 'true'
process.env.POS_DB_ISOLATION_ROOT = root
if (!process.env.POS_JEST_DATA_DIR) {
  process.env.POS_JEST_DATA_DIR = fs.mkdtempSync(path.join(root, 'pos-jest-'))
}
process.env.PATH_EXTERNAL_OS = path.relative(os.homedir(), process.env.POS_JEST_DATA_DIR)
process.env.DIALECT_DB = process.env.DIALECT_DB ?? 'sqlite'

// Identificadores que las migraciones de semilla leen del entorno. Valores de prueba explícitos (no del .env).
const testDefaults: Record<string, string> = {
  REGION: '0c0c0c0c-0000-4000-8000-000000000057',
  DEFAULT_CATEGORY: 'General'
}
for (const [key, value] of Object.entries(testDefaults)) process.env[key] = process.env[key] ?? value
