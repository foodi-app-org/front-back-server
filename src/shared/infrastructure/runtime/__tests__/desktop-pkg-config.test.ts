import manifest from '../../../../../package.json'

// eslint-disable-next-line @typescript-eslint/no-require-imports -- script CommonJS de empaquetado
const { desktopPkgConfig } = require('../../../../../scripts/desktop-pkg-config.cjs')

describe('desktop-pkg-config', () => {
  it('empaqueta las dependencias declaradas', () => {
    expect(desktopPkgConfig(manifest).dependencies).toEqual(manifest.dependencies)
  })
})
