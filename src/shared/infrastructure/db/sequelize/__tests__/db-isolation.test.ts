/** @jest-environment node */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
 assertIsolatedDataPath, assertIsolatedPostgres, DbIsolationError, isInside, shouldLoadDotenv
} from '../db-isolation'

const repo = path.resolve(__dirname, '../../../../../..')

jest.setTimeout(120_000)

/** Proceso hijo limpio: solo las variables indicadas (sin el .env ni el entorno del desarrollador). */
const child = (script: string, env: Record<string, string>) => spawnSync(process.execPath, [
  '-r', 'ts-node/register/transpile-only', '-r', 'tsconfig-paths/register', '-e', script
], { cwd: repo, env: { PATH: String(process.env.PATH), HOME: os.homedir(), TS_NODE_TRANSPILE_ONLY: 'true', ...env }, encoding: 'utf8' })

describe('aislamiento de la base en pruebas y benchmarks', () => {
  it('reglas puras: dentro/fuera del directorio autorizado, PostgreSQL y .env', () => {
    expect(isInside('/a/b', '/a/b/c')).toBe(true)
    expect(isInside('/a/b', '/a/bc')).toBe(false)
    expect(isInside('/a/b', '/a/b/../x')).toBe(false)
    expect(() => assertIsolatedDataPath('/home/x/app_data', { POS_DB_ISOLATION_ROOT: '/tmp/allowed' })).toThrow(DbIsolationError)
    expect(() => assertIsolatedDataPath('/tmp/allowed/run', { POS_DB_ISOLATION_ROOT: '/tmp/allowed' })).not.toThrow()
    expect(() => assertIsolatedDataPath('/home/x/app_data', {})).not.toThrow()
    expect(() => assertIsolatedPostgres('produccion', { POS_DB_ISOLATION_ROOT: '/tmp/allowed' })).toThrow(DbIsolationError)
    expect(() => assertIsolatedPostgres('foodi_it_1', { POS_DB_ISOLATION_ROOT: '/tmp/allowed', POS_DB_ISOLATION_PG_DATABASE: 'foodi_it_1' })).not.toThrow()
    expect(shouldLoadDotenv({ POS_SKIP_DOTENV: 'true' })).toBe(false)
  })

  it('la suite corre aislada: sin .env y con la base por defecto dentro del temporal', () => {
    expect(process.env.POS_SKIP_DOTENV).toBe('true')
    expect(isInside(String(process.env.POS_DB_ISOLATION_ROOT), path.join(os.homedir(), String(process.env.PATH_EXTERNAL_OS)))).toBe(true)
  })

  it('ruta señuelo fuera del directorio autorizado: el proceso falla antes de crear el directorio o abrir SQLite', () => {
    const allowed = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-allowed-'))
    const decoy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pos-decoy-')), 'datos-del-comercio')
    const result = child('require(\'./src/shared/infrastructure/db/sequelize/sequelize.connect\').default()', {
      POS_SKIP_DOTENV: 'true', POS_DB_ISOLATION_ROOT: allowed, DIALECT_DB: 'sqlite', PATH_EXTERNAL_OS: path.relative(os.homedir(), decoy)
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Aislamiento')
    expect(fs.existsSync(decoy)).toBe(false)
    expect(fs.existsSync(path.join(decoy, 'database.sqlite'))).toBe(false)
  })

  it('control positivo: dentro del directorio autorizado la conexión abre su propia base', () => {
    const allowed = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-allowed-'))
    const data = path.join(allowed, 'run')
    const result = child('const db=require(\'./src/shared/infrastructure/db/sequelize/sequelize.connect\').default();db.query(\'SELECT 1\').then(()=>db.close()).then(()=>process.exit(0),e=>{console.error(e);process.exit(3)})', {
      POS_SKIP_DOTENV: 'true', POS_DB_ISOLATION_ROOT: allowed, DIALECT_DB: 'sqlite', PATH_EXTERNAL_OS: path.relative(os.homedir(), data)
    })

    expect(result.stderr).not.toContain('Aislamiento')
    expect(result.status).toBe(0)
    expect(fs.existsSync(path.join(data, 'database.sqlite'))).toBe(true)
  })
})
