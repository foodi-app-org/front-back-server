const fs = require('node:fs')
const path = require('node:path')

const ts = require('typescript')
const { createMatchPath, loadConfig } = require('tsconfig-paths')

const { undeclaredPackages } = require('./undeclared-packages.cjs')

const root = path.resolve(__dirname, '..')
const build = path.join(root, 'build')
const config = loadConfig(root)
if (config.resultType !== 'success') throw new Error(config.message)

// Shared with the legacy JS entry points and required by the compiled mail adapter.
const legacyTransport = 'shared/infrastructure/mail/legacy-gmail.transport.js'
fs.copyFileSync(path.join(root, 'src', legacyTransport), path.join(build, legacyTransport))

const matchAlias = createMatchPath(build, config.paths, ['main'])
const resolveAlias = (specifier) => matchAlias(specifier, undefined, undefined, ['.js', '.json'])
const { dependencies } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const undeclared = []
for (const relativeFile of fs.readdirSync(build, { recursive: true })) {
  if (!relativeFile.endsWith('.js')) continue
  const file = path.join(build, relativeFile)
  const contents = fs.readFileSync(file, 'utf8')
  const source = ts.createSourceFile(relativeFile, contents, ts.ScriptTarget.Latest, true)
  const replacements = []

  // tsc no borra de build lo que ya no existe en src: esos restos no cuentan.
  const sourceFile = path.join(root, 'src', relativeFile)
  if (fs.existsSync(sourceFile) || fs.existsSync(sourceFile.replace(/\.js$/, '.ts'))) {
    for (const name of undeclaredPackages(contents, dependencies, resolveAlias)) undeclared.push(`  - ${name} en ${relativeFile}`)
  }

  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
        node.expression.text === 'require' && node.arguments.length === 1) {
      const arg = node.arguments[0]
      if (ts.isStringLiteral(arg) && !arg.text.startsWith('.') && !arg.text.includes(':')) {
        const target = resolveAlias(arg.text)
        if (target) {
          const relative = path.relative(path.dirname(file), target).split(path.sep).join('/')
          replacements.push({ start: arg.getStart(source), end: arg.getEnd(), value: JSON.stringify(relative.startsWith('.') ? relative : './' + relative) })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (!replacements.length) continue
  let adjusted = contents
  for (const item of replacements.reverse()) {
    adjusted = adjusted.slice(0, item.start) + item.value + adjusted.slice(item.end)
  }
  fs.writeFileSync(file, adjusted)
}

// Un paquete sin declarar solo funciona mientras otro lo arrastre, y una devDependency no llega al binario.
if (undeclared.length) {
  console.error('[build] paquetes que el código carga sin estar en dependencies:\n' + undeclared.join('\n'))
  process.exitCode = 1
}
