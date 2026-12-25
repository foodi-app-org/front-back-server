const { isBuiltin } = require('node:module')
const path = require('node:path')

const ts = require('typescript')

// Solo se cargan al ejecutar desde el código fuente (src/register.ts y umzug.config.ts); el compilado no los usa.
const SOURCE_ONLY = ['ts-node', 'tsconfig-paths']

/** ¿`require(…)`, `require.resolve(…)` o `import(…)`? */
function loadsModule (node) {
  if (!ts.isCallExpression(node)) return false
  let callee = node.expression
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'resolve') callee = callee.expression
  return callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')
}

/** Pura: JavaScript compilado + `dependencies` -> paquetes que carga sin declararlos. */
function undeclaredPackages (contents, dependencies, isAlias = () => false) {
  const source = ts.createSourceFile('file.js', contents, ts.ScriptTarget.Latest, false)
  const found = new Set()

  function visit (node) {
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
      ? node.moduleSpecifier
      : loadsModule(node) ? node.arguments[0] : undefined
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const { text } = specifier
      const name = text.split('/').slice(0, text.startsWith('@') ? 2 : 1).join('/')
      if (!text.startsWith('.') && !path.isAbsolute(text) && !isBuiltin(text) && !SOURCE_ONLY.includes(name) &&
          !Object.hasOwn(dependencies, name) && !isAlias(text)) found.add(name)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...found]
}

module.exports = { undeclaredPackages }
