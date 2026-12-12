import type { PurchaseTransaction } from './purchase-transaction'
import { randomUUID } from 'node:crypto'
import { formatMinor, minor } from 'exact-cart-totals'
import { Op, type Transaction, type WhereOptions } from 'sequelize'

import { postEntry, reverseEntry } from '@modules/accounting/application/ledger'
import { inventoryOpeningEntry, purchaseReceiptEntry } from '@modules/accounting/domain/purchase-posting-rules'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { InventoryValuation, type UnitRef } from '@modules/inventory_valuation/application/inventory-valuation'
import { averageCost, unitCost, ValuationError } from '@modules/inventory_valuation/domain/valuation'
import { SequelizeCostLayerModel } from '@modules/inventory_valuation/infrastructure/db/sequelize/models/sequelize-cost-layer.model'
import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { applyValuedMovement, InventoryMovementError } from '@modules/stock/infrastructure/valued-movement'
import { bogotaDate, isIsoDate } from '@modules/third_parties/domain/third-party'
import { getTenantName } from '@shared/utils/tenant.utils'

import { type InventoryUnitType, MAX_LINES, MAX_QTY, PurchaseError, purchaseFail, type PurchaseOrderStatus, receivingStatus, sumMinor } from '../../domain/purchase-order'
import { SequelizeGoodsReceiptLineModel, SequelizeGoodsReceiptModel, SequelizeInventoryOpeningModel } from '../db/sequelize/models/sequelize-goods-receipt.models'
import { SequelizePurchaseOrderLineModel, SequelizePurchaseOrderModel, SequelizeSupplierProductModel } from '../db/sequelize/models/sequelize-purchase-order.models'
import { requestHashOf, SequelizePurchaseOrderRepository } from './sequelize-purchase-order.repository'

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
  status: 'POSTED' | 'REVERSED'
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
    qty: number, unitCost: string, cost: string, qtyInvoiced: number, qtyReturned: number, lotCode: string | null, expiresAt: string | null
  }>
}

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
      const layer = await valuation.lock(line.unit, stock.get(unitKey(line.unit))?.onHand ?? 0)
      const after = await valuation.receive(layer, line.qty, line.costMinor, true)
      await applyValuedMovement(port, transaction, this.storeId, {
        unit: line.unit, delta: line.qty, type: 'RESTOCK',
        meta: { reason: 'PURCHASE_RECEIPT', receiptId: id, receiptLineId: lineId, receiptNumber: number },
        source: { type: 'GOODS_RECEIPT', id }, unitCostMinor: line.unitCostMinor, valueDeltaMinor: line.costMinor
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
          const layer = await valuation.lock(unit, stock.get(unitKey(unit))?.onHand ?? 0)
          if (layer.version !== Number(line.layerVersion)) {
            purchaseFail('PURCHASE_RECEIPT_REVERSAL_BLOCKED', 'Ya hubo movimientos valorados de esos productos después de la recepción: registra una devolución al proveedor')
          }
          await valuation.remove(layer, Number(line.qty), big(line.costMinor))
          await applyValuedMovement(port, transaction, this.storeId, {
            unit, delta: -Number(line.qty), type: 'ADJUST', meta: { reason: 'PURCHASE_RECEIPT_REVERSAL', receiptId: id, receiptLineId: String(line.id) },
            source: { type: 'GOODS_RECEIPT_REVERSAL', id }, unitCostMinor: big(line.unitCostMinor), valueDeltaMinor: -big(line.costMinor)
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
          const onHand = stock.get(unitKey(line))?.onHand ?? 0
          if (onHand <= 0) continue
          let cost: bigint
          try { cost = minor(String(line.unitCost ?? '').trim(), 'unitCost') } catch { return purchaseFail('PURCHASE_LINE_PRICE_INVALID', 'Costo inválido (máximo dos decimales)') }
          if (cost < 0n) purchaseFail('PURCHASE_LINE_PRICE_INVALID', 'El costo no puede ser negativo')
          const layer = await valuation.lock(line, onHand)
          await valuation.open(layer, onHand, cost * BigInt(onHand))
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
        const onHand = stock.get(unitKey(unit))?.onHand ?? 0
        const state = row
          ? { qtyOnHand: Number(row.qtyOnHand), valueMinor: row.valueMinor == null ? null : big(row.valueMinor) }
          : { qtyOnHand: Math.max(0, onHand), valueMinor: onHand > 0 ? null : 0n }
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

  async list (filter: { status?: string | null, thirdPartyId?: string | null, purchaseOrderId?: string | null, limit?: number | null, offset?: number | null }): Promise<{ items: GoodsReceiptView[], total: number }> {
    return await this.unit.read(async (_port, transaction) => {
      const where: WhereOptions = { idStore: this.storeId }
      if (filter.status) Object.assign(where, { status: filter.status })
      if (filter.thirdPartyId) Object.assign(where, { thirdPartyId: filter.thirdPartyId })
      if (filter.purchaseOrderId) Object.assign(where, { purchaseOrderId: filter.purchaseOrderId })
      const { rows, count } = await this.receipts.findAndCountAll({
        attributes: RECEIPT_ATTRIBUTES, where, order: [['number', 'DESC']], limit: Math.min(Math.max(filter.limit ?? 50, 1), 200), offset: Math.max(filter.offset ?? 0, 0), raw: true, transaction
      }) as unknown as { rows: Row[], count: number }
      const items: GoodsReceiptView[] = []
      for (const row of rows) items.push(await this.view(row, transaction))
      return { items, total: Number(count) }
    })
  }

  private async view (row: Row, transaction: Transaction): Promise<GoodsReceiptView> {
    const lines = await this.receiptLines.findAll({ attributes: RECEIPT_LINE_ATTRIBUTES, where: { receiptId: String(row.id) }, order: [['lineNo', 'ASC']], raw: true, transaction }) as unknown as Row[]
    const names = await this.orders.unitNames(lines.map(line => ({ unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId) })), transaction, false)
    const supplier = await this.orders.requireSupplier(String(row.thirdPartyId), transaction).catch(() => null)
    return {
      id: String(row.id), number: Number(row.number), thirdPartyId: String(row.thirdPartyId), supplierName: supplier?.name ?? null,
      purchaseOrderId: (row.purchaseOrderId as string | null) ?? null, status: row.status as 'POSTED' | 'REVERSED',
      receivedAt: new Date(row.receivedAt as string).toISOString(), accountingDate: String(row.accountingDate), notes: (row.notes as string | null) ?? null,
      cost: formatMinor(big(row.costMinor)), createdBy: String(row.createdBy), reversedBy: (row.reversedBy as string | null) ?? null,
      reversedAt: row.reversedAt == null ? null : new Date(row.reversedAt as string).toISOString(), reverseReason: (row.reverseReason as string | null) ?? null,
      lines: lines.map(line => ({
        id: String(line.id), lineNo: Number(line.lineNo), purchaseOrderLineId: (line.purchaseOrderLineId as string | null) ?? null,
        unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId), unitName: names.get(`${String(line.unitType)}:${String(line.unitId)}`) ?? null,
        qty: Number(line.qty), unitCost: formatMinor(big(line.unitCostMinor)), cost: formatMinor(big(line.costMinor)),
        qtyInvoiced: Number(line.qtyInvoiced), qtyReturned: Number(line.qtyReturned), lotCode: (line.lotCode as string | null) ?? null, expiresAt: (line.expiresAt as string | null) ?? null
      }))
    }
  }
}

export { unitCost }
