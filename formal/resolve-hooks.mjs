// Resolución para los modelos: el dominio real usa imports sin extensión y alias de tsconfig
// (@modules, @shared, @config); Node en modo ESM no los resuelve por sí solo.
import { registerHooks } from 'node:module'
import { existsSync, statSync } from 'node:fs'
import { dirname, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolvePath(dirname(fileURLToPath(import.meta.url)), '..')
const src = resolvePath(root, 'src')
const scopes = [pathToFileURL(src).href + '/', pathToFileURL(resolvePath(root, 'formal/models')).href + '/']
const aliases = { '@modules/': 'modules/', '@shared/': 'shared/', '@config/': 'config/', '@api/': 'api/' }

const withExtension = (path) => {
  if (existsSync(path) && statSync(path).isFile()) return path
  for (const candidate of [`${path}.ts`, `${path}/index.ts`]) if (existsSync(candidate)) return candidate
  return null
}

registerHooks({
  resolve (specifier, context, nextResolve) {
    // Solo interviene en el código del POS y en los modelos; el resto usa la resolución de Node.
    if (!scopes.some(scope => context.parentURL?.startsWith(scope))) return nextResolve(specifier, context)
    if (specifier === 'node:crypto' || specifier === 'crypto') return nextResolve(pathToFileURL(resolvePath(root, 'formal/stubs/crypto.ts')).href, context)
    let target = null
    const alias = Object.keys(aliases).find(prefix => specifier.startsWith(prefix))
    if (alias) target = resolvePath(src, aliases[alias] + specifier.slice(alias.length))
    else if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
      target = resolvePath(dirname(fileURLToPath(context.parentURL)), specifier)
    }
    const found = target ? withExtension(target) : null
    return found ? nextResolve(pathToFileURL(found).href, context) : nextResolve(specifier, context)
  }
})
