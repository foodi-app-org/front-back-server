import { createHash, randomUUID } from 'node:crypto'

import { formatMinor, minor } from 'exact-cart-totals'
import { postEntry, reverseEntry } from '@modules/accounting/application/ledger'
import { lockSession, postMovement } from '@modules/cash_management/application/use-cases/cash-operations'
import { returnDocumentCash } from '@modules/cash_management/application/use-cases/return-document-cash'
import { CashError } from '@modules/cash_management/domain/services/cash-money'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { PurchaseError } from '@modules/purchases/domain/purchase-order'
import { dueDateOf } from '@modules/purchases/domain/supplier-invoice'
import { documentKeys, documentLabel, sameDocument, sameDocumentLabel } from '@modules/purchases/infrastructure/document-identity'
import { SequelizePurchaseOrderRepository } from '@modules/purchases/infrastructure/repositories/sequelize-purchase-order.repository'
import { sequelizeStockHistoryProbe, tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import { bogotaDate, isIsoDate } from '@modules/third_parties/domain/third-party'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'
import {
 Op, QueryTypes, type Transaction
} from 'sequelize'

import {
  buildLines, categoryOf, EXPENSE_CATEGORIES, EXPENSE_DOC_KINDS, expenseEntry, ExpenseError, expenseFail, type ExpenseInput, expensePaymentEntry, PAYMENT_MODES,
type PaymentMode
} from '../../domain/expense'
import { ensureExpenseTables } from '../db/sequelize/expenses-schema'
import {
 SequelizeExpenseLineModel, SequelizeExpenseModel, SequelizeExpensePaymentModel
} from '../db/sequelize/models/sequelize-expense.models'

type Row = Record<string, unknown>
const big = (value: unknown): bigint => BigInt(String(value ?? '0').split('.')[0])
const hashOf = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const EXPENSE_ATTRIBUTES = ['id', 'number', 'thirdPartyId', 'docKind', 'docPrefix', 'docNumber', 'issueDate', 'dueDate', 'accountingDate', 'paymentMode', 'sessionId', 'cashMovementId', 'status',
  'subtotalMinor', 'taxMinor', 'deductibleMinor', 'nonRecoverableMinor', 'totalMinor', 'paidMinor', 'reference', 'notes', 'requestHash', 'createdBy', 'voidReason']
const paymentVoidKey = (paymentId: string): string => `expense-payment-void:${paymentId}`
const paymentVoidLabel = (paymentNumber: number, expenseNumber: number): string => `Anulación del pago #${paymentNumber} del gasto #${expenseNumber}`
const PAYMENT_ATTRIBUTES = ['id', 'expenseId', 'number', 'method', 'sessionId', 'cashMovementId', 'amountMinor', 'accountingDate', 'reference', 'status', 'requestHash', 'createdBy']

export interface ExpenseLineView { categoryKey: string, categoryLabel: string, description: string, amount: string, tax: string, deductible: string, nonRecoverable: string }
export interface ExpenseVoidedPaymentView { id: string, number: number, method: string, amount: string, accountingDate: string, voidReason: string | null }
/** Resultado de anular: `cashReturned` es false si la caja ya había revertido ese efectivo; null si no era en efectivo o ya estaba anulado. */
export interface VoidedExpense { expense: ExpenseView, cashReturned: boolean | null }
export interface ExpensePaymentView { id: string, number: number, method: string, amount: string, accountingDate: string, reference: string | null, sessionId: string | null }
export interface ExpenseView {
  id: string
  number: number
  thirdPartyId: string | null
  supplierName: string | null
  docKind: string
  docLabel: string | null
  issueDate: string
  dueDate: string
  accountingDate: string
  paymentMode: string
  status: string
  subtotal: string
  tax: string
  deductible: string
  nonRecoverable: string
  total: string
  paid: string
  balance: string
  reference: string | null
  notes: string | null
  voidReason: string | null
  /** Caja de donde salió el efectivo (nulo por banco o a crédito). */
  sessionId: string | null
  lines: ExpenseLineView[]
  payments: ExpensePaymentView[]
  /** Pagos anulados, con el motivo leído de su asiento inverso. */
  voidedPayments: ExpenseVoidedPaymentView[]
}
export interface ExpensePage { items: ExpenseView[], total: number }
export interface ExpenseFilter { from?: string | null, to?: string | null, categoryKey?: string | null, thirdPartyId?: string | null, status?: string | null, limit?: number | null, offset?: number | null }
export interface CategoryTotal { categoryKey: string, categoryLabel: string, count: number, amount: string }
export interface ExpenseSummary { from: string, to: string, count: number, total: string, byCategory: CategoryTotal[] }
export interface ExpensePaymentInput { amount: string, method: 'CASH' | 'BANK', sessionId?: string | null, reference?: string | null }

function translate (error: unknown): never {
  if (error instanceof CashError) throw new ExpenseError(error.code, error.message)
  if (error instanceof PurchaseError) throw new ExpenseError(error.code, error.message)
  throw error
}

const checkKey = (key: string | undefined): string => {
  const value = (key ?? '').trim()

  if (value.length < 8 || value.length > 100) expenseFail('EXPENSE_IDEMPOTENCY_KEY_INVALID', 'Falta la clave de idempotencia (8 a 100 caracteres)')

  return value
}

/**
 * Gastos: documento con líneas por categoría, pago (efectivo de caja, banco o crédito) y pagos posteriores de los gastos a crédito.
 * Orden de bloqueo: sesión de caja → gasto → contador → mapeos. Todo (documento, movimiento de caja y asiento) en una transacción.
 */
export class SequelizeExpenseRepository {
  private readonly schema: string

  private readonly unit: SequelizeCashRepository

  private readonly orders: SequelizePurchaseOrderRepository

  constructor (readonly storeId: string, unit?: SequelizeCashRepository) {
    this.schema = getTenantName(storeId)
    this.unit = unit ?? new SequelizeCashRepository(storeId)
    this.orders = new SequelizePurchaseOrderRepository(storeId, this.unit)
  }

  private get expenses () { return SequelizeExpenseModel.schema(this.schema) }

  private get lines () { return SequelizeExpenseLineModel.schema(this.schema) }

  private get payments () { return SequelizeExpensePaymentModel.schema(this.schema) }

  private async ready (): Promise<void> { await ensureExpenseTables(connect().getQueryInterface(), this.schema) }

  categories () { return EXPENSE_CATEGORIES }

  private async view (row: Row, transaction: Transaction): Promise<ExpenseView> {
    return (await this.views([row], transaction))[0]
  }

  /** Una consulta por tabla para toda la página, no por gasto. */
  private async views (rows: Row[], transaction: Transaction): Promise<ExpenseView[]> {
    if (rows.length === 0) return []
    const expenseId = rows.map(row => String(row.id))
    const [lines, payments] = await Promise.all([
      this.lines.findAll({ attributes: ['expenseId', 'lineNo', 'categoryKey', 'description', 'baseMinor', 'taxMinor', 'deductibleMinor', 'nonRecoverableMinor'], where: { expenseId }, order: [['lineNo', 'ASC']], raw: true, transaction }) as unknown as Promise<Row[]>,
      this.payments.findAll({ attributes: PAYMENT_ATTRIBUTES, where: { expenseId }, order: [['number', 'ASC']], raw: true, transaction }) as unknown as Promise<Row[]>
    ])
    const suppliers = new Map<string, string | null>()

    for (const row of rows) {
      const supplierId = row.thirdPartyId ? String(row.thirdPartyId) : null

      if (supplierId && !suppliers.has(supplierId)) suppliers.set(supplierId, (await this.orders.requireDebtSupplier(supplierId, transaction).catch(() => null))?.name ?? null)
    }
    const views: ExpenseView[] = []

    for (const row of rows) {
      const own = (item: Row) => String(item.expenseId) === String(row.id)

      views.push(await this.buildView(row, lines.filter(own), payments.filter(own), suppliers.get(String(row.thirdPartyId)) ?? null, transaction))
    }

    return views
  }

  private async buildView (row: Row, lines: Row[], allPayments: Row[], supplierName: string | null, transaction: Transaction): Promise<ExpenseView> {
    const id = String(row.id)
    const payments = allPayments.filter(payment => payment.status === 'POSTED')
    const voided = allPayments.filter(payment => payment.status === 'VOIDED')
    const reasons = await this.voidReasons(voided, Number(row.number), transaction)
    const label = row.docKind === 'NO_DOCUMENT' ? null : `${String(row.docPrefix ?? '')}${String(row.docNumber ?? '')}`

    return {
      id, number: Number(row.number), thirdPartyId: row.thirdPartyId ? String(row.thirdPartyId) : null, supplierName, docKind: String(row.docKind), docLabel: label,
      issueDate: String(row.issueDate), dueDate: String(row.dueDate), accountingDate: String(row.accountingDate), paymentMode: String(row.paymentMode), status: String(row.status),
      subtotal: formatMinor(big(row.subtotalMinor)), tax: formatMinor(big(row.taxMinor)), deductible: formatMinor(big(row.deductibleMinor)), nonRecoverable: formatMinor(big(row.nonRecoverableMinor)),
      total: formatMinor(big(row.totalMinor)), paid: formatMinor(big(row.paidMinor)), balance: formatMinor(row.paymentMode === 'CREDIT' && row.status === 'POSTED' ? big(row.totalMinor) - big(row.paidMinor) : 0n),
      reference: row.reference ? String(row.reference) : null, notes: row.notes ? String(row.notes) : null, voidReason: row.voidReason ? String(row.voidReason) : null, sessionId: row.sessionId ? String(row.sessionId) : null,
      lines: lines.map(line => ({
        categoryKey: String(line.categoryKey), categoryLabel: categoryOf(String(line.categoryKey)).label, description: String(line.description), amount: formatMinor(big(line.baseMinor)),
        tax: formatMinor(big(line.taxMinor)), deductible: formatMinor(big(line.deductibleMinor)), nonRecoverable: formatMinor(big(line.nonRecoverableMinor))
      })),
      payments: payments.map(payment => ({ id: String(payment.id), number: Number(payment.number), method: String(payment.method), amount: formatMinor(big(payment.amountMinor)), accountingDate: String(payment.accountingDate), reference: payment.reference ? String(payment.reference) : null, sessionId: payment.sessionId ? String(payment.sessionId) : null })),
      voidedPayments: voided.map(payment => ({ id: String(payment.id), number: Number(payment.number), method: String(payment.method), amount: formatMinor(big(payment.amountMinor)), accountingDate: String(payment.accountingDate), voidReason: reasons.get(String(payment.id)) ?? null }))
    }
  }

  /** El motivo de anular un pago vive en la descripción del asiento inverso. SQL plano: el diario no tiene modelo Sequelize. */
  private async voidReasons (payments: Row[], expenseNumber: number, transaction: Transaction): Promise<Map<string, string>> {
    if (payments.length === 0) return new Map()
    const sqlite = connect().getDialect() === 'sqlite'
    const table = sqlite ? `\`${this.schema}.journal_entries\`` : `"${this.schema}"."journal_entries"`
    const rows = await connect().query(
      `SELECT "sourceId", "description" FROM ${table} WHERE "idStore" = :store AND "sourceType" = 'REVERSAL' AND "sourceId" IN (:ids)`,
      { type: QueryTypes.SELECT, replacements: { store: this.storeId, ids: payments.map(payment => paymentVoidKey(String(payment.id))) }, transaction }) as Array<{ sourceId: string, description: string }>
    const descriptions = new Map(rows.map(row => [row.sourceId, row.description]))

    return new Map(payments.flatMap(payment => {
      const label = `${paymentVoidLabel(Number(payment.number), expenseNumber)}: `
      const description = descriptions.get(paymentVoidKey(String(payment.id)))

      return description?.startsWith(label) ? [[String(payment.id), description.slice(label.length)] as const] : []
    }))
  }

  private async lockedExpense (id: string, transaction: Transaction): Promise<Row> {
    const row = await this.expenses.findOne({ attributes: EXPENSE_ATTRIBUTES, where: { id, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as Row | null

    return row ?? expenseFail('EXPENSE_NOT_FOUND', 'El gasto no existe')
  }

  async register (input: ExpenseInput, idempotencyKey: string, actorId: string): Promise<ExpenseView> {
    const key = checkKey(idempotencyKey)

    if (!EXPENSE_DOC_KINDS.includes(input.docKind)) expenseFail('EXPENSE_DOC_KIND_INVALID', 'Tipo de documento inválido')
    if (!PAYMENT_MODES.includes(input.paymentMode)) expenseFail('EXPENSE_PAYMENT_MODE_INVALID', 'Forma de pago inválida')
    const today = bogotaDate()

    if (!isIsoDate(input.issueDate)) expenseFail('EXPENSE_DATE_INVALID', 'Fecha de emisión inválida (AAAA-MM-DD)')
    const accountingDate = input.accountingDate ?? today

    if (!isIsoDate(accountingDate) || accountingDate > today) expenseFail('EXPENSE_DATE_INVALID', 'La fecha contable no puede ser futura')
    if (input.dueDate && !isIsoDate(input.dueDate)) expenseFail('EXPENSE_DATE_INVALID', 'Fecha de vencimiento inválida')
    const documented = input.docKind !== 'NO_DOCUMENT'
    const docNumber = (input.docNumber ?? '').trim().slice(0, 30)
    const docPrefix = (input.docPrefix ?? '').trim().slice(0, 10)

    if (documented && docNumber === '') expenseFail('EXPENSE_DOC_NUMBER_REQUIRED', 'Indica el número del documento')
    if (input.paymentMode === 'CREDIT' && !input.thirdPartyId) expenseFail('EXPENSE_SUPPLIER_REQUIRED', 'Un gasto a crédito necesita proveedor')
    if (input.paymentMode === 'CASH' && !input.sessionId) expenseFail('EXPENSE_SESSION_REQUIRED', 'Selecciona la caja abierta de donde sale el efectivo')
    const { lines, totals } = buildLines(input)
    const content = { ...input, accountingDate, docNumber, docPrefix, lines: input.lines }
    const hash = hashOf(content)

    await this.ready()

    return await this.unit.transaction(async (port, transaction) => {
      try {
        const existing = await this.expenses.findOne({ attributes: EXPENSE_ATTRIBUTES, where: { idempotencyKey: key }, raw: true, transaction }) as unknown as Row | null

        if (existing) {
          if (existing.requestHash !== hash) expenseFail('EXPENSE_IDEMPOTENCY_CONFLICT', 'La clave ya se usó con otro contenido')

          return await this.view(existing, transaction)
        }
        const supplier = input.thirdPartyId ? await this.orders.requireSupplier(input.thirdPartyId, transaction) : null
        let docKey: string | null = null

        if (documented && input.thirdPartyId) {
          const candidates = await this.expenses.findAll({
            attributes: ['number', 'docPrefix', 'docNumber'], where: { idStore: this.storeId, thirdPartyId: input.thirdPartyId, docKind: input.docKind, status: 'POSTED', [Op.and]: [sameDocumentLabel(documentLabel(docPrefix, docNumber))] }, raw: true, transaction
          }) as unknown as Array<Row & { docPrefix: string | null, docNumber: string }>
          const duplicate = candidates.find(row => sameDocument({ docPrefix, docNumber }, row))

          if (duplicate) expenseFail('EXPENSE_DOCUMENT_DUPLICATE', `Ese documento del proveedor ya está registrado en el gasto #${String(duplicate.number)}`)
          const keys = documentKeys(`${input.thirdPartyId}|${input.docKind}`.toUpperCase(), { docPrefix, docNumber }).map(candidate => candidate.slice(0, 120))

          // Un gasto anulado libera su documento: la clave única solo protege los vigentes.
          await this.expenses.update({ docKey: null }, { where: { idStore: this.storeId, docKey: { [Op.in]: keys }, status: 'VOIDED' }, transaction })
          const taken = new Set((await this.expenses.findAll({ attributes: ['docKey'], where: { idStore: this.storeId, docKey: { [Op.in]: keys } }, raw: true, transaction }) as unknown as Row[]).map(row => String(row.docKey)))

          docKey = keys.find(candidate => !taken.has(candidate)) ?? keys[0]
        }
        const id = randomUUID()
        let cashMovementId: string | null = null

        if (input.paymentMode === 'CASH') {
          const session = await lockSession(port, this.storeId, String(input.sessionId))

          if (session.openedBy !== actorId) expenseFail('SESSION_OPERATOR_MISMATCH', 'La caja pertenece a otro operador')
          const description = lines.map(line => line.description).join('; ').slice(0, 900)
          const movement = await postMovement(port, session, { id: actorId, storeId: this.storeId }, {
            type: 'EXPENSE', direction: 'OUT', amountMinor: String(totals.totalMinor), idempotencyKey: `expense:${key}`.slice(0, 100),
            reason: `Gasto: ${description}`.slice(0, 1000), reference: (input.reference ?? '').trim().slice(0, 200) || `Gasto ${docPrefix}${docNumber}`.trim().slice(0, 200) || 'Gasto'
          }, hash)

          cashMovementId = movement.id
        }
        const number = await this.orders.nextNumber('EXPENSE', transaction)
        const now = new Date()
        const dueDate = input.paymentMode === 'CREDIT' ? (input.dueDate ?? dueDateOf(input.issueDate, supplier?.paymentTermDays ?? 0)) : input.issueDate

        await this.expenses.create({
          id, idStore: this.storeId, number, thirdPartyId: input.thirdPartyId ?? null, docKind: input.docKind, docPrefix, docNumber: documented ? docNumber : null, docKey,
          issueDate: input.issueDate, dueDate, accountingDate, paymentMode: input.paymentMode, sessionId: input.paymentMode === 'CASH' ? input.sessionId : null, cashMovementId, status: 'POSTED',
          subtotalMinor: String(totals.subtotalMinor), taxMinor: String(totals.taxMinor), deductibleMinor: String(totals.deductibleMinor), nonRecoverableMinor: String(totals.nonRecoverableMinor),
          totalMinor: String(totals.totalMinor), paidMinor: input.paymentMode === 'CREDIT' ? '0' : String(totals.totalMinor), reference: (input.reference ?? '').trim().slice(0, 200) || null,
          notes: (input.notes ?? '').trim().slice(0, 500) || null, idempotencyKey: key, requestHash: hash, createdBy: actorId, createdAt: now
        }, { transaction })
        let lineNo = 1

        for (const line of lines) {
          await this.lines.create({
            id: randomUUID(), idStore: this.storeId, expenseId: id, lineNo: lineNo++, categoryKey: line.categoryKey, description: line.description, baseMinor: String(line.baseMinor),
            taxMinor: String(line.taxMinor), deductibleMinor: String(line.deductibleMinor), nonRecoverableMinor: String(line.nonRecoverableMinor)
          }, { transaction })
        }
        const entry = expenseEntry({
          expenseId: id, number, accountingDate, createdBy: actorId, thirdPartyId: input.thirdPartyId ?? null, supplierName: supplier?.name ?? null, mode: input.paymentMode as PaymentMode,
          lines, totalMinor: totals.totalMinor, deductibleMinor: totals.deductibleMinor
        })

        if (entry) await postEntry(port, this.storeId, entry)

        return await this.view(await this.lockedExpense(id, transaction), transaction)
      } catch (error) { return translate(error) }
    })
  }

  /** Pago (total o parcial) de un gasto a crédito: banco o efectivo de una caja abierta. */
  async pay (expenseId: string, input: ExpensePaymentInput, idempotencyKey: string, actorId: string): Promise<ExpenseView> {
    const key = checkKey(idempotencyKey)

    if (!['CASH', 'BANK'].includes(input.method)) expenseFail('EXPENSE_PAYMENT_MODE_INVALID', 'Medio de pago inválido')
    let amountMinor: bigint

    try { amountMinor = minor(String(input.amount ?? '').trim(), 'amount') } catch { return expenseFail('EXPENSE_AMOUNT_INVALID', 'Valor inválido (máximo dos decimales)') }
    if (amountMinor <= 0n) expenseFail('EXPENSE_AMOUNT_INVALID', 'El valor debe ser positivo')
    if (input.method === 'CASH' && !input.sessionId) expenseFail('EXPENSE_SESSION_REQUIRED', 'Selecciona la caja abierta de donde sale el efectivo')
    const hash = hashOf({ expenseId, ...input })

    await this.ready()

    return await this.unit.transaction(async (port, transaction) => {
      try {
        const existing = await this.payments.findOne({ attributes: PAYMENT_ATTRIBUTES, where: { idempotencyKey: key }, raw: true, transaction }) as unknown as Row | null

        if (existing) {
          if (existing.requestHash !== hash) expenseFail('EXPENSE_IDEMPOTENCY_CONFLICT', 'La clave ya se usó con otro contenido')

          return await this.view(await this.lockedExpense(String(existing.expenseId), transaction), transaction)
        }
        let session: Awaited<ReturnType<typeof lockSession>> | null = null

        if (input.method === 'CASH') {
          session = await lockSession(port, this.storeId, String(input.sessionId))
          if (session.openedBy !== actorId) expenseFail('SESSION_OPERATOR_MISMATCH', 'La caja pertenece a otro operador')
        }
        const expense = await this.lockedExpense(expenseId, transaction)

        if (expense.status !== 'POSTED') expenseFail('EXPENSE_VOIDED', 'El gasto está anulado')
        if (expense.paymentMode !== 'CREDIT' || !expense.thirdPartyId) expenseFail('EXPENSE_NOT_PAYABLE', 'Solo los gastos a crédito tienen saldo por pagar')
        const balance = big(expense.totalMinor) - big(expense.paidMinor)

        if (amountMinor > balance) expenseFail('EXPENSE_PAYMENT_EXCEEDS_BALANCE', `El gasto solo debe ${formatMinor(balance)}`)
        let cashMovementId: string | null = null

        if (session) {
          const movement = await postMovement(port, session, { id: actorId, storeId: this.storeId }, {
            type: 'SUPPLIER_PAYMENT', direction: 'OUT', amountMinor: String(amountMinor), idempotencyKey: `expense-payment:${key}`.slice(0, 100),
            reason: `Pago del gasto #${String(expense.number)}`.slice(0, 1000), reference: (input.reference ?? '').trim().slice(0, 200) || `Gasto #${String(expense.number)}`, accountingConcept: 'SUPPLIER_ADVANCES'
          }, hash)

          cashMovementId = movement.id
        }
        const number = await this.orders.nextNumber('EXPENSE_PAYMENT', transaction)
        const paymentId = randomUUID()
        const now = new Date()
        const accountingDate = bogotaDate(now)

        await this.payments.create({
          id: paymentId, idStore: this.storeId, expenseId, number, method: input.method, sessionId: input.method === 'CASH' ? input.sessionId : null, cashMovementId,
          amountMinor: String(amountMinor), accountingDate, reference: (input.reference ?? '').trim().slice(0, 200) || null, status: 'POSTED', idempotencyKey: key, requestHash: hash, createdBy: actorId, createdAt: now
        }, { transaction })
        await this.expenses.update({ paidMinor: String(big(expense.paidMinor) + amountMinor) }, { where: { id: expenseId }, transaction })
        await postEntry(port, this.storeId, expensePaymentEntry({
          paymentId, number, expenseNumber: Number(expense.number), accountingDate, createdBy: actorId, thirdPartyId: String(expense.thirdPartyId), method: input.method, amountMinor
        }))

        return await this.view(await this.lockedExpense(expenseId, transaction), transaction)
      } catch (error) { return translate(error) }
    })
  }

  /**
   * Anula un pago (total o parcial) de un gasto a crédito: el gasto vuelve a deber ese valor, el asiento del pago se
   * reversa y, si fue en efectivo, el dinero entra en la caja abierta (la original o, ya cerrada, la que indica quien
   * anula). El motivo queda en el movimiento de caja y en el asiento inverso. Repetirla no cambia nada.
   */
  async voidPayment (expenseId: string, paymentId: string, reason: string, actorId: string, returnSessionId?: string | null): Promise<VoidedExpense> {
    const text = (reason ?? '').trim()

    if (text.length < 3 || text.length > 300) expenseFail('EXPENSE_VOID_REASON_REQUIRED', 'Indica el motivo de la anulación (3 a 300 caracteres)')
    await this.ready()

    return await this.unit.transaction(async (port, transaction) => {
      try {
        const where = { id: paymentId, expenseId, idStore: this.storeId }
        const seen = await this.payments.findOne({ attributes: ['method', 'sessionId'], where, raw: true, transaction }) as unknown as Row | null

        if (!seen) return expenseFail('EXPENSE_PAYMENT_NOT_FOUND', 'El pago no existe en este gasto')
        // Mismo orden que `pay` (caja y después gasto): sin él, pagar y anular a la vez se bloquearían entre sí.
        if (seen.method === 'CASH') await lockSession(port, this.storeId, String(seen.sessionId))
        if (seen.method === 'CASH' && returnSessionId && returnSessionId !== seen.sessionId) await lockSession(port, this.storeId, returnSessionId)
        const expense = await this.lockedExpense(expenseId, transaction)
        const payment = await this.payments.findOne({ attributes: PAYMENT_ATTRIBUTES, where, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as Row

        if (payment.status === 'VOIDED') return { expense: await this.view(expense, transaction), cashReturned: null }
        const label = paymentVoidLabel(Number(payment.number), Number(expense.number))
        let cashReturned: boolean | null = null

        if (payment.method === 'CASH') {
          cashReturned = await returnDocumentCash(port, { id: actorId, storeId: this.storeId }, {
            movementId: String(payment.cashMovementId), amountMinor: String(big(payment.amountMinor)), originalSessionId: String(payment.sessionId), returnSessionId,
            reason: `${label}: ${text}`, reference: `Gasto #${String(expense.number)}`, idempotencyKey: paymentVoidKey(paymentId)
          }, hashOf({ voidExpensePayment: paymentId })) !== null
        }
        await reverseEntry(port, this.storeId, {
          originalSourceType: 'EXPENSE_PAYMENT', originalSourceId: paymentId, sourceId: paymentVoidKey(paymentId), accountingDate: bogotaDate(), description: `${label}: ${text}`.slice(0, 300), createdBy: actorId
        })
        await this.payments.update({ status: 'VOIDED' }, { where, transaction })
        await this.expenses.update({ paidMinor: String(big(expense.paidMinor) - big(payment.amountMinor)) }, { where: { id: expenseId }, transaction })

        return { expense: await this.view(await this.lockedExpense(expenseId, transaction), transaction), cashReturned }
      } catch (error) { return translate(error) }
    })
  }

  /**
   * Anula un gasto de contado o a crédito sin pagos: reverso espejo del asiento (el original no se edita). En efectivo
   * el dinero vuelve a la caja de donde salió o, si ya se cerró, a la caja abierta de quien anula (`returnSessionId`).
   */
  async void (expenseId: string, reason: string, actorId: string, returnSessionId?: string | null): Promise<VoidedExpense> {
    const text = (reason ?? '').trim()

    if (text.length < 3 || text.length > 300) expenseFail('EXPENSE_VOID_REASON_REQUIRED', 'Indica el motivo de la anulación (3 a 300 caracteres)')
    await this.ready()

    return await this.unit.transaction(async (port, transaction) => {
      try {
        const expense = await this.lockedExpense(expenseId, transaction)

        if (expense.status === 'VOIDED') return { expense: await this.view(expense, transaction), cashReturned: null }
        let cashReturned: boolean | null = null

        if (expense.paymentMode === 'CASH') {
          cashReturned = await returnDocumentCash(port, { id: actorId, storeId: this.storeId }, {
            movementId: String(expense.cashMovementId), amountMinor: String(big(expense.totalMinor)), originalSessionId: String(expense.sessionId), returnSessionId,
            reason: `Anulación de gasto: ${text}`, reference: `Gasto #${String(expense.number)}`, idempotencyKey: `expense-void:${expenseId}`
          }, hashOf({ voidExpense: expenseId })) !== null
        }
        if (big(expense.paidMinor) > 0n && expense.paymentMode === 'CREDIT') expenseFail('EXPENSE_HAS_PAYMENTS', 'El gasto tiene pagos: anula primero cada pago')
        await reverseEntry(port, this.storeId, {
          originalSourceType: 'EXPENSE_DOCUMENT', originalSourceId: expenseId, sourceId: `expense-void:${expenseId}`, accountingDate: bogotaDate(), description: `Anulación del gasto #${String(expense.number)}`, createdBy: actorId
        })
        await this.expenses.update({ status: 'VOIDED', docKey: null, voidedBy: actorId, voidedAt: new Date(), voidReason: text }, { where: { id: expenseId }, transaction })

        return { expense: await this.view(await this.lockedExpense(expenseId, transaction), transaction), cashReturned }
      } catch (error) { return translate(error) }
    })
  }

  async get (id: string): Promise<ExpenseView | null> {
    await this.ready()

    return await this.unit.read(async (_port, transaction) => {
      const row = await this.expenses.findOne({ attributes: EXPENSE_ATTRIBUTES, where: { id, idStore: this.storeId }, raw: true, transaction }) as unknown as Row | null

      return row ? await this.view(row, transaction) : null
    })
  }

  async list (filter: ExpenseFilter): Promise<ExpensePage> {
    await this.ready()

    return await this.unit.read(async (_port, transaction) => {
      const where: Record<string | symbol, unknown> = { idStore: this.storeId }

      if (filter.from && filter.to) where.accountingDate = { [Op.between]: [filter.from, filter.to] }
      else if (filter.from) where.accountingDate = { [Op.gte]: filter.from }
      else if (filter.to) where.accountingDate = { [Op.lte]: filter.to }
      if (filter.thirdPartyId) where.thirdPartyId = filter.thirdPartyId
      if (filter.status) where.status = filter.status
      if (filter.categoryKey) {
        const rows = await this.lines.findAll({ attributes: ['expenseId'], where: { idStore: this.storeId, categoryKey: categoryOf(filter.categoryKey).key }, raw: true, transaction }) as unknown as Row[]

        where.id = [...new Set(rows.map(row => String(row.expenseId)))]
      }
      const { rows, count } = await this.expenses.findAndCountAll({
        attributes: EXPENSE_ATTRIBUTES, where, order: [['accountingDate', 'DESC'], ['number', 'DESC']], limit: Math.min(Math.max(filter.limit ?? 50, 1), 200), offset: Math.max(filter.offset ?? 0, 0), raw: true, transaction
      }) as unknown as { rows: Row[], count: number }

      return { items: await this.views(rows, transaction), total: Number(count) }
    })
  }

  /** Gasto del periodo por categoría (base + IVA no recuperable de los gastos vigentes, por fecha contable). SQL plano: join + GROUP BY. */
  async summary (from: string, to: string): Promise<ExpenseSummary> {
    if (!isIsoDate(from) || !isIsoDate(to) || to < from) expenseFail('EXPENSE_DATE_INVALID', 'Periodo inválido')
    await this.ready()
    const sqlite = connect().getDialect() === 'sqlite'
    const table = (name: string) => (sqlite ? `\`${this.schema}.${name}\`` : `"${this.schema}"."${name}"`)
    const rows = await connect().query(
      `SELECT l."categoryKey" AS "categoryKey", COUNT(DISTINCT e."id") AS "docs", SUM(l."baseMinor" + l."nonRecoverableMinor") AS "amount"
         FROM ${table('expense_lines')} l JOIN ${table('expenses')} e ON e."id" = l."expenseId"
        WHERE e."idStore" = :store AND e."status" = 'POSTED' AND e."accountingDate" >= :from AND e."accountingDate" <= :to
        GROUP BY l."categoryKey"`, { type: QueryTypes.SELECT, replacements: { store: this.storeId, from, to } }) as Array<{ categoryKey: string, docs: unknown, amount: unknown }>
    const docs = await connect().query(
      `SELECT COUNT(*) AS "n" FROM ${table('expenses')} WHERE "idStore" = :store AND "status" = 'POSTED' AND "accountingDate" >= :from AND "accountingDate" <= :to`,
      { type: QueryTypes.SELECT, replacements: { store: this.storeId, from, to } }) as Array<{ n: unknown }>
    const byCategory = rows.map(row => ({ categoryKey: row.categoryKey, categoryLabel: categoryOf(row.categoryKey).label, count: Number(row.docs), amount: big(row.amount) }))
      .sort((a, b) => (a.amount === b.amount ? a.categoryKey.localeCompare(b.categoryKey) : a.amount > b.amount ? -1 : 1))

    return {
      from, to, count: Number(docs[0]?.n ?? 0), total: formatMinor(byCategory.reduce((total, row) => total + row.amount, 0n)),
      byCategory: byCategory.map(row => ({ ...row, amount: formatMinor(row.amount) }))
    }
  }
}

/** Saldos abiertos de gastos a crédito (para la antigüedad de cuentas por pagar). Sin tablas (aún no usado) → vacío. */
export async function openExpenseBalances (storeId: string, transaction: Transaction): Promise<Array<{ thirdPartyId: string, dueDate: string, balanceMinor: bigint }>> {
  const schema = getTenantName(storeId)

  // Catálogo primero: en PostgreSQL una consulta fallida abortaría la transacción de lectura.
  if (!await tableHasColumns(sequelizeStockHistoryProbe(connect(), schema, transaction), 'expenses', ['paidMinor'])) return []
  try {
    const rows = await SequelizeExpenseModel.schema(schema).findAll({
      attributes: ['thirdPartyId', 'dueDate', 'totalMinor', 'paidMinor'], where: { idStore: storeId, status: 'POSTED', paymentMode: 'CREDIT' }, raw: true, transaction
    }) as unknown as Row[]

    return rows.map(row => ({ thirdPartyId: String(row.thirdPartyId), dueDate: String(row.dueDate), balanceMinor: big(row.totalMinor) - big(row.paidMinor) })).filter(row => row.balanceMinor > 0n)
  } catch { return [] }
}
