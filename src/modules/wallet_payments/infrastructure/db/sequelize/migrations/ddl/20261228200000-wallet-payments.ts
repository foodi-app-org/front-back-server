import { createHash } from 'node:crypto'

import type { QueryInterface } from 'sequelize'

import { WALLET_TABLES } from '../../models/sequelize-wallet.models'

/**
 * Cobros electrónicos verificados: tablas nuevas, por comercio e idempotentes. No toca ventas, pagos ni contabilidad.
 * Los índices únicos son la última barrera contra un cobro aplicado dos veces.
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  // En SQLite los nombres de índice son globales al archivo: llevan la huella del comercio.
  const prefix = `wal_${createHash('sha256').update(schemaName).digest('hex').slice(0, 12)}`
  const table = (name: string): string => qi.sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${name}"` : `"${schemaName}.${name}"`

  await qi.sequelize.transaction(async transaction => {
    for (const [tableName, , columns] of WALLET_TABLES) await qi.createTable({ schema: schemaName, tableName }, { ...columns }, { transaction })
    const index = async (on: string, name: string, columns: string, unique = false, where = ''): Promise<void> => {
      await qi.sequelize.query(`CREATE ${unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS "${prefix}_${name}" ON ${table(on)} (${columns})${where}`, { transaction })
    }

    await index('wallet_accounts', 'account_active', '"provider"', true, ' WHERE "status" = \'ACTIVE\'')
    await index('wallet_manual_accounts', 'manual_current', '"provider"', true, ' WHERE "status" IN (\'ACTIVE\', \'PAUSED\')')
    await index('wallet_checkouts', 'checkout_open', '"saleReference"', true, ' WHERE "status" = \'OPEN\'')
    // Una mesa o un pedido en espera se cobra una sola vez, aunque cada caja le dé su propia referencia.
    await index('wallet_checkouts', 'checkout_account', '"accountKey"', true, ' WHERE "status" = \'OPEN\' AND "accountKey" IS NOT NULL')
    await index('wallet_checkouts', 'checkout_reference', '"saleReference", "createdAtMs"')
    await index('wallet_checkouts', 'checkout_state', '"status", "nextSettleAtMs"')
    await index('wallet_attempts', 'attempt_live', '"checkoutId"', true, ' WHERE "status" IN (\'REQUESTING\', \'PENDING\', \'REVERSAL_REQUIRED\', \'REVERSING\')')
    await index('wallet_attempts', 'attempt_checkout', '"checkoutId", "createdAtMs"')
    await index('wallet_attempts', 'attempt_reference', '"reference"', true)
    await index('wallet_attempts', 'attempt_transaction', '"provider", "environment", "transactionId"', true, ' WHERE "transactionId" IS NOT NULL')
    await index('wallet_attempts', 'attempt_due', '"status", "nextCheckAtMs"')
    await index('wallet_receipts', 'receipt_external', '"provider", "environment", "merchantCode", "externalId"', true)
    await index('wallet_receipts', 'receipt_attempt', '"attemptId"', true)
    await index('wallet_receipts', 'receipt_checkout', '"checkoutId"')
    await index('wallet_receipts', 'receipt_reference', '"externalId"')
    await index('wallet_events', 'event_checkout', '"checkoutId", "atMs"')
    // Una referencia bancaria repetida se busca en cada confirmación manual.
    await index('sale_payments', 'payment_reference', '"externalReference"', false, ' WHERE "externalReference" IS NOT NULL')
    await index('wallet_events', 'event_open', '"atMs"', false, ' WHERE "incident" AND "resolvedAtMs" IS NULL')
  })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = (name: string): string => qi.sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${name}"` : `"${schemaName}.${name}"`
  const count = async (from: string): Promise<number> => {
    const [[{ found }]] = await qi.sequelize.query(`SELECT COUNT(*) AS "found" FROM ${from}`) as unknown as [[{ found: number | string }]]

    return Number(found)
  }

  if (await count(table('wallet_receipts')) > 0) throw new Error('Hay pagos electrónicos confirmados: la reversión borraría su evidencia')
  if (await count(`${table('wallet_attempts')} WHERE "status" NOT IN ('CANCELLED', 'FAILED', 'REVERSED')`) > 0) throw new Error('Hay cobros electrónicos sin terminar: el cliente aún puede pagarlos')
  if (await count(`${table('wallet_checkouts')} WHERE "status" IN ('OPEN', 'REVIEW')`) > 0) throw new Error('Hay cobros electrónicos abiertos: suéltalos antes, o sus unidades quedarían apartadas')
  for (const [tableName] of [...WALLET_TABLES].reverse()) await qi.dropTable({ schema: schemaName, tableName })
}
