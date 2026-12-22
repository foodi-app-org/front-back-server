import { createHash } from 'node:crypto'

import type { TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import type { SaleFacts } from '../../sales/domain/sale-settlement'
import {
 countReading, currentStreak, isValidBarcode, lifetimeSalesReadings
} from '../domain/lifetime-metrics'
import { bogotaMonthKey, rewardsMonth } from '../domain/monthly-period'
import type { MetricReading } from '../domain/rule-engine'

export interface LifetimeSalesSource {
  cohort(range: { startAt: string; endAt: string }, tx: TransactionPort): Promise<SaleFacts[]>
  /** First sale instant (ISO) of the source, or null. */
  firstSaleAt(tx: TransactionPort): Promise<string | null>
  /** Change detector of the source. */
  version(tx: TransactionPort): Promise<string>
}

export type LifetimeSnapshot = { readings: Map<string, MetricReading>; streak: number; fingerprint: string }

/** `public.<table>` for the shared tables, quoted the same way the tenant tables are. */
export type PublicTable = (name: string) => string
export const sqlitePublicTable: PublicTable = name => `"public.${name}"`

export const iso = (value: unknown): string | null => {
  if (value === null || value === undefined) return null
  const parsed = value instanceof Date ? value : new Date(String(value).trim().replace(' ', 'T').replace(/ ?\+00:00$/, 'Z'))

  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

/**
 * Reads the metrics registered in LIFETIME_METRICS from their real sources. Sales go through
 * the existing facts repository (month by month, so no query exceeds SQLite's variable limit).
 */
export class LifetimeMetricsReader {
  constructor(
    private readonly store: string,
    private readonly sales: LifetimeSalesSource,
    private readonly publicTable: PublicTable = sqlitePublicTable
  ) {}

  /** Cheap change detector; the sweep skips the full read when nothing relevant changed. */
  async fingerprint(tx: TransactionPort, now: Date): Promise<string> {
    const parts = await tx.query<Record<string, unknown>>(`SELECT
        (SELECT COUNT(*) || ':' || COALESCE(MAX(COALESCE("cancelledAt","confirmedAt","requestedAt")),'') FROM ${tx.table('sale_refunds')} WHERE "idStore"=:store) AS "refunds",
        (SELECT COUNT(*) || ':' || COALESCE(MAX("updatedAt"),'') FROM ${tx.table('product_models')}) AS "products",
        (SELECT COUNT(*) || ':' || COALESCE(MAX("updatedAt"),'') FROM ${tx.table('employees')} WHERE "idStore"=:store) AS "employees",
        (SELECT COUNT(*) FROM ${tx.table('cash_sessions')} WHERE "idStore"=:store AND "status"='CLOSED') AS "cash",
        0 AS "none"`, { store: this.store })
    const whatsappReady = await countIfExists(tx, this.publicTable('whatsapp_sessions'), '"idStore"=:store AND "status"=\'ready\'', { store: this.store })
    const sales = await this.sales.version(tx)

    return createHash('sha256').update(JSON.stringify([sales, parts[0], whatsappReady, bogotaMonthKey(now), Math.floor((now.getTime() - 5 * 3_600_000) / 86_400_000)])).digest('hex')
  }

  async lifetimeCohort(tx: TransactionPort, now: Date): Promise<SaleFacts[]> {
    const firstAt = iso(await this.sales.firstSaleAt(tx))

    if (!firstAt) return []
    const cohort: SaleFacts[] = []
    const end = now.toISOString()
    let start = rewardsMonth(bogotaMonthKey(new Date(firstAt))).periodStart

    while (start < end) {
      const next = rewardsMonth(bogotaMonthKey(new Date(start))).endAt
      const upper = next < end ? next : end

      // Uno a uno: `push(...ventas)` agota la pila cuando un mes trae cientos de miles de ventas.
      for (const sale of await this.sales.cohort({ startAt: start, endAt: upper }, tx)) cohort.push(sale)
      start = next
    }

    return cohort
  }

  async read(tx: TransactionPort, now: Date): Promise<LifetimeSnapshot> {
    const fingerprint = await this.fingerprint(tx, now)
    const cohort = await this.lifetimeCohort(tx, now)
    const cutoff = now.toISOString()
    const readings = lifetimeSalesReadings(cohort, cutoff)
    const [products] = await tx.query<{ active: number }>(`SELECT COUNT(*) AS "active" FROM ${tx.table('product_models')} WHERE "pState"=1`)

    readings.set('products.active.count', countReading(Number(products?.active ?? 0)))
    const barcodes = await tx.query<{ code: string }>(`SELECT DISTINCT "ProBarCode" AS "code" FROM ${tx.table('product_models')}
      WHERE "pState"=1 AND "ProBarCode" IS NOT NULL AND "ProBarCode"<>''`)

    readings.set('products.barcode.count', countReading(barcodes.filter(b => isValidBarcode(b.code)).length))

    const [cash] = await tx.query<{ balanced: number }>(`SELECT COUNT(*) AS "balanced" FROM ${tx.table('cash_sessions')}
      WHERE "idStore"=:store AND "status"='CLOSED' AND "varianceMinor"=0`, { store: this.store })

    readings.set('cash.sessions.balanced.count', countReading(Number(cash?.balanced ?? 0)))

    // The owner's own membership (inserted at store creation) is not part of the team.
    const [employees] = await tx.query<{ active: number }>(`SELECT COUNT(*) AS "active" FROM ${tx.table('employees')}
      WHERE "idStore"=:store AND "status"='ACTIVE' AND "eState">0${await notOwner(tx, this.publicTable)}`, { store: this.store })

    readings.set('employees.active.count', countReading(Number(employees?.active ?? 0)))

    const [store] = await tableExists(tx, this.publicTable('stores'))
      ? await tx.query<{ createdAt: unknown }>(`SELECT "createdAt" FROM ${this.publicTable('stores')} WHERE "idStore"=:store`, { store: this.store })
      : []
    const createdAt = iso(store?.createdAt)

    readings.set('store.age.days', countReading(createdAt ? (now.getTime() - Date.parse(createdAt)) / 86_400_000 : 0))

    readings.set('whatsapp.ready.count', countReading(await countIfExists(tx, this.publicTable('whatsapp_sessions'), '"idStore"=:store AND "status"=\'ready\'', { store: this.store })))

    const streak = currentStreak(cohort, cutoff)

    // Display-only reading (not registered in LIFETIME_METRICS, so no rule can reference it).
    readings.set('sales.active_days.current', countReading(streak))

    return { readings, streak, fingerprint }
  }
}

/** Whether a quoted SQLite table name ("schema.table") exists; optional sources count as zero. */
export async function tableExists(tx: TransactionPort, quoted: string): Promise<boolean> {
  const name = quoted.replace(/^"|"$/g, '').replace(/""/g, '"')
  const rows = await tx.query('SELECT 1 FROM sqlite_master WHERE type=\'table\' AND name=:name', { name })

  return rows.length > 0
}

async function countIfExists (tx: TransactionPort, table: string, where: string, params: Record<string, unknown>): Promise<number> {
  if (!await tableExists(tx, table)) return 0
  const [row] = await tx.query<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${table} WHERE ${where}`, params)

  return Number(row?.n ?? 0)
}

/**
 * Excludes the store owner's membership. Store creation inserts the owner as an employee
 * (20261129150110) before the Rewards bootstrap runs, so counting it would grandfather every new store.
 */
async function notOwner(tx: TransactionPort, publicTable: PublicTable): Promise<string> {
  if (!await tableExists(tx, publicTable('stores'))) return ''

  return ` AND "idUser" IS NOT (SELECT s."id" FROM ${publicTable('stores')} s WHERE s."idStore"=:store)`
}

/** Used by the backfill: earlier sales, employees (other than the owner) or WhatsApp sessions grandfather the features. */
export async function hasFeatureUsage(tx: TransactionPort, store: string, publicTable: PublicTable = sqlitePublicTable): Promise<boolean> {
  const params = { store }
  // sale_index belongs to the tenant: every row is a sale of this store.
  const used = await countIfExists(tx, tx.table('sale_index'), '1=1', params) +
    await countIfExists(tx, tx.table('employees'), `"idStore"=:store${await notOwner(tx, publicTable)}`, params) +
    await countIfExists(tx, publicTable('whatsapp_sessions'), '"idStore"=:store', params)

  return used > 0
}
