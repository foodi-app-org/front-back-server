import { randomUUID } from 'node:crypto'

import { formatMinor, minor } from 'exact-cart-totals'
import { postEntry } from '@modules/accounting/application/ledger'
import { purchaseReturnEntry, supplierCreditNoteEntry } from '@modules/accounting/domain/purchase-posting-rules'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { InventoryValuation, physicalStock, type UnitRef } from '@modules/inventory_valuation/application/inventory-valuation'
import { divHalfUp, ValuationError } from '@modules/inventory_valuation/domain/valuation'
import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { applyValuedMovement, InventoryMovementError, recordValueAdjustment } from '@modules/stock/infrastructure/valued-movement'
import { bogotaDate, isIsoDate } from '@modules/third_parties/domain/third-party'
import { getTenantName } from '@shared/utils/tenant.utils'
import { Op, type Transaction } from 'sequelize'

import {
 type InventoryUnitType, MAX_LINES, PurchaseError, purchaseFail, sumMinor
} from '../../domain/purchase-order'
import { splitCostDelta, splitReturnCost } from '../../domain/supplier-invoice'
import { SequelizeGoodsReceiptLineModel, SequelizeGoodsReceiptModel } from '../db/sequelize/models/sequelize-goods-receipt.models'
import {
 SequelizePurchaseReturnModel, SequelizeSupplierCreditNoteLineModel, SequelizeSupplierCreditNoteModel
} from '../db/sequelize/models/sequelize-supplier-credit-note.models'
import { SequelizeSupplierInvoiceLineModel, SequelizeSupplierInvoiceModel } from '../db/sequelize/models/sequelize-supplier-invoice.models'
import {
 documentKeys, documentLabel, sameDocument, sameDocumentNumber
} from '../document-identity'
import { requestHashOf, SequelizePurchaseOrderRepository } from './sequelize-purchase-order.repository'

type Row = Record<string, unknown>
type Port = Parameters<Parameters<SequelizeCashRepository['transaction']>[0]>[0]

export interface CreditNoteInput {
  invoiceId: string
  docNumber: string
  issueDate: string
  reason: string
  /** qty > 0: devolución física de esas unidades; qty = 0: rebaja de precio (base obligatoria). */
  lines: Array<{ invoiceLineId: string, qty: number, base?: string | null }>
}

export interface CreditNoteView {
  id: string
  number: number
  invoiceId: string
  thirdPartyId: string
  docNumber: string
  issueDate: string
  reason: string
  base: string
  tax: string
  deductible: string
  total: string
  lines: Array<{ invoiceLineId: string, unitId: string, qty: number, base: string, tax: string, inStock: string, sold: string }>
}

const signedMinor = (value: bigint): string => value < 0n ? `-${formatMinor(-value)}` : formatMinor(value)
const big = (value: unknown): bigint => BigInt(String(value ?? '0'))
/** Parte proporcional half-up (operandos no negativos); base 0 → 0. */
const share = (amount: bigint, part: bigint, whole: bigint): bigint => (whole === 0n ? 0n : divHalfUp(amount * part, whole))

function translate (error: unknown): never {
  if (error instanceof InventoryMovementError || error instanceof ValuationError) throw new PurchaseError(error.code, error.message)
  throw error
}

/**
 * Notas crédito y devoluciones a proveedor (F10). Devolución física: las unidades salen al costo de compra
 * (§45.6 opción 1); la diferencia con el promedio queda en las unidades restantes. Rebaja sin devolución: el menor
 * costo se reparte entre existencia (1435) y vendido (6135) como en §45.5. No se reabren periodos.
 */
export class SequelizeSupplierCreditNoteRepository {
  private readonly schema: string

  private readonly unit: SequelizeCashRepository

  private readonly orders: SequelizePurchaseOrderRepository

  constructor (readonly storeId: string, unit?: SequelizeCashRepository) {
    this.schema = getTenantName(storeId)
    this.unit = unit ?? new SequelizeCashRepository(storeId)
    this.orders = new SequelizePurchaseOrderRepository(storeId, this.unit)
  }

  private idempotency (key: string): string {
    const value = (key ?? '').trim()

    if (value.length < 8 || value.length > 100) purchaseFail('PURCHASE_IDEMPOTENCY_KEY_INVALID', 'Falta la clave de idempotencia (8 a 100 caracteres)')

    return value
  }

  private reasonOf (reason: string): string {
    const text = (reason ?? '').trim()

    if (!text || text.length > 300) purchaseFail('PURCHASE_REASON_REQUIRED', 'Indica el motivo (máximo 300 caracteres)')

    return text
  }

  async registerCreditNote (input: CreditNoteInput & { idempotencyKey: string }, actorId: string): Promise<CreditNoteView> {
    const key = this.idempotency(input.idempotencyKey)
    const reason = this.reasonOf(input.reason)
    const docNumber = (input.docNumber ?? '').trim()

    if (!/^[A-Za-z0-9-]{1,30}$/.test(docNumber)) purchaseFail('PURCHASE_INVOICE_NUMBER_INVALID', 'Número de la nota crédito inválido')
    if (!isIsoDate(input.issueDate) || input.issueDate > bogotaDate()) purchaseFail('PURCHASE_INVOICE_DATE_INVALID', 'Fecha de la nota inválida o futura')
    if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > MAX_LINES) purchaseFail('PURCHASE_CREDIT_NOTE_EMPTY', 'Indica las líneas de la factura que acredita')
    const { idempotencyKey: _key, ...content } = input
    const hash = requestHashOf(content)
    const notes = SequelizeSupplierCreditNoteModel.schema(this.schema)

    return await this.unit.transaction(async (port, transaction) => {
      const existing = await notes.findOne({ attributes: ['id', 'requestHash'], where: { idempotencyKey: key }, raw: true, transaction }) as unknown as Row | null

      if (existing) {
        if (existing.requestHash !== hash) purchaseFail('PURCHASE_IDEMPOTENCY_CONFLICT', 'La clave ya se usó con otro contenido')

        return await this.noteView(String(existing.id), transaction)
      }
      try {
        return await this.creditIn(port, transaction, input, docNumber, reason, key, hash, actorId)
      } catch (error) { return translate(error) }
    })
  }

  private async creditIn (port: Port, transaction: Transaction, input: CreditNoteInput, docNumber: string, reason: string, key: string, hash: string, actorId: string): Promise<CreditNoteView> {
    const invoices = SequelizeSupplierInvoiceModel.schema(this.schema)
    const invoiceLines = SequelizeSupplierInvoiceLineModel.schema(this.schema)
    const invoice = await invoices.findOne({
      attributes: ['id', 'number', 'thirdPartyId', 'status', 'totalMinor', 'paidMinor', 'creditedMinor'], where: { id: input.invoiceId, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, raw: true, transaction
    }) as unknown as Row | null

    if (!invoice) return purchaseFail('PURCHASE_INVOICE_NOT_FOUND', 'La factura no existe')
    if (invoice.status !== 'POSTED') purchaseFail('PURCHASE_INVOICE_ALREADY_VOIDED', 'La factura está anulada')
    const thirdPartyId = String(invoice.thirdPartyId)
    const notes = SequelizeSupplierCreditNoteModel.schema(this.schema)
    const candidates = await notes.findAll({
      attributes: ['number', 'docNumber'], where: { idStore: this.storeId, thirdPartyId, [Op.and]: [sameDocumentNumber(documentLabel('', docNumber))] }, raw: true, transaction
    }) as unknown as Array<Row & { docNumber: string }>
    const duplicate = candidates.find(row => sameDocument({ docNumber }, { docNumber: row.docNumber }))

    if (duplicate) purchaseFail('PURCHASE_CREDIT_NOTE_DUPLICATE', `Esa nota crédito del proveedor ya está registrada (#${String(duplicate.number)}, documento ${String(duplicate.docNumber)})`)
    const keys = documentKeys(`NC|${thirdPartyId}`, { docNumber })
    const taken = new Set((await notes.findAll({ attributes: ['docKey'], where: { docKey: { [Op.in]: keys } }, raw: true, transaction }) as unknown as Row[]).map(row => String(row.docKey)))
    const docKey = keys.find(candidate => !taken.has(candidate)) ?? keys[0]
    const rows = await invoiceLines.findAll({
      attributes: ['id', 'receiptLineId', 'unitType', 'unitId', 'qty', 'unitPriceMinor', 'baseMinor', 'taxMinor', 'deductibleMinor', 'qtyReturned', 'creditedBaseMinor'], where: { invoiceId: input.invoiceId }, raw: true, transaction
    }) as unknown as Row[]
    const byId = new Map(rows.map(row => [String(row.id), row]))

    if (new Set(input.lines.map(line => line.invoiceLineId)).size !== input.lines.length) purchaseFail('PURCHASE_LINE_DUPLICATE', 'Una línea aparece dos veces')

    // FV-02: impuesto ya acreditado por línea. El prorrateo de cada nota redondea por separado; sin este acumulado las
    // notas sucesivas no suman el impuesto facturado (queda un saldo de centavos o la última supera el saldo).
    const creditedTax = new Map<string, { taxMinor: bigint, deductibleMinor: bigint }>()

    for (const previous of await SequelizeSupplierCreditNoteLineModel.schema(this.schema).findAll({
      attributes: ['invoiceLineId', 'taxMinor', 'deductibleMinor'], where: { invoiceLineId: rows.map(row => String(row.id)) }, raw: true, transaction
    }) as unknown as Row[]) {
      const sum = creditedTax.get(String(previous.invoiceLineId)) ?? { taxMinor: 0n, deductibleMinor: 0n }

      creditedTax.set(String(previous.invoiceLineId), { taxMinor: sum.taxMinor + big(previous.taxMinor), deductibleMinor: sum.deductibleMinor + big(previous.deductibleMinor) })
    }

    const lines = input.lines.map((line, index) => {
      const lineNo = index + 1
      const row = byId.get(line.invoiceLineId)

      if (!row) return purchaseFail('PURCHASE_CREDIT_LINE_NOT_IN_INVOICE', `Línea ${lineNo}: no pertenece a la factura`)
      const remainingQty = Number(row.qty) - Number(row.qtyReturned)

      if (!Number.isInteger(line.qty) || line.qty < 0 || line.qty > remainingQty) purchaseFail('PURCHASE_CREDIT_QTY_INVALID', `Línea ${lineNo}: solo se pueden devolver ${remainingQty} unidades`)
      let baseMinor: bigint
      const given = (line.base ?? '').trim()

      if (given) {
        try { baseMinor = minor(given, 'base') } catch { return purchaseFail('PURCHASE_LINE_PRICE_INVALID', `Línea ${lineNo}: valor inválido`) }
      } else if (line.qty > 0) {
        baseMinor = big(row.unitPriceMinor) * BigInt(line.qty)
      } else {
        return purchaseFail('PURCHASE_CREDIT_BASE_REQUIRED', `Línea ${lineNo}: indica el valor de la rebaja`)
      }
      const lineBase = big(row.baseMinor)
      const remainingBase = lineBase - big(row.creditedBaseMinor)

      if (baseMinor <= 0n || baseMinor > remainingBase) purchaseFail('PURCHASE_CREDIT_EXCEEDS_LINE', `Línea ${lineNo}: el valor debe ser positivo y no superar ${formatMinor(remainingBase)}`)
      // La nota que agota la base absorbe el residuo; las demás van prorrateadas, nunca por encima de lo pendiente.
      const credited = creditedTax.get(String(row.id)) ?? { taxMinor: 0n, deductibleMinor: 0n }
      const portion = (invoiced: bigint, already: bigint): bigint => {
        const pending = invoiced > already ? invoiced - already : 0n
        const proportional = share(invoiced, baseMinor, lineBase)

        return baseMinor === remainingBase || proportional > pending ? pending : proportional
      }
      const taxMinor = portion(big(row.taxMinor), credited.taxMinor)
      const deductible = portion(big(row.deductibleMinor), credited.deductibleMinor)
      const deductibleMinor = deductible > taxMinor ? taxMinor : deductible
      const capitalMinor = baseMinor + taxMinor - deductibleMinor

      return { row, unit: { unitType: row.unitType as InventoryUnitType, unitId: String(row.unitId) }, qty: line.qty, baseMinor, taxMinor, deductibleMinor, capitalMinor, remainingQty }
    })
    const total = sumMinor(lines.map(line => line.baseMinor + line.taxMinor))
    const balance = big(invoice.totalMinor) - big(invoice.paidMinor) - big(invoice.creditedMinor)

    if (total > balance) purchaseFail('PURCHASE_CREDIT_EXCEEDS_BALANCE', `La nota (${formatMinor(total)}) supera el saldo de la factura (${formatMinor(balance)}); anula primero el pago aplicado`)

    const id = randomUUID()
    const number = await this.orders.nextNumber('SUPPLIER_CREDIT_NOTE', transaction)
    const units = [...new Map(lines.map(line => [`${line.unit.unitType}:${line.unit.unitId}`, line.unit])).values()].sort((a, b) => `${a.unitType}:${a.unitId}`.localeCompare(`${b.unitType}:${b.unitId}`))
    const ledger = new InventoryLedger(port, this.storeId)

    await ledger.lock(units)
    const valuation = new InventoryValuation(this.storeId, transaction)
    const splits: Array<{ inStockMinor: bigint, soldMinor: bigint }> = []

    for (const line of lines) {
      // Dentro del bucle: dos líneas de la misma unidad ven la existencia que dejó la anterior.
      const stock = await ledger.stock([line.unit])
      const layer = await valuation.lock(line.unit, physicalStock(stock.get(`${line.unit.unitType}:${line.unit.unitId}`)))

      if (layer.valueMinor === null) purchaseFail('VALUATION_OPENING_REQUIRED', 'Hay unidades sin costo: registra primero su inventario inicial valorado')
      if (line.qty > 0) {
        const split = splitReturnCost(line.capitalMinor, line.qty, layer.qtyOnHand, layer.valueMinor!)

        await valuation.remove(layer, line.qty, split.inStockMinor)
        await applyValuedMovement(port, transaction, this.storeId, {
          unit: line.unit, delta: -line.qty, type: 'ADJUST', meta: { reason: 'PURCHASE_RETURN', creditNoteId: id, invoiceLineId: String(line.row.id) },
          source: { type: 'SUPPLIER_CREDIT_NOTE', id }, unitCostMinor: divHalfUp(split.inStockMinor, BigInt(line.qty)), valueDeltaMinor: -split.inStockMinor,
          lot: { receiptLineId: String(line.row.receiptLineId) }
        })
        splits.push(split)
      } else {
        const split = splitCostDelta(-line.capitalMinor, line.remainingQty, layer.qtyOnHand, layer.valueMinor!)

        await valuation.adjust(layer, split.inStockMinor, layer.costSource)
        await recordValueAdjustment(transaction, this.storeId, { unit: line.unit, valueDeltaMinor: split.inStockMinor, meta: { reason: 'PURCHASE_PRICE_REBATE', creditNoteId: id }, source: { type: 'SUPPLIER_CREDIT_NOTE', id } })
        splits.push({ inStockMinor: -split.inStockMinor, soldMinor: -split.soldMinor })
      }
      await invoiceLines.update({ qtyReturned: Number(line.row.qtyReturned) + line.qty, creditedBaseMinor: String(big(line.row.creditedBaseMinor) + line.baseMinor) }, { where: { id: String(line.row.id) }, transaction })
    }
    await invoices.update({ creditedMinor: String(big(invoice.creditedMinor) + total) }, { where: { id: input.invoiceId }, transaction })
    const now = new Date()
    const accountingDate = bogotaDate(now)
    const deductible = sumMinor(lines.map(line => line.deductibleMinor))

    await SequelizeSupplierCreditNoteModel.schema(this.schema).create({
      id, idStore: this.storeId, number, thirdPartyId, invoiceId: input.invoiceId, docNumber, docKey, issueDate: input.issueDate, accountingDate, reason,
      baseMinor: String(sumMinor(lines.map(line => line.baseMinor))), taxMinor: String(sumMinor(lines.map(line => line.taxMinor))), deductibleMinor: String(deductible),
      totalMinor: String(total), idempotencyKey: key, requestHash: hash, createdBy: actorId, createdAt: now
    }, { transaction })
    for (const [index, line] of lines.entries()) {
      await SequelizeSupplierCreditNoteLineModel.schema(this.schema).create({
        id: randomUUID(), idStore: this.storeId, creditNoteId: id, invoiceLineId: String(line.row.id), unitType: line.unit.unitType, unitId: line.unit.unitId, qty: line.qty,
        baseMinor: String(line.baseMinor), taxMinor: String(line.taxMinor), deductibleMinor: String(line.deductibleMinor), capitalMinor: String(line.capitalMinor),
        inStockMinor: String(splits[index].inStockMinor), soldMinor: String(splits[index].soldMinor)
      }, { transaction })
    }
    await postEntry(port, this.storeId, supplierCreditNoteEntry({
      creditNoteId: id, docLabel: `NC ${docNumber} (factura #${String(invoice.number)})`, accountingDate, createdBy: actorId, thirdPartyId, totalMinor: total,
      inStockMinor: sumMinor(splits.map(split => split.inStockMinor)), soldMinor: sumMinor(splits.map(split => split.soldMinor)), deductibleMinor: deductible
    }))

    return await this.noteView(id, transaction)
  }

  /** Devolución de mercancía recibida y aún no facturada (dañada, errada): sale al costo de la recepción. */
  async returnGoods (input: { receiptLineId: string, qty: number, reason: string, idempotencyKey: string }, actorId: string): Promise<{ id: string, number: number, cost: string, replayed: boolean }> {
    const key = this.idempotency(input.idempotencyKey)
    const reason = this.reasonOf(input.reason)

    if (!Number.isInteger(input.qty) || input.qty < 1) purchaseFail('PURCHASE_LINE_QTY_INVALID', 'La cantidad debe ser un entero positivo')
    const hash = requestHashOf({ receiptLineId: input.receiptLineId, qty: input.qty, reason })
    const returns = SequelizePurchaseReturnModel.schema(this.schema)

    return await this.unit.transaction(async (port, transaction) => {
      const existing = await returns.findOne({ attributes: ['id', 'number', 'costMinor', 'requestHash'], where: { idempotencyKey: key }, raw: true, transaction }) as unknown as Row | null

      if (existing) {
        if (existing.requestHash !== hash) purchaseFail('PURCHASE_IDEMPOTENCY_CONFLICT', 'La clave ya se usó con otro contenido')

        return { id: String(existing.id), number: Number(existing.number), cost: formatMinor(big(existing.costMinor)), replayed: true }
      }
      try {
        const lines = SequelizeGoodsReceiptLineModel.schema(this.schema)
        const query = { attributes: ['id', 'receiptId', 'unitType', 'unitId', 'qty', 'qtyInvoiced', 'qtyReturned', 'unitCostMinor'], where: { id: input.receiptLineId, idStore: this.storeId }, raw: true, transaction }
        // FV-03: la primera lectura solo ubica la recepción. Las cantidades se leen DESPUÉS de bloquearla: en PostgreSQL
        // (READ COMMITTED) otra factura o devolución puede confirmar entre la lectura y el bloqueo.
        const located = await lines.findOne(query) as unknown as Row | null

        if (!located) return purchaseFail('PURCHASE_RECEIPT_NOT_FOUND', 'La recepción no existe')
        const receipt = await SequelizeGoodsReceiptModel.schema(this.schema).findOne({ attributes: ['status', 'thirdPartyId'], where: { id: String(located.receiptId) }, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as Row
        const line = await lines.findOne(query) as unknown as Row | null

        if (!line) return purchaseFail('PURCHASE_RECEIPT_NOT_FOUND', 'La recepción no existe')
        if (receipt.status !== 'POSTED') purchaseFail('PURCHASE_INVOICE_RECEIPT_NOT_POSTED', 'La recepción fue revertida')
        const pending = Number(line.qty) - Number(line.qtyInvoiced) - Number(line.qtyReturned)

        if (input.qty > pending) purchaseFail('PURCHASE_RETURN_EXCEEDS_PENDING', `Solo hay ${pending} unidades sin facturar; para lo facturado registra la nota crédito del proveedor`)
        const unit: UnitRef = { unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId) }
        const cost = big(line.unitCostMinor) * BigInt(input.qty)
        const ledger = new InventoryLedger(port, this.storeId)

        await ledger.lock([unit])
        const onHand = physicalStock((await ledger.stock([unit])).get(`${unit.unitType}:${unit.unitId}`))
        const valuation = new InventoryValuation(this.storeId, transaction)
        const id = randomUUID()
        const layer = await valuation.lock(unit, onHand)

        if (layer.valueMinor === null) purchaseFail('VALUATION_OPENING_REQUIRED', 'Hay unidades sin costo: registra primero su inventario inicial valorado')
        const split = splitReturnCost(cost, input.qty, layer.qtyOnHand, layer.valueMinor!)

        await valuation.remove(layer, input.qty, split.inStockMinor)
        await applyValuedMovement(port, transaction, this.storeId, {
          unit, delta: -input.qty, type: 'ADJUST', meta: { reason: 'PURCHASE_RETURN', returnId: id, receiptLineId: input.receiptLineId, note: reason },
          source: { type: 'PURCHASE_RETURN', id }, unitCostMinor: divHalfUp(split.inStockMinor, BigInt(input.qty)), valueDeltaMinor: -split.inStockMinor,
          lot: { receiptLineId: input.receiptLineId }
        })
        await lines.update({ qtyReturned: Number(line.qtyReturned) + input.qty }, { where: { id: input.receiptLineId }, transaction })
        const number = await this.orders.nextNumber('PURCHASE_RETURN', transaction)
        const now = new Date()

        await returns.create({
          id, idStore: this.storeId, number, thirdPartyId: String(receipt.thirdPartyId), receiptLineId: input.receiptLineId, unitType: unit.unitType, unitId: unit.unitId,
          qty: input.qty, costMinor: String(cost), reason, accountingDate: bogotaDate(now), idempotencyKey: key, requestHash: hash, createdBy: actorId, createdAt: now
        }, { transaction })
        const draft = purchaseReturnEntry({ returnId: id, accountingDate: bogotaDate(now), createdBy: actorId, thirdPartyId: String(receipt.thirdPartyId), costMinor: cost, soldMinor: split.soldMinor, reason })

        if (draft) await postEntry(port, this.storeId, draft)

        return { id, number, cost: formatMinor(cost), replayed: false }
      } catch (error) { return translate(error) }
    })
  }

  async listCreditNotes (invoiceId: string): Promise<CreditNoteView[]> {
    return await this.unit.read(async (_port, transaction) => {
      const rows = await SequelizeSupplierCreditNoteModel.schema(this.schema).findAll({ attributes: ['id'], where: { idStore: this.storeId, invoiceId }, order: [['number', 'ASC']], raw: true, transaction }) as unknown as Row[]
      const views: CreditNoteView[] = []

      for (const row of rows) views.push(await this.noteView(String(row.id), transaction))

      return views
    })
  }

  private async noteView (id: string, transaction: Transaction): Promise<CreditNoteView> {
    const note = await SequelizeSupplierCreditNoteModel.schema(this.schema).findOne({
      attributes: ['id', 'number', 'invoiceId', 'thirdPartyId', 'docNumber', 'issueDate', 'reason', 'baseMinor', 'taxMinor', 'deductibleMinor', 'totalMinor'], where: { id }, raw: true, transaction
    }) as unknown as Row
    const lines = await SequelizeSupplierCreditNoteLineModel.schema(this.schema).findAll({
      attributes: ['invoiceLineId', 'unitId', 'qty', 'baseMinor', 'taxMinor', 'inStockMinor', 'soldMinor'], where: { creditNoteId: id }, raw: true, transaction
    }) as unknown as Row[]

    return {
      id: String(note.id), number: Number(note.number), invoiceId: String(note.invoiceId), thirdPartyId: String(note.thirdPartyId), docNumber: String(note.docNumber),
      issueDate: String(note.issueDate), reason: String(note.reason), base: formatMinor(big(note.baseMinor)), tax: formatMinor(big(note.taxMinor)),
      deductible: formatMinor(big(note.deductibleMinor)), total: formatMinor(big(note.totalMinor)),
      lines: lines.map(line => ({
        invoiceLineId: String(line.invoiceLineId), unitId: String(line.unitId), qty: Number(line.qty), base: formatMinor(big(line.baseMinor)), tax: formatMinor(big(line.taxMinor)),
        inStock: formatMinor(big(line.inStockMinor)), sold: signedMinor(big(line.soldMinor))
      }))
    }
  }
}
