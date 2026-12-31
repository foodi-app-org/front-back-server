import fs from 'node:fs'
import path from 'node:path'

/**
 * Sequelize 6 does not substitute a named replacement glued to "<"
 * (`"col"<:end`): SQLite binds it as NULL and the filter silently matches
 * nothing. Write `"col" < :end` instead. This guard keeps it from coming back.
 */
const SRC = path.resolve(__dirname, '../../../../..')
const GLUED_LESS_THAN = /["\w)\]]\s*<:[A-Za-z_]/
const sourceFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const full = path.join(dir, entry.name)

  if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'generated' ? [] : sourceFiles(full)

  return /\.(ts|js)$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [full] : []
})

describe('SQL replacements', () => {
  it('no hay reemplazos con nombre pegados a "<"', () => {
    const offenders = sourceFiles(SRC).flatMap(file => fs.readFileSync(file, 'utf8').split('\n')
      .map((line, i) => (GLUED_LESS_THAN.test(line) ? `${path.relative(SRC, file)}:${i + 1}` : null))
      .filter((x): x is string => x !== null))

    expect(offenders).toEqual([])
  })
})
