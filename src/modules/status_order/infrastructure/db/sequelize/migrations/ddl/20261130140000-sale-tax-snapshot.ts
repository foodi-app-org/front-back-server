import { createHash } from 'node:crypto'
import {
 DataTypes, type QueryInterface, type Transaction
} from 'sequelize'

import { PG_LOCK_TIMEOUT, withLockRetry } from '../../../../../../../shared/infrastructure/db/sequelize/migrations/lock-retry'
import {
 columnsSaleTaxLine, SALE_TAX_LINE_INDEXES, SALE_TAX_LINE_MODEL
} from '../../models/sequelize-sale-tax-line.model'
import { STATUS_ORDER_MODEL } from '../../models/sequelize-status_orders.model'

/**
 * TAX-2.3: snapshot fiscal de la venta. Aditiva, por tenant, idempotente; todo nullable y SIN backfill
 * (las ventas existentes quedan sin `taxEngineVersion` y se verifican en modo antiguo).
 *
 * - product_models_sold: taxRate, taxIncluded, taxBase, taxAmount, taxKind, taxAmountPerUnit.
 *   `taxCode` ya existe (hereda columnsProduct, migración 20261130130000) y en la fila VENDIDA
 *   guarda el código EFECTIVO resuelto al vender, no el configurado en el producto.
 * - orders_statuses (cabecera de venta): taxEngineVersion, taxIncludedTotal, taxAddedTotal.
 * - sale_tax_lines: desglose por tarifa (taxSummary). saleId = orders_statuses.stPId (FK lógica).
 *   UNIQUE (saleId, taxCode, taxKind, rate): un reintento nunca duplica el desglose.
 */
const SOLD = 'product_models_sold'
const SOLD_COLUMNS = {
  taxRate: { type: DataTypes.DECIMAL(7, 4), allowNull: true },
  taxIncluded: { type: DataTypes.BOOLEAN, allowNull: true },
  taxBase: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
  taxAmount: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
  taxKind: { type: DataTypes.STRING(10), allowNull: true },
  taxAmountPerUnit: { type: DataTypes.DECIMAL(14, 2), allowNull: true }
} as const
const ORDER_COLUMNS = {
  taxEngineVersion: { type: DataTypes.INTEGER, allowNull: true },
  taxIncludedTotal: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
  taxAddedTotal: { type: DataTypes.DECIMAL(14, 2), allowNull: true }
} as const
const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table|no table/i.test(error instanceof Error ? error.message : String(error))
const describe = async (qi: QueryInterface, table: { tableName: string, schema: string }): Promise<Record<string, unknown> | null> => {
  try {
    // describeTable no acepta transacción: lee el catálogo fuera de ella (no toma locks de tabla).
    return await qi.describeTable(table)
  } catch (error) {
    if (missingTable(error)) return null
    throw error
  }
}

export const indexNames = (schemaName: string) => {
  const ix = `stl_${createHash('sha256').update(schemaName).digest('hex').slice(0, 12)}`

  return { sale: `${ix}_sale_rate_uq`, storeDate: `${ix}_store_date_idx` }
}

/**
 * R9.05 (DAT-12): en Postgres todo el `up` corre en UNA transacción (el DDL de PG es transaccional): un fallo a
 * mitad no deja columnas ni tabla a medias. En SQLite se mantiene sin transacción (idempotente por `describe`).
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  if (qi.sequelize.getDialect() === 'postgres') {
    // H3/H6/N30 (lote 5): lock_timeout 5 s con 3 intentos; si sigue sin lock, lanza: el tenant-runner marca el
    // tenant (register-sale responde TENANT_SCHEMA_OUTDATED) y lo reintenta en segundo plano con backoff.
    await withLockRetry(async () => {
      await qi.sequelize.transaction(async transaction => {
        await qi.sequelize.query(PG_LOCK_TIMEOUT, { transaction })
        await apply(qi, schemaName, transaction)
      })
    })

    return
  }
  await apply(qi, schemaName)
}

async function apply (qi: QueryInterface, schemaName: string, transaction?: Transaction): Promise<void> {
  // Sin transacción (SQLite) no se pasa el argumento de opciones: mismas llamadas que antes de R9.05.
  const tx: [] | [{ transaction: Transaction }] = transaction ? [{ transaction }] : []

  for (const [tableName, definitions] of [[SOLD, SOLD_COLUMNS], [STATUS_ORDER_MODEL, ORDER_COLUMNS]] as const) {
    const table = { tableName, schema: schemaName }
    const columns = await describe(qi, table)

    if (!columns) continue
    for (const [column, definition] of Object.entries(definitions)) {
      if (!(column in columns)) await qi.addColumn(table, column, { ...definition }, ...tx)
    }
  }

  const lines = { tableName: SALE_TAX_LINE_MODEL, schema: schemaName }

  if (!await describe(qi, lines)) await qi.createTable(lines, { ...columnsSaleTaxLine }, ...tx)
  const names = indexNames(schemaName)
  const existing = new Set((await qi.showIndex(lines, ...tx) as Array<{ name: string }>).map(index => index.name))

  for (const key of ['sale', 'storeDate'] as const) {
    const { fields, unique } = SALE_TAX_LINE_INDEXES[key]

    if (!existing.has(names[key])) await qi.addIndex(lines, [...fields], { name: names[key], ...(unique ? { unique } : {}), ...tx[0] })
  }
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  await qi.dropTable({ tableName: SALE_TAX_LINE_MODEL, schema: schemaName }).catch(() => undefined)
  for (const [tableName, definitions] of [[SOLD, SOLD_COLUMNS], [STATUS_ORDER_MODEL, ORDER_COLUMNS]] as const) {
    const table = { tableName, schema: schemaName }
    const columns = await describe(qi, table)

    if (!columns) continue
    for (const column of Object.keys(definitions)) {
      if (column in columns) await qi.removeColumn(table, column)
    }
  }
}
