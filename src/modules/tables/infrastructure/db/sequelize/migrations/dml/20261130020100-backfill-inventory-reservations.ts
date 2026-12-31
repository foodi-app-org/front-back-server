import { randomUUID } from 'node:crypto'

import { type QueryInterface,QueryTypes } from 'sequelize'

/**
 * Rebuilds inventory reservations for tabs that were already open before
 * reservations existed: one reservation per active line and managed unit
 * (product and its extras). Idempotent (UNIQUE source → ON CONFLICT DO NOTHING),
 * never touches stock (nothing was decremented for an unpaid tab) and logs any
 * over-commitment (reserved > on hand) for reconciliation.
 */
export const up = async (qi: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  const sequelize = qi.sequelize
  const postgres = sequelize.getDialect() === 'postgres'
  const table = (name: string) => postgres ? `"${schemaName}"."${name}"` : `"${schemaName}.${name}"`
  const managed = (value: unknown) => value === null || value === undefined ? true : value === true || Number(value) === 1
  let items: Array<Record<string, unknown>>

  try {
    items = await sequelize.query(`SELECT i."itemId",i."pId",i."quantity",i."extras",i."addedBy",s."sessionId",s."tableId",s."idStore"
      FROM ${table('table_session_items')} AS i JOIN ${table('table_sessions')} AS s ON s."sessionId"=i."sessionId"
      WHERE i."status"='ACTIVE' AND s."status" IN ('OPEN','PAYMENT_PENDING')`, { type: QueryTypes.SELECT })
  } catch {
    return // Tenant without table sessions.
  }
  if (items.length === 0) return

  const products = new Map((await sequelize.query<{ pId: string; manageStock: unknown }>(
    `SELECT "pId","manageStock" FROM ${table('product_models')}`, { type: QueryTypes.SELECT })).map(row => [String(row.pId), managed(row.manageStock)]))
  const extras = new Map((await sequelize.query<{ exPid: string; manageStock: unknown }>(
    `SELECT "exPid","manageStock" FROM ${table('products_extras')}`, { type: QueryTypes.SELECT })).map(row => [String(row.exPid), managed(row.manageStock)]))
  const now = new Date().toISOString()

  for (const item of items) {
    let lineExtras: Array<{ exPid: string; quantity: number }> = []

    try { lineExtras = typeof item.extras === 'string' ? JSON.parse(item.extras) : (item.extras as typeof lineExtras) ?? [] } catch { lineExtras = [] }
    const units = [
      { unitType: 'PRODUCT', unitId: String(item.pId), quantity: Number(item.quantity), managed: products.get(String(item.pId)) ?? false },
      ...lineExtras.map(extra => ({ unitType: 'EXTRA', unitId: String(extra.exPid), quantity: Number(extra.quantity), managed: extras.get(String(extra.exPid)) ?? false }))
    ]

    for (const unit of units) {
      if (!unit.managed || !(unit.quantity > 0)) continue
      await sequelize.query(`INSERT INTO ${table('inventory_reservations')}
        ("reservationId","idStore","unitType","unitId","sourceType","sourceId","sessionId","tableId","quantity","consumedQty","releasedQty",
         "status","createdBy","createdAt","updatedAt","version")
        VALUES (:id,:store,:unitType,:unitId,'TABLE_SESSION_ITEM',:sourceId,:sessionId,:tableId,:quantity,0,0,'ACTIVE',:actor,:at,:at,1)
        ON CONFLICT ("sourceType","sourceId","unitType","unitId") DO NOTHING`, {
        replacements: {
          id: randomUUID(), store: item.idStore, unitType: unit.unitType, unitId: unit.unitId, sourceId: item.itemId,
          sessionId: item.sessionId, tableId: item.tableId, quantity: unit.quantity, actor: item.addedBy ?? 'migration', at: now
        }
      })
    }
  }

  const over = await sequelize.query<{ unitId: string; reserved: number; stock: number }>(
    `SELECT r."unitId",SUM(r."quantity"-r."consumedQty"-r."releasedQty") AS "reserved",p."stock"
       FROM ${table('inventory_reservations')} AS r JOIN ${table('product_models')} AS p ON p."pId"=r."unitId"
      WHERE r."status"='ACTIVE' AND r."unitType"='PRODUCT' GROUP BY r."unitId",p."stock"`, { type: QueryTypes.SELECT })

  for (const row of over) {
    if (Number(row.reserved) > Number(row.stock)) {
      console.warn(`[inventory-reservations] ${schemaName}: producto ${row.unitId} comprometido ${row.reserved} > existencias ${row.stock} (conciliar)`)
    }
  }
}

export const down = async (): Promise<void> => {
  // Data backfill: reservations of open tabs stay valid; nothing to roll back.
}
