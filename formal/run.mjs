#!/usr/bin/env node
// Ejecuta los modelos TLA-ts por módulo con límites de tiempo, memoria y trabajadores.
//   node formal/run.mjs                 → auditoría general (todos los módulos)
//   node formal/run.mjs inventory sales → solo esos módulos
//   node formal/run.mjs inventory/lots  → un modelo
// Variables: FORMAL_TIMEOUT_S (300), FORMAL_MEMORY_MB (2048), FORMAL_WORKERS (1; con más de uno tla 0.0.24 rechaza estados con bigint).
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const models = join(root, 'models')
const timeoutS = Number(process.env.FORMAL_TIMEOUT_S ?? 300)
const memoryMb = Number(process.env.FORMAL_MEMORY_MB ?? 2048)
const workers = String(process.env.FORMAL_WORKERS ?? 1)
const MIN_NODE = 24 // tla 0.0.24 falla con localeCompare en Node 22 (el dominio lo usa).

const nodeBinary = () => {
  if (Number(process.versions.node.split('.')[0]) >= MIN_NODE) return process.execPath
  const versions = join(homedir(), '.nvm/versions/node')
  const candidates = existsSync(versions)
    ? readdirSync(versions).filter(name => Number(name.slice(1).split('.')[0]) >= MIN_NODE).sort((a, b) => Number(b.slice(1).split('.')[0]) - Number(a.slice(1).split('.')[0]))
    : []
  if (candidates.length === 0) {
    console.error(`La verificación formal necesita Node ${MIN_NODE} o superior (actual ${process.versions.node}).`)
    process.exit(2)
  }
  return join(versions, candidates[0], 'bin/node')
}

const discover = () => readdirSync(models, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .flatMap(entry => readdirSync(join(models, entry.name)).filter(file => file.endsWith('.tla.ts')).map(file => `${entry.name}/${file.replace('.tla.ts', '')}`))
  .sort()

const all = discover()
const filters = process.argv.slice(2)
const selected = filters.length === 0 ? all : all.filter(name => filters.some(filter => name === filter || name.startsWith(`${filter}/`)))
if (selected.length === 0) {
  console.error(`Sin modelos para: ${filters.join(', ')}. Disponibles:\n  ${all.join('\n  ')}`)
  process.exit(2)
}

const node = nodeBinary()
const cli = join(root, 'node_modules/tla/dist/cli.js')
const results = []
for (const name of selected) {
  const file = join(models, `${name}.tla.ts`)
  const started = Date.now()
  const run = spawnSync(node, [
    `--max-old-space-size=${memoryMb}`, '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--disable-warning=ExperimentalWarning',
    '--import', join(root, 'resolve-hooks.mjs'), cli, file, '-noTE', '-workers', workers
  ], { cwd: root, encoding: 'utf8', timeout: timeoutS * 1000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 })
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
  const states = /(\d+) states generated, (\d+) distinct states found, (\d+) states left on queue/.exec(output)
  const depth = /depth of the complete state graph search is (\d+)/.exec(output)
  const timedOut = run.error?.code === 'ETIMEDOUT' || run.signal === 'SIGKILL'
  const violation = /Error: (Invariant|Temporal property|Action property) (\S+) (is|was) violated/.exec(output)
  // Lo que el verificador omite o estrecha no queda cubierto: se muestra siempre.
  const notes = output.split('\n').filter(line => /^tla-ts (skips|skipped|narrows|narrowed|can't|cannot)/i.test(line) || /\bskip(s|ped)?\b.*\bexport/i.test(line))
  const status = timedOut ? 'TIMEOUT' : run.status === 0 ? 'OK' : violation ? 'VIOLATION' : 'ERROR'
  results.push({
    model: name, status, exit: run.status, violated: violation?.[2] ?? null,
    generated: states ? Number(states[1]) : null, distinct: states ? Number(states[2]) : null, queued: states ? Number(states[3]) : null,
    depth: depth ? Number(depth[1]) : null, seconds: Number(((Date.now() - started) / 1000).toFixed(1)), notes
  })
  const last = results.at(-1)
  console.log(`${status.padEnd(9)} ${name.padEnd(34)} estados ${String(last.distinct ?? '-').padStart(8)}  prof. ${String(last.depth ?? '-').padStart(3)}  ${last.seconds}s${violation ? `  ← ${violation[2]}` : ''}`)
  for (const note of notes) console.log(`          nota: ${note}`)
  if (status !== 'OK') {
    const from = output.indexOf('Error:')
    console.log(output.slice(from >= 0 ? from : Math.max(0, output.length - 3000)).split('\n').slice(0, 120).map(line => `    ${line.length > 400 ? `${line.slice(0, 400)}… [${line.length} caracteres]` : line}`).join('\n'))
  }
}

mkdirSync(join(root, 'reports'), { recursive: true })
writeFileSync(join(root, 'reports/last-run.json'), `${JSON.stringify({ at: new Date().toISOString(), node, timeoutS, memoryMb, workers, results }, null, 2)}\n`)
const failed = results.filter(result => result.status !== 'OK')
console.log(`\n${results.length - failed.length}/${results.length} modelos sin violación. Informe: ${relative(process.cwd(), join(root, 'reports/last-run.json'))}`)
process.exit(failed.length === 0 ? 0 : 1)
