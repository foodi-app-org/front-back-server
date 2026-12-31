import { createHash } from 'node:crypto'
import { Op, type QueryInterface } from 'sequelize'

import {
 INVENTORY_LOT_ALLOCATIONS, INVENTORY_LOT_MOVES, INVENTORY_LOTS, inventoryLotAllocationColumns, inventoryLotColumns, inventoryLotMoveColumns
} from '../../models/sequelize-inventory-lot.models'

const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table/i.test(error instanceof Error ? error.message : String(error))
const exists = async (qi: QueryInterface, table: { schema: string; tableName: string }): Promise<boolean> => {
  try {
    await qi.describeTable(table)

    return true
  } catch (error) {
    if (missingTable(error)) return false
    throw error
  }
}

/**
 * Lotes de procedencia. Aditiva e idempotente. Cada unidad con control de inventario y existencia positiva recibe un
 * lote LEGACY por exactamente esa cantidad, sin proveedor, documento ni costo: no se le atribuye un origen que nadie
 * registró. Lo ya comprometido en cuentas abiertas se asigna a ese lote. No toca existencias, kardex, valoración ni asientos.
 */
export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const lots = { schema, tableName: INVENTORY_LOTS }

  if (await exists(qi, lots)) return
  const moves = { schema, tableName: INVENTORY_LOT_MOVES }
  const ix = `ilo_${createHash('sha256').update(schema).digest('hex').slice(0, 12)}`
  const postgres = qi.sequelize.getDialect() === 'postgres'
  const table = (name: string): string => postgres ? `"${schema}"."${name}"` : `"${schema}.${name}"`
  const sources: Array<[string, string, string]> = []

  for (const source of [['PRODUCT', 'product_models', 'pId'], ['EXTRA', 'products_extras', 'exPid']] as Array<[string, string, string]>) {
    if (await exists(qi, { schema, tableName: source[1] })) sources.push(source)
  }
  const hasReservations = await exists(qi, { schema, tableName: 'inventory_reservations' })

  await qi.sequelize.transaction(async transaction => {
    await qi.createTable(lots, inventoryLotColumns, { transaction })
    await qi.createTable({ schema, tableName: INVENTORY_LOT_ALLOCATIONS }, inventoryLotAllocationColumns, { transaction })
    await qi.createTable(moves, inventoryLotMoveColumns, { transaction })
    // Salidas: los lotes con unidades de un producto, del más antiguo al más reciente.
    await qi.addIndex(lots, { fields: ['unitType', 'unitId', 'receivedAtMs'], name: `${ix}_open`, where: { qtyOnHand: { [Op.gt]: 0 } }, transaction })
    await qi.addIndex(lots, { fields: ['unitType', 'unitId', 'receivedAtMs'], name: `${ix}_unit`, transaction })
    await qi.addIndex(lots, { fields: ['receivedAtMs', 'origin'], name: `${ix}_date`, transaction })
    await qi.addIndex(lots, { fields: ['receiptLineId'], name: `${ix}_line`, where: { receiptLineId: { [Op.ne]: null } }, transaction })
    await qi.addIndex(lots, { fields: ['expiresAt'], name: `${ix}_expiry`, where: { expiresAt: { [Op.ne]: null } }, transaction })
    await qi.addIndex(moves, { fields: ['movementId'], name: `${ix}_mov`, where: { movementId: { [Op.ne]: null } }, transaction })
    await qi.addIndex(moves, { fields: ['saleRef', 'unitType', 'unitId'], name: `${ix}_sale`, where: { saleRef: { [Op.ne]: null } }, transaction })
    await qi.addIndex(moves, { fields: ['lotId', 'atMs'], name: `${ix}_lot`, transaction })
    await qi.addIndex(moves, { fields: ['atMs', 'kind'], name: `${ix}_mdate`, transaction })
    await qi.addIndex({ schema, tableName: INVENTORY_LOT_ALLOCATIONS }, { fields: ['lotId'], name: `${ix}_alloc`, transaction })
    // SQL plano: INSERT…SELECT en el motor; copiar el catálogo fila a fila por el modelo no escala.
    const id = postgres ? 'gen_random_uuid()::text' : 'lower(hex(randomblob(16)))'
    const managed = postgres ? 'COALESCE("manageStock",TRUE)=TRUE' : 'COALESCE("manageStock",1)=1'

    for (const [unitType, name, pk] of sources) {
      await qi.sequelize.query(`INSERT INTO ${table(INVENTORY_LOTS)} ("id","idStore","unitType","unitId","origin","qtyInitial","qtyOnHand","blockedQty","receivedAtMs")
        SELECT ${id},"idStore",:unitType,"${pk}",'LEGACY',"stock","stock",0,:at FROM ${table(name)}
        WHERE "stock">0 AND "idStore" IS NOT NULL AND ${managed}`, { replacements: { unitType, at: Date.now() }, transaction })
    }
    if (!hasReservations) return
    // Hay un solo lote por unidad: cada reserva activa se le asigna en orden de llegada, hasta donde alcance (un faltante
    // aprobado puede haber dejado más comprometido que existencias). Suma acumulada para no superar el lote.
    await qi.sequelize.query(`INSERT INTO ${table(INVENTORY_LOT_ALLOCATIONS)} ("reservationId","lotId","unitType","unitId","qty","pinned")
      SELECT x."reservationId",x."lotId",x."unitType",x."unitId",CASE WHEN x."acc"<=x."qtyOnHand" THEN x."need" ELSE x."qtyOnHand"-(x."acc"-x."need") END,${postgres ? 'FALSE' : '0'}
      FROM (SELECT r."reservationId",r."unitType",r."unitId",l."id" AS "lotId",l."qtyOnHand",r."quantity"-r."consumedQty"-r."releasedQty" AS "need",
          SUM(r."quantity"-r."consumedQty"-r."releasedQty") OVER (PARTITION BY r."unitType",r."unitId" ORDER BY r."createdAt",r."reservationId") AS "acc"
        FROM ${table('inventory_reservations')} r JOIN ${table(INVENTORY_LOTS)} l ON l."unitType"=r."unitType" AND l."unitId"=r."unitId"
        WHERE r."status"='ACTIVE' AND r."quantity"-r."consumedQty"-r."releasedQty">0) x
      WHERE x."acc"-x."need"<x."qtyOnHand"`, { transaction })
  })
}

/** Los lotes son una proyección: retirarlos no altera existencias, kardex ni contabilidad. Libera lo apartado.
 * Requiere reiniciar el servidor: el proceso recuerda que las tablas existen. */
export async function down (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const postgres = qi.sequelize.getDialect() === 'postgres'
  const reservations = postgres ? `"${schema}"."inventory_reservations"` : `"${schema}.inventory_reservations"`
  // Antes de la transacción: describeTable usa su propia conexión (SQLite se bloquearía).
  const hasReservations = await exists(qi, { schema, tableName: 'inventory_reservations' })

  await qi.sequelize.transaction(async transaction => {
    if (hasReservations) {
      await qi.sequelize.query(`UPDATE ${reservations} SET "releasedQty"="quantity"-"consumedQty","status"='RELEASED' WHERE "sourceType"='LOT_HOLD' AND "status"='ACTIVE'`, { transaction })
    }
    await qi.dropTable({ schema, tableName: INVENTORY_LOT_ALLOCATIONS }, { transaction })
    await qi.dropTable({ schema, tableName: INVENTORY_LOT_MOVES }, { transaction })
    await qi.dropTable({ schema, tableName: INVENTORY_LOTS }, { transaction })
  })
}
