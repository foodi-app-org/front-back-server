import { randomUUID } from 'node:crypto'
import { formatMinor, minor } from 'exact-cart-totals'
import { QueryTypes, type Transaction } from 'sequelize'

import { postEntry, reverseEntry } from '@modules/accounting/application/ledger'
import { advanceApplicationEntry, supplierPaymentEntry } from '@modules/accounting/domain/purchase-posting-rules'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { CashError } from '@modules/cash_management/domain/services/cash-money'
import { lockSession, postMovement } from '@modules/cash_management/application/use-cases/cash-operations'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { bogotaDate } from '@modules/third_parties/domain/third-party'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import { PurchaseError, purchaseFail, sumMinor } from '../../domain/purchase-order'
import { SequelizeSupplierInvoiceModel } from '../db/sequelize/models/sequelize-supplier-invoice.models'
import { SequelizePaymentApplicationModel, SequelizeSupplierPaymentModel } from '../db/sequelize/models/sequelize-supplier-payment.models'
import { openExpenseBalances } from '@modules/expenses/infrastructure/repositories/sequelize-expense.repository'
import { requestHashOf, SequelizePurchaseOrderRepository } from './sequelize-purchase-order.repository'

type Row = Record<string, unknown>

export interface ApplicationInput { invoiceId: string, amount: string }
export interface SupplierPaymentInput {
  thirdPartyId: string
  method: 'CASH' | 'BANK'
  amount: string
  /** CASH: sesión de caja abierta por el mismo operador. */
  sessionId?: string | null
  reference?: string | null
  applications?: ApplicationInput[] | null
}

export interface SupplierPaymentView {
  id: string
  number: number
  thirdPartyId: string
  supplierName: string | null
  method: 'CASH' | 'BANK'
  amount: string
  applied: string
  unapplied: string
  accountingDate: string
  reference: string | null
  status: 'POSTED' | 'VOIDED'
  createdBy: string
  voidReason: string | null
  applications: Array<{ id: string, invoiceId: string, invoiceNumber: number | null, amount: string, status: string }>
}

export interface PayableRow {
  thirdPartyId: string
  supplierName: string | null
  current: string
  days1to30: string
  days31to60: string
  days61to90: string
  over90: string
  openInvoices: string
  advances: string
  /** Saldos del diario por tercero: 2205 (crédito − débito) y 1330 (débito − crédito). */
  ledgerPayable: string
  ledgerAdvances: string
  reconciled: boolean
}

const PAYMENT_ATTRIBUTES = ['id', 'number', 'thirdPartyId', 'method', 'sessionId', 'cashMovementId', 'amountMinor', 'appliedMinor', 'accountingDate', 'reference', 'status', 'createdBy', 'voidReason', 'requestHash']
const big = (value: unknown): bigint => BigInt(String(value ?? '0'))
const dayDiff = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)

function translate (error: unknown): never {
  if (error instanceof CashError) throw new PurchaseError(error.code, error.message)
  throw error
}

/**
 * Pagos, anticipos y cuentas por pagar (F8 + F9). Orden de bloqueo: sesión de caja → pago → facturas (por id) →
 * contador → mapeos. Invariantes: Σ aplicaciones ≤ pago; aplicado por factura ≤ saldo; solo facturas vigentes del
 * mismo proveedor.
 */
export class SequelizeSupplierPaymentRepository {
  private readonly schema: string
  private readonly unit: SequelizeCashRepository
  private readonly orders: SequelizePurchaseOrderRepository

  constructor (readonly storeId: string, unit?: SequelizeCashRepository) {
    this.schema = getTenantName(storeId)
    this.unit = unit ?? new SequelizeCashRepository(storeId)
    this.orders = new SequelizePurchaseOrderRepository(storeId, this.unit)
  }

  private get payments () { return SequelizeSupplierPaymentModel.schema(this.schema) }
  private get applications () { return SequelizePaymentApplicationModel.schema(this.schema) }
  private get invoices () { return SequelizeSupplierInvoiceModel.schema(this.schema) }

  private parseApplications (items: ApplicationInput[] | null | undefined): Array<{ invoiceId: string, amountMinor: bigint }> {
    const list = (items ?? []).map((item, index) => {
      let amountMinor: bigint
      try { amountMinor = minor(String(item.amount ?? '').trim(), 'amount') } catch { return purchaseFail('PURCHASE_PAYMENT_AMOUNT_INVALID', `Aplicación ${index + 1}: valor inválido`) }
      if (amountMinor <= 0n) purchaseFail('PURCHASE_PAYMENT_AMOUNT_INVALID', `Aplicación ${index + 1}: el valor debe ser positivo`)
      return { invoiceId: item.invoiceId, amountMinor }
    })
    if (new Set(list.map(item => item.invoiceId)).size !== list.length) purchaseFail('PURCHASE_LINE_DUPLICATE', 'Una factura aparece dos veces')
    if (list.length > 100) purchaseFail('PURCHASE_PAYMENT_TOO_LARGE', 'Máximo 100 facturas por pago')
    return list
  }

  /** Bloquea las facturas (orden por id), valida proveedor y saldo, y las abona. */
  private async applyToInvoices (thirdPartyId: string, items: Array<{ invoiceId: string, amountMinor: bigint }>, transaction: Transaction): Promise<void> {
    for (const item of [...items].sort((a, b) => a.invoiceId.localeCompare(b.invoiceId))) {
      const invoice = await this.invoices.findOne({
        attributes: ['id', 'number', 'thirdPartyId', 'status', 'totalMinor', 'paidMinor', 'creditedMinor'], where: { id: item.invoiceId, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, raw: true, transaction
      }) as unknown as Row | null
      if (!invoice) purchaseFail('PURCHASE_INVOICE_NOT_FOUND', 'La factura no existe')
      if (invoice!.status !== 'POSTED') purchaseFail('PURCHASE_INVOICE_ALREADY_VOIDED', `La factura #${String(invoice!.number)} está anulada`)
      if (invoice!.thirdPartyId !== thirdPartyId) purchaseFail('PURCHASE_INVOICE_SUPPLIER_MISMATCH', `La factura #${String(invoice!.number)} es de otro proveedor`)
      const balance = big(invoice!.totalMinor) - big(invoice!.paidMinor) - big(invoice!.creditedMinor)
      if (item.amountMinor > balance) purchaseFail('PURCHASE_PAYMENT_EXCEEDS_BALANCE', `La factura #${String(invoice!.number)} solo debe ${formatMinor(balance)}`)
      await this.invoices.update({ paidMinor: String(big(invoice!.paidMinor) + item.amountMinor) }, { where: { id: item.invoiceId }, transaction })
    }
  }

  async pay (input: SupplierPaymentInput & { idempotencyKey: string }, actorId: string): Promise<SupplierPaymentView> {
    const key = (input.idempotencyKey ?? '').trim()
    if (key.length < 8 || key.length > 100) purchaseFail('PURCHASE_IDEMPOTENCY_KEY_INVALID', 'Falta la clave de idempotencia (8 a 100 caracteres)')
    if (!['CASH', 'BANK'].includes(input.method)) purchaseFail('PURCHASE_PAYMENT_METHOD_INVALID', 'Medio de pago inválido')
    let amountMinor: bigint
    try { amountMinor = minor(String(input.amount ?? '').trim(), 'amount') } catch { return purchaseFail('PURCHASE_PAYMENT_AMOUNT_INVALID', 'Valor inválido (máximo dos decimales)') }
    if (amountMinor <= 0n) purchaseFail('PURCHASE_PAYMENT_AMOUNT_INVALID', 'El valor debe ser positivo')
    const items = this.parseApplications(input.applications)
    const appliedMinor = sumMinor(items.map(item => item.amountMinor))
    if (appliedMinor > amountMinor) purchaseFail('PURCHASE_PAYMENT_OVERAPPLIED', 'Lo aplicado supera el valor del pago')
    const reference = (input.reference ?? '').trim().slice(0, 200) || null
    if (input.method === 'CASH' && !input.sessionId) purchaseFail('PURCHASE_PAYMENT_SESSION_REQUIRED', 'Selecciona la caja abierta de donde sale el efectivo')
    const { idempotencyKey: _key, ...content } = input
    const hash = requestHashOf(content)
    return await this.unit.transaction(async (port, transaction) => {
      const existing = await this.payments.findOne({ attributes: PAYMENT_ATTRIBUTES, where: { idempotencyKey: key }, raw: true, transaction }) as unknown as Row | null
      if (existing) {
        if (existing.requestHash !== hash) purchaseFail('PURCHASE_IDEMPOTENCY_CONFLICT', 'La clave ya se usó con otro contenido')
        return await this.view(existing, transaction)
      }
      try {
        const supplier = await this.orders.requireSupplier(input.thirdPartyId, transaction)
        const id = randomUUID()
        let cashMovementId: string | null = null
        if (input.method === 'CASH') {
          // Mismo commit que la caja: el movimiento valida sesión abierta, operador y efectivo representable.
          const session = await lockSession(port, this.storeId, String(input.sessionId))
          if (session.openedBy !== actorId) purchaseFail('SESSION_OPERATOR_MISMATCH', 'La caja pertenece a otro operador')
          const movement = await postMovement(port, session, { id: actorId, storeId: this.storeId }, {
            type: 'SUPPLIER_PAYMENT', direction: 'OUT', amountMinor: String(amountMinor), idempotencyKey: `supplier-payment:${key}`.slice(0, 100),
            reason: `Pago a proveedor ${supplier.name}`.slice(0, 1000), reference: reference ?? `Pago a proveedor ${supplier.name}`.slice(0, 200), accountingConcept: 'SUPPLIER_ADVANCES'
          }, hash)
          cashMovementId = movement.id
        }
        await this.applyToInvoices(input.thirdPartyId, items, transaction)
        const number = await this.orders.nextNumber('SUPPLIER_PAYMENT', transaction)
        const now = new Date()
        const accountingDate = bogotaDate(now)
        await this.payments.create({
          id, idStore: this.storeId, number, thirdPartyId: input.thirdPartyId, method: input.method, sessionId: input.sessionId ?? null, cashMovementId,
          amountMinor: String(amountMinor), appliedMinor: String(appliedMinor), accountingDate, reference, status: 'POSTED', idempotencyKey: key, requestHash: hash, createdBy: actorId, createdAt: now
        }, { transaction })
        for (const item of items) {
          await this.applications.create({
            id: randomUUID(), idStore: this.storeId, paymentId: id, invoiceId: item.invoiceId, amountMinor: String(item.amountMinor),
            entrySourceType: 'SUPPLIER_PAYMENT', entrySourceId: id, status: 'ACTIVE', createdBy: actorId, createdAt: now
          }, { transaction })
        }
        await postEntry(port, this.storeId, supplierPaymentEntry({
          paymentId: id, number, accountingDate, createdBy: actorId, thirdPartyId: input.thirdPartyId, supplierName: supplier.name, method: input.method, amountMinor, appliedMinor
        }))
        return await this.view(await this.locked(id, transaction), transaction)
      } catch (error) { return translate(error) }
    })
  }

  /** Aplica el saldo no aplicado (anticipo) de un pago a facturas del mismo proveedor. */
  async applyAdvance (paymentId: string, input: ApplicationInput[], actorId: string, idempotencyKey?: string): Promise<SupplierPaymentView> {
    const key = idempotencyKey?.trim()
    if (idempotencyKey !== undefined && (!key || key.length < 8 || key.length > 100)) purchaseFail('PURCHASE_IDEMPOTENCY_KEY_INVALID', 'La clave debe tener de 8 a 100 caracteres')
    const batch = key ? requestHashOf({ paymentId, key }) : randomUUID()
    const items = this.parseApplications(input)
    if (items.length === 0) purchaseFail('PURCHASE_PAYMENT_EMPTY', 'Indica al menos una factura')
    return await this.unit.transaction(async (port, transaction) => {
      const payment = await this.locked(paymentId, transaction)
      if (payment.status !== 'POSTED') purchaseFail('PURCHASE_PAYMENT_VOIDED', 'El pago está anulado')
      if (key) {
        const previous = await this.applications.findAll({ attributes: ['invoiceId', 'amountMinor', 'status'], where: { paymentId, entrySourceType: 'ADVANCE_APPLICATION', entrySourceId: batch }, raw: true, transaction }) as unknown as Row[]
        if (previous.length > 0) {
          const canonical = (rows: Array<{ invoiceId: string, amountMinor: bigint }>) => rows.map(row => `${row.invoiceId}:${row.amountMinor}`).sort().join('|')
          if (previous.some(row => row.status !== 'ACTIVE') || canonical(previous.map(row => ({ invoiceId: String(row.invoiceId), amountMinor: big(row.amountMinor) }))) !== canonical(items)) {
            purchaseFail('PURCHASE_IDEMPOTENCY_CONFLICT', 'La clave ya se usó con otra aplicación')
          }
          return await this.view(payment, transaction)
        }
      }
      const total = sumMinor(items.map(item => item.amountMinor))
      const free = big(payment.amountMinor) - big(payment.appliedMinor)
      if (total > free) purchaseFail('PURCHASE_PAYMENT_OVERAPPLIED', `El anticipo disponible es ${formatMinor(free)}`)
      await this.applyToInvoices(String(payment.thirdPartyId), items, transaction)
      const now = new Date()
      for (const item of items) {
        await this.applications.create({
          id: randomUUID(), idStore: this.storeId, paymentId, invoiceId: item.invoiceId, amountMinor: String(item.amountMinor),
          entrySourceType: 'ADVANCE_APPLICATION', entrySourceId: batch, status: 'ACTIVE', createdBy: actorId, createdAt: now
        }, { transaction })
      }
      await this.payments.update({ appliedMinor: String(big(payment.appliedMinor) + total) }, { where: { id: paymentId }, transaction })
      await postEntry(port, this.storeId, advanceApplicationEntry({ applicationId: batch, accountingDate: bogotaDate(now), createdBy: actorId, thirdPartyId: String(payment.thirdPartyId), amountMinor: total }))
      return await this.view(await this.locked(paymentId, transaction), transaction)
    })
  }

  /**
   * Anulación de un pago mal registrado: deshace sus aplicaciones (devuelve el saldo a las facturas), reversa sus
   * asientos y, si fue en efectivo, reingresa el dinero a la misma caja (abierta y del mismo operador).
   */
  async void (paymentId: string, reason: string, actorId: string): Promise<SupplierPaymentView> {
    const text = (reason ?? '').trim()
    if (!text || text.length > 300) purchaseFail('PURCHASE_REASON_REQUIRED', 'Indica el motivo (máximo 300 caracteres)')
    return await this.unit.transaction(async (port, transaction) => {
      try {
        const payment = await this.locked(paymentId, transaction)
        if (payment.status !== 'POSTED') purchaseFail('PURCHASE_PAYMENT_VOIDED', 'El pago ya está anulado')
        const now = new Date()
        if (payment.method === 'CASH') {
          const session = await lockSession(port, this.storeId, String(payment.sessionId))
          if (session.openedBy !== actorId) purchaseFail('SESSION_OPERATOR_MISMATCH', 'Solo quien abrió la caja puede reingresar el efectivo')
          await postMovement(port, session, { id: actorId, storeId: this.storeId }, {
            type: 'REVERSAL', direction: 'IN', amountMinor: String(big(payment.amountMinor)), reason: `Anulación de pago a proveedor: ${text}`.slice(0, 1000),
            originalMovementId: String(payment.cashMovementId), idempotencyKey: `supplier-payment-void:${paymentId}`.slice(0, 100)
          }, requestHashOf({ voidPayment: paymentId }))
        }
        const active = await this.applications.findAll({ attributes: ['id', 'invoiceId', 'amountMinor', 'entrySourceType', 'entrySourceId'], where: { paymentId, status: 'ACTIVE' }, raw: true, transaction }) as unknown as Row[]
        for (const application of [...active].sort((a, b) => String(a.invoiceId).localeCompare(String(b.invoiceId)))) {
          const invoice = await this.invoices.findOne({ attributes: ['paidMinor'], where: { id: String(application.invoiceId) }, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as Row
          await this.invoices.update({ paidMinor: String(big(invoice.paidMinor) - big(application.amountMinor)) }, { where: { id: String(application.invoiceId) }, transaction })
        }
        await this.applications.update({ status: 'REVERSED' }, { where: { paymentId, status: 'ACTIVE' }, transaction })
        const entries = new Map(active.map(row => [`${String(row.entrySourceType)}:${String(row.entrySourceId)}`, row]))
        entries.set(`SUPPLIER_PAYMENT:${paymentId}`, { entrySourceType: 'SUPPLIER_PAYMENT', entrySourceId: paymentId })
        for (const row of entries.values()) {
          await reverseEntry(port, this.storeId, {
            originalSourceType: row.entrySourceType as 'SUPPLIER_PAYMENT' | 'ADVANCE_APPLICATION', originalSourceId: String(row.entrySourceId),
            sourceId: `payment-void:${String(row.entrySourceId)}`.slice(0, 120), accountingDate: bogotaDate(now),
            description: `Anulación de pago a proveedor #${String(payment.number)}: ${text}`.slice(0, 300), createdBy: actorId
          })
        }
        await this.payments.update({ status: 'VOIDED', appliedMinor: '0', voidedBy: actorId, voidedAt: now, voidReason: text }, { where: { id: paymentId }, transaction })
        return await this.view(await this.locked(paymentId, transaction), transaction)
      } catch (error) { return translate(error) }
    })
  }

  private async locked (id: string, transaction: Transaction): Promise<Row> {
    const row = await this.payments.findOne({ attributes: PAYMENT_ATTRIBUTES, where: { id, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as Row | null
    return row ?? purchaseFail('PURCHASE_PAYMENT_NOT_FOUND', 'El pago no existe')
  }

  async list (filter: { thirdPartyId?: string | null, limit?: number | null, offset?: number | null }): Promise<{ items: SupplierPaymentView[], total: number }> {
    return await this.unit.read(async (_port, transaction) => {
      const where: Row = { idStore: this.storeId }
      if (filter.thirdPartyId) where.thirdPartyId = filter.thirdPartyId
      const { rows, count } = await this.payments.findAndCountAll({
        attributes: PAYMENT_ATTRIBUTES, where, order: [['number', 'DESC']], limit: Math.min(Math.max(filter.limit ?? 50, 1), 200), offset: Math.max(filter.offset ?? 0, 0), raw: true, transaction
      }) as unknown as { rows: Row[], count: number }
      const items: SupplierPaymentView[] = []
      for (const row of rows) items.push(await this.view(row, transaction))
      return { items, total: Number(count) }
    })
  }

  /**
   * F8: antigüedad de saldos por proveedor a `asOf` y conciliación con el diario (2205 y 1330 por tercero).
   * Los documentos se leen por modelos; los saldos del diario son una agregación (SUM … GROUP BY) en SQL plano.
   */
  async payables (asOf: string = bogotaDate()): Promise<PayableRow[]> {
    return await this.unit.read(async (_port, transaction) => {
      const open = await this.invoices.findAll({ attributes: ['thirdPartyId', 'dueDate', 'totalMinor', 'paidMinor', 'creditedMinor'], where: { idStore: this.storeId, status: 'POSTED' }, raw: true, transaction }) as unknown as Row[]
      const payments = await this.payments.findAll({ attributes: ['thirdPartyId', 'amountMinor', 'appliedMinor'], where: { idStore: this.storeId, status: 'POSTED' }, raw: true, transaction }) as unknown as Row[]
      // Gastos a crédito (módulo de gastos): también son deuda con el proveedor y su asiento va a 2205 con tercero.
      const expenses = await openExpenseBalances(this.storeId, transaction)
      const sqlite = connect().getDialect() === 'sqlite'
      const table = (name: string) => (sqlite ? `\`${this.schema}.${name}\`` : `"${this.schema}"."${name}"`)
      // Agregación por tercero de las cuentas mapeadas a 2205 y 1330 (SQL plano: SUM/GROUP BY con join a mapeos).
      const ledger = await connect().query(
        `SELECT l."thirdPartyId" AS "thirdPartyId", m."concept" AS "concept", SUM(l."debitMinor") AS "debit", SUM(l."creditMinor") AS "credit"
         FROM ${table('journal_entry_lines')} l JOIN ${table('accounting_mappings')} m ON m."accountId" = l."accountId"
         WHERE m."concept" IN ('ACCOUNTS_PAYABLE','SUPPLIER_ADVANCES') AND l."thirdPartyId" IS NOT NULL
         GROUP BY l."thirdPartyId", m."concept"`, { type: QueryTypes.SELECT, transaction }) as Array<{ thirdPartyId: string, concept: string, debit: unknown, credit: unknown }>
      const parties = new Set<string>([...open.map(row => String(row.thirdPartyId)), ...expenses.map(row => row.thirdPartyId), ...payments.map(row => String(row.thirdPartyId)), ...ledger.map(row => row.thirdPartyId)])
      const result: PayableRow[] = []
      for (const party of parties) {
        const buckets = [0n, 0n, 0n, 0n, 0n]
        for (const row of open.filter(item => item.thirdPartyId === party)) {
          const balance = big(row.totalMinor) - big(row.paidMinor) - big(row.creditedMinor)
          if (balance === 0n) continue
          const late = dayDiff(String(row.dueDate), asOf)
          buckets[late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4] += balance
        }
        for (const row of expenses.filter(item => item.thirdPartyId === party)) {
          const late = dayDiff(row.dueDate, asOf)
          buckets[late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4] += row.balanceMinor
        }
        const openTotal = sumMinor(buckets)
        const advances = sumMinor(payments.filter(item => item.thirdPartyId === party).map(item => big(item.amountMinor) - big(item.appliedMinor)))
        const of = (concept: string) => ledger.find(row => row.thirdPartyId === party && row.concept === concept)
        const payable = of('ACCOUNTS_PAYABLE')
        const advance = of('SUPPLIER_ADVANCES')
        const ledgerPayable = payable ? big(payable.credit) - big(payable.debit) : 0n
        const ledgerAdvances = advance ? big(advance.debit) - big(advance.credit) : 0n
        if (openTotal === 0n && advances === 0n && ledgerPayable === 0n && ledgerAdvances === 0n) continue
        const supplier = await this.orders.requireSupplier(party, transaction).catch(() => null)
        result.push({
          thirdPartyId: party, supplierName: supplier?.name ?? null, current: formatMinor(buckets[0]), days1to30: formatMinor(buckets[1]), days31to60: formatMinor(buckets[2]),
          days61to90: formatMinor(buckets[3]), over90: formatMinor(buckets[4]), openInvoices: formatMinor(openTotal), advances: formatMinor(advances),
          ledgerPayable: formatMinor(ledgerPayable), ledgerAdvances: formatMinor(ledgerAdvances), reconciled: openTotal === ledgerPayable && advances === ledgerAdvances
        })
      }
      return result.sort((a, b) => (a.supplierName ?? '').localeCompare(b.supplierName ?? ''))
    })
  }

  private async view (row: Row, transaction: Transaction): Promise<SupplierPaymentView> {
    const applications = await this.applications.findAll({ attributes: ['id', 'invoiceId', 'amountMinor', 'status'], where: { paymentId: String(row.id) }, order: [['createdAt', 'ASC']], raw: true, transaction }) as unknown as Row[]
    const numbers = applications.length
      ? new Map((await this.invoices.findAll({ attributes: ['id', 'number'], where: { id: applications.map(item => String(item.invoiceId)) }, raw: true, transaction }) as unknown as Row[]).map(item => [String(item.id), Number(item.number)]))
      : new Map<string, number>()
    const supplier = await this.orders.requireSupplier(String(row.thirdPartyId), transaction).catch(() => null)
    const amount = big(row.amountMinor)
    const applied = big(row.appliedMinor)
    return {
      id: String(row.id), number: Number(row.number), thirdPartyId: String(row.thirdPartyId), supplierName: supplier?.name ?? null, method: row.method as 'CASH' | 'BANK',
      amount: formatMinor(amount), applied: formatMinor(applied), unapplied: formatMinor(row.status === 'POSTED' ? amount - applied : 0n), accountingDate: String(row.accountingDate),
      reference: (row.reference as string | null) ?? null, status: row.status as 'POSTED' | 'VOIDED', createdBy: String(row.createdBy), voidReason: (row.voidReason as string | null) ?? null,
      applications: applications.map(item => ({ id: String(item.id), invoiceId: String(item.invoiceId), invoiceNumber: numbers.get(String(item.invoiceId)) ?? null, amount: formatMinor(big(item.amountMinor)), status: String(item.status) }))
    }
  }
}

export type { TransactionPort }
