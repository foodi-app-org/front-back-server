/* eslint-disable no-console */
/**
 * Aislamiento de los benchmarks. Debe requerirse en la PRIMERA línea del script, antes de cualquier módulo de la app.
 *
 *   POS_BENCH_ROOT=/ruta/autorizada node scripts/bench/<script> --db /ruta/autorizada/base.sqlite
 *
 * - Exige POS_BENCH_ROOT (directorio autorizado) y que `--db` / `--data-dir` estén dentro; si no, sale con código 2
 *   ANTES de abrir o crear SQLite.
 * - Vacía el entorno salvo una lista mínima: el .env del desarrollador, credenciales y URLs de servicios externos
 *   no llegan al proceso ni a sus hijos. No se carga el .env (POS_SKIP_DOTENV).
 * - La base por defecto de la app (sequelize.connect) queda en un directorio exclusivo dentro del autorizado;
 *   sequelize.connect rechaza cualquier otra ruta (POS_DB_ISOLATION_ROOT).
 */
const fs = require('fs')
const os = require('os')
const path = require('path')

const KEEP = /^(PATH|HOME|TMPDIR|LANG|LC_[A-Z]+|TZ|NODE_OPTIONS|TS_NODE_[A-Z_]+|POS_BENCH_ROOT|POS_BENCH_ISOLATED|POS_SKIP_DOTENV|POS_DB_ISOLATION_ROOT|DIALECT_DB|PATH_EXTERNAL_OS)$/

const fail = (message) => {
  console.error(`[bench-isolate] ${message}`)
  process.exit(2)
}

const inside = (root, target) => {
  const relative = path.relative(path.resolve(root), path.resolve(target))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined }

/** @param {{ requireDb?: boolean, dataDirArg?: boolean }} options */
function isolate (options = {}) {
  if (process.env.POS_BENCH_ISOLATED === 'true') return { root: process.env.POS_DB_ISOLATION_ROOT, dataDir: null, db: arg('db') ?? null }
  const root = process.env.POS_BENCH_ROOT
  if (!root) fail('Define POS_BENCH_ROOT con el directorio autorizado para las bases sintéticas.')
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) fail(`POS_BENCH_ROOT no existe: ${root}`)
  const db = arg('db')
  if (options.requireDb && !db) fail('Falta --db con la base sintética explícita.')
  if (db && !inside(root, db)) fail(`--db (${db}) está fuera de POS_BENCH_ROOT (${root}). No se abrió nada.`)
  const dataDir = options.dataDirArg ? arg('data-dir') : undefined
  if (options.dataDirArg && !dataDir) fail('Falta --data-dir con el directorio de la base sintética (database.sqlite).')
  if (dataDir && !inside(root, dataDir)) fail(`--data-dir (${dataDir}) está fuera de POS_BENCH_ROOT (${root}). No se abrió nada.`)

  for (const key of Object.keys(process.env)) if (!KEEP.test(key)) delete process.env[key]
  const own = dataDir ?? fs.mkdtempSync(path.join(root, 'pos-bench-'))
  Object.assign(process.env, {
    POS_BENCH_ISOLATED: 'true',
    POS_SKIP_DOTENV: 'true',
    POS_DB_ISOLATION_ROOT: path.resolve(root),
    DIALECT_DB: 'sqlite',
    // os.tmpdir() (tenant-sandbox) también queda dentro del directorio autorizado.
    TMPDIR: path.resolve(own),
    PATH_EXTERNAL_OS: path.relative(os.homedir(), path.resolve(own))
  })
  return { root: path.resolve(root), dataDir: path.resolve(own), db: db ? path.resolve(db) : null }
}

module.exports = { isolate, inside }
