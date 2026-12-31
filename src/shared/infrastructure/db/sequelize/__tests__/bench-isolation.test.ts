/** @jest-environment node */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Los benchmarks no pueden abrir ni crear una base fuera de POS_BENCH_ROOT ni heredar el entorno del desarrollador.
 * Se ejecuta el script REAL con una ruta señuelo y se verifica que no se creó.
 */
const repo = path.resolve(__dirname, '../../../../../..')

jest.setTimeout(120_000)
const run = (script: string, args: string[], env: Record<string, string>) => spawnSync(process.execPath, [path.join(repo, 'scripts/bench', script), ...args], {
  cwd: repo, encoding: 'utf8', env: { PATH: String(process.env.PATH), HOME: os.homedir(), ...env }
})

describe('aislamiento de benchmarks', () => {
  const allowed = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-bench-allowed-'))
  const decoy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pos-bench-decoy-')), 'comercio.sqlite')

  it('sin POS_BENCH_ROOT el script sale con código 2', () => {
    const result = run('dashboard-metrics.js', ['--db', path.join(allowed, 'x.sqlite')], {})

    expect(result.status).toBe(2)
    expect(result.stderr).toContain('POS_BENCH_ROOT')
  })

  it.each(['dashboard-metrics.js', 'sale-cost.js', 'quarters.js', 'lean.js', 'generate.js', 'run.js'])('%s con --db fuera de la raíz: sale antes de abrir; el señuelo no existe', (script) => {
    const result = run(script, ['--db', decoy], { POS_BENCH_ROOT: allowed, SECRET_TOKEN: 'no-debe-llegar' })

    expect(result.status).toBe(2)
    expect(result.stderr).toContain('fuera de POS_BENCH_ROOT')
    expect(fs.existsSync(decoy)).toBe(false)
    expect(result.stdout).not.toContain('DB Path')
  })
})
