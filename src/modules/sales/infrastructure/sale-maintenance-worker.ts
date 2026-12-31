import { Sequelize } from 'sequelize'
import { syncSaleCostRollup } from '@modules/inventory_valuation/infrastructure/persistence/sale-cost-rollup'
import { partitionKeyOf, partitionSuffix } from '@shared/domain/partitioning/partition-key'
import { isTenantSchemaOutdated } from '@shared/infrastructure/db/sequelize/migrations/tenant-runner'
import connect, { sqliteFiles } from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { analyzeStaleTables } from '@shared/infrastructure/db/sequelize/sqlite-maintenance'
import { listStoreIds } from '@shared/infrastructure/db/sequelize/store-ids'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { LogInfo, LogWarning } from '@shared/utils/logger.utils'

import { compareSaleIndexAmounts } from '../../status_order/infrastructure/persistence/sale-index-amounts'
import { syncSaleRollup } from './persistence/sale-rollup'
import { reconcileSaleTotals, type SaleTotalsReconciliation } from './persistence/sale-totals'

/**
 * Upkeep of the sale aggregates, outside the path of a sale and of every read (SQLite only):
 *  - rollup refresh (sale-rollup.ts): folds the 15-minute slots marked by the triggers, in bounded
 *    batches; each slot is computed outside the write lock and applied in a short transaction.
 *    Reads stay exact meanwhile (dirty slots are computed live), so this only keeps them fast.
 *  - reconciliation (sale-totals.ts): compares the transactional counters with the rows in one
 *    read-only statement, on a connection of its own (the scan never holds the shared connection
 *    nor a write lock), and on a difference corrects it in a short write transaction; it also
 *    checks that sale_index carries the header's amounts (read only, reported).
 * Tenants run one after another; an interval of 0 disables a task.
 */
export interface SaleMaintenanceOptions {
  rollupMs?: number
  reconcileMs?: number
  /** Delay of the first reconciliation after start (the start is busy enough). */
  reconcileDelayMs?: number
  rollupBatch?: number
  db?: Sequelize
  /** Connection for the long read-only comparisons; by default its own read-only connection to the file. */
  reader?: Sequelize
  stores?: () => Promise<string[]>
}

export interface SaleMaintenance {
  rollup: () => Promise<void>
  reconcile: () => Promise<Record<string, SaleTotalsReconciliation & { indexMismatches: number }>>
  /** Last reconciliation per tenant (diagnostics). */
  last: () => Record<string, SaleTotalsReconciliation & { indexMismatches: number }>
  stop: () => Promise<void>
}

const positive = (raw: string | undefined, fallback: number): number => {
  const value = Number(raw)

  return raw !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback
}

export const saleMaintenanceSettings = (env: NodeJS.ProcessEnv = process.env): Required<Pick<SaleMaintenanceOptions, 'rollupMs' | 'reconcileMs' | 'reconcileDelayMs' | 'rollupBatch'>> => ({
  rollupMs: positive(env.SALE_ROLLUP_SYNC_MS, 15_000),
  reconcileMs: positive(env.SALE_TOTALS_RECONCILE_MS, 6 * 60 * 60_000),
  reconcileDelayMs: positive(env.SALE_TOTALS_RECONCILE_DELAY_MS, 2 * 60_000),
  rollupBatch: positive(env.SALE_ROLLUP_BATCH, 500) || 500
})

const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

/**
 * Source tables of the live rollup reads: the sale index and the current quarter's sale, line and extra
 * partitions. Their planner statistics are checked before each sync (bounded counts, ANALYZE in the write
 * queue only when a table doubled): with "1 row" statistics the rollup read took minutes and, on the
 * shared connection, stopped every sale (stage-6 load test).
 */
export const rollupSourceTable = (table: string, now: Date = new Date()): boolean => {
  // Business-zone quarter, as the partitions are named (not UTC: the evening of the last day of a quarter).
  const quarter = partitionSuffix(partitionKeyOf(now, 'QUARTER'))

  return table.endsWith('.sale_index') || [`.sale_p_${quarter}`, `.sale_line_p_${quarter}`, `.sale_line_extra_p_${quarter}`].some(suffix => table.endsWith(suffix))
}

export function startSaleMaintenance (options: SaleMaintenanceOptions = {}): SaleMaintenance {
  const settings = { ...saleMaintenanceSettings(), ...options }
  const db = options.db ?? connect()
  const stores = options.stores ?? listStoreIds
  let ownReader: Sequelize | null = null
  const reader = async (): Promise<Sequelize> => {
    if (options.reader) return options.reader
    if (options.db) return options.db
    if (!ownReader) {
      const file = sqliteFiles()?.database

      if (!file) return db
      ownReader = new Sequelize({ dialect: 'sqlite', storage: file, logging: false, pool: { max: 1, min: 0 } })
      await ownReader.query('PRAGMA query_only = 1')
      await ownReader.query('PRAGMA busy_timeout = 5000')
    }

    return ownReader
  }
  const results: Record<string, SaleTotalsReconciliation & { indexMismatches: number }> = {}
  let stopped = false
  let rolling: Promise<void> | null = null
  let reconciling: Promise<typeof results> | null = null
  const live = async (): Promise<string[]> => (await stores()).filter(store => !isTenantSchemaOutdated(store))
  const rollup = (): Promise<void> => {
    if (stopped) return Promise.resolve()
    rolling ??= (async () => {
      await analyzeStaleTables(db, undefined, table => rollupSourceTable(table)).catch(error => { LogWarning(`[sale-rollup] estadísticas: ${message(error)}`) })
      for (const store of await live()) {
        if (stopped) break
        try {
          await syncSaleRollup(db, store, settings.rollupBatch)
          // Frozen-cost rollup (inventory_valuation): same dirty-slot mechanism and batch.
          await syncSaleCostRollup(db, store, settings.rollupBatch)
        } catch (error) {
          LogWarning(`[sale-rollup] ${store}: ${message(error)}`)
        }
      }
    })().catch(error => { LogWarning(`[sale-rollup] ${message(error)}`) }).finally(() => { rolling = null })

    return rolling
  }
  const reconcile = (): Promise<typeof results> => {
    if (stopped) return Promise.resolve(results)
    reconciling ??= (async () => {
      for (const store of await live()) {
        if (stopped) break
        try {
          const read = await reader()
          const result = await reconcileSaleTotals(db, store, read)

          if (!result) continue
          const mismatches = await compareSaleIndexAmounts(sequelizeSqlPort(store, null, read))

          results[store] = { ...result, indexMismatches: mismatches.length }
          if (result.differences.length) {
            LogWarning(`[sale-totals] ${store}: contadores corregidos (${result.differences.length} diferencias): ${JSON.stringify(result.differences.slice(0, 5))}`)
          }
          if (mismatches.length) {
            LogWarning(`[sale-totals] ${store}: ${mismatches.length} ventas con montos del índice distintos de su cabecera: ${JSON.stringify(mismatches.slice(0, 5))}`)
          }
        } catch (error) {
          LogWarning(`[sale-totals] ${store}: conciliación fallida: ${message(error)}`)
        }
      }

      return results
    })().finally(() => { reconciling = null })

    return reconciling
  }

  if (db.getDialect() !== 'sqlite') {
    return { rollup: async () => undefined, reconcile: async () => results, last: () => results, stop: async () => undefined }
  }
  const timers: Array<ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>> = []
  const unref = <T extends { unref?: () => unknown }>(timer: T): T => { timer.unref?.()

 return timer }

  if (settings.rollupMs > 0) timers.push(unref(setInterval(() => { void rollup() }, settings.rollupMs)))
  if (settings.reconcileMs > 0) {
    timers.push(unref(setTimeout(() => {
      void reconcile().then(r => { LogInfo(`[sale-totals] conciliación: ${Object.keys(r).length} comercios`) })
      timers.push(unref(setInterval(() => { void reconcile() }, settings.reconcileMs)))
    }, settings.reconcileDelayMs)))
  }

  return {
    rollup,
    reconcile,
    last: () => results,
    stop: async () => {
      stopped = true
      for (const timer of timers) clearTimeout(timer as ReturnType<typeof setTimeout>)
      await Promise.all([rolling, reconciling])
      await ownReader?.close()
    }
  }
}
