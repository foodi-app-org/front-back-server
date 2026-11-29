import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Points the Sequelize singleton at a throw-away SQLite file and migrates one
 * tenant with the REAL migrations, in the same order as src/server.ts.
 *
 * Must be called at module top level, BEFORE anything imports the db layer:
 * the connection reads DIALECT_DB / PATH_EXTERNAL_OS once, at import time.
 */
export function createTenantSandbox (store: string, owner: { id: string }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foodi-it-'))
  process.env.DIALECT_DB = 'sqlite'
  process.env.PATH_EXTERNAL_OS = path.relative(os.homedir(), dir)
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
    async setup () {
      db = load()
      await db.connect().sync()
      await db.umzug.runPublicMigrations()
      // Tenant seeds reference the owning store and user.
      await db.models.User.schema('public').create({ id: owner.id, email: `${owner.id}@test.local`, name: owner.id })
      await db.models.Store.schema('public').create({
        idStore: store, id: owner.id, storeName: 'Tienda de prueba', deliveryTimeMinutes: 30,
        emailStore: 'tienda@test.local', storePhone: '3000000000'
      })
      await (await db.umzug.createUmzugMigrator(db.tenant)).up()
    },
    async teardown () {
      await db?.connect().close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
}
