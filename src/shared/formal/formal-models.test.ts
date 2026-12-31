/** @jest-environment node */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Verificación formal (TLA-ts) dentro de jest. Opcional: `npm run test:formal` (FORMAL_VERIFY=1). Requiere
 * `npm run formal:install` y Node 24 o superior disponible (el ejecutor lo busca en nvm). Sin la variable se omite
 * para no alargar la suite habitual. Detalle en docs/audits/FORMAL-VERIFICATION-TLA.md.
 */
const root = join(__dirname, '../../..')
const enabled = process.env.FORMAL_VERIFY === '1'

describe('modelos formales del POS', () => {
  (enabled ? it : it.skip)('ningún modelo viola sus invariantes', () => {
    expect(existsSync(join(root, 'formal/node_modules/tla/package.json'))).toBe(true)
    const run = spawnSync(process.execPath, [join(root, 'formal/run.mjs')], { cwd: root, encoding: 'utf8', timeout: 15 * 60_000 })
    const report = JSON.parse(readFileSync(join(root, 'formal/reports/last-run.json'), 'utf8')) as { results: Array<{ model: string, status: string, violated: string | null, distinct: number | null }> }

    expect(report.results.filter(result => result.status !== 'OK').map(result => `${result.model}: ${result.status} ${result.violated ?? ''}`)).toEqual([])
    expect(report.results.length).toBeGreaterThan(0)
    expect(report.results.every(result => (result.distinct ?? 0) > 0)).toBe(true)
    expect(run.status).toBe(0)
  }, 16 * 60_000)
})
