import { randomUUID } from 'node:crypto'
import type { TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { getTenantName } from '@shared/utils/tenant.utils'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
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
export interface TrialBalance { from: string, to: string, rows: TrialBalanceRow[], totalDebit: string, totalCredit: string, balanced: boolean }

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
  return { from, to, rows: out, totalDebit: formatMinor(totalDebit), totalCredit: formatMinor(totalCredit), balanced: totalDebit === totalCredit }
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
  const rows = await tx.query<{ concept: string, accountCode: string, net: unknown }>(
    `SELECT m."concept", a."code" AS "accountCode",
            (SELECT COALESCE(SUM(l."creditMinor"),0) - COALESCE(SUM(l."debitMinor"),0)
             FROM ${tx.table('journal_entry_lines')} l
             JOIN ${tx.table('journal_entries')} e ON e."id"=l."entryId"
             WHERE l."accountId" IN (SELECT ca."accountId" FROM (${conceptAccountsSql(tx)}) ca WHERE ca."concept"=m."concept")
               AND e."idStore"=:store AND e."accountingDate" BETWEEN :from AND :to) AS "net"
     FROM ${tx.table('accounting_mappings')} m
     JOIN ${tx.table('accounting_accounts')} a ON a."id"=m."accountId"
     WHERE m."idStore"=:store AND m."concept" IN (:concepts)
     ORDER BY m."concept"`, { store, from, to, concepts: [...concepts] })
  return rows.map(row => ({ concept: row.concept, accountCode: String(row.accountCode), netCreditMinor: toBig(row.net) }))
}

export interface EntryLineView { lineNo: number, accountId: string, accountCode: string, accountName: string, debit: string, credit: string, memo: string | null, sessionId: string | null, paymentId: string | null, movementId: string | null, saleId: string | null }
export interface EntryView { id: string, number: number, sourceType: string, sourceId: string, accountingDate: string, description: string, currency: string, status: string, reversalOf: string | null, reversedBy: string | null, createdBy: string, postedAt: string, totalDebit: string, totalCredit: string, lines: EntryLineView[] }

interface EntryLines { lines: EntryLineView[], debit: bigint, credit: bigint }

async function linesOf (tx: TransactionPort, entryIds: readonly string[]): Promise<Map<string, EntryLines>> {
  const byEntry = new Map<string, EntryLines>()
  if (!entryIds.length) return byEntry
  const rows = await tx.query<Record<string, unknown>>(
    `SELECT l.*, a."code" AS "accountCode", a."name" AS "accountName"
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

/** Journal (libro diario), newest first, paginated by entry number. */
export async function listEntries (tx: TransactionPort, store: string, input: { from?: string | null, to?: string | null, before?: number | null, limit?: number | null, sourceId?: string | null } = {}): Promise<EntryView[]> {
  await ensure(tx, store)
  const { from, to } = range(input.from, input.to)
  const limit = Math.min(Math.max(Number(input.limit ?? 50), 1), PAGE_MAX)
  const before = input.before == null ? 2147483647 : Number(input.before)
  if (!Number.isSafeInteger(before)) throw new AccountingError('ACCOUNTING_INVALID_CURSOR', 'Cursor inválido')
  const rows = await tx.query<Record<string, unknown>>(
    `SELECT e.*, r."id" AS "reversedBy" FROM ${tx.table('journal_entries')} e
     LEFT JOIN ${tx.table('journal_entries')} r ON r."reversalOf"=e."id"
     WHERE e."idStore"=:store AND e."accountingDate" BETWEEN :from AND :to AND e."number" < :before
       ${input.sourceId ? 'AND e."sourceId"=:sourceId' : ''}
     ORDER BY e."number" DESC LIMIT ${limit}`, { store, from, to, before, sourceId: input.sourceId ?? null })
  const lines = await linesOf(tx, rows.map(row => String(row.id)))
  return rows.map(row => toView(row, lines.get(String(row.id)) ?? NO_LINES, (row.reversedBy as string | null) ?? null))
}

export async function getEntry (tx: TransactionPort, store: string, id: string): Promise<EntryView | null> {
  await ensure(tx, store)
  const row = (await tx.query<Record<string, unknown>>(
    `SELECT e.*, r."id" AS "reversedBy" FROM ${tx.table('journal_entries')} e
     LEFT JOIN ${tx.table('journal_entries')} r ON r."reversalOf"=e."id"
     WHERE e."idStore"=:store AND e."id"=:id`, { store, id }))[0]
  if (!row) return null
  const lines = await linesOf(tx, [id])
  return toView(row, lines.get(id) ?? NO_LINES, (row.reversedBy as string | null) ?? null)
}

export interface LedgerMovement { entryId: string, number: number, accountingDate: string, description: string, debit: string, credit: string, balance: string }
export interface GeneralLedger { accountId: string, code: string, name: string, normalSide: string, from: string, to: string, openingBalance: string, movements: LedgerMovement[], closingBalance: string }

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
  return { accountId: account.id, code: account.code, name: account.name, normalSide: account.normalSide, from, to, openingBalance, movements, closingBalance: formatMinor(running) }
}
