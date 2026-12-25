import manifest from '../../../../../package.json'

// eslint-disable-next-line @typescript-eslint/no-require-imports -- script CommonJS de compilación
const { undeclaredPackages } = require('../../../../../scripts/undeclared-packages.cjs')
const DEPENDENCIES = { joi: '1.0.0', '@scope/declarado': '1.0.0' }

describe('undeclared-packages', () => {
  it.each([
    ['require', 'const x = require("pngjs")', 'pngjs'],
    ['require con subruta', 'require("mysql2/promise")', 'mysql2'],
    ['require con scope y subruta', 'require("@scope/pkg/sub")', '@scope/pkg'],
    ['require con dos argumentos', 'require("pngjs", 1)', 'pngjs'],
    ['require entre paréntesis', '(require)("pngjs")', 'pngjs'],
    ['require.resolve', 'require.resolve("pngjs/package.json", { paths: [] })', 'pngjs'],
    ['import()', 'import("pngjs")', 'pngjs'],
    ['import … from', 'import x from "pngjs"', 'pngjs'],
    ['export … from', 'export * from "pngjs"', 'pngjs'],
    ['plantilla sin sustituciones', 'require(`pngjs`)', 'pngjs'],
    ['paquete con mayúscula', 'require("JSONStream")', 'JSONStream'],
    ['nombre heredado de Object', 'require("constructor")', 'constructor']
  ])('detecta %s', (_case, code, name) => {
    expect(undeclaredPackages(code, DEPENDENCIES)).toEqual([name])
  })

  it('una devDependency no cuenta como declarada', () => {
    expect(manifest.devDependencies).toHaveProperty('jest')
    expect(undeclaredPackages('require("jest")', manifest.dependencies)).toEqual(['jest'])
  })

  it.each([
    ['declarados', 'require("joi"); require("joi/lib/x"); require("@scope/declarado/sub")'],
    ['comentarios', '/* require("pngjs")\nimport x from "pngjs" */\n// require("pngjs")'],
    ['texto', 'const a = \'require("pngjs")\'; const b = `import x from "pngjs"`'],
    ['nativos', 'require("fs"); require("fs/promises"); require("node:fs"); import("node:test")'],
    ['relativos y absolutos', 'require("./a"); require("../b"); require(".."); require("/c")'],
    ['alias', 'require("@modules/m", 1); require.resolve("@modules/m")'],
    ['los que solo se cargan desde el código fuente', 'require("ts-node/register"); require("tsconfig-paths", 1)'],
    ['especificadores calculados y otras llamadas', 'require(name); require(`${name}/x`); Promise.resolve("pngjs"); load("pngjs")']
  ])('ignora %s', (_case, code) => {
    expect(undeclaredPackages(code, DEPENDENCIES, (specifier: string) => specifier === '@modules/m')).toEqual([])
  })
})
