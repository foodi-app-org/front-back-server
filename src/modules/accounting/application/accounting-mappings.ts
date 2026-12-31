import { randomUUID } from 'node:crypto'

import type { TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import {
 type Concept,CONCEPTS, DEFAULT_ACCOUNTS, DEFAULT_MAPPINGS, VALUATION_CONCEPTS
} from '../domain/chart'
import { AccountingError } from '../domain/journal'
import { unclassifiedChargesReclassEntry } from '../domain/posting-rules'
import {
 type AccountView, conceptBalanceMinor, ensure, type EntryView,getEntry, listAccounts
} from './accounting-queries'
import { lockStoreMappings, postEntry } from './ledger'

/**
 * R7.10 (TAREAS, Incremento 2): edición de mapeos concepto → cuenta y reclasificación de 2815.
 *
 * Un mapeo solo decide la cuenta de los asientos FUTUROS: ledger.resolveAccounts lo lee al
 * contabilizar y el diario guarda la cuenta usada. El hash de idempotencia se calcula sobre
 * conceptos (ledger.fingerprint), así que el replay de un asiento existente no cambia.
 */

const isConcept = (value: string): value is Concept => (CONCEPTS as readonly string[]).includes(value)

/**
 * H1: conceptos que NO se remapean porque una conciliación o un tope lee su saldo:
 * - TAX_PAYABLE_VAT/INC: conciliación del reporte fiscal (taxes/tax-report.query readTaxLedgerMovements).
 * - UNCLASSIFIED_CHARGES: tope de reclasifyUnclassifiedCharges.
 * - TIPS_PAYABLE: propinas de empleados (2380), su pago se limita a ese saldo (R6.03).
 * - THIRD_PARTY_PAYABLE: liquidaciones de domicilio a terceros (DELIVERY_PAYOUT).
 * - COLLECTION_*: la caja contable se concilia con la sesión de caja; los medios no efectivo comparten
 *   por defecto la cuenta 1345 (chart DEFAULT_MAPPINGS), que no puede pasar a un solo concepto.
 * - SALES_RETURNS: contra-ingreso del P&G (reports buildProfitAndLoss).
 * - CASH_ROUNDING: redondeo neto de la conciliación del turno (cuenta 5395).
 * - INVENTORY: se concilia con la valoración del inventario.
 * - TAX_RECEIVABLE_VAT: IVA descontable del auxiliar fiscal de compras.
 * - GOODS_RECEIVED_NOT_INVOICED: recepciones pendientes de factura (debe cerrar en 0 al facturar).
 * - WITHHOLDING_*_PAYABLE: retenciones practicadas, se declaran por su saldo.
 */
export const PROTECTED_CONCEPTS: readonly Concept[] = [
  'TAX_PAYABLE_VAT', 'TAX_PAYABLE_INC', 'UNCLASSIFIED_CHARGES', 'TIPS_PAYABLE', 'THIRD_PARTY_PAYABLE',
  'COLLECTION_CASH', 'COLLECTION_CARD', 'COLLECTION_BANK_TRANSFER', 'COLLECTION_DIGITAL_WALLET', 'COLLECTION_OTHER',
  'SALES_RETURNS', 'CASH_ROUNDING', 'INVENTORY', 'TAX_RECEIVABLE_VAT', 'GOODS_RECEIVED_NOT_INVOICED',
  'WITHHOLDING_INCOME_PAYABLE', 'WITHHOLDING_VAT_PAYABLE', 'WITHHOLDING_ICA_PAYABLE'
]

export async function updateAccountingMapping (tx: TransactionPort, store: string, actorId: string,
  input: { concept: string, accountId: string, reason: string, expectedAccountId?: string | null }): Promise<AccountView[]> {
  await ensure(tx, store)
  if (!isConcept(input.concept)) throw new AccountingError('ACCOUNTING_UNKNOWN_CONCEPT', 'Concepto contable desconocido')
  const reason = input.reason.trim()

  if (!reason || reason.length > 500) throw new AccountingError('ACCOUNTING_REASON_REQUIRED', 'Indica el motivo del cambio (máximo 500 caracteres)')
  // H14: serializa los cambios de mapeo de la tienda antes de leer dueños y mapeo vigente.
  await lockStoreMappings(tx, store)
  const account = (await tx.query<{ id: string, type: string, active: unknown, systemKey: string | null }>(
    `SELECT "id","type","active","systemKey" FROM ${tx.table('accounting_accounts')} WHERE "idStore"=:store AND "id"=:id`,
    { store, id: input.accountId }))[0]

  if (!account) throw new AccountingError('ACCOUNTING_ACCOUNT_NOT_FOUND', 'La cuenta no existe')
  // H16: volver a la cuenta sembrada del concepto siempre se permite (repara remapeos previos a la protección).
  const toDefault = account.systemKey === DEFAULT_MAPPINGS[input.concept]

  if (PROTECTED_CONCEPTS.includes(input.concept) && !toDefault) {
    throw new AccountingError('ACCOUNTING_CONCEPT_PROTECTED', `El concepto ${input.concept} se concilia por su cuenta y no se puede remapear`)
  }
  if (account.active === false || account.active === 0 || account.active === '0') {
    throw new AccountingError('ACCOUNTING_ACCOUNT_INACTIVE', 'La cuenta está inactiva')
  }
  // Un pasivo no puede pasar a registrarse como gasto (ni al revés): el tipo de la cuenta es el del concepto.
  const expected = DEFAULT_ACCOUNTS.find(item => item.key === DEFAULT_MAPPINGS[input.concept as Concept])?.type

  if (account.type !== expected) {
    throw new AccountingError('ACCOUNTING_MAPPING_TYPE', `El concepto ${input.concept} requiere una cuenta de tipo ${expected}`)
  }
  const previous = (await tx.query<{ accountId: string }>(
    `SELECT "accountId" FROM ${tx.table('accounting_mappings')} WHERE "idStore"=:store AND "concept"=:concept`,
    { store, concept: input.concept }))[0]?.accountId ?? null

  if (previous === account.id) return listAccounts(tx, store)
  // Quien cambia dice qué cuenta vio: si otra persona la cambió después, no se pisa.
  if (input.expectedAccountId != null && input.expectedAccountId !== previous) {
    throw new AccountingError('ACCOUNTING_MAPPING_CHANGED', 'Otra persona cambió la cuenta de este concepto después de que la abriste. Actualiza la página y revisa antes de guardar')
  }
  // H1: una cuenta pertenece a un solo concepto, hoy y en su historia; si no, sus saldos se mezclarían
  // (p. ej. IVA por pagar tratado como cargo por clasificar) y los saldos por concepto serían ambiguos.
  const owners = await tx.query<{ concept: string }>(
    `SELECT "concept" FROM ${tx.table('accounting_mappings')} WHERE "idStore"=:store AND "accountId"=:id AND "concept"<>:concept
     UNION SELECT "concept" FROM ${tx.table('accounting_mapping_changes')}
     WHERE "idStore"=:store AND ("previousAccountId"=:id OR "nextAccountId"=:id) AND "concept"<>:concept`,
    { store, id: account.id, concept: input.concept })

  if (owners.length > 0 && (!toDefault || VALUATION_CONCEPTS.some(concept => concept === input.concept))) {
    throw new AccountingError('ACCOUNTING_ACCOUNT_IN_USE', `La cuenta ya registra el concepto ${owners[0].concept}`)
  }
  const at = new Date().toISOString()

  await tx.exec(`INSERT INTO ${tx.table('accounting_mappings')} ("idStore","concept","accountId","updatedAt")
    VALUES (:store,:concept,:accountId,:at)
    ON CONFLICT ("idStore","concept") DO UPDATE SET "accountId"=excluded."accountId", "updatedAt"=excluded."updatedAt"`,
    { accountId: account.id, at, store, concept: input.concept })
  await tx.exec(
    `INSERT INTO ${tx.table('accounting_mapping_changes')} ("id","idStore","concept","previousAccountId","nextAccountId","actorId","reason","createdAt")
     VALUES (:id,:store,:concept,:previous,:next,:actorId,:reason,:at)`,
    { id: randomUUID(), store, concept: input.concept, previous, next: account.id, actorId, reason, at })

  return listAccounts(tx, store)
}

/** Reclasifica (parte de) el saldo de 2815 con un asiento de ajuste idempotente; nunca más que el saldo. */
export async function reclassifyUnclassifiedCharges (tx: TransactionPort, store: string, actorId: string,
  input: { target: string, amountMinor: bigint, reason: string, idempotencyKey: string }): Promise<EntryView> {
  await ensure(tx, store)
  const sourceId = `reclass:${input.idempotencyKey.trim()}`
  const reason = input.reason.trim()

  if (!input.idempotencyKey.trim() || !reason || reason.length > 500) {
    throw new AccountingError('ACCOUNTING_REASON_REQUIRED', 'Indica el motivo y la clave de la reclasificación')
  }
  // H3: serializa las reclasificaciones de la tienda (bloqueo de fila, como ledger.nextNumber) antes de
  // buscar el reintento y leer el saldo; sin esto, dos ajustes concurrentes podrían superar juntos el saldo de 2815.
  await lockStoreMappings(tx, store)
  const replay = (await tx.query<{ id: string }>(
    `SELECT "id" FROM ${tx.table('journal_entries')} WHERE "idStore"=:store AND "sourceType"='ADJUSTMENT' AND "sourceId"=:sourceId`,
    { store, sourceId }))[0]
  // Saldo acreedor pendiente de 2815 (sin contar este mismo ajuste si es un reintento).
  const pending = -(await conceptBalanceMinor(tx, store, 'UNCLASSIFIED_CHARGES'))

  if (!replay && input.amountMinor > pending) {
    throw new AccountingError('ACCOUNTING_RECLASS_EXCEEDS_BALANCE', 'El importe supera el saldo de cargos por clasificar')
  }
  const draft = unclassifiedChargesReclassEntry({ id: sourceId, target: input.target, amountMinor: input.amountMinor, reason, actorId, createdAt: new Date().toISOString() })
  const posted = await postEntry(tx, store, replay ? { ...draft, accountingDate: await entryDate(tx, store, replay.id) } : draft)
  const view = await getEntry(tx, store, posted.id)

  if (!view) throw new AccountingError('ACCOUNTING_ENTRY_MISSING', 'No se encontró el asiento de ajuste')

  return view
}

/** Re-exporta el lock de la tienda (vive en ledger para que postEntry lo use sin import circular). */
export { lockStoreMappings }

const entryDate = async (tx: TransactionPort, store: string, id: string): Promise<string> =>
  String((await tx.query<{ accountingDate: string }>(
    `SELECT "accountingDate" FROM ${tx.table('journal_entries')} WHERE "idStore"=:store AND "id"=:id`, { store, id }))[0]?.accountingDate)
