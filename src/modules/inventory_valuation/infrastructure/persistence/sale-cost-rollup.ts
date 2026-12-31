import type { Sequelize } from 'sequelize'
import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { type PhysicalTable, sequelizeSqlPort, type SqlPort } from '@shared/infrastructure/persistence/partitioning'

import type {
 CostCategoryTotals, CostKind, CostRange, CostSlotTotals, CostTotals, CostUnitTotals, OpenUnknownUnits
} from '../../application/sale-cost-store'
import { SLOT_MS } from '../../application/sale-cost-store'
import { SALE_COST_DIRTY, SALE_COST_LINE } from './sale-cost-line.partition'

/**
 * Cost rollup per 15-minute UTC slot of `recognizedAtMs` (the period where a cost counts), next to
 * the partitioned `sale_cost_line` (SQLite only):
 *  - `sale_cost_rollup_slot`: one row per slot and kind (trend).
 *  - `sale_cost_rollup`: one row per slot, kind, charged unit and sold category (by product / category).
 *  - `sale_cost_rollup_dirty`: slots touched since they were last computed. Triggers on every
 *    partition mark it in the statement that changes a row (sale-cost-line.partition.ts).
 * Freshness is the sale rollup's: reads take clean whole slots from the stored rows and compute dirty
 * slots and the partial edges live, so they are exact even if no refresh ever ran. A refresh
 * recomputes only dirty slots, in bounded batches, applying a slot only if its revision did not move.
 *
 * A RETURN is stored in the partition of its original sale but counts in the slot of its
 * confirmation: live reads look at every partition that starts before the end of the range (an index
 * seek per partition); SALE rows only at the partitions that intersect the range.
 */
export const COST_ROLLUP = { slot: 'sale_cost_rollup_slot', detail: 'sale_cost_rollup', dirty: SALE_COST_DIRTY } as const

/**
 * Auditoría 2026-12 (rendimiento): índices cubrientes del detalle por unidad y por categoría. La clave primaria
 * empieza por `slot`: para un rango largo (rentabilidad del año) SQLite recorre el rango y agrupa en un B-tree
 * temporal (1M líneas de costo, 3M filas de detalle: p50 1,7 s). Con el índice cubriente la misma agrupación sale
 * ordenada del índice (0,3 s) con resultados idénticos. El planificador no lo elige solo (prefiere el rango de la
 * clave), así que se usa con INDEXED BY y solo en rangos de al menos LONG_RANGE_SLOTS; uno corto sigue por la clave.
 */
export const COST_ROLLUP_INDEX = { unit: 'sale_cost_rollup_by_unit', category: 'sale_cost_rollup_by_category' } as const
/** ≈ 60 días de franjas de 15 minutos: cruce medido entre el recorrido del rango y el del índice completo. */
export const LONG_RANGE_SLOTS = 60 * 96

type ReadPort = Pick<SqlPort, 'query' | 'table'>
interface Window { fromMs: number, toMs: number }

/** A sale row may sit in the next partition by the milliseconds between its draft and its header. */
const SLACK_MS = 60 * 60_000
const big = (value: unknown): bigint => BigInt(String(value ?? '0').split('.')[0])
const slotExpr = (column = '"recognizedAtMs"'): string => `CAST(${column} / ${SLOT_MS} AS INTEGER)`

function windowsSql (windows: readonly Window[]): string {
  const range = (w: Window): string => `("recognizedAtMs" >= ${Math.trunc(w.fromMs)} AND "recognizedAtMs" < ${Math.trunc(w.toMs)})`

  if (windows.length <= 16) return windows.map(range).join(' OR ')
  const aligned = windows.filter(w => w.fromMs % SLOT_MS === 0 && w.toMs % SLOT_MS === 0)
  const partial = windows.filter(w => !aligned.includes(w))
  const slots: number[] = []

  for (const w of aligned) for (let s = w.fromMs / SLOT_MS; s < w.toMs / SLOT_MS; s++) slots.push(s)
  const bounds = { fromMs: Math.min(...aligned.map(w => w.fromMs)), toMs: Math.max(...aligned.map(w => w.toMs)) }

  return [...partial.map(range), `(${range(bounds)} AND ${slotExpr()} IN (${slots.join(',')}))`].join(' OR ')
}

export function slotWindows (slots: readonly number[]): Window[] {
  const out: Window[] = []

  for (const slot of [...slots].sort((a, b) => a - b)) {
    const last = out[out.length - 1]

    if (last && last.toMs === slot * SLOT_MS) last.toMs += SLOT_MS
    else out.push({ fromMs: slot * SLOT_MS, toMs: (slot + 1) * SLOT_MS })
  }

  return out
}

type Grouping = 'slot' | 'unit' | 'category' | 'detail'
interface LiveRow extends CostTotals { slot: number, kind: CostKind, unitType: string, unitId: string, categoryId: string }

const GROUP_BY: Record<Grouping, readonly string[]> = {
  slot: ['slot', 'kind'],
  unit: ['kind', 'unitType', 'unitId'],
  category: ['kind', 'categoryId', 'unitType'],
  detail: ['slot', 'kind', 'unitType', 'unitId', 'categoryId']
}
const EXPRESSIONS: Record<string, string> = {
  slot: slotExpr(),
  kind: '"kind"',
  // Recipe ingredients are charged to the sold dish (same attribution as the product margin report).
  unitType: 'CASE WHEN "sourceUnitId" IS NOT NULL THEN \'PRODUCT\' ELSE "unitType" END',
  unitId: 'COALESCE("sourceUnitId", "unitId")',
  categoryId: 'COALESCE("categoryId", \'\')'
}

interface CostPartition { table: PhysicalTable, withSales: boolean }

async function partitionsFor (port: ReadPort, windows: readonly Window[]): Promise<CostPartition[]> {
  if (!windows.length) return []
  const from = Math.min(...windows.map(w => w.fromMs))
  const to = Math.max(...windows.map(w => w.toMs))
  const sql = port as SqlPort
  const withSales = new Set((await partitionRouter.forRange(sql, SALE_COST_LINE, new Date(from - SLACK_MS), new Date(to + SLACK_MS))).map(t => t.partitionKey))
  // Returns can be recognized long after their sale's quarter: every partition up to the end of the range.
  const upTo = await partitionRouter.forRange(sql, SALE_COST_LINE, null, new Date(to + SLACK_MS))

  return upTo.map(table => ({ table, withSales: withSales.has(table.partitionKey) }))
}

const keyOf = (row: LiveRow, grouping: Grouping): string => GROUP_BY[grouping].map(field => String(row[field as keyof LiveRow])).join('|')

/** Totals of the rows recognized in `windows`, grouped. Exact: reads the cost lines. */
export async function liveCost (port: ReadPort, windows: readonly Window[], grouping: Grouping): Promise<LiveRow[]> {
  if (!windows.length) return []
  const parts = await partitionsFor(port, windows)

  if (!parts.length) return []
  const fields = GROUP_BY[grouping]
  const select = fields.map(field => `${EXPRESSIONS[field]} AS "${field}"`).join(', ')
  const group = fields.map((_, index) => String(index + 1)).join(', ')
  const condition = windowsSql(windows)
  const statements = parts.map(part => `SELECT ${select}, SUM("qty") AS "qty", CAST(SUM("costMinor") AS TEXT) AS "cost",
      SUM(CASE WHEN "costMinor" IS NULL THEN "qty" ELSE 0 END) AS "unknownQty"
    FROM ${part.table} WHERE (${condition}) ${part.withSales ? '' : 'AND "kind" = \'RETURN\''} GROUP BY ${group}`)
  const out = new Map<string, LiveRow>()

  // SQLite caps a compound SELECT at 500 terms: partitions are read in groups.
  for (let start = 0; start < statements.length; start += 100) {
    const rows = await port.query<Record<string, unknown>>(statements.slice(start, start + 100).join('\nUNION ALL\n'))

    for (const raw of rows) {
      const row: LiveRow = {
        slot: Number(raw.slot ?? 0), kind: raw.kind as CostKind, unitType: String(raw.unitType ?? ''), unitId: String(raw.unitId ?? ''), categoryId: String(raw.categoryId ?? ''),
        qty: Number(raw.qty ?? 0), costMinor: big(raw.cost), unknownQty: Number(raw.unknownQty ?? 0)
      }
      const key = keyOf(row, grouping)
      const acc = out.get(key)

      if (acc) { acc.qty += row.qty; acc.costMinor += row.costMinor; acc.unknownQty += row.unknownQty } else out.set(key, row)
    }
  }

  return [...out.values()]
}

/**
 * Unidades sin costo del rango que no se compensan dentro de su propia venta. Una venta y sus devoluciones viven en la
 * misma partición, así que agrupar por venta en cada una es exacto. En vivo: el resumen no guarda la venta.
 */
export async function liveOpenUnknown (port: ReadPort, range: CostRange): Promise<OpenUnknownUnits[]> {
  const out = new Map<string, OpenUnknownUnits>()
  const statements = (await partitionsFor(port, [range])).map(part => `SELECT "unitType", "unitId", SUM(ABS("net")) AS "qty" FROM (
      SELECT ${EXPRESSIONS.unitType} AS "unitType", ${EXPRESSIONS.unitId} AS "unitId", SUM(CASE WHEN "kind" = 'RETURN' THEN -"qty" ELSE "qty" END) AS "net"
      FROM ${part.table} WHERE (${windowsSql([range])}) AND "costMinor" IS NULL ${part.withSales ? '' : 'AND "kind" = \'RETURN\''}
      GROUP BY COALESCE("saleId", "saleRef"), 1, 2) WHERE "net" <> 0 GROUP BY 1, 2`)

  for (let start = 0; start < statements.length; start += 100) {
    for (const row of await port.query<Record<string, unknown>>(statements.slice(start, start + 100).join('\nUNION ALL\n'))) {
      const key = `${String(row.unitType)}|${String(row.unitId)}`
      const acc = out.get(key) ?? { unitType: String(row.unitType), unitId: String(row.unitId), qty: 0 }

      acc.qty += Number(row.qty ?? 0)
      out.set(key, acc)
    }
  }

  return [...out.values()]
}

const installed = new Map<string, boolean>()

/** Whether a rollup table exists for the port's tenant (cached once found). */
export async function hasCostRollup (port: ReadPort, table: string = COST_ROLLUP.detail): Promise<boolean> {
  const name = port.table(table)

  if (installed.get(name)) return true
  try {
    const rows = await port.query<{ n: number }>('SELECT COUNT(*) AS "n" FROM sqlite_master WHERE "type" = \'table\' AND "name" = :name', { name: name.replace(/^"|"$/g, '') })
    const found = Number(rows[0]?.n ?? 0) > 0

    if (found) installed.set(name, true)

    return found
  } catch {
    return false
  }
}

async function plan (port: ReadPort, range: Window): Promise<{ stored: { from: number, to: number, dirty: number[] } | null, live: Window[] }> {
  if (range.toMs <= range.fromMs) return { stored: null, live: [] }
  if (!await hasCostRollup(port) || !await hasCostRollup(port, COST_ROLLUP.slot) || !await hasCostRollup(port, COST_ROLLUP.dirty)) return { stored: null, live: [range] }
  const from = Math.ceil(range.fromMs / SLOT_MS)
  const to = Math.floor(range.toMs / SLOT_MS)

  if (from >= to) return { stored: null, live: [range] }
  const dirty = (await port.query<{ slot: number | string }>(`SELECT "slot" FROM ${port.table(COST_ROLLUP.dirty)} WHERE "slot" >= :from AND "slot" < :to`, { from, to })).map(row => Number(row.slot))
  const live: Window[] = []

  if (range.fromMs < from * SLOT_MS) live.push({ fromMs: range.fromMs, toMs: from * SLOT_MS })
  if (to * SLOT_MS < range.toMs) live.push({ fromMs: to * SLOT_MS, toMs: range.toMs })
  live.push(...slotWindows(dirty))

  return { stored: { from, to, dirty }, live }
}

async function hasIndex (port: ReadPort, index: string): Promise<boolean> {
  const name = port.table(index)

  if (installed.get(name)) return true
  try {
    const rows = await port.query<{ n: number }>('SELECT COUNT(*) AS "n" FROM sqlite_master WHERE "type" = \'index\' AND "name" = :name', { name: name.replace(/^"|"$/g, '') })
    const found = Number(rows[0]?.n ?? 0) > 0

    if (found) installed.set(name, true)

    return found
  } catch {
    return false
  }
}

/** `INDEXED BY` del índice cubriente cuando el rango es largo y el índice existe; vacío en otro caso (misma respuesta). */
async function coveringHint (port: ReadPort, stored: { from: number, to: number }, index: string): Promise<string> {
  if (stored.to - stored.from < LONG_RANGE_SLOTS) return ''

  return await hasIndex(port, index) ? `INDEXED BY ${port.table(index)}` : ''
}

const exclude = (dirty: readonly number[]): string => dirty.length ? `AND "slot" NOT IN (${dirty.map(Math.trunc).join(',')})` : ''
const totalsOf = (row: Record<string, unknown>): CostTotals => ({ qty: Number(row.qty ?? 0), costMinor: big(row.cost), unknownQty: Number(row.unknownQty ?? 0) })
const AGGREGATES = 'SUM("qty") AS "qty", CAST(SUM("costMinor") AS TEXT) AS "cost", SUM("unknownQty") AS "unknownQty"'

function merge<T extends CostTotals> (rows: readonly T[], key: (row: T) => string): T[] {
  const out = new Map<string, T>()

  for (const row of rows) {
    const acc = out.get(key(row))

    if (acc) { acc.qty += row.qty; acc.costMinor += row.costMinor; acc.unknownQty += row.unknownQty } else out.set(key(row), { ...row })
  }

  return [...out.values()]
}

/** Cost per 15-minute slot and kind recognized in [fromMs, toMs). Exact. */
export async function rollupCostSlots (port: ReadPort, range: CostRange): Promise<CostSlotTotals[]> {
  const { stored, live } = await plan(port, range)
  const rows: CostSlotTotals[] = (await liveCost(port, live, 'slot')).map(row => ({ slot: row.slot, kind: row.kind, qty: row.qty, costMinor: row.costMinor, unknownQty: row.unknownQty }))

  if (stored) {
    const kept = await port.query<Record<string, unknown>>(
      `SELECT "slot", "kind", "qty", CAST("costMinor" AS TEXT) AS "cost", "unknownQty" FROM ${port.table(COST_ROLLUP.slot)}
        WHERE "slot" >= :from AND "slot" < :to ${exclude(stored.dirty)}`, { from: stored.from, to: stored.to })

    for (const row of kept) rows.push({ slot: Number(row.slot), kind: row.kind as CostKind, ...totalsOf(row) })
  }

  return merge(rows, row => `${row.slot}|${row.kind}`).sort((a, b) => a.slot - b.slot || a.kind.localeCompare(b.kind))
}

/** Cost per charged unit and kind recognized in [fromMs, toMs). Exact. */
export async function rollupCostByUnit (port: ReadPort, range: CostRange): Promise<CostUnitTotals[]> {
  const { stored, live } = await plan(port, range)
  const rows: CostUnitTotals[] = (await liveCost(port, live, 'unit')).map(row => ({ unitType: row.unitType, unitId: row.unitId, kind: row.kind, qty: row.qty, costMinor: row.costMinor, unknownQty: row.unknownQty }))

  if (stored) {
    const kept = await port.query<Record<string, unknown>>(
      `SELECT "unitType", "unitId", "kind", ${AGGREGATES} FROM ${port.table(COST_ROLLUP.detail)} ${await coveringHint(port, stored, COST_ROLLUP_INDEX.unit)}
        WHERE "slot" >= :from AND "slot" < :to ${exclude(stored.dirty)} GROUP BY "unitType", "unitId", "kind"`, { from: stored.from, to: stored.to })

    for (const row of kept) rows.push({ unitType: String(row.unitType), unitId: String(row.unitId), kind: row.kind as CostKind, ...totalsOf(row) })
  }

  return merge(rows, row => `${row.unitType}|${row.unitId}|${row.kind}`)
}

/** Cost per sold category ('' = none) and kind recognized in [fromMs, toMs). Exact. */
export async function rollupCostByCategory (port: ReadPort, range: CostRange): Promise<CostCategoryTotals[]> {
  const { stored, live } = await plan(port, range)
  const rows: CostCategoryTotals[] = (await liveCost(port, live, 'category')).map(row => ({ categoryId: row.categoryId, kind: row.kind, qty: row.qty, costMinor: row.costMinor, unknownQty: row.unknownQty, extraQty: row.unitType === 'EXTRA' ? row.qty : 0 }))

  if (stored) {
    const kept = await port.query<Record<string, unknown>>(
      `SELECT "categoryId", "kind", ${AGGREGATES}, SUM(CASE WHEN "unitType" = 'EXTRA' THEN "qty" ELSE 0 END) AS "extraQty" FROM ${port.table(COST_ROLLUP.detail)} ${await coveringHint(port, stored, COST_ROLLUP_INDEX.category)}
        WHERE "slot" >= :from AND "slot" < :to ${exclude(stored.dirty)} GROUP BY "categoryId", "kind"`, { from: stored.from, to: stored.to })

    for (const row of kept) rows.push({ categoryId: String(row.categoryId), kind: row.kind as CostKind, ...totalsOf(row), extraQty: Number(row.extraQty ?? 0) })
  }

  const out = new Map<string, CostCategoryTotals>()

  for (const row of rows) {
    const key = `${row.categoryId}|${row.kind}`
    const acc = out.get(key)

    if (acc) { acc.qty += row.qty; acc.costMinor += row.costMinor; acc.unknownQty += row.unknownQty; acc.extraQty += row.extraQty } else out.set(key, { ...row })
  }

  return [...out.values()]
}

/** Creates the rollup tables (idempotent). The dirty table and the triggers come with each partition. */
export async function installSaleCostRollup (sql: SqlPort): Promise<void> {
  await sql.exec(`CREATE TABLE IF NOT EXISTS ${sql.table(COST_ROLLUP.dirty)} ("slot" INTEGER NOT NULL PRIMARY KEY, "rev" INTEGER NOT NULL DEFAULT 1)`)
  await sql.exec(`CREATE TABLE IF NOT EXISTS ${sql.table(COST_ROLLUP.slot)} (
    "slot" INTEGER NOT NULL, "kind" TEXT NOT NULL, "qty" INTEGER NOT NULL, "costMinor" INTEGER NOT NULL, "unknownQty" INTEGER NOT NULL,
    PRIMARY KEY ("slot", "kind")) WITHOUT ROWID`)
  await sql.exec(`CREATE TABLE IF NOT EXISTS ${sql.table(COST_ROLLUP.detail)} (
    "slot" INTEGER NOT NULL, "kind" TEXT NOT NULL, "unitType" TEXT NOT NULL, "unitId" TEXT NOT NULL, "categoryId" TEXT NOT NULL,
    "qty" INTEGER NOT NULL, "costMinor" INTEGER NOT NULL, "unknownQty" INTEGER NOT NULL,
    PRIMARY KEY ("slot", "kind", "unitType", "unitId", "categoryId")) WITHOUT ROWID`)
  await installSaleCostRollupIndexes(sql)
}

/** Índices cubrientes del detalle (idempotente). Comercios ya instalados: migración 20261219130000. */
export async function installSaleCostRollupIndexes (sql: SqlPort): Promise<void> {
  await sql.exec(`CREATE INDEX IF NOT EXISTS ${sql.table(COST_ROLLUP_INDEX.unit)} ON ${sql.table(COST_ROLLUP.detail)}
    ("unitType", "unitId", "kind", "slot", "qty", "costMinor", "unknownQty")`)
  await sql.exec(`CREATE INDEX IF NOT EXISTS ${sql.table(COST_ROLLUP_INDEX.category)} ON ${sql.table(COST_ROLLUP.detail)}
    ("categoryId", "kind", "slot", "qty", "costMinor", "unknownQty")`)
}

/** Marks every slot holding a cost row (by recognition instant) as dirty: the next refreshes rebuild the rollup. Resumable: the marks persist. */
export async function markAllCostSlotsDirty (sql: SqlPort): Promise<number> {
  const tables = await partitionRouter.forRange(sql, SALE_COST_LINE, null, null)

  for (const table of tables) {
    await sql.exec(`INSERT OR IGNORE INTO ${sql.table(COST_ROLLUP.dirty)} ("slot") SELECT DISTINCT ${slotExpr()} FROM ${table}`)
  }
  const [{ n }] = await sql.query<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${sql.table(COST_ROLLUP.dirty)}`)

  return Number(n)
}

/** Empties the rollup tables and marks everything dirty. */
export async function resetSaleCostRollup (sql: SqlPort): Promise<void> {
  for (const table of [COST_ROLLUP.slot, COST_ROLLUP.detail, COST_ROLLUP.dirty]) await sql.exec(`DELETE FROM ${sql.table(table)}`)
  await markAllCostSlotsDirty(sql)
}

interface Pending { slot: number, rev: number }

async function pendingSlots (sql: ReadPort, maxSlots: number): Promise<Pending[]> {
  return (await sql.query<{ slot: number | string, rev: number | string }>(`SELECT "slot", "rev" FROM ${sql.table(COST_ROLLUP.dirty)} ORDER BY "slot" LIMIT ${Math.trunc(maxSlots)}`))
    .map(row => ({ slot: Number(row.slot), rev: Number(row.rev) }))
}

const BATCH = 400

async function insertRows (sql: SqlPort, table: string, columns: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | bigint>>): Promise<void> {
  for (let start = 0; start < rows.length; start += BATCH) {
    const params: Record<string, unknown> = {}
    const values = rows.slice(start, start + BATCH).map((row, r) => `(${row.map((value, c) => {
      const name = `v${r}_${c}`

      params[name] = typeof value === 'bigint' ? value.toString() : value

      return typeof value === 'bigint' ? `CAST(:${name} AS INTEGER)` : `:${name}`
    }).join(',')})`)

    await sql.exec(`INSERT INTO ${table} (${columns.map(c => `"${c}"`).join(',')}) VALUES ${values.join(',')}`, params)
  }
}

interface Computed { detail: LiveRow[] }

async function computeSlots (sql: ReadPort, slots: readonly number[]): Promise<Computed> {
  return { detail: await liveCost(sql, slotWindows(slots), 'detail') }
}

/** Writes the computed slots whose revision is the one read before computing, and clears them. Needs the write transaction. */
async function applySlots (sql: SqlPort, pending: readonly Pending[], computed: Computed): Promise<number> {
  if (!pending.length) return 0
  const current = new Map((await sql.query<{ slot: number | string, rev: number | string }>(
    `SELECT "slot", "rev" FROM ${sql.table(COST_ROLLUP.dirty)} WHERE "slot" IN (${pending.map(p => p.slot).join(',')})`)).map(row => [Number(row.slot), Number(row.rev)]))
  const kept = new Set(pending.filter(p => current.get(p.slot) === p.rev).map(p => p.slot))

  if (!kept.size) return 0
  const list = [...kept].join(',')
  const rows = computed.detail.filter(row => kept.has(row.slot))

  await sql.exec(`DELETE FROM ${sql.table(COST_ROLLUP.slot)} WHERE "slot" IN (${list})`)
  await sql.exec(`DELETE FROM ${sql.table(COST_ROLLUP.detail)} WHERE "slot" IN (${list})`)
  await insertRows(sql, sql.table(COST_ROLLUP.detail), ['slot', 'kind', 'unitType', 'unitId', 'categoryId', 'qty', 'costMinor', 'unknownQty'],
    rows.map(row => [row.slot, row.kind, row.unitType, row.unitId, row.categoryId, row.qty, row.costMinor, row.unknownQty]))
  const slots = merge(rows.map(row => ({ slot: row.slot, kind: row.kind, qty: row.qty, costMinor: row.costMinor, unknownQty: row.unknownQty })), row => `${row.slot}|${row.kind}`)

  await insertRows(sql, sql.table(COST_ROLLUP.slot), ['slot', 'kind', 'qty', 'costMinor', 'unknownQty'], slots.map(row => [row.slot, row.kind, row.qty, row.costMinor, row.unknownQty]))
  await sql.exec(`DELETE FROM ${sql.table(COST_ROLLUP.dirty)} WHERE "slot" IN (${list})`)

  return kept.size
}

/** Recomputes up to `maxSlots` dirty slots inside the caller's write transaction (migrations, tests). */
export async function refreshSaleCostRollup (sql: SqlPort, maxSlots = 50_000): Promise<number> {
  const pending = await pendingSlots(sql, maxSlots)

  if (!pending.length) return 0

  return await applySlots(sql, pending, await computeSlots(sql, pending.map(p => p.slot)))
}

/**
 * Brings the rollup up to date (at most `maxSlots` slots per call; the rest stays dirty and is read
 * live). Computed outside the write lock; the write transaction swaps only the slots whose revision
 * did not change. Resumable by construction: the dirty marks are the cursor.
 */
export async function syncSaleCostRollup (db: Sequelize, idStore: string, maxSlots = 5_000): Promise<number> {
  const read = sequelizeSqlPort(idStore, null, db)

  if (!await hasCostRollup(read, COST_ROLLUP.dirty) || !await hasCostRollup(read)) return 0
  const pending = await pendingSlots(read, maxSlots)

  if (!pending.length) return 0
  const computed = await computeSlots(read, pending.map(p => p.slot))

  return await db.transaction(async transaction => await applySlots(sequelizeSqlPort(idStore, transaction, db), pending, computed))
}

/**
 * Historical rebuild in batches: marks every slot dirty (or resumes the marks left by an interrupted
 * run when `restart` is false) and folds `batch` slots at a time until none is left, or `maxBatches`
 * batches ran. Returns the slots still pending, so a caller can resume later.
 */
export async function rebuildSaleCostRollup (db: Sequelize, idStore: string, options: { batch?: number, maxBatches?: number, restart?: boolean } = {}): Promise<{ folded: number, pending: number }> {
  const { batch = 2_000, maxBatches = Number.MAX_SAFE_INTEGER, restart = true } = options

  if (restart) await db.transaction(async transaction => { await installSaleCostRollup(sequelizeSqlPort(idStore, transaction, db)); await resetSaleCostRollup(sequelizeSqlPort(idStore, transaction, db)) })
  let folded = 0

  for (let run = 0; run < maxBatches; run++) {
    const done = await syncSaleCostRollup(db, idStore, batch)

    if (!done) break
    folded += done
  }
  const [{ n }] = await sequelizeSqlPort(idStore, null, db).query<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${sequelizeSqlPort(idStore, null, db).table(COST_ROLLUP.dirty)}`)

  return { folded, pending: Number(n) }
}

export interface CostDifference { slot: number, kind: CostKind, level: 'slot' | 'detail', key: string, stored: CostTotals | null, direct: CostTotals | null }

const SAME = (a: CostTotals | null, b: CostTotals | null): boolean =>
  (a?.qty ?? 0) === (b?.qty ?? 0) && (a?.costMinor ?? 0n) === (b?.costMinor ?? 0n) && (a?.unknownQty ?? 0) === (b?.unknownQty ?? 0)

/**
 * Compares the STORED rollup rows of the clean whole slots of `range` with the direct computation
 * from `sale_cost_line`, per slot (and per slot, unit and category). Dirty slots are skipped: they
 * are read live and a refresh will fix them. An empty result means the rollup is exact.
 */
export async function reconcileSaleCost (port: ReadPort, range: CostRange, options: { slotsPerChunk?: number } = {}): Promise<CostDifference[]> {
  if (!await hasCostRollup(port) || !await hasCostRollup(port, COST_ROLLUP.slot) || !await hasCostRollup(port, COST_ROLLUP.dirty)) return []
  const first = Math.ceil(range.fromMs / SLOT_MS)
  const last = Math.floor(range.toMs / SLOT_MS)
  const chunk = options.slotsPerChunk ?? 2_000
  const differences: CostDifference[] = []

  for (let from = first; from < last; from += chunk) {
    const to = Math.min(last, from + chunk)
    const dirty = new Set((await port.query<{ slot: number | string }>(`SELECT "slot" FROM ${port.table(COST_ROLLUP.dirty)} WHERE "slot" >= :from AND "slot" < :to`, { from, to })).map(row => Number(row.slot)))
    const clean = Array.from({ length: to - from }, (_, index) => from + index).filter(slot => !dirty.has(slot))

    if (!clean.length) continue
    const direct = { slot: new Map<string, CostTotals>(), detail: new Map<string, CostTotals>() }
    const windows = slotWindows(clean)

    for (const row of await liveCost(port, windows, 'slot')) direct.slot.set(`${row.slot}|${row.kind}`, row)
    for (const row of await liveCost(port, windows, 'detail')) direct.detail.set(`${row.slot}|${row.kind}|${row.unitType}|${row.unitId}|${row.categoryId}`, row)
    const stored = { slot: new Map<string, CostTotals>(), detail: new Map<string, CostTotals>() }
    const slotRows = await port.query<Record<string, unknown>>(`SELECT "slot", "kind", "qty", CAST("costMinor" AS TEXT) AS "cost", "unknownQty" FROM ${port.table(COST_ROLLUP.slot)} WHERE "slot" >= :from AND "slot" < :to`, { from, to })

    for (const row of slotRows) if (!dirty.has(Number(row.slot))) stored.slot.set(`${row.slot}|${row.kind}`, totalsOf(row))
    const detailRows = await port.query<Record<string, unknown>>(`SELECT "slot", "kind", "unitType", "unitId", "categoryId", "qty", CAST("costMinor" AS TEXT) AS "cost", "unknownQty" FROM ${port.table(COST_ROLLUP.detail)} WHERE "slot" >= :from AND "slot" < :to`, { from, to })

    for (const row of detailRows) if (!dirty.has(Number(row.slot))) stored.detail.set(`${row.slot}|${row.kind}|${row.unitType}|${row.unitId}|${row.categoryId}`, totalsOf(row))
    for (const level of ['slot', 'detail'] as const) {
      for (const key of new Set([...stored[level].keys(), ...direct[level].keys()])) {
        const a = stored[level].get(key) ?? null
        const b = direct[level].get(key) ?? null

        if (SAME(a, b)) continue
        const [slot, kind] = key.split('|')
        const plain = (totals: CostTotals | null): CostTotals | null => totals && { qty: totals.qty, costMinor: totals.costMinor, unknownQty: totals.unknownQty }

        differences.push({ slot: Number(slot), kind: kind as CostKind, level, key, stored: plain(a), direct: plain(b) })
      }
    }
  }

  return differences
}
