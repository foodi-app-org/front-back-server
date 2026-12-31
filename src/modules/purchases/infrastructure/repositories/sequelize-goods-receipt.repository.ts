import { randomUUID } from 'node:crypto'

import { formatMinor, minor } from 'exact-cart-totals'
import { postEntry, reverseEntry } from '@modules/accounting/application/ledger'
import { inventoryOpeningEntry, purchaseReceiptEntry } from '@modules/accounting/domain/purchase-posting-rules'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { InventoryValuation, physicalStock, type UnitRef } from '@modules/inventory_valuation/application/inventory-valuation'
import { averageCost, unitCost, ValuationError } from '@modules/inventory_valuation/domain/valuation'
import { SequelizeCostLayerModel } from '@modules/inventory_valuation/infrastructure/db/sequelize/models/sequelize-cost-layer.model'
import { SequelizeStockHistory } from '@modules/stock/infrastructure/db/sequelize/models/sequelize-stock-history.model'
import { InventoryLots } from '@modules/stock/infrastructure/lots/inventory-lots'
import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { sequelizeStockHistoryProbe, stockHistoryHasSource } from '@modules/stock/infrastructure/stock-history-source'
import { applyValuedMovement, InventoryMovementError } from '@modules/stock/infrastructure/valued-movement'
import { bogotaDate, isIsoDate } from '@modules/third_parties/domain/third-party'
import { SequelizeThirdPartyModel } from '@modules/third_parties/infrastructure/db/sequelize/models/sequelize-third-party.model'
import { getTenantName } from '@shared/utils/tenant.utils'
import {
 col, fn, literal, Op, type Order, type Sequelize, type Transaction, type WhereOptions
} from 'sequelize'

import {
 linePending, linePendingValueMinor, RECEIPT_SORTS, RECEIPT_STATUSES, type ReceiptBillingStatus, receiptBillingStatus, receiptPendingValueMinor, receiptQuantities, type ReceiptSort
} from '../../domain/goods-receipt'
import {
 type InventoryUnitType, MAX_LINES, MAX_QTY, PurchaseError, purchaseFail, type PurchaseOrderStatus, receivingStatus, sumMinor
} from '../../domain/purchase-order'
import {
 SequelizeGoodsReceiptLineModel, SequelizeGoodsReceiptModel, SequelizeInventoryOpeningModel
} from '../db/sequelize/models/sequelize-goods-receipt.models'
import {
 SequelizePurchaseOrderLineModel, SequelizePurchaseOrderModel, SequelizeSupplierProductModel
} from '../db/sequelize/models/sequelize-purchase-order.models'
import { SequelizePurchaseReturnModel } from '../db/sequelize/models/sequelize-supplier-credit-note.models'
import type { PurchaseTransaction } from './purchase-transaction'
import {
 CONTROL_CHARS, foldName, NAME_FOLDS, requestHashOf, SequelizePurchaseOrderRepository
} from './sequelize-purchase-order.repository'

type Row = Record<string, unknown>

export interface ReceiptLineInput {
  purchaseOrderLineId?: string | null
  unitType: InventoryUnitType
  unitId: string
  qty: number
  /** Costo unitario antes de impuestos descontables (provisional hasta la factura). Decimal en pesos. */
  unitCost?: string | null
  lotCode?: string | null
  expiresAt?: string | null
}

export interface ReceiptInput {
  thirdPartyId: string
  purchaseOrderId?: string | null
  notes?: string | null
  lines: ReceiptLineInput[]
}

export interface GoodsReceiptView {
  id: string
  number: number
  thirdPartyId: string
  supplierName: string | null
  purchaseOrderId: string | null
  purchaseOrderNumber: number | null
  status: 'POSTED' | 'REVERSED'
  units: number
  invoicedUnits: number
  returnedUnits: number
  pendingUnits: number
  /** Valor por facturar (pendiente × costo unitario); 0.00 si no está POSTED. */
  pendingValue: string
  billingStatus: ReceiptBillingStatus
  receivedAt: string
  accountingDate: string
  notes: string | null
  cost: string
  createdBy: string
  reversedBy: string | null
  reversedAt: string | null
  reverseReason: string | null
  lines: Array<{
    id: string, lineNo: number, purchaseOrderLineId: string | null, unitType: InventoryUnitType, unitId: string, unitName: string | null,
    qty: number, qtyOrdered: number | null, unitCost: string, cost: string, qtyInvoiced: number, qtyReturned: number, qtyPending: number, pendingValue: string,
    lotCode: string | null, expiresAt: string | null
  }>
}

/** Filtros de la consulta de recepciones; todos se aplican en el servidor. */
export interface ReceiptListFilter {
  status?: string | null
  thirdPartyId?: string | null
  purchaseOrderId?: string | null
  /** Número de recepción, número de OC (`#12` o `12`) o nombre del proveedor (sin tildes ni mayúsculas). */
  search?: string | null
  /** Fecha contable AAAA-MM-DD, inclusiva. */
  from?: string | null
  to?: string | null
  /** Solo registradas con unidades por facturar (recibido − facturado − devuelto > 0). */
  pendingInvoice?: boolean | null
}

export interface ReceiptSummaryView {
  total: number
  posted: number
  reversed: number
  /** Costo de las recepciones registradas (las revertidas ya no están en inventario). */
  receivedValue: string
  pendingUnits: number
  /** Pendiente valorado al costo de la recepción (saldo de 220510 de esas recepciones). */
  pendingValue: string
}

export interface ReceiptMovementView {
  id: string
  kind: 'RECEIPT' | 'REVERSAL' | 'RETURN'
  unitType: InventoryUnitType | null
  unitId: string
  unitName: string | null
  delta: number
  unitCost: string | null
  value: string | null
  createdAt: string
  /** Número de la devolución al proveedor, si aplica. */
  reference: number | null
  note: string | null
}

const MOVEMENT_KIND: Record<string, ReceiptMovementView['kind']> = { GOODS_RECEIPT: 'RECEIPT', GOODS_RECEIPT_REVERSAL: 'REVERSAL', PURCHASE_RETURN: 'RETURN' }
const SEARCH_MAX = 100

export interface ValuationView {
  unitType: InventoryUnitType
  unitId: string
  qtyOnHand: number
  value: string | null
  averageCost: string | null
  costSource: string
  opened: boolean
}

const RECEIPT_ATTRIBUTES = ['id', 'number', 'thirdPartyId', 'purchaseOrderId', 'status', 'receivedAt', 'accountingDate', 'notes', 'costMinor', 'createdBy', 'reversedBy', 'reversedAt', 'reverseReason', 'requestHash']
const RECEIPT_LINE_ATTRIBUTES = ['id', 'lineNo', 'purchaseOrderLineId', 'unitType', 'unitId', 'qty', 'unitCostMinor', 'costMinor', 'qtyInvoiced', 'qtyReturned', 'layerVersion', 'lotCode', 'expiresAt']
const big = (value: unknown): bigint => BigInt(String(value ?? '0'))
/** Kardex: los valores de salida son negativos y `formatMinor` solo acepta montos positivos. */
const signedMinor = (value: bigint): string => value < 0n ? `-${formatMinor(-value)}` : formatMinor(value)
const unitKey = (unit: UnitRef): string => `${unit.unitType}:${unit.unitId}`
const byUnit = (a: UnitRef, b: UnitRef): number => unitKey(a).localeCompare(unitKey(b))

/** Errores de inventario y valoración se exponen como errores de compra (mismo payload). */
function translate (error: unknown): never {
  if (error instanceof InventoryMovementError || error instanceof ValuationError) throw new PurchaseError(error.code, error.message)
  throw error
}

/**
 * Recepciones de mercancía (F4) y apertura valorada (D-P13). Todo en una transacción por documento, con el orden
 * de bloqueo de compras: OC → unidades de stock (orden determinista) → capas de valoración → mapeos → contador.
 */
export class SequelizeGoodsReceiptRepository {
  private readonly schema: string

  private readonly unit: SequelizeCashRepository

  private readonly orders: SequelizePurchaseOrderRepository

  constructor (readonly storeId: string, unit?: SequelizeCashRepository) {
    this.schema = getTenantName(storeId)
    this.unit = unit ?? new SequelizeCashRepository(storeId)
    this.orders = new SequelizePurchaseOrderRepository(storeId, this.unit)
  }

  private get receipts () { return SequelizeGoodsReceiptModel.schema(this.schema) }

  private get receiptLines () { return SequelizeGoodsReceiptLineModel.schema(this.schema) }

  private get poModel () { return SequelizePurchaseOrderModel.schema(this.schema) }

  private get poLines () { return SequelizePurchaseOrderLineModel.schema(this.schema) }

  async receive (input: ReceiptInput & { idempotencyKey: string }, actorId: string, scope?: PurchaseTransaction): Promise<GoodsReceiptView> {
    const key = (input.idempotencyKey ?? '').trim()

    if (key.length < 8 || key.length > 100) purchaseFail('PURCHASE_IDEMPOTENCY_KEY_INVALID', 'Falta la clave de idempotencia (8 a 100 caracteres)')
    const { idempotencyKey: _key, ...content } = input
    const hash = requestHashOf(content)
    const execute = async ({ port, transaction }: PurchaseTransaction) => {
      const existing = await this.receipts.findOne({ attributes: RECEIPT_ATTRIBUTES, where: { idempotencyKey: key }, raw: true, transaction }) as unknown as Row | null

      if (existing) {
        if (existing.requestHash !== hash) purchaseFail('PURCHASE_IDEMPOTENCY_CONFLICT', 'La clave ya se usó con otro contenido')

        return await this.view(existing, transaction)
      }
      try {
        return await this.receiveIn(port, transaction, input, key, hash, actorId)
      } catch (error) { return translate(error) }
    }

    return scope ? await execute(scope) : await this.unit.transaction(async (port, transaction) => await execute({ port, transaction }))
  }

  private async receiveIn (port: TransactionPort, transaction: Transaction, input: ReceiptInput, key: string, hash: string, actorId: string): Promise<GoodsReceiptView> {
    const supplier = await this.orders.requireSupplier(input.thirdPartyId, transaction)

    if (!Array.isArray(input.lines) || input.lines.length === 0) purchaseFail('PURCHASE_RECEIPT_EMPTY', 'Agrega al menos un producto recibido')
    if (input.lines.length > MAX_LINES) purchaseFail('PURCHASE_RECEIPT_TOO_LARGE', `Máximo ${MAX_LINES} líneas`)
    const notes = (input.notes ?? '').trim().slice(0, 500) || null
    // 1. Orden de compra (bloqueada primero): estado, proveedor y saldo por recibir de cada línea (tolerancia 0).
    let order: Row | null = null
    const orderLines = new Map<string, Row>()

    if (input.purchaseOrderId) {
      order = await this.poModel.findOne({ attributes: ['id', 'status', 'thirdPartyId'], where: { id: input.purchaseOrderId, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as Row | null
      if (!order) purchaseFail('PURCHASE_ORDER_NOT_FOUND', 'La orden de compra no existe')
      if (!['APPROVED', 'PARTIALLY_RECEIVED'].includes(String(order!.status))) purchaseFail('PURCHASE_ORDER_NOT_RECEIVABLE', 'Solo se recibe contra una orden aprobada y abierta')
      if (order!.thirdPartyId !== input.thirdPartyId) purchaseFail('PURCHASE_ORDER_SUPPLIER_MISMATCH', 'La orden es de otro proveedor')
      for (const row of await this.poLines.findAll({ attributes: ['id', 'unitType', 'unitId', 'qtyOrdered', 'qtyReceived', 'unitPriceMinor'], where: { orderId: input.purchaseOrderId }, raw: true, transaction }) as unknown as Row[]) {
        orderLines.set(String(row.id), row)
      }
    }

    // 2. Validación y costo de cada línea.
    const seen = new Set<string>()
    const lines = input.lines.map((line, index) => {
      const unit: UnitRef = { unitType: line.unitType, unitId: line.unitId }

      if (!['PRODUCT', 'EXTRA'].includes(line.unitType) || !line.unitId) purchaseFail('PURCHASE_LINE_UNIT_INVALID', `Línea ${index + 1}: producto inválido`)
      if (seen.has(unitKey(unit))) purchaseFail('PURCHASE_LINE_DUPLICATE', `Línea ${index + 1}: el producto está repetido`)
      seen.add(unitKey(unit))
      if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > MAX_QTY) purchaseFail('PURCHASE_LINE_QTY_INVALID', `Línea ${index + 1}: la cantidad debe ser un entero positivo`)
      let orderLine: Row | null = null

      if (order) {
        orderLine = line.purchaseOrderLineId ? orderLines.get(line.purchaseOrderLineId) ?? null : null
        if (!orderLine || orderLine.unitType !== line.unitType || orderLine.unitId !== line.unitId) purchaseFail('PURCHASE_RECEIPT_LINE_NOT_IN_ORDER', `Línea ${index + 1}: el producto no está en la orden`)
        const pending = Number(orderLine!.qtyOrdered) - Number(orderLine!.qtyReceived)

        if (line.qty > pending) purchaseFail('PURCHASE_RECEIPT_EXCEEDS_ORDER', `Línea ${index + 1}: solo faltan ${pending} por recibir`)
      } else if (line.purchaseOrderLineId) {
        purchaseFail('PURCHASE_RECEIPT_LINE_NOT_IN_ORDER', `Línea ${index + 1}: indica la orden de compra`)
      }
      let unitCostMinor: bigint
      const given = (line.unitCost ?? '').trim()

      if (given) {
        try { unitCostMinor = minor(given, 'unitCost') } catch { return purchaseFail('PURCHASE_LINE_PRICE_INVALID', `Línea ${index + 1}: costo inválido (máximo dos decimales)`) }
      } else if (orderLine) {
        unitCostMinor = big(orderLine.unitPriceMinor)
      } else {
        return purchaseFail('PURCHASE_LINE_COST_REQUIRED', `Línea ${index + 1}: indica el costo unitario`)
      }
      if (unitCostMinor < 0n) purchaseFail('PURCHASE_LINE_PRICE_INVALID', `Línea ${index + 1}: el costo no puede ser negativo`)
      const expiresAt = (line.expiresAt ?? '').trim() || null

      if (expiresAt && !isIsoDate(expiresAt)) purchaseFail('PURCHASE_LINE_EXPIRY_INVALID', `Línea ${index + 1}: vencimiento AAAA-MM-DD`)

      return { ...line, unit, lineNo: index + 1, orderLine, unitCostMinor, costMinor: unitCostMinor * BigInt(line.qty), expiresAt, lotCode: (line.lotCode ?? '').trim().slice(0, 60) || null }
    })

    await this.orders.unitNames(lines.map(line => line.unit), transaction)

    // 3. Documento.
    const now = new Date()
    const id = randomUUID()
    const number = await this.orders.nextNumber('GOODS_RECEIPT', transaction)
    const accountingDate = bogotaDate(now)
    const total = sumMinor(lines.map(line => line.costMinor))

    await this.receipts.create({
      id, idStore: this.storeId, number, thirdPartyId: input.thirdPartyId, purchaseOrderId: input.purchaseOrderId ?? null, status: 'POSTED',
      receivedAt: now, accountingDate, notes, costMinor: String(total), idempotencyKey: key, requestHash: hash, createdBy: actorId, createdAt: now
    }, { transaction })

    // 4. Unidades (bloqueo determinista) → capa de valoración → kardex valorado. La recepción es la única que mueve stock.
    const ledger = new InventoryLedger(port, this.storeId)
    const units = lines.map(line => line.unit).sort(byUnit)

    await ledger.lock(units)
    const stock = await ledger.stock(units)

    for (const unit of units) {
      const row = stock.get(unitKey(unit))

      if (row && !row.managed) purchaseFail('INVENTORY_UNIT_NOT_MANAGED', `Activa el control de inventario de «${row.name}» para recibirlo con costo`)
    }
    const valuation = new InventoryValuation(this.storeId, transaction)

    for (const line of [...lines].sort((a, b) => byUnit(a.unit, b.unit))) {
      const lineId = randomUUID()
      const layer = await valuation.lock(line.unit, physicalStock(stock.get(unitKey(line.unit))))
      const after = await valuation.receive(layer, line.qty, line.costMinor, true)

      await applyValuedMovement(port, transaction, this.storeId, {
        unit: line.unit, delta: line.qty, type: 'RESTOCK',
        meta: { reason: 'PURCHASE_RECEIPT', receiptId: id, receiptLineId: lineId, receiptNumber: number },
        source: { type: 'GOODS_RECEIPT', id }, unitCostMinor: line.unitCostMinor, valueDeltaMinor: line.costMinor,
        lot: { receiptLineId: lineId, thirdPartyId: input.thirdPartyId, lotCode: line.lotCode, expiresAt: line.expiresAt }
      })
      await this.receiptLines.create({
        id: lineId, idStore: this.storeId, receiptId: id, lineNo: line.lineNo, purchaseOrderLineId: line.orderLine ? String(line.orderLine.id) : null,
        unitType: line.unitType, unitId: line.unitId, qty: line.qty, unitCostMinor: String(line.unitCostMinor), costMinor: String(line.costMinor),
        qtyInvoiced: 0, qtyReturned: 0, layerVersion: after.version, lotCode: line.lotCode, expiresAt: line.expiresAt
      }, { transaction })
      // Referencia de compra (nunca costo contable): último costo pactado con este proveedor.
      await SequelizeSupplierProductModel.schema(this.schema).update({ lastCostMinor: String(line.unitCostMinor), updatedAt: now }, {
        where: { thirdPartyId: input.thirdPartyId, unitType: line.unitType, unitId: line.unitId }, transaction
      })
      if (line.orderLine) {
        await this.poLines.update({ qtyReceived: Number(line.orderLine.qtyReceived) + line.qty }, { where: { id: String(line.orderLine.id) }, transaction })
      }
    }
    if (order) await this.refreshOrderStatus(String(order.id), transaction)

    // 5. Asiento: Dr Inventario / Cr Recepciones por facturar (mismo commit que el stock).
    const draft = purchaseReceiptEntry({ receiptId: id, number, accountingDate, createdBy: actorId, thirdPartyId: input.thirdPartyId, supplierName: supplier.name, costMinor: total })

    if (draft) await postEntry(port, this.storeId, draft)

    return await this.view(await this.lockedReceipt(id, transaction), transaction)
  }

  private async refreshOrderStatus (orderId: string, transaction: Transaction): Promise<void> {
    const lines = await this.poLines.findAll({ attributes: ['qtyOrdered', 'qtyReceived'], where: { orderId }, raw: true, transaction }) as unknown as Array<{ qtyOrdered: number, qtyReceived: number }>
    const status: PurchaseOrderStatus = receivingStatus(lines.map(line => ({ qtyOrdered: Number(line.qtyOrdered), qtyReceived: Number(line.qtyReceived) })))

    await this.poModel.update({ status, updatedAt: new Date() }, { where: { id: orderId }, transaction })
  }

  private async lockedReceipt (id: string, transaction: Transaction): Promise<Row> {
    const row = await this.receipts.findOne({ attributes: RECEIPT_ATTRIBUTES, where: { id, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as Row | null

    return row ?? purchaseFail('PURCHASE_RECEIPT_NOT_FOUND', 'La recepción no existe')
  }

  /**
   * Reverso total de una recepción mal registrada: solo sin facturar, sin devoluciones y si ningún movimiento
   * valorado posterior tocó esas unidades (si no, el camino es una devolución al proveedor, F10).
   */
  async reverse (id: string, reason: string, actorId: string): Promise<GoodsReceiptView> {
    const text = (reason ?? '').trim()

    if (!text || text.length > 300) purchaseFail('PURCHASE_REASON_REQUIRED', 'Indica el motivo (máximo 300 caracteres)')

    return await this.unit.transaction(async (port, transaction) => {
      try {
        const receipt = await this.lockedReceipt(id, transaction)

        if (receipt.status !== 'POSTED') purchaseFail('PURCHASE_RECEIPT_ALREADY_REVERSED', 'La recepción ya fue revertida')
        if (receipt.purchaseOrderId) {
          const order = await this.poModel.findOne({ attributes: ['status'], where: { id: String(receipt.purchaseOrderId) }, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as Row | null

          if (order?.status === 'CLOSED') purchaseFail('PURCHASE_ORDER_CLOSED', 'La orden de compra ya está cerrada')
        }
        const lines = await this.receiptLines.findAll({ attributes: RECEIPT_LINE_ATTRIBUTES, where: { receiptId: id }, raw: true, transaction }) as unknown as Row[]

        if (lines.some(line => Number(line.qtyInvoiced) > 0 || Number(line.qtyReturned) > 0)) {
          purchaseFail('PURCHASE_RECEIPT_REVERSAL_BLOCKED', 'La recepción ya tiene factura o devoluciones: registra una devolución al proveedor')
        }
        const ledger = new InventoryLedger(port, this.storeId)
        const units = lines.map(line => ({ unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId) })).sort(byUnit)

        await ledger.lock(units)
        const stock = await ledger.stock(units)
        const valuation = new InventoryValuation(this.storeId, transaction)

        for (const line of [...lines].sort((a, b) => byUnit(a as unknown as UnitRef, b as unknown as UnitRef))) {
          const unit = { unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId) }
          const layer = await valuation.lock(unit, physicalStock(stock.get(unitKey(unit))))

          if (layer.version !== Number(line.layerVersion)) {
            purchaseFail('PURCHASE_RECEIPT_REVERSAL_BLOCKED', 'Ya hubo movimientos valorados de esos productos después de la recepción: registra una devolución al proveedor')
          }
          await valuation.remove(layer, Number(line.qty), big(line.costMinor))
          await applyValuedMovement(port, transaction, this.storeId, {
            unit, delta: -Number(line.qty), type: 'ADJUST', meta: { reason: 'PURCHASE_RECEIPT_REVERSAL', receiptId: id, receiptLineId: String(line.id) },
            source: { type: 'GOODS_RECEIPT_REVERSAL', id }, unitCostMinor: big(line.unitCostMinor), valueDeltaMinor: -big(line.costMinor),
            lot: { receiptLineId: String(line.id) }
          })
          if (line.purchaseOrderLineId) {
            const poLine = await this.poLines.findOne({ attributes: ['qtyReceived'], where: { id: String(line.purchaseOrderLineId) }, raw: true, transaction }) as unknown as Row

            await this.poLines.update({ qtyReceived: Number(poLine.qtyReceived) - Number(line.qty) }, { where: { id: String(line.purchaseOrderLineId) }, transaction })
          }
        }
        if (receipt.purchaseOrderId) await this.refreshOrderStatus(String(receipt.purchaseOrderId), transaction)
        const now = new Date()

        await this.receipts.update({ status: 'REVERSED', reversedBy: actorId, reversedAt: now, reverseReason: text }, { where: { id }, transaction })
        await reverseEntry(port, this.storeId, {
          originalSourceType: 'PURCHASE_RECEIPT', originalSourceId: id, sourceId: `receipt-reversal:${id}`,
          accountingDate: bogotaDate(now), description: `Reverso de recepción #${String(receipt.number)}: ${text}`.slice(0, 300), createdBy: actorId
        })

        return await this.view(await this.lockedReceipt(id, transaction), transaction)
      } catch (error) { return translate(error) }
    })
  }

  /** Apertura valorada (D-P13): valor de las existencias actuales de unidades que aún no tienen costo. */
  async openValuation (input: { idempotencyKey: string, lines: Array<{ unitType: InventoryUnitType, unitId: string, unitCost: string }> }, actorId: string): Promise<{ value: string, units: number, replayed: boolean }> {
    const key = (input.idempotencyKey ?? '').trim()

    if (key.length < 8 || key.length > 100) purchaseFail('PURCHASE_IDEMPOTENCY_KEY_INVALID', 'Falta la clave de idempotencia (8 a 100 caracteres)')
    if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > 500) purchaseFail('VALUATION_OPENING_EMPTY', 'Indica de 1 a 500 productos')
    const hash = requestHashOf(input.lines)

    return await this.unit.transaction(async (port, transaction) => {
      const openings = SequelizeInventoryOpeningModel.schema(this.schema)
      const existing = await openings.findOne({ attributes: ['requestHash', 'valueMinor', 'units'], where: { idempotencyKey: key }, raw: true, transaction }) as unknown as Row | null

      if (existing) {
        if (existing.requestHash !== hash) purchaseFail('PURCHASE_IDEMPOTENCY_CONFLICT', 'La clave ya se usó con otro contenido')

        return { value: formatMinor(big(existing.valueMinor)), units: Number(existing.units), replayed: true }
      }
      try {
        const units = input.lines.map(line => ({ unitType: line.unitType, unitId: line.unitId })).sort(byUnit)

        if (new Set(units.map(unitKey)).size !== units.length) purchaseFail('PURCHASE_LINE_DUPLICATE', 'Hay productos repetidos')
        await this.orders.unitNames(units, transaction)
        const ledger = new InventoryLedger(port, this.storeId)

        await ledger.lock(units)
        const stock = await ledger.stock(units)
        const valuation = new InventoryValuation(this.storeId, transaction)
        let value = 0n
        let count = 0

        for (const line of [...input.lines].sort((a, b) => byUnit(a, b))) {
          const row = stock.get(unitKey(line))

          if (row && !row.managed) purchaseFail('INVENTORY_UNIT_NOT_MANAGED', `Activa el control de inventario de «${row.name}» para registrar su costo`)
          const onHand = row?.onHand ?? 0

          if (onHand <= 0) continue
          let cost: bigint

          try { cost = minor(String(line.unitCost ?? '').trim(), 'unitCost') } catch { return purchaseFail('PURCHASE_LINE_PRICE_INVALID', 'Costo inválido (máximo dos decimales)') }
          if (cost < 0n) purchaseFail('PURCHASE_LINE_PRICE_INVALID', 'El costo no puede ser negativo')
          const layer = await valuation.lock(line, onHand)

          await valuation.open(layer, onHand, cost * BigInt(onHand))
          await new InventoryLots(this.storeId, transaction).declareCost(line, cost)
          value += cost * BigInt(onHand)
          count += onHand
        }
        const id = randomUUID()

        await openings.create({ id, idStore: this.storeId, idempotencyKey: key, requestHash: hash, valueMinor: String(value), units: count, createdBy: actorId, createdAt: new Date() }, { transaction })
        const draft = inventoryOpeningEntry({ openingId: id, accountingDate: bogotaDate(), createdBy: actorId, valueMinor: value, units: count })

        if (draft) await postEntry(port, this.storeId, draft)

        return { value: formatMinor(value), units: count, replayed: false }
      } catch (error) { return translate(error) }
    })
  }

  /** Estado de valoración de unidades (cantidad, valor, promedio informativo, origen del costo). */
  async valuations (units: UnitRef[]): Promise<ValuationView[]> {
    return await this.unit.read(async (port, transaction) => {
      const stock = await new InventoryLedger(port, this.storeId).stock(units)
      const rows = units.length ? await SequelizeCostLayerModel.schema(this.schema).findAll({
        attributes: ['unitType', 'unitId', 'qtyOnHand', 'valueMinor', 'costSource'],
        where: { [Op.or]: units.map(unit => ({ unitType: unit.unitType, unitId: unit.unitId })) }, raw: true, transaction
      }) as unknown as Row[] : []
      const byKey = new Map(rows.map(row => [`${String(row.unitType)}:${String(row.unitId)}`, row]))

      return units.map(unit => {
        const row = byKey.get(unitKey(unit))
        const physical = physicalStock(stock.get(unitKey(unit)))
        const layer = row ? { qtyOnHand: Number(row.qtyOnHand), valueMinor: row.valueMinor == null ? null : big(row.valueMinor) } : null
        // Capa vacía con existencias (control reactivado): esas unidades no tienen costo y la compra exige su apertura.
        const uncovered = layer === null || (layer.qtyOnHand === 0 && (physical ?? 0) > 0)
        // Sin control de inventario no hay unidades que valorar: pedir su costo no llevaría a nada; la compra responde con su motivo.
        const state = physical === null && (layer === null || layer.valueMinor === null)
          ? { qtyOnHand: 0, valueMinor: 0n }
          : uncovered ? { qtyOnHand: Math.max(0, physical ?? 0), valueMinor: (physical ?? 0) > 0 ? null : 0n } : layer
        const average = averageCost(state)

        return {
          unitType: unit.unitType as InventoryUnitType, unitId: unit.unitId, qtyOnHand: state.qtyOnHand,
          value: state.valueMinor === null ? null : formatMinor(state.valueMinor), averageCost: average === null ? null : formatMinor(average),
          costSource: row ? String(row.costSource) : 'VALUED', opened: state.valueMinor !== null
        }
      })
    })
  }

  async get (id: string): Promise<GoodsReceiptView | null> {
    return await this.unit.read(async (_port, transaction) => {
      const row = await this.receipts.findOne({ attributes: RECEIPT_ATTRIBUTES, where: { id, idStore: this.storeId }, raw: true, transaction }) as unknown as Row | null

      return row ? await this.view(row, transaction) : null
    })
  }

  async list (filter: ReceiptListFilter & { sort?: string | null, direction?: string | null, limit?: number | null, offset?: number | null }): Promise<{ items: GoodsReceiptView[], total: number }> {
    const sort = (filter.sort ?? 'NUMBER') as ReceiptSort

    if (!RECEIPT_SORTS.includes(sort)) purchaseFail('PURCHASE_RECEIPT_FILTER_INVALID', 'Orden no válido')
    if (filter.direction != null && !['ASC', 'DESC'].includes(filter.direction)) purchaseFail('PURCHASE_RECEIPT_FILTER_INVALID', 'Dirección de orden no válida')
    const direction = filter.direction === 'ASC' ? 'ASC' : 'DESC'
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200)
    const offset = Math.max(filter.offset ?? 0, 0)
    // Desempate por número (único por comercio): el orden es determinista entre páginas.
    const order: Order = sort === 'DATE'
      ? [['accountingDate', direction], ['number', direction]]
      : sort === 'COST' ? [['costMinor', direction], ['number', 'DESC']] : [['number', direction]]

    return await this.unit.read(async (_port, transaction) => {
      const where = this.filterWhere(filter)
      const rows = await this.receipts.findAll({ attributes: RECEIPT_ATTRIBUTES, where, order, limit, offset, raw: true, transaction }) as unknown as Row[]
      const total = await this.receipts.count({ where, transaction })

      return { items: await this.views(rows, transaction), total }
    })
  }

  /**
   * Indicadores con los mismos filtros de la lista (sin estado, para contar cada estado): dos agregaciones en el
   * servidor, sin cargar recepciones en memoria.
   */
  async summary (filter: Omit<ReceiptListFilter, 'status'>): Promise<ReceiptSummaryView> {
    return await this.unit.read(async (_port, transaction) => {
      const where = this.filterWhere({ ...filter, status: null })
      const byStatus = await this.receipts.findAll({
        attributes: ['status', [fn('COUNT', col('id')), 'count'], [fn('SUM', col('costMinor')), 'cost']], where, group: ['status'], raw: true, transaction
      }) as unknown as Array<{ status: string, count: number | string, cost: number | string | null }>
      const posted = byStatus.find(row => row.status === 'POSTED')
      const reversed = byStatus.find(row => row.status === 'REVERSED')
      // SQL plano acotado: SUM de una expresión entre columnas y subconsulta con los filtros de la cabecera
      // (no hay asociación Sequelize recepción→líneas, constraints:false). Columnas explícitas.
      const receiptIds = `(SELECT "id" FROM ${this.quoted(this.receipts.getTableName())} ${this.whereSql({ ...this.filterWhere({ ...filter, status: 'POSTED' }) })})`
      const pendingExpr = '("qty" - "qtyInvoiced" - "qtyReturned")'
      const pending = await this.receiptLines.findOne({
        attributes: [[fn('SUM', literal(pendingExpr)), 'units'], [fn('SUM', literal(`${pendingExpr} * "unitCostMinor"`)), 'value']],
        where: { idStore: this.storeId, receiptId: { [Op.in]: literal(receiptIds) }, [Op.and]: [literal(`${pendingExpr} > 0`)] },
        raw: true, transaction
      }) as unknown as { units: number | string | null, value: number | string | null } | null
      const postedCount = Number(posted?.count ?? 0)
      const reversedCount = Number(reversed?.count ?? 0)

      return {
        total: postedCount + reversedCount,
        posted: postedCount,
        reversed: reversedCount,
        receivedValue: formatMinor(big(posted?.cost ?? 0)),
        pendingUnits: Number(pending?.units ?? 0),
        pendingValue: formatMinor(big(pending?.value ?? 0))
      }
    })
  }

  /**
   * Kardex de la recepción: entrada, reverso y devoluciones al proveedor previas a la factura (PURCHASE_RETURN de sus
   * líneas), por documento origen. Las devoluciones con nota crédito (SUPPLIER_CREDIT_NOTE) se consultan en la factura:
   * su origen es la nota, no la línea de recepción, y unir por producto mezclaría otras recepciones.
   */
  async movements (id: string): Promise<ReceiptMovementView[]> {
    return await this.unit.read(async (_port, transaction) => {
      const receipt = await this.receipts.findOne({ attributes: ['id'], where: { id, idStore: this.storeId }, raw: true, transaction })

      if (!receipt) purchaseFail('PURCHASE_RECEIPT_NOT_FOUND', 'La recepción no existe')
      const lines = await this.receiptLines.findAll({ attributes: ['id', 'unitType', 'unitId'], where: { receiptId: id }, raw: true, transaction }) as unknown as Row[]
      const sequelize = this.sequelize()

      if (!lines.length || !await stockHistoryHasSource(sequelizeStockHistoryProbe(sequelize, this.schema, transaction))) return []
      const returns = await SequelizePurchaseReturnModel.schema(this.schema).findAll({
        attributes: ['id', 'number', 'reason'], where: { idStore: this.storeId, receiptLineId: { [Op.in]: lines.map(line => String(line.id)) } }, raw: true, transaction
      }) as unknown as Row[]
      const returnById = new Map(returns.map(row => [String(row.id), row]))
      const sources: WhereOptions[] = [{ sourceDocType: { [Op.in]: ['GOODS_RECEIPT', 'GOODS_RECEIPT_REVERSAL'] }, sourceDocId: id }]

      if (returns.length) sources.push({ sourceDocType: 'PURCHASE_RETURN', sourceDocId: { [Op.in]: [...returnById.keys()] } })
      const rows = await SequelizeStockHistory.schema(this.schema).findAll({
        attributes: ['id', 'pId', 'delta', 'sourceDocType', 'sourceDocId', 'unitCostMinor', 'valueDeltaMinor', 'createdAt'],
        // Tope defensivo: lo normal es como máximo 200 líneas de entrada + su reverso + algunas devoluciones.
        where: { [Op.or]: sources }, order: [['createdAt', 'ASC'], ['id', 'ASC']], limit: 1000, raw: true, transaction
      }) as unknown as Row[]
      const unitTypes = new Map(lines.map(line => [String(line.unitId), line.unitType as InventoryUnitType]))
      const names = await this.orders.unitNames(lines.map(line => ({ unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId) })), transaction, false)

      return rows.map(row => {
        const unitType = unitTypes.get(String(row.pId)) ?? null
        const ret = row.sourceDocType === 'PURCHASE_RETURN' ? returnById.get(String(row.sourceDocId)) : undefined

        return {
          id: String(row.id),
          kind: MOVEMENT_KIND[String(row.sourceDocType)] ?? 'RECEIPT',
          unitType,
          unitId: String(row.pId),
          unitName: unitType ? names.get(`${unitType}:${String(row.pId)}`) ?? null : null,
          delta: Number(row.delta),
          unitCost: row.unitCostMinor == null ? null : signedMinor(big(row.unitCostMinor)),
          value: row.valueDeltaMinor == null ? null : signedMinor(big(row.valueDeltaMinor)),
          createdAt: new Date(row.createdAt as string).toISOString(),
          reference: ret ? Number(ret.number) : null,
          note: ret ? String(ret.reason) : null
        }
      })
    })
  }

  private sequelize (): Sequelize {
    return this.receipts.sequelize ?? purchaseFail('PURCHASE_STORE_UNAVAILABLE', 'La base de datos no está disponible')
  }

  private quoted (table: unknown): string {
    const generator = this.sequelize().getQueryInterface().queryGenerator as unknown as { quoteTable: (table: unknown) => string }

    return generator.quoteTable(table)
  }

  private whereSql (where: WhereOptions): string {
    const generator = this.sequelize().getQueryInterface().queryGenerator as unknown as { whereQuery: (where: WhereOptions) => string }

    return generator.whereQuery(where)
  }

  /** Condiciones de la cabecera; valores validados y escapados por el dialecto. Columnas sin calificar (tabla goods_receipts). */
  private filterWhere (filter: ReceiptListFilter): WhereOptions {
    const where: Record<string | symbol, unknown> = { idStore: this.storeId }
    const and: unknown[] = []

    if (filter.status) {
      if (!(RECEIPT_STATUSES as readonly string[]).includes(filter.status)) purchaseFail('PURCHASE_RECEIPT_FILTER_INVALID', 'Estado no válido')
      where.status = filter.status
    }
    if (filter.thirdPartyId) where.thirdPartyId = filter.thirdPartyId
    if (filter.purchaseOrderId) where.purchaseOrderId = filter.purchaseOrderId
    const from = (filter.from ?? '').trim()
    const to = (filter.to ?? '').trim()

    if ((from && !isIsoDate(from)) || (to && !isIsoDate(to)) || (from && to && from > to)) purchaseFail('PURCHASE_RECEIPT_FILTER_INVALID', 'Rango de fechas no válido (AAAA-MM-DD)')
    if (from && to) where.accountingDate = { [Op.between]: [from, to] }
    else if (from) where.accountingDate = { [Op.gte]: from }
    else if (to) where.accountingDate = { [Op.lte]: to }
    const search = (filter.search ?? '').trim()

    if (search) {
      if (search.length > SEARCH_MAX || CONTROL_CHARS.test(search)) purchaseFail('PURCHASE_RECEIPT_FILTER_INVALID', `La búsqueda admite hasta ${SEARCH_MAX} caracteres`)
      and.push({ [Op.or]: this.searchConditions(search) })
    }
    if (filter.pendingInvoice) {
      if (filter.status === 'REVERSED') purchaseFail('PURCHASE_RECEIPT_FILTER_INVALID', 'Una recepción revertida no tiene unidades por facturar')
      where.status = 'POSTED'
      // SQL plano: subconsulta sobre las líneas (sin asociación Sequelize); recorre las líneas del comercio (sin índice por saldo).
      and.push({ id: { [Op.in]: literal(`(SELECT "receiptId" FROM ${this.quoted(this.receiptLines.getTableName())} WHERE "idStore" = ${this.sequelize().escape(this.storeId)} AND "qty" > "qtyInvoiced" + "qtyReturned")`) } })
    }
    if (and.length) where[Op.and] = and

    return where as WhereOptions
  }

  /** Número de recepción u OC si el término es numérico; nombre del proveedor sin tildes ni mayúsculas. */
  private searchConditions (search: string): WhereOptions[] {
    const sequelize = this.sequelize()
    const conditions: WhereOptions[] = []
    const numeric = /^#?\s*(\d{1,9})$/.exec(search)

    if (numeric) {
      const number = Number(numeric[1])

      conditions.push({ number })
      conditions.push({ purchaseOrderId: { [Op.in]: literal(`(SELECT "id" FROM ${this.quoted(this.poModel.getTableName())} WHERE "idStore" = ${sequelize.escape(this.storeId)} AND "number" = ${number})`) } })
    }
    // Mismo plegado que la búsqueda de catálogo: `lower()` de SQLite solo convierte ASCII.
    const pattern = sequelize.escape(`%${foldName(search).replace(/[\\%_]/g, match => `\\${match}`)}%`)
    const folded = NAME_FOLDS.reduce((expression, [from, to]) => `replace(${expression}, ${sequelize.escape(from)}, ${sequelize.escape(to)})`, 'lower("name")')
    const parties = this.quoted(SequelizeThirdPartyModel.schema(this.schema).getTableName())

    conditions.push({ thirdPartyId: { [Op.in]: literal(`(SELECT "id" FROM ${parties} WHERE "idStore" = ${sequelize.escape(this.storeId)} AND ${folded} LIKE ${pattern} ESCAPE '\\')`) } })

    return conditions
  }

  private async view (row: Row, transaction: Transaction): Promise<GoodsReceiptView> {
    return (await this.views([row], transaction))[0]
  }

  /** Vista por lotes: una consulta por tabla relacionada, sin importar cuántas recepciones haya en la página (sin N+1). */
  private async views (rows: Row[], transaction: Transaction): Promise<GoodsReceiptView[]> {
    if (!rows.length) return []
    const unique = (values: unknown[]): string[] => [...new Set(values.filter(value => value != null).map(String))]
    const lines = await this.receiptLines.findAll({
      attributes: ['receiptId', ...RECEIPT_LINE_ATTRIBUTES], where: { receiptId: { [Op.in]: unique(rows.map(row => row.id)) } }, order: [['receiptId', 'ASC'], ['lineNo', 'ASC']], raw: true, transaction
    }) as unknown as Row[]
    const unitRefs = new Map(lines.map(line => [`${String(line.unitType)}:${String(line.unitId)}`, { unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId) }]))
    const names = await this.orders.unitNames([...unitRefs.values()], transaction, false)
    // Nombre del proveedor aunque hoy esté inactivo: el documento histórico lo conserva.
    const partyIds = unique(rows.map(row => row.thirdPartyId))
    const parties = await SequelizeThirdPartyModel.schema(this.schema).findAll({ attributes: ['id', 'name'], where: { id: { [Op.in]: partyIds }, idStore: this.storeId }, raw: true, transaction }) as unknown as Row[]
    const partyName = new Map(parties.map(row => [String(row.id), String(row.name)]))
    const orderIds = unique(rows.map(row => row.purchaseOrderId))
    const orders = orderIds.length ? await this.poModel.findAll({ attributes: ['id', 'number'], where: { id: { [Op.in]: orderIds }, idStore: this.storeId }, raw: true, transaction }) as unknown as Row[] : []
    const orderNumber = new Map(orders.map(row => [String(row.id), Number(row.number)]))
    const poLineIds = unique(lines.map(line => line.purchaseOrderLineId))
    const poLines = poLineIds.length ? await this.poLines.findAll({ attributes: ['id', 'qtyOrdered'], where: { id: { [Op.in]: poLineIds } }, raw: true, transaction }) as unknown as Row[] : []
    const ordered = new Map(poLines.map(row => [String(row.id), Number(row.qtyOrdered)]))
    const linesByReceipt = new Map<string, Row[]>()

    for (const line of lines) linesByReceipt.set(String(line.receiptId), [...(linesByReceipt.get(String(line.receiptId)) ?? []), line])

    return rows.map(row => {
      const status = row.status as 'POSTED' | 'REVERSED'
      const amounts = (linesByReceipt.get(String(row.id)) ?? []).map(line => ({
        line, qty: Number(line.qty), qtyInvoiced: Number(line.qtyInvoiced), qtyReturned: Number(line.qtyReturned), unitCostMinor: big(line.unitCostMinor)
      }))
      const own = amounts.map(amount => {
        const { line, qty, qtyInvoiced, qtyReturned } = amount

        return {
          id: String(line.id), lineNo: Number(line.lineNo), purchaseOrderLineId: (line.purchaseOrderLineId as string | null) ?? null,
          unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId), unitName: names.get(`${String(line.unitType)}:${String(line.unitId)}`) ?? null,
          qty, qtyOrdered: line.purchaseOrderLineId ? ordered.get(String(line.purchaseOrderLineId)) ?? null : null,
          unitCost: formatMinor(big(line.unitCostMinor)), cost: formatMinor(big(line.costMinor)), qtyInvoiced, qtyReturned,
          qtyPending: status === 'POSTED' ? linePending(amount) : 0,
          pendingValue: formatMinor(linePendingValueMinor(status, amount)),
          lotCode: (line.lotCode as string | null) ?? null, expiresAt: (line.expiresAt as string | null) ?? null
        }
      })
      const quantities = receiptQuantities(status, own)

      return {
        id: String(row.id), number: Number(row.number), thirdPartyId: String(row.thirdPartyId), supplierName: partyName.get(String(row.thirdPartyId)) ?? null,
        purchaseOrderId: (row.purchaseOrderId as string | null) ?? null,
        purchaseOrderNumber: row.purchaseOrderId ? orderNumber.get(String(row.purchaseOrderId)) ?? null : null,
        status, ...quantities, pendingValue: formatMinor(receiptPendingValueMinor(status, amounts)), billingStatus: receiptBillingStatus(status, quantities),
        receivedAt: new Date(row.receivedAt as string).toISOString(), accountingDate: String(row.accountingDate), notes: (row.notes as string | null) ?? null,
        cost: formatMinor(big(row.costMinor)), createdBy: String(row.createdBy), reversedBy: (row.reversedBy as string | null) ?? null,
        reversedAt: row.reversedAt == null ? null : new Date(row.reversedAt as string).toISOString(), reverseReason: (row.reverseReason as string | null) ?? null,
        lines: own
      }
    })
  }
}

export { unitCost }
