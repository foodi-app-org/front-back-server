import { createHash, randomUUID } from 'node:crypto'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import type { TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import {
 AccountingError, type DraftLine, type EntryDraft, normalizeDraft, type SourceType
} from '../domain/journal'
import { type Dialect,ensureAccountingSchema } from '../infrastructure/accounting-schema'

export interface PostedEntry {
  id: string
  number: number
  sourceType: SourceType
  sourceId: string
  replayed: boolean
}

const dialect = (): Dialect => (connect().getDialect() === 'postgres' ? 'postgres' : 'sqlite')

/** Stable fingerprint of what the entry says (not of when or by whom it was retried). */
export function fingerprint (draft: EntryDraft): string {
  const body = {
    sourceType: draft.sourceType,
    sourceId: draft.sourceId,
    accountingDate: draft.accountingDate,
    lines: draft.lines.map(line => {
      const facts = [line.concept, line.debitMinor.toString(), line.creditMinor.toString()]

      // Keep the original hash for entries recorded before the third-party dimension existed.
      if (line.thirdPartyId != null) facts.push(line.thirdPartyId)

      return facts
    })
  }

  return createHash('sha256').update(JSON.stringify(body)).digest('hex')
}

async function nextNumber (tx: TransactionPort, store: string): Promise<number> {
  const counters = tx.table('accounting_counters')

  // The UPDATE takes the row lock first, so concurrent postings are numbered one at a time.
  await tx.exec(`UPDATE ${counters} SET "nextNumber"="nextNumber"+1 WHERE "idStore"=:store`, { store })
  const rows = await tx.query<{ nextNumber: number }>(`SELECT "nextNumber" FROM ${counters} WHERE "idStore"=:store`, { store })
  const next = Number(rows[0]?.nextNumber)

  if (!Number.isSafeInteger(next) || next < 2) throw new AccountingError('ACCOUNTING_COUNTER_MISSING', 'Falta el consecutivo contable')

  return next - 1
}

async function resolveAccounts (tx: TransactionPort, store: string, lines: readonly DraftLine[]): Promise<string[]> {
  const rows = await tx.query<{ concept: string, accountId: string, active: unknown }>(
    `SELECT m."concept", m."accountId", a."active" FROM ${tx.table('accounting_mappings')} m
     JOIN ${tx.table('accounting_accounts')} a ON a."id"=m."accountId"
     WHERE m."idStore"=:store`, { store })
  const byConcept = new Map(rows.map(row => [row.concept, row]))

  return lines.map(line => {
    const mapped = byConcept.get(line.concept)

    if (!mapped) throw new AccountingError('ACCOUNTING_CONCEPT_UNMAPPED', `El concepto ${line.concept} no tiene cuenta contable asignada`)
    if (mapped.active === false || mapped.active === 0 || mapped.active === '0') {
      throw new AccountingError('ACCOUNTING_ACCOUNT_INACTIVE', `La cuenta asignada a ${line.concept} está inactiva`)
    }

    return mapped.accountId
  })
}

async function findBySource (tx: TransactionPort, store: string, sourceType: string, sourceId: string) {
  return (await tx.query<{ id: string, number: number, requestHash: string }>(
    `SELECT "id","number","requestHash" FROM ${tx.table('journal_entries')}
     WHERE "idStore"=:store AND "sourceType"=:sourceType AND "sourceId"=:sourceId`,
    { store, sourceType, sourceId }))[0] ?? null
}

async function insertEntry (tx: TransactionPort, store: string, draft: EntryDraft, hash: string,
  accountIds: readonly string[], reversalOf: string | null): Promise<PostedEntry> {
  const id = randomUUID()

  // H4 (lote 5): orden ÚNICO de locks por tienda = mapeo → contador, en todo asiento (postEntry y reverseEntry).
  // Una transacción puede contabilizar varios asientos (venta con varios cobros, apertura + movimientos):
  // si solo algunos tomaran el mapeo, quedaría contador → mapeo frente a mapeo → contador de
  // reclassifyUnclassifiedCharges/updateAccountingMapping, y Postgres abortaría una por deadlock.
  // Costo: en Postgres un bloqueo de fila sin escritura (FOR UPDATE); la serialización no cambia, porque
  // nextNumber ya serializa todos los asientos de la tienda en su fila.
  // N24: así todo débito a 2815 (la reclasificación y, por excepción, una venta legacy con cargo negativo:
  // credit() < 0 pasa al débito y exact-cart-totals `minor` no rechaza negativos) espera a una reclasificación
  // en curso, que lee el saldo con este lock; ningún débito concurrente invalida su tope.
  await lockStoreMappings(tx, store)
  const number = await nextNumber(tx, store)
  const at = new Date().toISOString()

  await tx.exec(
    `INSERT INTO ${tx.table('journal_entries')} ("id","idStore","number","sourceType","sourceId","requestHash","accountingDate",
       "description","currency","status","reversalOf","createdBy","createdAt","postedAt")
     VALUES (:id,:store,:number,:sourceType,:sourceId,:hash,:accountingDate,:description,'COP','POSTED',:reversalOf,:createdBy,:at,:at)`,
    { id, store, number, sourceType: draft.sourceType, sourceId: draft.sourceId, hash, accountingDate: draft.accountingDate,
      description: draft.description.slice(0, 300), reversalOf, createdBy: draft.createdBy, at })
  let lineNo = 0

  for (const line of draft.lines) {
    // Existing cash and sale postings also work during a rolling schema upgrade.
    const hasThirdParty = line.thirdPartyId != null

    await tx.exec(
      `INSERT INTO ${tx.table('journal_entry_lines')} ("id","idStore","entryId","lineNo","accountId","debitMinor","creditMinor",
         "memo","sessionId","registerId","paymentId","movementId","saleId"${hasThirdParty ? ',"thirdPartyId"' : ''})
       VALUES (:id,:store,:entryId,:lineNo,:accountId,:debit,:credit,:memo,:sessionId,:registerId,:paymentId,:movementId,:saleId${hasThirdParty ? ',:thirdPartyId' : ''})`,
      { id: randomUUID(), store, entryId: id, lineNo: lineNo + 1, accountId: accountIds[lineNo],
        debit: line.debitMinor.toString(), credit: line.creditMinor.toString(), memo: line.memo?.slice(0, 1000) ?? null,
        sessionId: line.sessionId ?? null, registerId: line.registerId ?? null, paymentId: line.paymentId ?? null,
        movementId: line.movementId ?? null, saleId: line.saleId ?? null, thirdPartyId: line.thirdPartyId ?? null })
    lineNo++
  }
  // Aviso posterior al commit a las sesiones abiertas del comercio (no se emite si la transacción se revierte, y un
  // reintento idempotente no llega aquí). Un solo punto cubre compras, pagos, notas crédito, gastos e importaciones.
  tx.markCashChanged?.('ACCOUNTING')

  return { id, number, sourceType: draft.sourceType, sourceId: draft.sourceId, replayed: false }
}

/**
 * H3/H14/N24: bloqueo por tienda sobre una fila fija (mapeo de UNCLASSIFIED_CHARGES). Re-entrante dentro de la
 * transacción. Siempre se toma ANTES de nextNumber (ver insertEntry), nunca después.
 * N34: en Postgres es `SELECT … FOR UPDATE` (bloqueo de fila sin escribir tupla ni WAL); SQLite no tiene
 * FOR UPDATE y bloquea la base entera al escribir, así que conserva el UPDATE no-op.
 * Exige exactamente una fila: sin ella el lock no tomaría nada y el orden mapeo → contador se perdería en
 * silencio. La fila solo falta por corrupción: ensureAccountingSchema (que corre antes en postEntry y en
 * accounting-mappings) re-siembra todo mapeo ausente, y la cuenta 2815 sembrada no se puede borrar (FK RESTRICT
 * de accounting_mappings); por eso se falla con ACCOUNTING_MAPPING_MISSING en vez de sembrar aquí.
 */
export async function lockStoreMappings (tx: TransactionPort, store: string, d: Dialect = dialect()): Promise<void> {
  const mappings = tx.table('accounting_mappings')
  const where = '"idStore"=:store AND "concept"=\'UNCLASSIFIED_CHARGES\''
  let rows: unknown[]

  if (d === 'postgres') {
    rows = await tx.query(`SELECT 1 AS "locked" FROM ${mappings} WHERE ${where} FOR UPDATE`, { store })
  } else {
    await tx.exec(`UPDATE ${mappings} SET "updatedAt"="updatedAt" WHERE ${where}`, { store })
    rows = await tx.query(`SELECT 1 AS "locked" FROM ${mappings} WHERE ${where}`, { store })
  }
  if (rows.length !== 1) {
    throw new AccountingError('ACCOUNTING_MAPPING_MISSING', 'Falta el mapeo contable de cargos por clasificar: no se puede contabilizar')
  }
}

/**
 * Posts a balanced entry inside the caller's transaction, so the operation and
 * its accounting commit or roll back together.
 *
 * Idempotent on (sourceType, sourceId): the same operation posted again returns
 * the existing entry; a different content under the same source is a conflict.
 */
export async function postEntry (tx: TransactionPort, store: string, input: EntryDraft): Promise<PostedEntry> {
  const draft = normalizeDraft(input)

  await ensureAccountingSchema(tx, dialect(), getTenantName(store), randomUUID)
  const hash = fingerprint(draft)
  const existing = await findBySource(tx, store, draft.sourceType, draft.sourceId)

  if (existing) {
    if (existing.requestHash !== hash) {
      throw new AccountingError('ACCOUNTING_IDEMPOTENCY_CONFLICT', 'La operación ya tiene un asiento con un contenido distinto')
    }

    return { id: existing.id, number: Number(existing.number), sourceType: draft.sourceType, sourceId: draft.sourceId, replayed: true }
  }

  return insertEntry(tx, store, draft, hash, await resolveAccounts(tx, store, draft.lines), null)
}

/**
 * Reverses the entry of an operation with a mirror entry (debits ↔ credits)
 * that references it. The original is never edited or deleted, and an entry can
 * be reversed only once. Returns null when the original operation has no entry
 * (e.g. it happened before accounting was enabled).
 */
export async function reverseEntry (tx: TransactionPort, store: string, input: {
  originalSourceType: SourceType
  originalSourceId: string
  sourceId: string
  accountingDate: string
  description: string
  createdBy: string
}): Promise<PostedEntry | null> {
  await ensureAccountingSchema(tx, dialect(), getTenantName(store), randomUUID)
  const original = await findBySource(tx, store, input.originalSourceType, input.originalSourceId)

  if (!original) return null
  const lines = await tx.query<{ accountId: string, debitMinor: unknown, creditMinor: unknown, memo: string | null } & Record<string, string | null>>(
    `SELECT "accountId","debitMinor","creditMinor","memo","sessionId","registerId","paymentId","movementId","saleId","thirdPartyId"
     FROM ${tx.table('journal_entry_lines')} WHERE "entryId"=:entryId ORDER BY "lineNo"`, { entryId: original.id })
  const mirrored: EntryDraft = normalizeDraft({
    sourceType: 'REVERSAL',
    sourceId: input.sourceId,
    accountingDate: input.accountingDate,
    description: input.description,
    createdBy: input.createdBy,
    // Concepts are only labels here: reversals keep the ORIGINAL accounts, even if a mapping changed since.
    lines: lines.map(line => ({
      concept: 'COLLECTION_CASH',
      debitMinor: BigInt(String(line.creditMinor)),
      creditMinor: BigInt(String(line.debitMinor)),
      memo: line.memo,
      sessionId: line.sessionId,
      registerId: line.registerId,
      paymentId: line.paymentId,
      movementId: line.movementId,
      saleId: line.saleId,
      thirdPartyId: line.thirdPartyId
    }))
  })
  const hash = createHash('sha256').update(JSON.stringify({ reversalOf: original.id, sourceId: input.sourceId })).digest('hex')
  const existing = await findBySource(tx, store, 'REVERSAL', input.sourceId)

  if (existing) {
    if (existing.requestHash !== hash) throw new AccountingError('ACCOUNTING_IDEMPOTENCY_CONFLICT', 'La reversión ya existe con otro contenido')

    return { id: existing.id, number: Number(existing.number), sourceType: 'REVERSAL', sourceId: input.sourceId, replayed: true }
  }

  return insertEntry(tx, store, mirrored, hash, lines.map(line => line.accountId), original.id)
}
