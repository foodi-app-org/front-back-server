import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'

import { hasKardexRollup, kardexMonths, type KardexMonth } from '../persistence/kardex-rollup'

/**
 * Kardex reads used by the inventory resolvers. The physical kardex table is named only here
 * and in the stock repository, so its layout can change without touching the GraphQL layer.
 */
export type KardexRow = Record<string, unknown>

/**
 * Clave cronológica del kardex en SQLite: las filas escritas por el modelo guardan 'AAAA-MM-DD HH:MM:SS.mmm +00:00' y las
 * escritas por SQL 'AAAA-MM-DDTHH:MM:SS.mmmZ'. Comparadas como texto, estas quedaban siempre al final de su día.
 */
export const KARDEX_TIME_SQLITE = 'substr(replace("createdAt",\'T\',\' \'),1,23)'

/** Newest movements of one unit (product or extra). */
export const recentKardexMovements = (tx: TransactionPort, unitId: string, limit: number): Promise<KardexRow[]> =>
  tx.query<KardexRow>(
    `SELECT "id","type","delta","meta","createdAt" FROM ${tx.table('stock_history')}
      WHERE "pId"=:pId ORDER BY ${connect().getDialect() === 'postgres' ? '"createdAt"' : KARDEX_TIME_SQLITE} DESC,"id" DESC LIMIT ${Math.max(1, Math.trunc(limit))}`, { pId: unitId })

/** Movements of one unit in [from, to) (ISO instants). */
export const kardexMovementsBetween = (tx: TransactionPort, unitId: string, from: string, to: string): Promise<KardexRow[]> =>
  tx.query<KardexRow>(
    `SELECT "id","type","delta","meta","createdAt" FROM ${tx.table('stock_history')}
      WHERE "pId"=:pId AND "createdAt" >= :from AND "createdAt" < :to`, { pId: unitId, from, to })

/**
 * Movements of one unit per month of `year` in the business zone, from the kardex rollup (SQLite):
 * independent of the number of movements. Null when the rollup is not available (Postgres, tenant
 * not migrated, historical zone offset): the caller aggregates the rows live.
 */
export const kardexMonthsOf = async (tx: TransactionPort, unitId: string, year: number, timeZone: string): Promise<KardexMonth[] | null> =>
  await hasKardexRollup(tx) ? await kardexMonths(tx, unitId, year, timeZone) : null
