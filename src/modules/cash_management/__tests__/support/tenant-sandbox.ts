import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Points the Sequelize singleton at a throw-away SQLite file and migrates one
 * tenant with the REAL migrations, in the same order as src/server.ts.
 * R9.03: `TEST_DB=postgres` + `DATABASE_URL=postgres://user:pass@host:port/db`
 * uses a throw-away PostgreSQL database instead (created through that admin URL).
 *
 * Must be called at module top level, BEFORE anything imports the db layer:
 * the connection reads DIALECT_DB / PATH_EXTERNAL_OS / HOST_DB / PORT_DB once, at import time.
 */
export function createTenantSandbox (store: string, owner: { id: string }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foodi-it-'))
  const pg = process.env.TEST_DB === 'postgres' ? postgresTarget() : null
  process.env.DIALECT_DB = pg ? 'postgres' : 'sqlite'
  process.env.PATH_EXTERNAL_OS = path.relative(os.homedir(), dir)
  if (pg) {
    // Same variables sequelize.connect.ts reads, set explicitly so the developer's .env never leaks in.
    Object.assign(process.env, {
      POS_DB_ISOLATION_PG_DATABASE: pg.database,
      HOST_DB: pg.url.hostname, PORT_DB: pg.url.port || '5432', NAME_DB: pg.database, USE_SSL_CONNECTION: 'false',
      USER_DB: decodeURIComponent(pg.url.username), PASS_DB: decodeURIComponent(pg.url.password)
    })
  }
  // Rules under test must not depend on the developer's .env.
  process.env.VENTY_CASH_ALLOW_SELF_APPROVAL = 'false'
  process.env.VENTY_CASH_VALIDATE_PERMISSIONS = 'false'
  process.env.VENTY_CASH_VALIDATE_STORES = 'false'

  const load = () => ({
    connect: require('@shared/infrastructure/db/sequelize/sequelize.connect').default,
    models: require('@shared/infrastructure/db/sequelize/orm/models').models,
    umzug: require('@shared/infrastructure/db/sequelize/migrations/umzug.config'),
    tenant: require('@shared/utils/tenant.utils').getTenantName(store) as string
  })
  let db: ReturnType<typeof load> | null = null

  return {
    get db () {
      if (!db) throw new Error('Call setup() first')
      return db
    },
    /** Permite aislar una DDL de módulo sin desactivar la creación de la base ni el esquema del comercio. */
    async setup (migrateTenant?: (database: ReturnType<typeof load>) => Promise<void>) {
      if (pg) await pg.admin(`CREATE DATABASE "${pg.database}"`)
      db = load()
      await db.connect().sync()
      await db.umzug.runPublicMigrations()
      // Tenant seeds reference the owning store and user.
      await db.models.User.schema('public').create({ id: owner.id, email: `${owner.id}@test.local`, name: owner.id })
      await db.models.Store.schema('public').create({
        idStore: store, id: owner.id, storeName: 'Tienda de prueba', deliveryTimeMinutes: 30,
        emailStore: 'tienda@test.local', storePhone: '3000000000'
      })
      if (pg) await db.connect().getQueryInterface().createSchema(db.tenant)
      if (migrateTenant) await migrateTenant(db)
      else await (await db.umzug.createUmzugMigrator(db.tenant)).up()
    },
    async teardown () {
      // N20: post-commit work (inventory outbox flush) must finish before the handle closes.
      await (require('@modules/stock/infrastructure/outbox/inventory-outbox.relay') as typeof import('@modules/stock/infrastructure/outbox/inventory-outbox.relay')).settleInventoryFlushes()
      await db?.connect().close()
      if (pg) await pg.admin(`DROP DATABASE IF EXISTS "${pg.database}"`)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
}

/** One throw-away database per sandbox: test files never share public or tenant schemas. */
/**
 * Guarda de host: el sandbox hace CREATE/DROP DATABASE, así que solo apunta a una base local o al servicio de CI
 * (`localhost` en integration-postgres.yml; `postgres` si el job corre en contenedor). Remoto solo con
 * `TEST_DB_ALLOW_REMOTE=1` explícito.
 */
export const SANDBOX_DB_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]', '::1', 'postgres']
export function assertSandboxHost (url: URL, env: NodeJS.ProcessEnv = process.env): void {
  if (SANDBOX_DB_HOSTS.includes(url.hostname) || env.TEST_DB_ALLOW_REMOTE === '1') return
  throw new Error(`TEST_DB_REMOTE_HOST: DATABASE_URL apunta a ${url.hostname}; el sandbox crea y borra bases. Usa localhost o TEST_DB_ALLOW_REMOTE=1`)
}

function postgresTarget () {
  if (!process.env.DATABASE_URL) throw new Error('TEST_DB=postgres requires DATABASE_URL')
  const url = new URL(process.env.DATABASE_URL)
  assertSandboxHost(url)
  const database = `foodi_it_${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  const admin = async (sql: string): Promise<void> => {
    const { Sequelize } = require('sequelize') as typeof import('sequelize')
    const conn = new Sequelize(url.toString(), { dialect: 'postgres', logging: false })
    try { await conn.query(sql) } finally { await conn.close() }
  }
  return { url, database, admin }
}
