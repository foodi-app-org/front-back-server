import {
 QueryTypes, type Sequelize, type Transaction
} from 'sequelize'

import { stockSourceColumns, type StockSourceDocument } from '../domain/types'

/** Acceso mínimo para consultar el catálogo del motor dentro de la transacción del movimiento. */
export interface StockHistoryProbe {
  dialect: string
  /** Esquema del comercio (`tenant_<id>`); viaja como parámetro, nunca interpolado. */
  schema: string
  query: <T>(sql: string, params: Record<string, unknown>) => Promise<T[]>
}

const SOURCE_COLUMNS = ['sourceDocType', 'sourceDocId'] as const
/** Tablas de comercio que ya tienen las columnas consultadas. Solo se recuerda el resultado positivo. */
const withColumns = new Set<string>()

/**
 * ¿La tabla del comercio tiene todas las columnas indicadas? Criterio único para nombrar columnas de una
 * migración que puede no haber corrido en ese comercio. Se consulta el catálogo (information_schema en Postgres,
 * `pragma_table_info` en SQLite): una sentencia fallida abortaría la transacción en Postgres. Si faltan no se
 * guarda nada en caché, así la migración posterior se detecta en la siguiente operación sin reiniciar el proceso.
 */
export async function tableHasColumns (probe: StockHistoryProbe, table: string, columns: readonly string[]): Promise<boolean> {
  const key = `${probe.dialect}:${probe.schema}:${table}:${columns.join(',')}`

  if (withColumns.has(key)) return true
  const rows = probe.dialect === 'postgres'
    ? await probe.query<{ name: string }>('SELECT column_name AS name FROM information_schema.columns WHERE table_schema = :schema AND table_name = :table', { schema: probe.schema, table })
    : await probe.query<{ name: string }>('SELECT name FROM pragma_table_info(:physical)', { physical: `${probe.schema}.${table}` })
  const names = new Set(rows.map(row => row.name))
  const present = columns.every(column => names.has(column))

  if (present) withColumns.add(key)

  return present
}

/** 2.4: ¿el `stock_history` del comercio tiene las columnas de origen (migración 20261201172100)? */
export async function stockHistoryHasSource (probe: StockHistoryProbe): Promise<boolean> {
  return await tableHasColumns(probe, 'stock_history', SOURCE_COLUMNS)
}

/**
 * Columnas de origen que debe nombrar la fila de kardex: las de `stockSourceColumns` si hay documento y el
 * comercio tiene las columnas; ninguna en otro caso (la fila se escribe sin origen, como antes de 2.4, y la
 * venta o la devolución no fallan). Criterio único de los tres escritores con origen.
 */
export async function stockHistorySourceRow (
  probe: StockHistoryProbe,
  source: StockSourceDocument | null | undefined
): Promise<Partial<ReturnType<typeof stockSourceColumns>>> {
  if (!source) return {}

  return await stockHistoryHasSource(probe) ? stockSourceColumns(source) : {}
}

/** Sonda sobre la conexión Sequelize, dentro de la transacción del movimiento si la hay. */
export const sequelizeStockHistoryProbe = (db: Sequelize, schema: string, transaction?: Transaction | null): StockHistoryProbe => ({
  dialect: db.getDialect(),
  schema,
  query: async <T>(sql: string, params: Record<string, unknown>) =>
    await db.query(sql, { replacements: params, type: QueryTypes.SELECT, transaction }) as T[]
})
