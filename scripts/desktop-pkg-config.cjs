#!/usr/bin/env node
/* eslint-disable no-console, @typescript-eslint/no-require-imports -- Node CommonJS build script */
/**
 * Configuración de pkg para el backend de ESCRITORIO.
 *
 * pkg mete en el binario TODAS las `dependencies` declaradas, se usen o no. Aquí se omiten las que ningún módulo que
 * se ejecuta importa; package.json no cambia, así que otros despliegues siguen igual. Si `src` vuelve a importar una,
 * el empaquetado falla (ver `usedOmissions`): se quita de la lista y listo.
 *
 * Escribe `desktop.config.json` en la raíz (pkg resuelve las rutas desde ahí). También lo usa el CI del front.
 */
const fs = require('node:fs')
const path = require('node:path')

const OMITTED_DEPENDENCIES = [
  'apollo-server-express', 'body-parser', 'cookie-session', 'electron-squirrel-startup', 'graphql-tools', 'graphql-upload',
  'i18next', 'i18next-fs-backend', 'i18next-http-middleware', 'iron-session', 'jwt-decode', 'moment', 'mysql2',
  'ollama', 'openai', 'puppeteer', 'react', 'react-dom', 'yargs'
]
/** Adaptador que nadie instancia: único que importa puppeteer y react. */
const UNUSED_SOURCES = ['modules/pos_print_core/infrastructure/adapters/ReactReceiptRenderer.adapter']

const PKG = {
  scripts: ['build/**/*.js', '!build/**/*.test.js', ...UNUSED_SOURCES.map(file => `!build/${file}.js`)],
  assets: [
    'build/**/*.{gql,graphql}',
    'src/**/*.{gql,graphql}',
    'public/**/*',
    'config/**/*',
    'node_modules/sequelize/lib/**/*.js',
    // Solo lo que se carga: el resto de sqlite3 es su código fuente y objetos de compilación (20 MB).
    'node_modules/sqlite3/package.json',
    'node_modules/sqlite3/lib/**/*',
    'node_modules/sqlite3/build/Release/node_sqlite3.node'
  ]
}

/** Pura: package.json -> configuración de pkg. */
function desktopPkgConfig (manifest) {
  return {
    name: manifest.name,
    version: manifest.version,
    bin: { server: 'build/server.js' },
    dependencies: Object.fromEntries(Object.entries(manifest.dependencies).filter(([name]) => !OMITTED_DEPENDENCIES.includes(name))),
    pkg: PKG
  }
}

/** Dependencias omitidas que el código que se ejecuta importa: `[{ file, name }]`. */
function usedOmissions (srcDir) {
  const names = OMITTED_DEPENDENCIES.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const importing = new RegExp(`(?:from|import|require\\(|import\\()\\s*['"](${names})(?:/[^'"]*)?['"]`, 'g')
  const found = []
  for (const entry of fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.[cm]?[jt]sx?$/.test(entry.name) || /\.(?:test|d)\.ts$/.test(entry.name)) continue
    const file = path.join(entry.parentPath ?? entry.path, entry.name)
    const relative = path.relative(srcDir, file).split(path.sep).join('/')
    if (relative.includes('__tests__/') || UNUSED_SOURCES.some(unused => relative.startsWith(`${unused}.`))) continue
    for (const [, name] of fs.readFileSync(file, 'utf8').matchAll(importing)) found.push({ file: relative, name })
  }
  return found
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..')
  const used = usedOmissions(path.join(root, 'src'))
  if (used.length) {
    console.error('[desktop-pkg] dependencias omitidas que el código importa; quítalas de OMITTED_DEPENDENCIES:\n' +
      used.map(({ file, name }) => `  - ${name} en src/${file}`).join('\n'))
    process.exit(1)
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  fs.writeFileSync(path.join(root, 'desktop.config.json'), JSON.stringify(desktopPkgConfig(manifest), null, 2) + '\n')
  console.log(`[desktop-pkg] desktop.config.json sin ${OMITTED_DEPENDENCIES.length} dependencias que no se usan`)
}

module.exports = { desktopPkgConfig, usedOmissions, OMITTED_DEPENDENCIES }
