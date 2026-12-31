/** @jest-environment node */
import fs from 'fs'
import os from 'os'
import path from 'path'

import { diagnoseSqliteSchema, schemaThresholds } from '../sqlite-schema-diagnostics'

describe('diagnóstico del tamaño del esquema SQLite', () => {
  let dir: string
  const build = async (file: string, sql: string): Promise<void> => {
    const sqlite3 = require('sqlite3')
    const db = new sqlite3.Database(file)

    await new Promise<void>((resolve, reject) => db.exec(sql, (error: Error | null) => (error ? reject(error) : resolve())))
    await new Promise<void>(resolve => db.close(() => resolve()))
  }

  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-schema-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('cuenta tablas, índices, comercios y particiones', async () => {
    const file = path.join(dir, 'a.sqlite')

    await build(file, `
      CREATE TABLE "public.stores" (id TEXT);
      CREATE TABLE "tenant_a.orders" (id TEXT); CREATE INDEX "ia" ON "tenant_a.orders"(id);
      CREATE TABLE "tenant_a.sale_p_all" (id TEXT); CREATE TABLE "tenant_a.sale_p_2027_q1" (id TEXT);
      CREATE TABLE "tenant_b.orders" (id TEXT);`)
    const result = await diagnoseSqliteSchema(file)

    expect(result).toMatchObject({ tables: 5, indexes: 1, tenants: 2, partitionTables: 2, warnings: [] })
    expect(result.schemaBytes).toBeGreaterThan(100)
    expect(result.openMs).toBeGreaterThan(0)
  })

  it('avisa al cruzar los umbrales, sin hacer nada más', async () => {
    const file = path.join(dir, 'b.sqlite')

    await build(file, Array.from({ length: 30 }, (_, i) => `CREATE TABLE "tenant_x.t${i}" (id TEXT);`).join(''))
    const result = await diagnoseSqliteSchema(file, { maxTables: 10, maxOpenMs: 0.000001 })

    expect(result.warnings).toEqual([expect.stringContaining('SQLITE_SCHEMA_TABLES: 30 tablas'), expect.stringContaining('SQLITE_SCHEMA_OPEN_MS')])
    expect(schemaThresholds({})).toEqual({ maxTables: 5000, maxOpenMs: 50 })
    expect(schemaThresholds({ SQLITE_SCHEMA_WARN_TABLES: '8000', SQLITE_SCHEMA_WARN_OPEN_MS: 'x' })).toEqual({ maxTables: 8000, maxOpenMs: 50 })
  })
})
