/* eslint-disable no-console */
/**
 * Benchmark del procesador de importación masiva de productos: 1.000 y 5.000 productos nuevos solo catálogo, 1.000
 * con inventario inicial y (si el de 5.000 tarda menos de 2 minutos, o con --large) 20.000 solo catálogo.
 * Usa el stack real (migraciones de tenant, casos de uso, kardex, valoración y asientos) sobre un SQLite temporal
 * que se borra al terminar. No toca ninguna base del POS.
 *
 * Uso: node scripts/bench/product-import.js [--large] [--sizes 20000,1000]
 *   --sizes: solo esos tamaños, solo catálogo (para repetir un escenario suelto).
 * Reporta por escenario: tiempo de confirmar y de procesar, filas/seg, memoria pico (RSS) y tamaño de la base y del WAL.
 */
const { spawnSync } = require('node:child_process')
const path = require('node:path')

const root = path.resolve(__dirname, '..', '..')
const sizes = process.argv.indexOf('--sizes')
const result = spawnSync('npx', ['jest', '--runInBand', '--forceExit', '--silent', '--testMatch', '**/__bench__/product-import.bench.ts'], {
  cwd: root,
  encoding: 'utf8',
  env: {
    ...process.env,
    TEST_DB: '',
    ...(process.argv.includes('--large') ? { PRODUCT_IMPORT_BENCH_LARGE: '1' } : {}),
    ...(sizes > 0 && process.argv[sizes + 1] ? { PRODUCT_IMPORT_BENCH_SIZES: process.argv[sizes + 1] } : {})
  },
  maxBuffer: 64 * 1024 * 1024
})
const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
const lines = output.split('\n').filter(line => line.includes('[bench product-import]'))
if (lines.length) console.log(lines.join('\n'))
// Un escenario que falla no debe pasar inadvertido: se muestra el final de la salida de Jest.
if (result.status !== 0 || lines.length === 0) console.log(`\n[bench product-import] Jest terminó con estado ${result.status}:\n${output.slice(-3000)}`)
process.exit(result.status ?? 1)
