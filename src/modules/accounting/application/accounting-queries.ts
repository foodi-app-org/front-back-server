import { randomUUID } from 'node:crypto'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import type { TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { salesOf } from '../../status_order/domain/ports/sale-records.port'
import { AccountingError } from '../domain/journal'
import { ensureAccountingSchema } from '../infrastructure/accounting-schema'
import { lockStoreMappings } from './ledger'

/**
 * Read side of the ledger. Every figure is computed here, in exact integer
 * minor units, and returned as decimal strings (never as floats).
 */

const PAGE_MAX = 200
const DATE = /^\d{4}-\d{2}-\d{2}$/

/** 1234567n → "12345.67" (signed). */
export function formatMinor (value: bigint): string {
  const negative = value < 0n
  const abs = negative ? -value : value
  const units = abs / 100n
  const cents = (abs % 100n).toString().padStart(2, '0')

  return `${negative ? '-' : ''}${units}.${cents}`
}

const toBig = (value: unknown): bigint => BigInt(String(value ?? '0'))

function range (from?: string | null, to?: string | null): { from: string, to: string } {
  const f = from ?? '0000-01-01'
  const t = to ?? '9999-12-31'

  if (!DATE.test(f) || !DATE.test(t) || f > t) throw new AccountingError('ACCOUNTING_INVALID_RANGE', 'Rango de fechas inválido')

  return { from: f, to: t }
}

export const ensure = (tx: TransactionPort, store: string) =>
  ensureAccountingSchema(tx, connect().getDialect() === 'postgres' ? 'postgres' : 'sqlite', getTenantName(store), randomUUID)

export interface AccountView { id: string, code: string, name: string, type: string, normalSide: string, systemKey: string | null, active: boolean, concepts: string[] }

export async function listAccounts (tx: TransactionPort, store: string): Promise<AccountView[]> {
  await ensure(tx, store)
  const accounts = await tx.query<Omit<AccountView, 'concepts' | 'active'> & { active: unknown }>(
    `SELECT "id","code","name","type","normalSide","systemKey","active" FROM ${tx.table('accounting_accounts')}
     WHERE "idStore"=:store ORDER BY "code"`, { store })
  const mappings = await tx.query<{ concept: string, accountId: string }>(
    `SELECT "concept","accountId" FROM ${tx.table('accounting_mappings')} WHERE "idStore"=:store ORDER BY "concept"`, { store })

  return accounts.map(account => ({
    ...account,
    active: account.active === true || account.active === 1 || account.active === '1',
    concepts: mappings.filter(m => m.accountId === account.id).map(m => m.concept)
  }))
}

export interface TrialBalanceRow { accountId: string, code: string, name: string, type: string, debit: string, credit: string, debitBalance: string, creditBalance: string }
export interface TrialBalance { from: string, to: string, rows: TrialBalanceRow[], totalDebit: string, totalCredit: string, balanced: boolean, alerts: MoneyAlert[] }

/**
 * B-01: avisos de lectura sobre las cuentas de dinero, sin reinterpretar saldos ni escribir.
 * - BANK_OVERDRAWN: la cuenta del concepto BANK_ACCOUNT con saldo acreedor (hoy solo recibe pagos por banco).
 * - PENDING_SETTLEMENT: cobros no efectivo en la cuenta puente; son fondos por liquidar, NO saldo bancario disponible.
 * Ningún aviso suma una cuenta con otra.
 */
export type MoneyAlertCode = 'BANK_OVERDRAWN' | 'PENDING_SETTLEMENT'
export interface MoneyAlert { code: MoneyAlertCode, accountId: string, accountCode: string, balance: string, message: string }
const BANK_CONCEPTS: readonly string[] = ['BANK_ACCOUNT']
const SETTLEMENT_CONCEPTS: readonly string[] = ['COLLECTION_CARD', 'COLLECTION_BANK_TRANSFER', 'COLLECTION_DIGITAL_WALLET', 'COLLECTION_OTHER']

function moneyAlertMessage (code: MoneyAlertCode, accountCode: string, balance: string): string {
  return code === 'BANK_OVERDRAWN'
    ? `La cuenta ${accountCode} de banco tiene saldo negativo (${balance}): se registraron pagos por banco sin saldo inicial ni ingresos registrados. No representa dinero disponible; la apertura bancaria está pendiente de decisión contable.`
    : `La cuenta ${accountCode} acumula ${balance} en cobros con tarjeta, transferencia u otros medios aún sin liquidar. Son fondos pendientes, no saldo disponible en bancos.`
}

/** API: avisos al corte (por defecto, todo el libro) de todas las cuentas de dinero o de una sola. */
export async function moneyAlertsAt (tx: TransactionPort, store: string, input: { to?: string | null, accountId?: string | null } = {}): Promise<MoneyAlert[]> {
  await ensure(tx, store)

  return moneyAlerts(tx, store, range(null, input.to).to, input.accountId ?? undefined)
}

/** Avisos de dinero al corte `to`, opcionalmente limitados a una cuenta. Saldos = débitos − créditos de cada cuenta por separado. */
export async function moneyAlerts (tx: TransactionPort, store: string, to: string, onlyAccountId?: string): Promise<MoneyAlert[]> {
  const kinds = new Map<string, { accountCode: string, code: MoneyAlertCode }>()

  for (const pair of await conceptAccounts(tx, store)) {
    if (onlyAccountId !== undefined && pair.accountId !== onlyAccountId) continue
    if (BANK_CONCEPTS.includes(pair.concept)) kinds.set(pair.accountId, { accountCode: pair.code, code: 'BANK_OVERDRAWN' })
    else if (SETTLEMENT_CONCEPTS.includes(pair.concept) && !kinds.has(pair.accountId)) kinds.set(pair.accountId, { accountCode: pair.code, code: 'PENDING_SETTLEMENT' })
  }
  if (kinds.size === 0) return []
  const rows = await tx.query<{ accountId: string, net: unknown }>(
    `SELECT l."accountId", COALESCE(SUM(l."debitMinor"),0) - COALESCE(SUM(l."creditMinor"),0) AS "net"
     FROM ${tx.table('journal_entry_lines')} l JOIN ${tx.table('journal_entries')} e ON e."id"=l."entryId"
     WHERE e."idStore"=:store AND e."accountingDate" <= :to AND l."accountId" IN (:ids)
     GROUP BY l."accountId"`, { store, to, ids: [...kinds.keys()] })
  const alerts: MoneyAlert[] = []

  for (const row of rows) {
    const kind = kinds.get(row.accountId)
    const net = toBig(row.net)

    if (!kind || (kind.code === 'BANK_OVERDRAWN' ? net >= 0n : net <= 0n)) continue
    const balance = formatMinor(net)

    alerts.push({ code: kind.code, accountId: row.accountId, accountCode: kind.accountCode, balance, message: moneyAlertMessage(kind.code, kind.accountCode, balance) })
  }

  return alerts.sort((a, b) => a.code.localeCompare(b.code) || a.accountCode.localeCompare(b.accountCode))
}

/** Accumulated debits and credits per account within a date range. */
export async function trialBalance (tx: TransactionPort, store: string, input: { from?: string | null, to?: string | null } = {}): Promise<TrialBalance> {
  await ensure(tx, store)
  const { from, to } = range(input.from, input.to)
  const rows = await tx.query<{ accountId: string, code: string, name: string, type: string, debit: unknown, credit: unknown }>(
    `SELECT a."id" AS "accountId", a."code", a."name", a."type",
            COALESCE(SUM(l."debitMinor"),0) AS "debit", COALESCE(SUM(l."creditMinor"),0) AS "credit"
     FROM ${tx.table('journal_entry_lines')} l
     JOIN ${tx.table('journal_entries')} e ON e."id"=l."entryId"
     JOIN ${tx.table('accounting_accounts')} a ON a."id"=l."accountId"
     WHERE e."idStore"=:store AND e."accountingDate" BETWEEN :from AND :to
     GROUP BY a."id", a."code", a."name", a."type"
     ORDER BY a."code"`, { store, from, to })
  let totalDebit = 0n
  let totalCredit = 0n
  const out = rows.map(row => {
    const d = toBig(row.debit)
    const c = toBig(row.credit)

    totalDebit += d
    totalCredit += c
    const net = d - c

    return {
      accountId: row.accountId, code: row.code, name: row.name, type: row.type,
      debit: formatMinor(d), credit: formatMinor(c),
      debitBalance: formatMinor(net > 0n ? net : 0n), creditBalance: formatMinor(net < 0n ? -net : 0n)
    }
  })

  return { from, to, rows: out, totalDebit: formatMinor(totalDebit), totalCredit: formatMinor(totalCredit), balanced: totalDebit === totalCredit, alerts: await moneyAlerts(tx, store, to) }
}

/**
 * H2 (R7.10): pares (concepto, cuenta) que el concepto tuvo alguna vez: la cuenta vigente y las anteriores
 * de la bitácora, para que remapear no haga desaparecer las líneas ya contabilizadas en la cuenta anterior.
 * El par NO siempre es exclusivo: por defecto COLLECTION_CARD/BANK_TRANSFER/DIGITAL_WALLET/OTHER comparten
 * 1345 (chart DEFAULT_MAPPINGS), y un tenant puede mapear IVA e INC a la misma cuenta. conceptBalanceMinor
 * rechaza esos conceptos (assertExclusiveConcepts); conceptMovementsMinor devuelve el código de cuenta para que
 * el llamador detecte la cuenta compartida. accounting-mappings impide crear nuevas cuentas compartidas.
 */
export const conceptAccountsSql = (tx: TransactionPort): string =>
  `SELECT "concept","accountId" FROM ${tx.table('accounting_mappings')} WHERE "idStore"=:store
   UNION SELECT "concept","previousAccountId" AS "accountId" FROM ${tx.table('accounting_mapping_changes')}
   WHERE "idStore"=:store AND "previousAccountId" IS NOT NULL`

/** Cuenta → concepto (vigente o histórico), para clasificar saldos por cuenta (P&G). */
export async function conceptAccounts (tx: TransactionPort, store: string): Promise<Array<{ concept: string, accountId: string, code: string }>> {
  await ensure(tx, store)
  const rows = await tx.query<{ concept: string, accountId: string, code: unknown }>(
    `SELECT ca."concept", ca."accountId", a."code" FROM (${conceptAccountsSql(tx)}) ca
     JOIN ${tx.table('accounting_accounts')} a ON a."id"=ca."accountId" ORDER BY ca."concept", a."code"`, { store })

  return rows.map(row => ({ concept: row.concept, accountId: row.accountId, code: String(row.code) }))
}

/**
 * H15: el saldo "de un concepto" solo es suyo si ninguna de sus cuentas (vigente o histórica) la usa otro
 * concepto; si no, devolvería el saldo de todos (p. ej. 1345 para cada medio no efectivo).
 */
async function assertExclusiveConcepts (tx: TransactionPort, store: string, concepts: readonly string[]): Promise<void> {
  const shared = await tx.query<{ concept: string, other: string }>(
    `SELECT a."concept", b."concept" AS "other" FROM (${conceptAccountsSql(tx)}) a
     JOIN (${conceptAccountsSql(tx)}) b ON b."accountId"=a."accountId" AND b."concept"<>a."concept"
     WHERE a."concept" IN (:concepts) LIMIT 1`, { store, concepts: [...concepts] })

  if (shared.length > 0) {
    throw new AccountingError('ACCOUNTING_CONCEPT_SHARED_ACCOUNT',
      `El concepto ${shared[0].concept} comparte cuenta con ${shared[0].other}: su saldo no es exclusivo`)
  }
}

/** Debit-minus-credit balance of the accounts a concept has had (H2), up to a date. Exclusive concepts only (H15). */
export async function conceptBalanceMinor (tx: TransactionPort, store: string, concept: string, to?: string | null): Promise<bigint> {
  await ensure(tx, store)
  await assertExclusiveConcepts(tx, store, [concept])
  const rows = await tx.query<{ net: unknown }>(
    `SELECT COALESCE(SUM(l."debitMinor"),0) - COALESCE(SUM(l."creditMinor"),0) AS "net"
     FROM ${tx.table('journal_entry_lines')} l
     JOIN ${tx.table('journal_entries')} e ON e."id"=l."entryId"
     JOIN (${conceptAccountsSql(tx)}) m ON m."accountId"=l."accountId"
     WHERE e."idStore"=:store AND m."concept"=:concept AND e."accountingDate" <= :to`,
    { store, concept, to: range(null, to).to })

  return toBig(rows[0]?.net)
}

/**
 * Propinas por pagar (2380) disponibles para pagar a los trabajadores, en unidades mínimas.
 * Toma el candado por tienda que todo asiento toma antes del consecutivo (lockStoreMappings, orden
 * mapeo → contador): dos pagos concurrentes desde cajas distintas se serializan y el segundo ve el
 * saldo ya rebajado. Debe llamarse dentro de la transacción que registra el pago.
 */
export async function lockedTipsPayableMinor (tx: TransactionPort, store: string): Promise<bigint> {
  await ensure(tx, store)
  await lockStoreMappings(tx, store)

  // Pasivo: saldo acreedor. conceptBalanceMinor devuelve débitos - créditos.
  return -(await conceptBalanceMinor(tx, store, 'TIPS_PAYABLE'))
}

/**
 * R3.03 (RPT-11): movimiento neto (crédito − débito, centavos) de la cuenta mapeada a cada concepto
 * en el rango de `accountingDate` (días civiles de Colombia, journal.ts businessDate). Solo lectura,
 * para conciliar el reporte de impuestos; un concepto sin movimientos devuelve 0.
 */
export async function conceptMovementsMinor (tx: TransactionPort, store: string, concepts: readonly string[], input: { from: string, to: string }):
Promise<Array<{ concept: string, accountCode: string, netCreditMinor: bigint }>> {
  await ensure(tx, store)
  const { from, to } = range(input.from, input.to)

  if (concepts.length === 0) return []
  // H15: aquí una cuenta compartida NO se rechaza: cada fila trae su accountCode y el llamador (conciliación
  // fiscal, tax-report C4) detecta la cuenta compartida y advierte en vez de sumar dos veces.
  const mapped = await tx.query<{ concept: string, accountCode: string }>(
    `SELECT m."concept", a."code" AS "accountCode"
     FROM ${tx.table('accounting_mappings')} m
     JOIN ${tx.table('accounting_accounts')} a ON a."id"=m."accountId"
     WHERE m."idStore"=:store AND m."concept" IN (:concepts)
     ORDER BY m."concept"`, { store, concepts: [...concepts] })
  // Accounts of each concept (current and previous) resolved once. Then each sum enters by the lines'
  // account index and checks its entry's date by primary key: driving from the entries of the period
  // re-evaluated the concept's accounts for every entry (12 s on 416k entries, with no tax line at all).
  const accounts = await tx.query<{ concept: string, accountId: string }>(
    `SELECT ca."concept", ca."accountId" FROM (${conceptAccountsSql(tx)}) ca WHERE ca."concept" IN (:concepts)`, { store, concepts: [...concepts] })
  const rows: Array<{ concept: string, accountCode: string, net: unknown }> = []

  for (const row of mapped) {
    const ids = accounts.filter(account => account.concept === row.concept).map(account => account.accountId)
    const [sum] = ids.length ? await tx.query<{ net: unknown }>(
      `SELECT COALESCE(SUM(l."creditMinor"),0) - COALESCE(SUM(l."debitMinor"),0) AS "net"
       FROM ${tx.table('journal_entry_lines')} l
       WHERE l."accountId" IN (:ids)
         AND (SELECT e."accountingDate" FROM ${tx.table('journal_entries')} e WHERE e."id" = l."entryId" AND e."idStore" = :store) BETWEEN :from AND :to`,
      { store, ids, from, to }) : []

    rows.push({ ...row, net: sum?.net ?? 0 })
  }

  return rows.map(row => ({ concept: row.concept, accountCode: String(row.accountCode), netCreditMinor: toBig(row.net) }))
}

export interface EntryLineView { lineNo: number, accountId: string, accountCode: string, accountName: string, debit: string, credit: string, memo: string | null, sessionId: string | null, paymentId: string | null, movementId: string | null, saleId: string | null }
export interface EntryView { id: string, number: number, sourceType: string, sourceId: string, accountingDate: string, description: string, currency: string, status: string, reversalOf: string | null, reversedBy: string | null, createdBy: string, postedAt: string, totalDebit: string, totalCredit: string, lines: EntryLineView[] }

interface EntryLines { lines: EntryLineView[], debit: bigint, credit: bigint }

/** Explicit columns of an entry as toView reads them (never `SELECT *`). */
const ENTRY_COLUMNS = ['id', 'number', 'sourceType', 'sourceId', 'accountingDate', 'description', 'currency', 'status', 'reversalOf', 'createdBy', 'postedAt']
  .map(column => `e."${column}"`).join(', ')

async function linesOf (tx: TransactionPort, entryIds: readonly string[]): Promise<Map<string, EntryLines>> {
  const byEntry = new Map<string, EntryLines>()

  if (!entryIds.length) return byEntry
  const rows = await tx.query<Record<string, unknown>>(
    `SELECT l."entryId", l."lineNo", l."accountId", l."debitMinor", l."creditMinor", l."memo", l."sessionId", l."paymentId",
       l."movementId", l."saleId", a."code" AS "accountCode", a."name" AS "accountName"
     FROM ${tx.table('journal_entry_lines')} l JOIN ${tx.table('accounting_accounts')} a ON a."id"=l."accountId"
     WHERE l."entryId" IN (:ids) ORDER BY l."entryId", l."lineNo"`, { ids: entryIds as string[] })

  for (const row of rows) {
    const entry = byEntry.get(String(row.entryId)) ?? { lines: [], debit: 0n, credit: 0n }

    entry.debit += toBig(row.debitMinor)
    entry.credit += toBig(row.creditMinor)
    entry.lines.push({
      lineNo: Number(row.lineNo), accountId: String(row.accountId), accountCode: String(row.accountCode), accountName: String(row.accountName),
      debit: formatMinor(toBig(row.debitMinor)), credit: formatMinor(toBig(row.creditMinor)),
      memo: (row.memo as string | null) ?? null, sessionId: (row.sessionId as string | null) ?? null, paymentId: (row.paymentId as string | null) ?? null,
      movementId: (row.movementId as string | null) ?? null, saleId: (row.saleId as string | null) ?? null
    })
    byEntry.set(String(row.entryId), entry)
  }

  return byEntry
}

const NO_LINES: EntryLines = { lines: [], debit: 0n, credit: 0n }

function toView (row: Record<string, unknown>, entry: EntryLines, reversedBy: string | null): EntryView {
  return {
    id: String(row.id), number: Number(row.number), sourceType: String(row.sourceType), sourceId: String(row.sourceId),
    accountingDate: String(row.accountingDate), description: String(row.description), currency: String(row.currency),
    status: String(row.status), reversalOf: (row.reversalOf as string | null) ?? null, reversedBy,
    createdBy: String(row.createdBy), postedAt: String(row.postedAt),
    totalDebit: formatMinor(entry.debit), totalCredit: formatMinor(entry.credit), lines: entry.lines
  }
}

/** Entries in a date range read whole and sorted (up to this many) instead of walking the number index. */
export const journalTuning = { smallRange: 5000 }

/** Journal (libro diario), newest first, paginated by entry number. */
export async function listEntries (tx: TransactionPort, store: string, input: { from?: string | null, to?: string | null, before?: number | null, limit?: number | null, sourceId?: string | null, saleReference?: string | null } = {}): Promise<EntryView[]> {
  await ensure(tx, store)
  const { from, to } = range(input.from, input.to)
  const limit = Math.min(Math.max(Number(input.limit ?? 50), 1), PAGE_MAX)
  const before = input.before == null ? 2147483647 : Number(input.before)

  if (!Number.isSafeInteger(before)) throw new AccountingError('ACCOUNTING_INVALID_CURSOR', 'Cursor inválido')
  // Asientos de UNA venta (por su referencia T-…): los que tienen una línea de esa venta y los que los revierten.
  // Se resuelven primero por el índice de líneas por venta (sin CAST sobre la columna, que lo anulaba y
  // recorría todas las líneas) y el de reversos; luego se leen por id.
  let entryIds: string[] | null = null

  if (input.saleReference) {
    const saleId = await salesOf(tx).saleIdByReference(tx, store, input.saleReference)

    if (!saleId) return []
    const direct = (await tx.query<{ entryId: string }>(
      `SELECT DISTINCT l."entryId" FROM ${tx.table('journal_entry_lines')} l WHERE l."saleId" = CAST(:saleId AS VARCHAR(36))`,
      { saleId: String(saleId) })).map(row => String(row.entryId))
    const reversals = direct.length ? (await tx.query<{ id: string }>(
      `SELECT r."id" FROM ${tx.table('journal_entries')} r WHERE r."reversalOf" IN (:direct)`, { direct })).map(row => String(row.id)) : []

    entryIds = [...new Set([...direct, ...reversals])]
    if (!entryIds.length) return []
  }
  // Without dates the default range covers everything: left out, so it never steers the planner to the date index.
  const dated = Boolean(input.from || input.to)
  const filters = `e."idStore"=:store ${dated ? 'AND e."accountingDate" BETWEEN :from AND :to' : ''} AND e."number" < :before
       ${input.sourceId ? 'AND e."sourceId"=:sourceId' : ''}
       ${entryIds ? 'AND e."id" IN (:entryIds)' : ''}`
  const params = { store, from, to, before, sourceId: input.sourceId ?? null, entryIds }
  // With a date range and no narrower filter, SQLite walks the ("idStore","number") index backwards and
  // filters dates: fast when the range holds the newest entries, a whole-journal walk otherwise (one day
  // whose entries include numbers 1–3: 2,4 s on 416k entries). The range's size and top number come
  // from the date index; a small range is read whole (materialized) and sorted, a large one is walked
  // from its top number down.
  // One sale or one source document: a handful of entries, read through their own index and sorted.
  let walkFrom = before
  let materialize = Boolean(entryIds || input.sourceId)

  if (dated && !materialize) {
    const [scope] = await tx.query<{ n: number | string, hi: number | string | null }>(
      `SELECT COUNT(*) AS "n", MAX(e."number") AS "hi" FROM ${tx.table('journal_entries')} e
       WHERE e."idStore"=:store AND e."accountingDate" BETWEEN :from AND :to AND e."number" < :before`, params)

    if (Number(scope?.n ?? 0) === 0) return []
    materialize = Number(scope.n) <= journalTuning.smallRange
    walkFrom = Math.min(before, Number(scope.hi) + 1)
  }
  const rows = await tx.query<Record<string, unknown>>(materialize
    ? `WITH picked AS MATERIALIZED (SELECT e."id" FROM ${tx.table('journal_entries')} e WHERE ${filters})
       SELECT ${ENTRY_COLUMNS}, r."id" AS "reversedBy" FROM picked p
       JOIN ${tx.table('journal_entries')} e ON e."id" = p."id"
       LEFT JOIN ${tx.table('journal_entries')} r ON r."reversalOf"=e."id"
       ORDER BY e."number" DESC LIMIT ${limit}`
    : `SELECT ${ENTRY_COLUMNS}, r."id" AS "reversedBy" FROM ${tx.table('journal_entries')} e
       LEFT JOIN ${tx.table('journal_entries')} r ON r."reversalOf"=e."id"
       WHERE ${filters} AND e."number" < :walkFrom
       ORDER BY e."number" DESC LIMIT ${limit}`, { ...params, walkFrom })
  const lines = await linesOf(tx, rows.map(row => String(row.id)))

  return rows.map(row => toView(row, lines.get(String(row.id)) ?? NO_LINES, (row.reversedBy as string | null) ?? null))
}

export async function getEntry (tx: TransactionPort, store: string, id: string): Promise<EntryView | null> {
  await ensure(tx, store)
  const row = (await tx.query<Record<string, unknown>>(
    `SELECT ${ENTRY_COLUMNS}, r."id" AS "reversedBy" FROM ${tx.table('journal_entries')} e
     LEFT JOIN ${tx.table('journal_entries')} r ON r."reversalOf"=e."id"
     WHERE e."idStore"=:store AND e."id"=:id`, { store, id }))[0]

  if (!row) return null
  const lines = await linesOf(tx, [id])

  return toView(row, lines.get(id) ?? NO_LINES, (row.reversedBy as string | null) ?? null)
}

export interface LedgerMovement { entryId: string, number: number, accountingDate: string, description: string, debit: string, credit: string, balance: string }
export interface GeneralLedger { accountId: string, code: string, name: string, normalSide: string, from: string, to: string, openingBalance: string, movements: LedgerMovement[], closingBalance: string, totalMovements: number, alerts: MoneyAlert[] }

/** General ledger (libro mayor) of one account: opening balance, movements with running balance. */
export async function generalLedger (tx: TransactionPort, store: string, input: { accountId: string, from?: string | null, to?: string | null, limit?: number | null }): Promise<GeneralLedger> {
  await ensure(tx, store)
  const { from, to } = range(input.from, input.to)
  const account = (await tx.query<{ id: string, code: string, name: string, normalSide: string }>(
    `SELECT "id","code","name","normalSide" FROM ${tx.table('accounting_accounts')} WHERE "idStore"=:store AND "id"=:id`,
    { store, id: input.accountId }))[0]

  if (!account) throw new AccountingError('ACCOUNTING_ACCOUNT_NOT_FOUND', 'Cuenta no encontrada')
  // Balances are expressed on the account's normal side (positive = normal).
  const sign = account.normalSide === 'DEBIT' ? 1n : -1n
  const opening = (await tx.query<{ net: unknown }>(
    `SELECT COALESCE(SUM(l."debitMinor"),0) - COALESCE(SUM(l."creditMinor"),0) AS "net"
     FROM ${tx.table('journal_entry_lines')} l JOIN ${tx.table('journal_entries')} e ON e."id"=l."entryId"
     WHERE e."idStore"=:store AND l."accountId"=:id AND e."accountingDate" < :from`, { store, id: account.id, from }))[0]
  // El saldo final y el conteo salen del periodo completo: la lista de movimientos puede venir limitada.
  const period = (await tx.query<{ net: unknown, entries: unknown }>(
    `SELECT COALESCE(SUM(l."debitMinor"),0) - COALESCE(SUM(l."creditMinor"),0) AS "net", COUNT(DISTINCT e."id") AS "entries"
     FROM ${tx.table('journal_entry_lines')} l JOIN ${tx.table('journal_entries')} e ON e."id"=l."entryId"
     WHERE e."idStore"=:store AND l."accountId"=:id AND e."accountingDate" BETWEEN :from AND :to`, { store, id: account.id, from, to }))[0]
  const limit = Math.min(Math.max(Number(input.limit ?? PAGE_MAX), 1), 1000)
  const rows = await tx.query<{ entryId: string, number: number, accountingDate: string, description: string, debit: unknown, credit: unknown }>(
    `SELECT e."id" AS "entryId", e."number", e."accountingDate", e."description",
            SUM(l."debitMinor") AS "debit", SUM(l."creditMinor") AS "credit"
     FROM ${tx.table('journal_entry_lines')} l JOIN ${tx.table('journal_entries')} e ON e."id"=l."entryId"
     WHERE e."idStore"=:store AND l."accountId"=:id AND e."accountingDate" BETWEEN :from AND :to
     GROUP BY e."id", e."number", e."accountingDate", e."description"
     ORDER BY e."accountingDate", e."number" LIMIT ${limit}`, { store, id: account.id, from, to })
  let running = toBig(opening?.net) * sign
  const openingBalance = formatMinor(running)
  const movements = rows.map(row => {
    const d = toBig(row.debit)
    const c = toBig(row.credit)

    running += (d - c) * sign

    return { entryId: row.entryId, number: Number(row.number), accountingDate: row.accountingDate, description: row.description, debit: formatMinor(d), credit: formatMinor(c), balance: formatMinor(running) }
  })
  const closing = toBig(opening?.net) * sign + toBig(period?.net) * sign

  return {
    accountId: account.id, code: account.code, name: account.name, normalSide: account.normalSide, from, to,
    openingBalance, movements, closingBalance: formatMinor(closing), totalMovements: Number(period?.entries ?? 0),
    alerts: await moneyAlerts(tx, store, to, account.id)
  }
}
