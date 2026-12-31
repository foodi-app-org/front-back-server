import type { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * En PostgreSQL, los nombres de índices de dispositivos se truncan al migrar el tenant completo.
 * Cargamos los modelos y las migraciones reales que intervienen en compras, inventario y contabilidad.
 * En SQLite se sigue probando la secuencia de migraciones completa.
 */
export const setupPurchaseSandbox = async (sandbox: ReturnType<typeof createTenantSandbox>) => {
  await sandbox.setup(process.env.TEST_DB === 'postgres' ? async db => {
    const qi = db.connect().getQueryInterface()

    await db.models.CategoryProduct.schema(db.tenant).sync()
    await db.models.Product.schema(db.tenant).sync()
    await db.models.ProductExtra.schema(db.tenant).sync()
    await db.models.StockHistory.schema(db.tenant).sync()
    await require('../../stock/infrastructure/db/sequelize/migrations/ddl/20261130020000-inventory-reservations-and-outbox').up(qi, db.tenant)
    await require('../../stock/infrastructure/db/sequelize/migrations/ddl/20261201172100-stock-history-cost').up(qi, db.tenant)
    await require('../../accounting/infrastructure/db/sequelize/migrations/ddl/20261129120000-create-accounting').up(qi, db.tenant)
    await require('../infrastructure/db/sequelize/migrations/ddl/20261209120000-create-suppliers-module').up(qi, db.tenant)
  } : undefined)
}
