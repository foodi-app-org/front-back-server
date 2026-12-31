import { randomUUID } from 'node:crypto'
import { formatMinor, minor } from 'exact-cart-totals'
import {
 literal, Op, QueryTypes, type Transaction
} from 'sequelize'

const signedMinor = (value: bigint): string => value < 0n ? `-${formatMinor(-value)}` : formatMinor(value)

import { postEntry, reverseEntry } from '@modules/accounting/application/ledger'
import { advanceApplicationEntry, supplierPaymentEntry } from '@modules/accounting/domain/purchase-posting-rules'
import {
 find, lockSession, postMovement
} from '@modules/cash_management/application/use-cases/cash-operations'
import { returnDocumentCash } from '@modules/cash_management/application/use-cases/return-document-cash'
import type { CashSession } from '@modules/cash_management/domain/entities/cash.entity'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { CashError } from '@modules/cash_management/domain/services/cash-money'
import { policyOf } from '@modules/cash_management/domain/services/cash-state'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { openExpenseBalances } from '@modules/expenses/infrastructure/repositories/sequelize-expense.repository'
import { bogotaDate } from '@modules/third_parties/domain/third-party'
import { SequelizeThirdPartyModel } from '@modules/third_parties/infrastructure/db/sequelize/models/sequelize-third-party.model'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import {
 PurchaseError, purchaseFail, sumMinor
} from '../../domain/purchase-order'
import {
 assertMixedLegs, assertSurplusResolved, type InvoiceShare, quoteSettlement, resolutionOf, shareAcrossLegs, splitAgainstDebt
} from '../../domain/supplier-settlement'
import { SequelizeSupplierInvoiceModel } from '../db/sequelize/models/sequelize-supplier-invoice.models'
import { SequelizePaymentApplicationModel, SequelizeSupplierPaymentModel } from '../db/sequelize/models/sequelize-supplier-payment.models'
import { requestHashOf, SequelizePurchaseOrderRepository } from './sequelize-purchase-order.repository'

type Row = Record<string, unknown>

export interface ApplicationInput { invoiceId: string, amount: string }
export interface SupplierPaymentInput {
  thirdPartyId: string
  /** MIXED: `cashAmount` sale de la caja y el resto por banco, en una sola operación. */
  method: 'CASH' | 'BANK' | 'MIXED'
  amount: string
  cashAmount?: string | null
  /** CASH y MIXED: sesión de caja abierta por el mismo operador. */
  sessionId?: string | null
  reference?: string | null
  /** MIXED: soporte de la transferencia (`reference` es el del efectivo). */
  bankReference?: string | null
  applications?: ApplicationInput[] | null
  /** Obligatorio si sobra dinero sin factura: quien paga reconoce el anticipo por su valor exacto y con motivo. */
  advance?: { amount: string, reason: string } | null
}

export interface SettlementQuoteView {
  amount: string
  debt: string
  cashUnit: string
  representable: boolean
  difference: string
  options: Array<{ kind: string, available: boolean, blockedReason: string | null, cash: string, bank: string, applied: string, pending: string, advance: string }>
}

/** Cómo se liquidó un pago: deuda previa, entregado, aplicado, pendiente, anticipo y sus partes. */
export interface SettlementView {
  resolution: string
  debt: string
  cash: string
  bank: string
  applied: string
  pending: string
  advance: string
  advanceReason: string | null
  createdBy: string
  createdAt: string
  payments: SupplierPaymentView[]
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
  /** Caja de donde salió el efectivo (nulo por banco). */
  sessionId: string | null
  /** `advanceBatch`: anticipo aplicado después del pago; las de un mismo lote comparten asiento y se anulan juntas. */
  applications: Array<{ id: string, invoiceId: string, invoiceNumber: number | null, amount: string, status: string, advanceBatch: string | null }>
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
  /** Identificación del proveedor para búsqueda y selección (razón social en `supplierName`). */
  tradeName: string | null
  document: string | null
  /** Saldo vencido (suma de los tramos 1–30 a +90). */
  overdue: string
  /** Documentos con saldo: facturas de proveedor (pagables aquí) y gastos a crédito (se pagan desde Gastos). */
  invoiceCount: number
  expenseCount: number
  /** Vencimiento más antiguo con saldo (AAAA-MM-DD) o null. */
  oldestDueDate: string | null
}

/** Filtro por estado de la cartera. OVERDUE = cualquier tramo vencido. */
export type PayableBucket = 'CURRENT' | 'OVERDUE' | 'D1_30' | 'D31_60' | 'D61_90' | 'OVER_90' | 'ADVANCES' | 'UNRECONCILED'
export const PAYABLE_BUCKETS: readonly PayableBucket[] = ['CURRENT', 'OVERDUE', 'D1_30', 'D31_60', 'D61_90', 'OVER_90', 'ADVANCES', 'UNRECONCILED']

export interface PayablesQuery {
  asOf?: string | null
  search?: string | null
  bucket?: string | null
  thirdPartyId?: string | null
  limit?: number | null
  offset?: number | null
}

/** Totales de toda la cartera del comercio (no dependen de la búsqueda ni de la página). */
export interface PayablesSummary {
  current: string
  days1to30: string
  days31to60: string
  days61to90: string
  over90: string
  total: string
  overdue: string
  advances: string
  suppliersWithBalance: number
  suppliersWithAdvances: number
  unreconciled: number
}

const fold = (value: string): string => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
const bucketOf = (late: number): number => (late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4)
const PAYMENT_ATTRIBUTES = ['id', 'number', 'thirdPartyId', 'method', 'sessionId', 'cashMovementId', 'amountMinor', 'appliedMinor', 'accountingDate', 'reference', 'status', 'createdBy', 'voidReason', 'requestHash']
/** Se leen solo donde hacen falta: el historial funciona igual en un comercio aún sin migrar. */
const SETTLEMENT_ATTRIBUTES = [...PAYMENT_ATTRIBUTES, 'settlementId', 'resolution', 'debtMinor', 'advanceReason', 'createdAt']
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

  /** Bloquea las facturas (orden por id), valida proveedor y saldo, y las abona. Devuelve el saldo que tenían en conjunto. */
  private async applyToInvoices (thirdPartyId: string, items: readonly InvoiceShare[], transaction: Transaction): Promise<bigint> {
    let debtMinor = 0n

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
      debtMinor += balance
    }

    return debtMinor
  }

  private parseAmount (value: unknown, label: string): bigint {
    try { return minor(String(value ?? '').trim(), 'amount') } catch { return purchaseFail('PURCHASE_PAYMENT_AMOUNT_INVALID', `${label} inválido (máximo dos decimales)`) }
  }

  /**
   * Registra un pago. Una transacción cubre caja, facturas, asientos y rastro: o queda todo o no queda nada. El pago
   * mixto son dos pagos unidos por `settlementId` (uno por medio, cada uno con su soporte y su asiento).
   * Devuelve todas las partes; la primera lleva la clave de idempotencia del cliente.
   */
  async pay (input: SupplierPaymentInput & { idempotencyKey: string }, actorId: string): Promise<SupplierPaymentView[]> {
    const key = (input.idempotencyKey ?? '').trim()

    if (key.length < 8 || key.length > 100) purchaseFail('PURCHASE_IDEMPOTENCY_KEY_INVALID', 'Falta la clave de idempotencia (8 a 100 caracteres)')
    if (!['CASH', 'BANK', 'MIXED'].includes(input.method)) purchaseFail('PURCHASE_PAYMENT_METHOD_INVALID', 'Medio de pago inválido')
    const mixed = input.method === 'MIXED'
    const amountMinor = this.parseAmount(input.amount, 'Valor')

    if (amountMinor <= 0n) purchaseFail('PURCHASE_PAYMENT_AMOUNT_INVALID', 'El valor debe ser positivo')
    const items = this.parseApplications(input.applications)
    const appliedMinor = sumMinor(items.map(item => item.amountMinor))

    if (input.method !== 'BANK' && !input.sessionId) purchaseFail('PURCHASE_PAYMENT_SESSION_REQUIRED', 'Selecciona la caja abierta de donde sale el efectivo')
    const advanceReason = (input.advance?.reason ?? '').trim()

    if (input.advance && (!advanceReason || advanceReason.length > 300)) purchaseFail('PURCHASE_REASON_REQUIRED', 'Indica por qué queda un anticipo (máximo 300 caracteres)')
    assertSurplusResolved(amountMinor, appliedMinor, input.advance ? { amountMinor: this.parseAmount(input.advance.amount, 'Anticipo'), reason: advanceReason } : null)
    const cashMinor = mixed ? this.parseAmount(input.cashAmount, 'Efectivo') : input.method === 'CASH' ? amountMinor : 0n

    if (mixed) assertMixedLegs(amountMinor, cashMinor, items)
    else if (input.cashAmount) purchaseFail('PURCHASE_MIXED_SPLIT_INVALID', 'El valor en efectivo por separado solo aplica al pago mixto')
    const clean = (value: string | null | undefined): string | null => (value ?? '').trim().slice(0, 200) || null
    const { idempotencyKey: _key, ...content } = input
    const hash = requestHashOf(content)

    return await this.unit.transaction(async (port, transaction) => {
      const existing = await this.payments.findOne({ attributes: PAYMENT_ATTRIBUTES, where: { idempotencyKey: key }, raw: true, transaction }) as unknown as Row | null

      if (existing) {
        if (existing.requestHash !== hash) purchaseFail('PURCHASE_IDEMPOTENCY_CONFLICT', 'La clave ya se usó con otro contenido')

        return await this.views(mixed ? await this.legsOf(String(existing.id), transaction) : [existing], transaction)
      }
      try {
        const supplier = await this.orders.requireDebtSupplier(input.thirdPartyId, transaction)

        // Archivado: se le paga lo que se le debe, pero no recibe anticipos nuevos.
        if (!supplier.active && appliedMinor < amountMinor) purchaseFail('PURCHASE_SUPPLIER_INACTIVE', 'El proveedor está archivado: aplica todo el valor a sus facturas pendientes o restáuralo para registrar un anticipo')
        const shares = mixed ? shareAcrossLegs(items, cashMinor) : { cash: items, bank: items }
        const legs: Array<{ method: 'CASH' | 'BANK', amountMinor: bigint, items: InvoiceShare[], key: string, reference: string | null }> = [
          ...(cashMinor > 0n ? [{ method: 'CASH' as const, amountMinor: cashMinor, items: shares.cash, key, reference: clean(input.reference) }] : []),
          ...(cashMinor < amountMinor ? [{ method: 'BANK' as const, amountMinor: amountMinor - cashMinor, items: shares.bank, key: mixed ? `mix:${requestHashOf(key)}` : key, reference: clean(mixed ? input.bankReference : input.reference) }] : [])
        ]
        const movements = new Map<string, string>()

        for (const leg of legs.filter(item => item.method === 'CASH')) {
          // Mismo commit que la caja: el movimiento valida sesión abierta, operador y efectivo representable.
          const session = await lockSession(port, this.storeId, String(input.sessionId))

          if (session.openedBy !== actorId) purchaseFail('SESSION_OPERATOR_MISMATCH', 'La caja pertenece a otro operador')
          const movement = await postMovement(port, session, { id: actorId, storeId: this.storeId }, {
            type: 'SUPPLIER_PAYMENT', direction: 'OUT', amountMinor: String(leg.amountMinor), idempotencyKey: `supplier-payment:${key}`.slice(0, 100),
            reason: `Pago a proveedor ${supplier.name}`.slice(0, 1000), reference: leg.reference ?? `Pago a proveedor ${supplier.name}`.slice(0, 200), accountingConcept: 'SUPPLIER_ADVANCES'
          }, hash)

          movements.set(leg.key, movement.id)
        }
        const debtMinor = await this.applyToInvoices(input.thirdPartyId, items, transaction)
        const resolution = resolutionOf(splitAgainstDebt(amountMinor, debtMinor), mixed)
        const settlementId = mixed ? randomUUID() : null
        const now = new Date()
        const accountingDate = bogotaDate(now)
        const rows: Row[] = []

        for (const leg of legs) {
          const id = randomUUID()
          const number = await this.orders.nextNumber('SUPPLIER_PAYMENT', transaction)
          const legApplied = sumMinor(leg.items.map(item => item.amountMinor))

          await this.payments.create({
            id, idStore: this.storeId, number, thirdPartyId: input.thirdPartyId, method: leg.method, sessionId: leg.method === 'CASH' ? input.sessionId : null, cashMovementId: movements.get(leg.key) ?? null,
            amountMinor: String(leg.amountMinor), appliedMinor: String(legApplied), accountingDate, reference: leg.reference, status: 'POSTED', idempotencyKey: leg.key, requestHash: hash, createdBy: actorId, createdAt: now,
            settlementId, resolution, debtMinor: String(debtMinor), advanceReason: advanceReason || null
          }, { transaction })
          for (const item of leg.items) {
            await this.applications.create({
              id: randomUUID(), idStore: this.storeId, paymentId: id, invoiceId: item.invoiceId, amountMinor: String(item.amountMinor),
              entrySourceType: 'SUPPLIER_PAYMENT', entrySourceId: id, status: 'ACTIVE', createdBy: actorId, createdAt: now
            }, { transaction })
          }
          await postEntry(port, this.storeId, supplierPaymentEntry({
            paymentId: id, number, accountingDate, createdBy: actorId, thirdPartyId: input.thirdPartyId, supplierName: supplier.name, method: leg.method, amountMinor: leg.amountMinor, appliedMinor: legApplied
          }))
          rows.push(await this.locked(id, transaction))
        }

        return await this.views(rows, transaction)
      } catch (error) { return translate(error) }
    })
  }

  /** Partes de la operación de un pago (él solo si no fue mixto), efectivo primero. */
  private async legsOf (paymentId: string, transaction: Transaction): Promise<Row[]> {
    const payment = await this.payments.findOne({ attributes: SETTLEMENT_ATTRIBUTES, where: { id: paymentId, idStore: this.storeId }, raw: true, transaction }) as unknown as Row | null

    if (!payment) return purchaseFail('PURCHASE_PAYMENT_NOT_FOUND', 'El pago no existe')
    if (!payment.settlementId) return [payment]

    return await this.payments.findAll({ attributes: SETTLEMENT_ATTRIBUTES, where: { settlementId: String(payment.settlementId), idStore: this.storeId }, order: [['number', 'ASC']], raw: true, transaction }) as unknown as Row[]
  }

  /** Saldo de las facturas abiertas del proveedor. */
  private async openDebt (thirdPartyId: string, transaction: Transaction): Promise<bigint> {
    const rows = await this.invoices.findAll({ attributes: ['totalMinor', 'paidMinor', 'creditedMinor'], where: { idStore: this.storeId, thirdPartyId, status: 'POSTED' }, raw: true, transaction }) as unknown as Row[]

    return sumMinor(rows.map(row => big(row.totalMinor) - big(row.paidMinor) - big(row.creditedMinor)).filter(value => value > 0n))
  }

  /** Opciones para pagar un valor en efectivo desde una caja. Solo informa: `pay` vuelve a validar todo al confirmar. */
  async settlementQuote (input: { thirdPartyId: string, sessionId: string, amount: string }, actorId: string): Promise<SettlementQuoteView> {
    const amountMinor = this.parseAmount(input.amount, 'Valor')

    return await this.unit.read(async (port, transaction) => {
      const supplier = await this.orders.requireDebtSupplier(input.thirdPartyId, transaction)
      const session = await find<CashSession>(port, 'cash_sessions', this.storeId, 'id', input.sessionId)

      if (!session || session.status !== 'OPEN') return purchaseFail('PURCHASE_PAYMENT_SESSION_REQUIRED', 'Selecciona la caja abierta de donde sale el efectivo')
      if (session.openedBy !== actorId) purchaseFail('SESSION_OPERATOR_MISMATCH', 'La caja pertenece a otro operador')
      const debtMinor = await this.openDebt(input.thirdPartyId, transaction)
      const unitMinor = big(policyOf(session).rounding.unitMinor)
      const quote = quoteSettlement({ debtMinor, amountMinor, unitMinor, cashAvailableMinor: big(session.expectedBalanceMinor), supplierActive: supplier.active })

      return {
        amount: formatMinor(amountMinor), debt: formatMinor(debtMinor), cashUnit: formatMinor(unitMinor), representable: quote.representable, difference: formatMinor(quote.differenceMinor),
        options: quote.options.map(option => ({
          kind: option.kind, available: option.available, blockedReason: option.blockedReason, cash: formatMinor(option.cashMinor), bank: formatMinor(option.bankMinor),
          applied: formatMinor(option.appliedMinor), pending: formatMinor(option.pendingMinor), advance: formatMinor(option.advanceMinor)
        }))
      }
    })
  }

  /** Rastro de la liquidación de un pago; null en pagos anteriores a este registro. */
  async settlement (paymentId: string): Promise<SettlementView | null> {
    return await this.unit.read(async (_port, transaction) => {
      const rows = await this.legsOf(paymentId, transaction)
      const head = rows[0]

      if (!head.resolution) return null
      // Lo aplicado al registrar el pago: ni anticipos aplicados después ni anulaciones cambian esta foto.
      const applied = await this.applications.findAll({ attributes: ['amountMinor'], where: { paymentId: rows.map(row => String(row.id)), entrySourceType: 'SUPPLIER_PAYMENT' }, raw: true, transaction }) as unknown as Row[]
      const of = (method: string): bigint => sumMinor(rows.filter(row => row.method === method).map(row => big(row.amountMinor)))
      const appliedMinor = sumMinor(applied.map(row => big(row.amountMinor)))

      return {
        resolution: String(head.resolution), debt: formatMinor(big(head.debtMinor)), cash: formatMinor(of('CASH')), bank: formatMinor(of('BANK')),
        applied: formatMinor(appliedMinor), pending: formatMinor(big(head.debtMinor) - appliedMinor), advance: formatMinor(of('CASH') + of('BANK') - appliedMinor),
        advanceReason: (head.advanceReason as string | null) ?? null, createdBy: String(head.createdBy), createdAt: new Date(String(head.createdAt)).toISOString(), payments: await this.views(rows, transaction)
      }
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
   * asientos y, si fue en efectivo, reingresa el dinero a la caja de donde salió o, si ya se cerró, a la caja abierta de
   * quien anula (`returnSessionId`). Las partes de un pago mixto se anulan juntas: o se deshacen todas o ninguna.
   */
  async void (paymentId: string, reason: string, actorId: string, returnSessionId?: string | null): Promise<{ payment: SupplierPaymentView, cashReturned: boolean | null }> {
    const text = (reason ?? '').trim()

    if (!text || text.length > 300) purchaseFail('PURCHASE_REASON_REQUIRED', 'Indica el motivo (máximo 300 caracteres)')

    return await this.unit.transaction(async (port, transaction) => {
      try {
        let cashReturned: boolean | null = null

        for (const leg of await this.legsOf(paymentId, transaction)) {
          const returned = await this.voidLeg(String(leg.id), text, actorId, returnSessionId, port, transaction)

          cashReturned = returned ?? cashReturned
        }

        return { payment: await this.view(await this.locked(paymentId, transaction), transaction), cashReturned }
      } catch (error) { return translate(error) }
    })
  }

  private async voidLeg (paymentId: string, text: string, actorId: string, returnSessionId: string | null | undefined, port: TransactionPort, transaction: Transaction): Promise<boolean | null> {
    const payment = await this.locked(paymentId, transaction)

    if (payment.status !== 'POSTED') purchaseFail('PURCHASE_PAYMENT_VOIDED', 'El pago ya está anulado')
    const now = new Date()
    let cashReturned: boolean | null = null

    if (payment.method === 'CASH') {
      cashReturned = await returnDocumentCash(port, { id: actorId, storeId: this.storeId }, {
        movementId: String(payment.cashMovementId), amountMinor: String(big(payment.amountMinor)), originalSessionId: String(payment.sessionId), returnSessionId,
        reason: `Anulación de pago a proveedor: ${text}`, reference: `Pago a proveedor #${String(payment.number)}`, idempotencyKey: `supplier-payment-void:${paymentId}`
      }, requestHashOf({ voidPayment: paymentId })) !== null
    }
    const active = await this.applications.findAll({ attributes: ['id', 'invoiceId', 'amountMinor', 'entrySourceType', 'entrySourceId'], where: { paymentId, status: 'ACTIVE' }, raw: true, transaction }) as unknown as Row[]

    await this.restoreInvoices(active, transaction)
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

    return cashReturned
  }

  /** Devuelve a cada factura (orden por id) lo que le abonaron esas aplicaciones. */
  private async restoreInvoices (applications: readonly Row[], transaction: Transaction): Promise<void> {
    for (const application of [...applications].sort((a, b) => String(a.invoiceId).localeCompare(String(b.invoiceId)))) {
      const invoice = await this.invoices.findOne({ attributes: ['paidMinor'], where: { id: String(application.invoiceId) }, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as Row

      await this.invoices.update({ paidMinor: String(big(invoice.paidMinor) - big(application.amountMinor)) }, { where: { id: String(application.invoiceId) }, transaction })
    }
  }

  /**
   * Deshace solo la aplicación de un anticipo (el lote que se aplicó junto: comparte asiento) con el mismo asiento
   * inverso que ya genera la anulación del pago. El dinero no se mueve: vuelve a quedar como anticipo del proveedor.
   */
  async voidAdvanceApplication (paymentId: string, advanceBatch: string, reason: string, actorId: string): Promise<SupplierPaymentView> {
    const text = (reason ?? '').trim()

    if (!text || text.length > 300) purchaseFail('PURCHASE_REASON_REQUIRED', 'Indica el motivo (máximo 300 caracteres)')

    return await this.unit.transaction(async (port, transaction) => {
      const payment = await this.locked(paymentId, transaction)

      if (payment.status !== 'POSTED') purchaseFail('PURCHASE_PAYMENT_VOIDED', 'El pago ya está anulado')
      const where = { paymentId, entrySourceType: 'ADVANCE_APPLICATION', entrySourceId: advanceBatch, status: 'ACTIVE' }
      const active = await this.applications.findAll({ attributes: ['id', 'invoiceId', 'amountMinor'], where, raw: true, transaction }) as unknown as Row[]

      if (active.length === 0) purchaseFail('PURCHASE_ADVANCE_APPLICATION_NOT_FOUND', 'Esa aplicación de anticipo no existe o ya se deshizo')
      await this.restoreInvoices(active, transaction)
      await this.applications.update({ status: 'REVERSED' }, { where, transaction })
      await reverseEntry(port, this.storeId, {
        originalSourceType: 'ADVANCE_APPLICATION', originalSourceId: advanceBatch, sourceId: `payment-void:${advanceBatch}`.slice(0, 120), accountingDate: bogotaDate(),
        description: `Anticipo del pago a proveedor #${String(payment.number)} vuelve a quedar disponible: ${text}`.slice(0, 300), createdBy: actorId
      })
      await this.payments.update({ appliedMinor: String(big(payment.appliedMinor) - sumMinor(active.map(row => big(row.amountMinor)))) }, { where: { id: paymentId }, transaction })

      return await this.view(await this.locked(paymentId, transaction), transaction)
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

      return { items: await this.views(rows, transaction), total: Number(count) }
    })
  }

  /** F8: antigüedad por proveedor a `asOf` (todas las filas). Compatibilidad con pruebas y reportes. */
  async payables (asOf: string = bogotaDate()): Promise<PayableRow[]> {
    const { items } = await this.payablesPage({ asOf, limit: 10_000 })

    return [...items].sort((a, b) => (a.supplierName ?? '').localeCompare(b.supplierName ?? '') || a.thirdPartyId.localeCompare(b.thirdPartyId))
  }

  /**
   * F8: antigüedad de saldos por proveedor y conciliación con el diario (2205 y 1330 por tercero), con búsqueda,
   * filtro por tramo y paginación en servidor. Solo se leen documentos con saldo (no todo el historial); los saldos
   * del diario son una agregación (SUM … GROUP BY) en SQL plano. Los totales del resumen cubren toda la cartera.
   */
  async payablesPage (query: PayablesQuery = {}): Promise<{ items: PayableRow[], total: number, summary: PayablesSummary }> {
    const asOf = query.asOf ?? bogotaDate()
    const bucket = query.bucket ? String(query.bucket).toUpperCase() : null

    if (bucket && !PAYABLE_BUCKETS.includes(bucket as PayableBucket)) purchaseFail('PURCHASE_FILTER_INVALID', 'Filtro de vencimiento inválido')
    const limit = Math.min(Math.max(query.limit ?? 25, 1), 10_000)
    const offset = Math.max(query.offset ?? 0, 0)

    return await this.unit.read(async (_port, transaction) => {
      // Solo facturas vigentes con saldo: el filtro corre en la base (no se cargan las pagadas).
      const open = await this.invoices.findAll({
        attributes: ['thirdPartyId', 'dueDate', 'totalMinor', 'paidMinor', 'creditedMinor'],
        where: { idStore: this.storeId, status: 'POSTED', [Op.and]: [literal('("totalMinor" - "paidMinor" - "creditedMinor") > 0')] },
        raw: true,
        transaction
      }) as unknown as Row[]
      const advancesRows = await this.payments.findAll({
        attributes: ['thirdPartyId', 'amountMinor', 'appliedMinor'],
        where: { idStore: this.storeId, status: 'POSTED', [Op.and]: [literal('("amountMinor" - "appliedMinor") > 0')] },
        raw: true,
        transaction
      }) as unknown as Row[]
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

      interface Acc { buckets: bigint[], advances: bigint, invoices: number, expenses: number, oldest: string | null, ledgerPayable: bigint, ledgerAdvances: bigint }
      const acc = new Map<string, Acc>()
      const of = (party: string): Acc => {
        let item = acc.get(party)

        if (!item) { item = { buckets: [0n, 0n, 0n, 0n, 0n], advances: 0n, invoices: 0, expenses: 0, oldest: null, ledgerPayable: 0n, ledgerAdvances: 0n }; acc.set(party, item) }

        return item
      }
      const addDue = (item: Acc, dueDate: string, balance: bigint) => {
        item.buckets[bucketOf(dayDiff(dueDate, asOf))] += balance
        if (item.oldest === null || dueDate < item.oldest) item.oldest = dueDate
      }

      for (const row of open) {
        const balance = big(row.totalMinor) - big(row.paidMinor) - big(row.creditedMinor)

        if (balance <= 0n) continue
        const item = of(String(row.thirdPartyId))

        item.invoices += 1
        addDue(item, String(row.dueDate), balance)
      }
      for (const row of expenses) {
        const item = of(row.thirdPartyId)

        item.expenses += 1
        addDue(item, row.dueDate, row.balanceMinor)
      }
      for (const row of advancesRows) of(String(row.thirdPartyId)).advances += big(row.amountMinor) - big(row.appliedMinor)
      for (const row of ledger) {
        const item = of(row.thirdPartyId)

        if (row.concept === 'ACCOUNTS_PAYABLE') item.ledgerPayable += big(row.credit) - big(row.debit)
        else item.ledgerAdvances += big(row.debit) - big(row.credit)
      }
      for (const [party, item] of acc) {
        if (sumMinor(item.buckets) === 0n && item.advances === 0n && item.ledgerPayable === 0n && item.ledgerAdvances === 0n) acc.delete(party)
      }

      // Un solo lote de terceros (sin N+1): nombre, nombre comercial y documento para mostrar y buscar.
      const ids = [...acc.keys()]
      const parties = ids.length
        ? await SequelizeThirdPartyModel.schema(this.schema).findAll({ attributes: ['id', 'name', 'tradeName', 'docType', 'docNumber', 'dv'], where: { id: ids, idStore: this.storeId }, raw: true, transaction }) as unknown as Row[]
        : []
      const partyById = new Map(parties.map(row => [String(row.id), row]))
      const rows: PayableRow[] = []
      const totals = [0n, 0n, 0n, 0n, 0n]
      let advancesTotal = 0n
      let withBalance = 0
      let withAdvances = 0
      let unreconciled = 0

      for (const [party, item] of acc) {
        const openTotal = sumMinor(item.buckets)
        const reconciled = openTotal === item.ledgerPayable && item.advances === item.ledgerAdvances

        item.buckets.forEach((value, index) => { totals[index] += value })
        advancesTotal += item.advances
        if (openTotal > 0n) withBalance += 1
        if (item.advances > 0n) withAdvances += 1
        if (!reconciled) unreconciled += 1
        const info = partyById.get(party)
        const docNumber = info?.docNumber ? `${String(info.docNumber)}${info.dv ? `-${String(info.dv)}` : ''}` : null

        rows.push({
          thirdPartyId: party,
          supplierName: info ? String(info.name) : null,
          tradeName: (info?.tradeName as string | null) ?? null,
          document: docNumber ? [info?.docType ? String(info.docType) : null, docNumber].filter(Boolean).join(' ') : null,
          current: formatMinor(item.buckets[0]),
          days1to30: formatMinor(item.buckets[1]),
          days31to60: formatMinor(item.buckets[2]),
          days61to90: formatMinor(item.buckets[3]),
          over90: formatMinor(item.buckets[4]),
          overdue: formatMinor(item.buckets[1] + item.buckets[2] + item.buckets[3] + item.buckets[4]),
          openInvoices: formatMinor(openTotal),
          advances: formatMinor(item.advances),
          // Saldos contables: con el libro descuadrado pueden ser negativos y se reportan (reconciled=false), no fallan.
          ledgerPayable: signedMinor(item.ledgerPayable),
          ledgerAdvances: signedMinor(item.ledgerAdvances),
          reconciled,
          invoiceCount: item.invoices,
          expenseCount: item.expenses,
          oldestDueDate: item.oldest
        })
      }

      const term = fold(query.search ?? '')
      const digits = term.replace(/\D/g, '')
      const matches = (row: PayableRow): boolean => {
        if (query.thirdPartyId && row.thirdPartyId !== query.thirdPartyId) return false
        if (term) {
          const text = fold(`${row.supplierName ?? ''} ${row.tradeName ?? ''} ${row.document ?? ''}`)

          if (!text.includes(term) && !(digits.length >= 3 && (row.document ?? '').replace(/\D/g, '').includes(digits))) return false
        }
        switch (bucket) {
          case 'CURRENT': return row.current !== '0.00'
          case 'OVERDUE': return row.overdue !== '0.00'
          case 'D1_30': return row.days1to30 !== '0.00'
          case 'D31_60': return row.days31to60 !== '0.00'
          case 'D61_90': return row.days61to90 !== '0.00'
          case 'OVER_90': return row.over90 !== '0.00'
          case 'ADVANCES': return row.advances !== '0.00'
          case 'UNRECONCILED': return !row.reconciled
          default: return true
        }
      }
      // Orden operativo: más vencido primero, luego mayor saldo, luego nombre.
      const filtered = rows.filter(matches).sort((a, b) => {
        const overdue = big(minor(b.overdue, 'overdue')) - big(minor(a.overdue, 'overdue'))

        if (overdue !== 0n) return overdue > 0n ? 1 : -1
        const total = big(minor(b.openInvoices, 'total')) - big(minor(a.openInvoices, 'total'))

        if (total !== 0n) return total > 0n ? 1 : -1

        return (a.supplierName ?? '').localeCompare(b.supplierName ?? '') || a.thirdPartyId.localeCompare(b.thirdPartyId)
      })

      return {
        items: filtered.slice(offset, offset + limit),
        total: filtered.length,
        summary: {
          current: formatMinor(totals[0]),
          days1to30: formatMinor(totals[1]),
          days31to60: formatMinor(totals[2]),
          days61to90: formatMinor(totals[3]),
          over90: formatMinor(totals[4]),
          total: formatMinor(sumMinor(totals)),
          overdue: formatMinor(totals[1] + totals[2] + totals[3] + totals[4]),
          advances: formatMinor(advancesTotal),
          suppliersWithBalance: withBalance,
          suppliersWithAdvances: withAdvances,
          unreconciled
        }
      }
    })
  }

  /** Vistas de una página de pagos con tres consultas en lote (aplicaciones, facturas y terceros), sin N+1. */
  private async views (rows: Row[], transaction: Transaction): Promise<SupplierPaymentView[]> {
    if (rows.length === 0) return []
    const ids = rows.map(row => String(row.id))
    const applications = await this.applications.findAll({ attributes: ['id', 'paymentId', 'invoiceId', 'amountMinor', 'status', 'entrySourceType', 'entrySourceId'], where: { paymentId: ids }, order: [['createdAt', 'ASC']], raw: true, transaction }) as unknown as Row[]
    const invoiceIds = [...new Set(applications.map(item => String(item.invoiceId)))]
    const numbers = invoiceIds.length
      ? new Map((await this.invoices.findAll({ attributes: ['id', 'number'], where: { id: invoiceIds }, raw: true, transaction }) as unknown as Row[]).map(item => [String(item.id), Number(item.number)]))
      : new Map<string, number>()
    const partyIds = [...new Set(rows.map(row => String(row.thirdPartyId)))]
    const names = new Map((await SequelizeThirdPartyModel.schema(this.schema).findAll({ attributes: ['id', 'name'], where: { id: partyIds, idStore: this.storeId }, raw: true, transaction }) as unknown as Row[]).map(item => [String(item.id), String(item.name)]))
    const byPayment = new Map<string, Row[]>()

    for (const item of applications) {
      const key = String(item.paymentId)

      byPayment.set(key, [...(byPayment.get(key) ?? []), item])
    }

    return rows.map(row => this.toView(row, byPayment.get(String(row.id)) ?? [], numbers, names.get(String(row.thirdPartyId)) ?? null))
  }

  private toView (row: Row, applications: Row[], numbers: Map<string, number>, supplierName: string | null): SupplierPaymentView {
    const amount = big(row.amountMinor)
    const applied = big(row.appliedMinor)

    return {
      id: String(row.id), number: Number(row.number), thirdPartyId: String(row.thirdPartyId), supplierName, method: row.method as 'CASH' | 'BANK',
      amount: formatMinor(amount), applied: formatMinor(applied), unapplied: formatMinor(row.status === 'POSTED' ? amount - applied : 0n), accountingDate: String(row.accountingDate),
      reference: (row.reference as string | null) ?? null, status: row.status as 'POSTED' | 'VOIDED', createdBy: String(row.createdBy), voidReason: (row.voidReason as string | null) ?? null, sessionId: (row.sessionId as string | null) ?? null,
      applications: applications.map(item => ({ id: String(item.id), invoiceId: String(item.invoiceId), invoiceNumber: numbers.get(String(item.invoiceId)) ?? null, amount: formatMinor(big(item.amountMinor)), status: String(item.status), advanceBatch: item.entrySourceType === 'ADVANCE_APPLICATION' ? String(item.entrySourceId) : null }))
    }
  }

  private async view (row: Row, transaction: Transaction): Promise<SupplierPaymentView> {
    return (await this.views([row], transaction))[0]
  }
}

export type { TransactionPort }
