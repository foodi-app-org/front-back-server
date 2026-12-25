/**
 * Carga de TypeScript para `npm run dev`: transpila sin revisar tipos y guarda el resultado en disco,
 * así un reinicio de nodemon solo transpila los archivos que cambiaron.
 *
 * Los tipos se revisan aparte: `npm run dev:types` (en vivo) y `npm run build`.
 * Requiere `node --enable-source-maps`: los errores apuntan a la línea del .ts.
 * La caché vive en el temporal del sistema; borrarla solo cuesta un arranque más lento.
 */
const crypto = require('node:crypto')
const fs = require('node:fs')
const Module = require('node:module')
const os = require('node:os')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const cacheDir = path.join(os.tmpdir(), 'pos-dev-ts-cache')
fs.mkdirSync(cacheDir, { recursive: true })

// Todo lo que altera la salida además del propio archivo.
const environment = [
  require('typescript/package.json').version,
  require('ts-node/package.json').version,
  fs.readFileSync(path.join(root, 'tsconfig.json'), 'utf8')
].join('\0')

// ts-node y TypeScript solo se cargan si hay algo que transpilar.
let service
const transpile = (code, filename) => {
  service ??= require('ts-node').create({ cwd: root, transpileOnly: true })
  return service.compile(code, filename)
}

const load = (filename) => {
  const code = fs.readFileSync(filename, 'utf8')
  const key = crypto.createHash('sha256').update(`${environment}\0${filename}\0${code}`).digest('hex')
  const cached = path.join(cacheDir, `${key}.js`)
  try {
    return fs.readFileSync(cached, 'utf8')
  } catch {
    const output = transpile(code, filename)
    // Escritura atómica: nodemon puede matar el proceso a mitad de camino.
    const partial = `${cached}.${process.pid}`
    fs.writeFileSync(partial, output)
    fs.renameSync(partial, cached)
    return output
  }
}

Module._extensions['.ts'] = (module, filename) => { module._compile(load(filename), filename) }
// Marca estándar de ts-node: evita que umzug.config.ts registre un segundo compilador encima de este.
process[Symbol.for('ts-node.register.instance')] = true
