#!/usr/bin/env node
/* eslint-disable no-console, @typescript-eslint/no-require-imports -- Node CommonJS build script */
/**
 * Configuración de pkg para el backend de ESCRITORIO.
 *
 * pkg mete en el binario TODAS las `dependencies` declaradas, se usen o no: una que ya no se importa se quita de
 * package.json. Lo contrario, importar un paquete sin declararlo, lo impide `npm run build`
 * (scripts/undeclared-packages.cjs).
 *
 * Escribe `desktop.config.json` en la raíz (pkg resuelve las rutas desde ahí). También lo usa el CI del front.
 */
const fs = require('node:fs')
const path = require('node:path')

const PKG = {
  scripts: ['build/**/*.js', '!build/**/*.test.js'],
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
    dependencies: manifest.dependencies,
    pkg: PKG
  }
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..')
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  fs.writeFileSync(path.join(root, 'desktop.config.json'), JSON.stringify(desktopPkgConfig(manifest), null, 2) + '\n')
  console.log(`[desktop-pkg] desktop.config.json con ${Object.keys(manifest.dependencies).length} dependencias`)
}

module.exports = { desktopPkgConfig }
