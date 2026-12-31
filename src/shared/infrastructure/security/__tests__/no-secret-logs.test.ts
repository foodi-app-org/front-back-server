/** @jest-environment node */
import {
 readdirSync, readFileSync, statSync
} from 'node:fs'
import { join, relative } from 'node:path'

/**
 * Regression guard (V3): socket connection params carry the Bearer token, and
 * authorization headers/refresh tokens must never reach the logs.
 */
const SRC = join(__dirname, '../../../..')
const LOG_CALL = /(console\.(log|info|debug|warn|error)|LogInfo|logger\.(info|debug|warn|error))\s*\(([^)]*)/g
const SECRET = /\b(connectionParams|authorization|refreshToken|req\.headers)\b/
// `Boolean(x)` only logs presence, never the value.
const PRESENCE_ONLY = /Boolean\([^)]*$|Boolean\([^)]*\)/g
const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)

  if (name === 'node_modules' || name === '__tests__') return []
  if (statSync(path).isDirectory()) return files(path)

  return /\.(ts|js)$/.test(name) && !/\.test\.(ts|js)$/.test(name) ? [path] : []
})

describe('Logs sin secretos', () => {
  it('ningún log recibe connectionParams, authorization, refreshToken ni req.headers', () => {
    const offenders: string[] = []

    for (const file of files(SRC)) {
      const source = readFileSync(file, 'utf8')

      for (const match of source.matchAll(LOG_CALL)) {
        const args = (match[4] ?? '').replace(PRESENCE_ONLY, '')

        if (SECRET.test(args)) {
          const line = source.slice(0, match.index).split('\n').length

          offenders.push(`${relative(SRC, file)}:${line}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
