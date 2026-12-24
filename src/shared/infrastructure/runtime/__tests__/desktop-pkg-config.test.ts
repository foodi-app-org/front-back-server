import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import manifest from '../../../../../package.json'

// eslint-disable-next-line @typescript-eslint/no-require-imports -- script CommonJS de empaquetado
const { desktopPkgConfig, usedOmissions, OMITTED_DEPENDENCIES } = require('../../../../../scripts/desktop-pkg-config.cjs')

describe('desktop-pkg-config', () => {
  it('ningún módulo que se ejecuta importa una dependencia omitida', () => {
    expect(usedOmissions(path.resolve(__dirname, '../../../../'))).toEqual([])
  })

  it('omite solo dependencias declaradas y conserva las demás', () => {
    const declared = Object.keys(manifest.dependencies)

    expect(OMITTED_DEPENDENCIES.filter((name: string) => !declared.includes(name))).toEqual([])
    expect(Object.keys(desktopPkgConfig(manifest).dependencies)).toEqual(declared.filter(name => !OMITTED_DEPENDENCIES.includes(name)))
  })

  it('detecta import, require e import() de una omitida, con subruta, y no se confunde con nombres parecidos', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-config-'))

    try {
      fs.writeFileSync(path.join(dir, 'a.ts'), 'import x from \'openai\'\nconst y = require("mysql2/promise")\nawait import(\'yargs\')\n')
      fs.writeFileSync(path.join(dir, 'b.ts'), 'import z from \'graphql-upload-ts\'\nimport m from \'./moment\'\n')
      fs.writeFileSync(path.join(dir, 'c.test.ts'), 'import p from \'puppeteer\'\n')
      expect(usedOmissions(dir).map((item: { name: string }) => item.name)).toEqual(['openai', 'mysql2', 'yargs'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
