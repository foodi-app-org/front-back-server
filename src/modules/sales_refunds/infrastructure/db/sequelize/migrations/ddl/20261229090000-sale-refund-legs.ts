import { createHash } from 'node:crypto'

import type { QueryInterface } from 'sequelize'

import { MODEL_SALE_REFUND_LEGS, SaleRefundLegColumns } from '../../models/sequelize-sale-refunds.model'

/**
 * Devolución de ventas pagadas con varios medios: cuánto vuelve por cada pago original. Tabla nueva, por comercio e
 * idempotente; las ventas de un solo medio no la usan y las devoluciones existentes no cambian.
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const prefix = `srl_${createHash('sha256').update(schemaName).digest('hex').slice(0, 12)}`
  const table = qi.sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${MODEL_SALE_REFUND_LEGS}"` : `"${schemaName}.${MODEL_SALE_REFUND_LEGS}"`

  await qi.sequelize.transaction(async transaction => {
    await qi.createTable({ schema: schemaName, tableName: MODEL_SALE_REFUND_LEGS }, { ...SaleRefundLegColumns }, { transaction })
    // DDL directo: `addIndex` no admite IF NOT EXISTS y la migración debe poder repetirse.
    await qi.sequelize.query(`CREATE UNIQUE INDEX IF NOT EXISTS "${prefix}_one" ON ${table} ("refundId", "originalPaymentId")`, { transaction })
    await qi.sequelize.query(`CREATE UNIQUE INDEX IF NOT EXISTS "${prefix}_payment" ON ${table} ("paymentId")`, { transaction })
  })
}

/** La evidencia financiera no se elimina con una reversión. */
export async function down (): Promise<void> {
  throw new Error('SALE_REFUND_LEGS_FORWARD_ONLY: no se elimina evidencia financiera')
}
