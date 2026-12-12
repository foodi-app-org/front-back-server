import type { PurchaseTransaction } from './purchase-transaction'
import { randomUUID } from 'node:crypto'
import { formatMinor, minor } from 'exact-cart-totals'
import { Op, type Transaction, type WhereOptions } from 'sequelize'

import { postEntry, reverseEntry } from '@modules/accounting/application/ledger'
import { supplierInvoiceEntry } from '@modules/accounting/domain/purchase-posting-rules'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { type CostSource, InventoryValuation, type UnitRef } from '@modules/inventory_valuation/application/inventory-valuation'
import { ValuationError } from '@modules/inventory_valuation/domain/valuation'
import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { InventoryMovementError, recordValueAdjustment } from '@modules/stock/infrastructure/valued-movement'
import { getTaxCategory, isTaxCode, type TaxCode } from '@modules/taxes/domain/tax-catalog'
import { isVatResponsible } from '@modules/taxes/domain/tax-profile'
import { loadTaxProfile } from '@modules/taxes/infrastructure/load-tax-profile'
import { bogotaDate, isIsoDate, profileAt, type TaxProfileFlags } from '@modules/third_parties/domain/third-party'
import { SequelizeThirdPartyTaxProfileModel } from '@modules/third_parties/infrastructure/db/sequelize/models/sequelize-third-party.model'
import { getTenantName } from '@shared/utils/tenant.utils'

import { estimatedTaxMinor, type InventoryUnitType, MAX_LINES, MAX_QTY, PurchaseError, purchaseFail, sumMinor } from '../../domain/purchase-order'
import {
  type BuyerTaxFacts, checkInvoicedTax, type DeductReason, type Destination, DESTINATIONS, dueDateOf, resolvePurchaseLineTax,
  splitCostDelta, SUPPLIER_DOC_KINDS, type SupplierDocKind
} from '../../domain/supplier-invoice'
import { SequelizeGoodsReceiptLineModel, SequelizeGoodsReceiptModel } from '../db/sequelize/models/sequelize-goods-receipt.models'
import { SequelizePurchaseOrderLineModel } from '../db/sequelize/models/sequelize-purchase-order.models'
import { SequelizeSupplierInvoiceLineModel, SequelizeSupplierInvoiceModel } from '../db/sequelize/models/sequelize-supplier-invoice.models'
import { requestHashOf, SequelizePurchaseOrderRepository } from './sequelize-purchase-order.repository'

type Row = Record<string, unknown>

export interface SupplierInvoiceLineInput {
  receiptLineId: string
  qty: number
  /** Precio unitario facturado antes de impuestos (decimal en pesos). */
  unitPrice: string
  taxCode?: string | null
  /** Impuesto facturado de la línea; si se omite se usa el recalculado con la tarifa vigente. */
  taxAmount?: string | null
  destination?: Destination | null
}

export interface SupplierInvoiceInput {
  thirdPartyId: string
  docKind: SupplierDocKind
  docPrefix?: string | null
  docNumber: string
  cufe?: string | null
  issueDate: string
  dueDate?: string | null
  notes?: string | null
  lines: SupplierInvoiceLineInput[]
}

export interface SupplierInvoiceView {
  id: string
  number: number
  thirdPartyId: string
  supplierName: string | null
  docKind: SupplierDocKind
  docPrefix: string
  docNumber: string
  cufe: string | null
  issueDate: string
  dueDate: string
  accountingDate: string
  status: 'POSTED' | 'VOIDED'
  subtotal: string
  tax: string
  deductible: string
  nonRecoverable: string
  total: string
  paid: string
  credited: string
  balance: string
  notes: string | null
  createdBy: string
  voidedBy: string | null
  voidedAt: string | null
  voidReason: string | null
  lines: Array<{
    id: string, lineNo: number, receiptLineId: string, unitType: InventoryUnitType, unitId: string, unitName: string | null, qty: number,
    unitPrice: string, base: string, taxCode: string | null, destination: Destination, tax: string, deductible: string, nonRecoverable: string,
    deductReason: DeductReason, provisional: string, costAdjustment: string, soldAdjustment: string
  }>
}

const INVOICE_ATTRIBUTES = ['id', 'number', 'thirdPartyId', 'docKind', 'docPrefix', 'docNumber', 'cufe', 'issueDate', 'dueDate', 'accountingDate', 'status',
  'subtotalMinor', 'taxMinor', 'deductibleMinor', 'nonRecoverableMinor', 'totalMinor', 'paidMinor', 'creditedMinor', 'notes', 'createdBy', 'voidedBy', 'voidedAt', 'voidReason', 'requestHash']
const INVOICE_LINE_ATTRIBUTES = ['id', 'lineNo', 'receiptLineId', 'unitType', 'unitId', 'qty', 'unitPriceMinor', 'baseMinor', 'taxCode', 'destination', 'taxMinor',
  'deductibleMinor', 'nonRecoverableMinor', 'deductReason', 'provisionalMinor', 'deltaInStockMinor', 'deltaSoldMinor', 'layerVersion']
const PROFILE_ATTRIBUTES = ['validFrom', 'validTo', 'vatResponsible', 'incResponsible', 'largeTaxpayer', 'selfWithholder', 'simpleRegime', 'invoicingObligation']

const big = (value: unknown): bigint => BigInt(String(value ?? '0'))
const bool = (value: unknown): boolean => value === true || value === 1 || value === '1' || value === 'true'
const unitKey = (unit: UnitRef): string => `${unit.unitType}:${unit.unitId}`
const byUnit = (a: UnitRef, b: UnitRef): number => unitKey(a).localeCompare(unitKey(b))
const docKeyOf = (thirdPartyId: string, prefix: string, number: string): string => `${thirdPartyId}|${prefix.toUpperCase()}|${number.toUpperCase()}`

function translate (error: unknown): never {
  if (error instanceof InventoryMovementError || error instanceof ValuationError) throw new PurchaseError(error.code, error.message)
  throw error
}

/**
 * Facturas de proveedor (F5) con resolución del impuesto de compra (F6). Reconoce la deuda (2205) y el IVA
 * descontable; ajusta el costo provisional de las recepciones facturadas. Nunca mueve unidades.
 * Orden de bloqueo: recepciones → contador → unidades (orden determinista) → capas → mapeos.
 */
export class SequelizeSupplierInvoiceRepository {
  private readonly schema: string
  private readonly unit: SequelizeCashRepository
  private readonly orders: SequelizePurchaseOrderRepository

  constructor (readonly storeId: string, unit?: SequelizeCashRepository) {
    this.schema = getTenantName(storeId)
    this.unit = unit ?? new SequelizeCashRepository(storeId)
    this.orders = new SequelizePurchaseOrderRepository(storeId, this.unit)
  }

  private get invoices () { return SequelizeSupplierInvoiceModel.schema(this.schema) }
  private get invoiceLines () { return SequelizeSupplierInvoiceLineModel.schema(this.schema) }
  private get receiptLines () { return SequelizeGoodsReceiptLineModel.schema(this.schema) }
  private get receipts () { return SequelizeGoodsReceiptModel.schema(this.schema) }
  private get poLines () { return SequelizePurchaseOrderLineModel.schema(this.schema) }

  async register (input: SupplierInvoiceInput & { idempotencyKey: string }, actorId: string, scope?: PurchaseTransaction): Promise<SupplierInvoiceView> {
    const key = (input.idempotencyKey ?? '').trim()
    if (key.length < 8 || key.length > 100) purchaseFail('PURCHASE_IDEMPOTENCY_KEY_INVALID', 'Falta la clave de idempotencia (8 a 100 caracteres)')
    const { idempotencyKey: _key, ...content } = input
    const hash = requestHashOf(content)
    const header = this.validateHeader(input)
    // Perfil del comprador a la fecha de emisión (fuera de la transacción: lecturas de configuración).
    const profile = await loadTaxProfile(this.storeId, undefined, new Date(`${header.issueDate}T12:00:00-05:00`))
    const buyer: BuyerTaxFacts = { vatResponsible: isVatResponsible(profile), activity: profile.activity, isFranchise: profile.isFranchise === true }
    const execute = async ({ port, transaction }: PurchaseTransaction) => {
      const existing = await this.invoices.findOne({ attributes: INVOICE_ATTRIBUTES, where: { idempotencyKey: key }, raw: true, transaction }) as unknown as Row | null
      if (existing) {
        if (existing.requestHash !== hash) purchaseFail('PURCHASE_IDEMPOTENCY_CONFLICT', 'La clave ya se usó con otro contenido')
        return await this.view(existing, transaction)
      }
      try {
        return await this.registerIn(port, transaction, input, header, buyer, key, hash, actorId)
      } catch (error) { return translate(error) }
    }
    return scope ? await execute(scope) : await this.unit.transaction(async (port, transaction) => await execute({ port, transaction }))
  }

  private validateHeader (input: SupplierInvoiceInput): { docKind: SupplierDocKind, docPrefix: string, docNumber: string, cufe: string | null, issueDate: string, notes: string | null } {
    if (!SUPPLIER_DOC_KINDS.includes(input.docKind)) purchaseFail('PURCHASE_INVOICE_DOC_KIND_INVALID', 'Tipo de documento inválido')
    const docNumber = (input.docNumber ?? '').trim()
    const docPrefix = (input.docPrefix ?? '').trim()
    if (!/^[A-Za-z0-9-]{1,30}$/.test(docNumber)) purchaseFail('PURCHASE_INVOICE_NUMBER_INVALID', 'Número de documento inválido (letras, números y guiones; máximo 30)')
    if (!/^[A-Za-z0-9]{0,10}$/.test(docPrefix)) purchaseFail('PURCHASE_INVOICE_PREFIX_INVALID', 'Prefijo inválido (máximo 10 letras o números)')
    const cufe = (input.cufe ?? '').trim() || null
    if (cufe && !/^[A-Za-z0-9]{20,120}$/.test(cufe)) purchaseFail('PURCHASE_INVOICE_CUFE_INVALID', 'CUFE/CUDE inválido')
    const issueDate = (input.issueDate ?? '').trim()
    if (!isIsoDate(issueDate)) purchaseFail('PURCHASE_INVOICE_DATE_INVALID', 'Fecha de emisión AAAA-MM-DD')
    if (issueDate > bogotaDate()) purchaseFail('PURCHASE_INVOICE_DATE_FUTURE', 'La fecha de emisión no puede ser futura')
    if (input.dueDate && (!isIsoDate(input.dueDate) || input.dueDate < issueDate)) purchaseFail('PURCHASE_INVOICE_DUE_INVALID', 'El vencimiento no puede ser anterior a la emisión')
    if (!Array.isArray(input.lines) || input.lines.length === 0) purchaseFail('PURCHASE_INVOICE_EMPTY', 'Agrega al menos una línea')
    if (input.lines.length > MAX_LINES) purchaseFail('PURCHASE_INVOICE_TOO_LARGE', `Máximo ${MAX_LINES} líneas`)
    return { docKind: input.docKind, docPrefix, docNumber, cufe, issueDate, notes: (input.notes ?? '').trim().slice(0, 500) || null }
  }

  /** Perfil del proveedor a la fecha; si la fecha es anterior a su primer perfil se usa el primero (y se deja constancia). */
  private async supplierProfile (thirdPartyId: string, issueDate: string, transaction: Transaction): Promise<TaxProfileFlags & { assumed: boolean }> {
    const versions = await SequelizeThirdPartyTaxProfileModel.schema(this.schema).findAll({
      attributes: PROFILE_ATTRIBUTES, where: { thirdPartyId }, order: [['validFrom', 'ASC']], raw: true, transaction
    }) as unknown as Array<Row & { validFrom: string, validTo: string | null }>
    if (versions.length === 0) return purchaseFail('PURCHASE_SUPPLIER_PROFILE_MISSING', 'El proveedor no tiene perfil tributario')
    const found = profileAt(versions, issueDate)
    const version = found ?? versions[0]
    return {
      vatResponsible: bool(version.vatResponsible), incResponsible: bool(version.incResponsible), largeTaxpayer: bool(version.largeTaxpayer),
      selfWithholder: bool(version.selfWithholder), simpleRegime: bool(version.simpleRegime), invoicingObligation: bool(version.invoicingObligation),
      assumed: found === null
    }
  }

  private async registerIn (
    port: Parameters<Parameters<SequelizeCashRepository['transaction']>[0]>[0], transaction: Transaction, input: SupplierInvoiceInput,
    header: ReturnType<SequelizeSupplierInvoiceRepository['validateHeader']>, buyer: BuyerTaxFacts, key: string, hash: string, actorId: string
  ): Promise<SupplierInvoiceView> {
    const supplier = await this.orders.requireSupplier(input.thirdPartyId, transaction)
    const docKey = docKeyOf(input.thirdPartyId, header.docPrefix, header.docNumber)
    const duplicate = await this.invoices.findOne({ attributes: ['number'], where: { docKey }, raw: true, transaction }) as unknown as Row | null
    if (duplicate) purchaseFail('PURCHASE_INVOICE_DUPLICATE', `Esa factura del proveedor ya está registrada (#${String(duplicate.number)})`)
    const supplierProfile = await this.supplierProfile(input.thirdPartyId, header.issueDate, transaction)
    const issueAt = new Date(`${header.issueDate}T12:00:00-05:00`)

    // 1. Recepciones bloqueadas (orden determinista) y saldo por facturar de cada línea.
    const ids = input.lines.map(line => line.receiptLineId)
    if (new Set(ids).size !== ids.length) purchaseFail('PURCHASE_LINE_DUPLICATE', 'Una línea de recepción aparece dos veces')
    const receiptRows = await this.receiptLines.findAll({
      attributes: ['id', 'receiptId', 'purchaseOrderLineId', 'unitType', 'unitId', 'qty', 'unitCostMinor', 'qtyInvoiced', 'qtyReturned'], where: { id: ids }, raw: true, transaction
    }) as unknown as Row[]
    const byId = new Map(receiptRows.map(row => [String(row.id), row]))
    const receiptIds = [...new Set(receiptRows.map(row => String(row.receiptId)))].sort()
    const headers = new Map<string, Row>()
    for (const receiptId of receiptIds) {
      const row = await this.receipts.findOne({ attributes: ['id', 'status', 'thirdPartyId'], where: { id: receiptId, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as Row
      headers.set(receiptId, row)
    }

    const lines = input.lines.map((line, index) => {
      const lineNo = index + 1
      const receiptLine = byId.get(line.receiptLineId)
      if (!receiptLine) return purchaseFail('PURCHASE_INVOICE_RECEIPT_LINE_NOT_FOUND', `Línea ${lineNo}: la recepción no existe`)
      const receipt = headers.get(String(receiptLine.receiptId))
      if (!receipt || receipt.status !== 'POSTED') purchaseFail('PURCHASE_INVOICE_RECEIPT_NOT_POSTED', `Línea ${lineNo}: la recepción fue revertida`)
      if (receipt!.thirdPartyId !== input.thirdPartyId) purchaseFail('PURCHASE_INVOICE_SUPPLIER_MISMATCH', `Línea ${lineNo}: la recepción es de otro proveedor`)
      const pending = Number(receiptLine.qty) - Number(receiptLine.qtyInvoiced) - Number(receiptLine.qtyReturned)
      if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > MAX_QTY) purchaseFail('PURCHASE_LINE_QTY_INVALID', `Línea ${lineNo}: la cantidad debe ser un entero positivo`)
      if (line.qty > pending) purchaseFail('PURCHASE_INVOICE_EXCEEDS_RECEIPT', `Línea ${lineNo}: solo faltan ${pending} unidades por facturar de esa recepción`)
      let unitPriceMinor: bigint
      try { unitPriceMinor = minor(String(line.unitPrice ?? '').trim(), 'unitPrice') } catch { return purchaseFail('PURCHASE_LINE_PRICE_INVALID', `Línea ${lineNo}: precio inválido (máximo dos decimales)`) }
      if (unitPriceMinor < 0n) purchaseFail('PURCHASE_LINE_PRICE_INVALID', `Línea ${lineNo}: el precio no puede ser negativo`)
      const taxCode = (line.taxCode ?? '').trim() || null
      if (taxCode !== null && !isTaxCode(taxCode)) purchaseFail('PURCHASE_LINE_TAX_INVALID', `Línea ${lineNo}: impuesto desconocido`)
      const destination = line.destination ?? 'TAXED'
      if (!DESTINATIONS.includes(destination)) purchaseFail('PURCHASE_LINE_DESTINATION_INVALID', `Línea ${lineNo}: destinación inválida (el uso común con prorrateo aún no está habilitado)`)
      const baseMinor = unitPriceMinor * BigInt(line.qty)
      const computed = estimatedTaxMinor(taxCode as TaxCode | null, baseMinor, line.qty, issueAt)
      let taxMinor = computed
      const declared = (line.taxAmount ?? '').trim()
      if (declared) {
        try { taxMinor = minor(declared, 'taxAmount') } catch { return purchaseFail('PURCHASE_LINE_TAX_AMOUNT_INVALID', `Línea ${lineNo}: impuesto inválido`) }
        if (taxMinor < 0n) purchaseFail('PURCHASE_LINE_TAX_AMOUNT_INVALID', `Línea ${lineNo}: el impuesto no puede ser negativo`)
        checkInvoicedTax(taxMinor, computed, lineNo)
      }
      const family = taxCode ? getTaxCategory(taxCode as TaxCode).family : 'NONE'
      if (family === 'IVA' && taxMinor > 0n && !supplierProfile.vatResponsible) {
        purchaseFail('PURCHASE_TAX_SUPPLIER_NOT_RESPONSIBLE', `Línea ${lineNo}: el proveedor no es responsable de IVA según su perfil; no puede cobrarlo`)
      }
      const resolved = resolvePurchaseLineTax({ buyer, docKind: header.docKind, family, destination, taxMinor })
      const provisionalMinor = big(receiptLine.unitCostMinor) * BigInt(line.qty)
      const deltaMinor = baseMinor + resolved.nonRecoverableMinor - provisionalMinor
      return {
        lineNo, receiptLine, unit: { unitType: receiptLine.unitType as InventoryUnitType, unitId: String(receiptLine.unitId) }, qty: line.qty,
        unitPriceMinor, baseMinor, taxCode, destination, taxMinor, ...resolved, provisionalMinor, deltaMinor
      }
    })

    // 2. Documento.
    const id = randomUUID()
    const number = await this.orders.nextNumber('SUPPLIER_INVOICE', transaction)
    const accountingDate = bogotaDate()
    const dueDate = input.dueDate || dueDateOf(header.issueDate, supplier.paymentTermDays)

    // 3. Saldo por facturar de las recepciones y de la OC.
    for (const line of lines) {
      await this.receiptLines.update({ qtyInvoiced: Number(line.receiptLine.qtyInvoiced) + line.qty }, { where: { id: String(line.receiptLine.id) }, transaction })
      if (line.receiptLine.purchaseOrderLineId) {
        const poLine = await this.poLines.findOne({ attributes: ['qtyInvoiced'], where: { id: String(line.receiptLine.purchaseOrderLineId) }, raw: true, transaction }) as unknown as Row
        await this.poLines.update({ qtyInvoiced: Number(poLine.qtyInvoiced) + line.qty }, { where: { id: String(line.receiptLine.purchaseOrderLineId) }, transaction })
      }
    }

    // 4. Valoración: Δ entre existencia (1435) y vendido (6135); bloqueo de unidades en orden determinista.
    const units = [...new Map(lines.map(line => [unitKey(line.unit), line.unit])).values()].sort(byUnit)
    const ledger = new InventoryLedger(port, this.storeId)
    await ledger.lock(units)
    const stock = await ledger.stock(units)
    const valuation = new InventoryValuation(this.storeId, transaction)
    const versions = new Map<string, number>()
    const results = new Map<number, { inStockMinor: bigint, soldMinor: bigint }>()
    for (const unit of units) {
      let layer = await valuation.lock(unit, stock.get(unitKey(unit))?.onHand ?? 0)
      if (layer.valueMinor === null) purchaseFail('VALUATION_OPENING_REQUIRED', 'Hay unidades sin costo: registra primero su inventario inicial valorado')
      const source = await this.costSourceAfterInvoice(unit, transaction)
      for (const line of lines.filter(item => unitKey(item.unit) === unitKey(unit))) {
        const split = splitCostDelta(line.deltaMinor, line.qty, layer.qtyOnHand, layer.valueMinor!)
        results.set(line.lineNo, split)
        layer = await valuation.adjust(layer, split.inStockMinor, source)
        await recordValueAdjustment(transaction, this.storeId, {
          unit, valueDeltaMinor: split.inStockMinor, meta: { reason: 'PURCHASE_COST_ADJUSTMENT', invoiceId: id, receiptLineId: String(line.receiptLine.id) }, source: { type: 'SUPPLIER_INVOICE', id }
        })
      }
      versions.set(unitKey(unit), layer.version)
    }

    const subtotal = sumMinor(lines.map(line => line.baseMinor))
    const tax = sumMinor(lines.map(line => line.taxMinor))
    const deductible = sumMinor(lines.map(line => line.deductibleMinor))
    const nonRecoverable = sumMinor(lines.map(line => line.nonRecoverableMinor))
    await this.invoices.create({
      id, idStore: this.storeId, number, thirdPartyId: input.thirdPartyId, docKind: header.docKind, docPrefix: header.docPrefix, docNumber: header.docNumber, docKey,
      cufe: header.cufe, issueDate: header.issueDate, dueDate, accountingDate, status: 'POSTED', subtotalMinor: String(subtotal), taxMinor: String(tax),
      deductibleMinor: String(deductible), nonRecoverableMinor: String(nonRecoverable), totalMinor: String(subtotal + tax), paidMinor: '0',
      taxSnapshot: JSON.stringify({ buyer, supplier: supplierProfile }), notes: header.notes, idempotencyKey: key, requestHash: hash, createdBy: actorId, createdAt: new Date()
    }, { transaction })
    for (const line of lines) {
      const split = results.get(line.lineNo)!
      await this.invoiceLines.create({
        id: randomUUID(), idStore: this.storeId, invoiceId: id, lineNo: line.lineNo, receiptLineId: String(line.receiptLine.id), unitType: line.unit.unitType, unitId: line.unit.unitId,
        qty: line.qty, unitPriceMinor: String(line.unitPriceMinor), baseMinor: String(line.baseMinor), taxCode: line.taxCode, destination: line.destination,
        taxMinor: String(line.taxMinor), deductibleMinor: String(line.deductibleMinor), nonRecoverableMinor: String(line.nonRecoverableMinor), deductReason: line.reason,
        provisionalMinor: String(line.provisionalMinor), deltaInStockMinor: String(split.inStockMinor), deltaSoldMinor: String(split.soldMinor), layerVersion: versions.get(unitKey(line.unit))!
      }, { transaction })
    }

    // 5. Asiento (mismo commit).
    await postEntry(port, this.storeId, supplierInvoiceEntry({
      invoiceId: id, docLabel: `${header.docPrefix}${header.docPrefix ? '-' : ''}${header.docNumber}`, accountingDate, createdBy: actorId, thirdPartyId: input.thirdPartyId,
      supplierName: supplier.name, provisionalMinor: sumMinor(lines.map(line => line.provisionalMinor)),
      deltaInStockMinor: sumMinor([...results.values()].map(split => split.inStockMinor)), deltaSoldMinor: sumMinor([...results.values()].map(split => split.soldMinor)),
      deductibleMinor: deductible, totalMinor: subtotal + tax
    }))
    return await this.view(await this.locked(id, transaction), transaction)
  }

  /** VALUED cuando no quedan recepciones vigentes de la unidad con unidades sin facturar (tras actualizar `qtyInvoiced`). */
  private async costSourceAfterInvoice (unit: UnitRef, transaction: Transaction): Promise<CostSource> {
    const open = await this.receiptLines.findAll({
      attributes: ['receiptId', 'qty', 'qtyInvoiced', 'qtyReturned'], where: { unitType: unit.unitType, unitId: unit.unitId }, raw: true, transaction
    }) as unknown as Row[]
    const pendingReceipts = [...new Set(open.filter(row => Number(row.qty) > Number(row.qtyInvoiced) + Number(row.qtyReturned)).map(row => String(row.receiptId)))]
    if (pendingReceipts.length === 0) return 'VALUED'
    const posted = await this.receipts.count({ where: { id: { [Op.in]: pendingReceipts }, status: 'POSTED' }, transaction })
    return posted > 0 ? 'PROVISIONAL' : 'VALUED'
  }

  private async locked (id: string, transaction: Transaction): Promise<Row> {
    const row = await this.invoices.findOne({ attributes: INVOICE_ATTRIBUTES, where: { id, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as Row | null
    return row ?? purchaseFail('PURCHASE_INVOICE_NOT_FOUND', 'La factura no existe')
  }

  /**
   * Anulación de una factura mal registrada: sin pagos ni notas crédito y si la capa no se movió después
   * (si no, el camino es una nota crédito, F10). Revierte el ajuste de costo, los saldos y el asiento.
   */
  async void (id: string, reason: string, actorId: string): Promise<SupplierInvoiceView> {
    const text = (reason ?? '').trim()
    if (!text || text.length > 300) purchaseFail('PURCHASE_REASON_REQUIRED', 'Indica el motivo (máximo 300 caracteres)')
    return await this.unit.transaction(async (port, transaction) => {
      try {
        const invoice = await this.locked(id, transaction)
        if (invoice.status !== 'POSTED') purchaseFail('PURCHASE_INVOICE_ALREADY_VOIDED', 'La factura ya fue anulada')
        if (big(invoice.paidMinor) !== 0n || big(invoice.creditedMinor) !== 0n) purchaseFail('PURCHASE_INVOICE_HAS_PAYMENTS', 'La factura tiene pagos o notas crédito: registra una nota crédito')
        const lines = await this.invoiceLines.findAll({ attributes: INVOICE_LINE_ATTRIBUTES, where: { invoiceId: id }, raw: true, transaction }) as unknown as Row[]
        const units = [...new Map(lines.map(line => [`${String(line.unitType)}:${String(line.unitId)}`, { unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId) }])).values()].sort(byUnit)
        for (const line of lines) {
          const receiptLine = await this.receiptLines.findOne({ attributes: ['qtyInvoiced', 'purchaseOrderLineId'], where: { id: String(line.receiptLineId) }, raw: true, transaction }) as unknown as Row
          await this.receiptLines.update({ qtyInvoiced: Number(receiptLine.qtyInvoiced) - Number(line.qty) }, { where: { id: String(line.receiptLineId) }, transaction })
          if (receiptLine.purchaseOrderLineId) {
            const poLine = await this.poLines.findOne({ attributes: ['qtyInvoiced'], where: { id: String(receiptLine.purchaseOrderLineId) }, raw: true, transaction }) as unknown as Row
            await this.poLines.update({ qtyInvoiced: Number(poLine.qtyInvoiced) - Number(line.qty) }, { where: { id: String(receiptLine.purchaseOrderLineId) }, transaction })
          }
        }
        const ledger = new InventoryLedger(port, this.storeId)
        await ledger.lock(units)
        const stock = await ledger.stock(units)
        const valuation = new InventoryValuation(this.storeId, transaction)
        for (const unit of units) {
          const own = lines.filter(line => line.unitType === unit.unitType && String(line.unitId) === unit.unitId)
          const layer = await valuation.lock(unit, stock.get(unitKey(unit))?.onHand ?? 0)
          if (layer.version !== Math.max(...own.map(line => Number(line.layerVersion)))) {
            purchaseFail('PURCHASE_INVOICE_VOID_BLOCKED', 'Ya hubo movimientos valorados de esos productos después de la factura: registra una nota crédito')
          }
          const back = -sumMinor(own.map(line => big(line.deltaInStockMinor)))
          await valuation.adjust(layer, back, await this.costSourceAfterInvoice(unit, transaction))
          await recordValueAdjustment(transaction, this.storeId, { unit, valueDeltaMinor: back, meta: { reason: 'PURCHASE_INVOICE_VOID', invoiceId: id }, source: { type: 'SUPPLIER_INVOICE_VOID', id } })
        }
        const now = new Date()
        await this.invoices.update({ status: 'VOIDED', docKey: `void:${id}`, voidedBy: actorId, voidedAt: now, voidReason: text }, { where: { id }, transaction })
        await reverseEntry(port, this.storeId, {
          originalSourceType: 'SUPPLIER_INVOICE', originalSourceId: id, sourceId: `invoice-void:${id}`, accountingDate: bogotaDate(now),
          description: `Anulación de factura de proveedor #${String(invoice.number)}: ${text}`.slice(0, 300), createdBy: actorId
        })
        return await this.view(await this.locked(id, transaction), transaction)
      } catch (error) { return translate(error) }
    })
  }

  async get (id: string): Promise<SupplierInvoiceView | null> {
    return await this.unit.read(async (_port, transaction) => {
      const row = await this.invoices.findOne({ attributes: INVOICE_ATTRIBUTES, where: { id, idStore: this.storeId }, raw: true, transaction }) as unknown as Row | null
      return row ? await this.view(row, transaction) : null
    })
  }

  async list (filter: { status?: string | null, thirdPartyId?: string | null, onlyOpen?: boolean | null, limit?: number | null, offset?: number | null }): Promise<{ items: SupplierInvoiceView[], total: number }> {
    return await this.unit.read(async (_port, transaction) => {
      const where: WhereOptions = { idStore: this.storeId }
      if (filter.status) Object.assign(where, { status: filter.status })
      if (filter.thirdPartyId) Object.assign(where, { thirdPartyId: filter.thirdPartyId })
      const { rows, count } = await this.invoices.findAndCountAll({
        attributes: INVOICE_ATTRIBUTES, where, order: [['number', 'DESC']], limit: Math.min(Math.max(filter.limit ?? 50, 1), 200), offset: Math.max(filter.offset ?? 0, 0), raw: true, transaction
      }) as unknown as { rows: Row[], count: number }
      const items: SupplierInvoiceView[] = []
      for (const row of rows) items.push(await this.view(row, transaction))
      return { items: filter.onlyOpen ? items.filter(item => item.status === 'POSTED' && item.balance !== '0.00') : items, total: Number(count) }
    })
  }

  /** Líneas de recepción con unidades por facturar de un proveedor (para armar la factura). */
  async pendingReceiptLines (thirdPartyId: string): Promise<Array<{ receiptId: string, receiptNumber: number, receiptLineId: string, unitType: InventoryUnitType, unitId: string, unitName: string | null, pending: number, unitCost: string }>> {
    return await this.unit.read(async (_port, transaction) => {
      const receipts = await this.receipts.findAll({ attributes: ['id', 'number'], where: { idStore: this.storeId, thirdPartyId, status: 'POSTED' }, order: [['number', 'ASC']], raw: true, transaction }) as unknown as Row[]
      if (receipts.length === 0) return []
      const numbers = new Map(receipts.map(row => [String(row.id), Number(row.number)]))
      const lines = await this.receiptLines.findAll({
        attributes: ['id', 'receiptId', 'unitType', 'unitId', 'qty', 'qtyInvoiced', 'qtyReturned', 'unitCostMinor'], where: { receiptId: [...numbers.keys()] }, order: [['receiptId', 'ASC'], ['lineNo', 'ASC']], raw: true, transaction
      }) as unknown as Row[]
      const open = lines.filter(line => Number(line.qty) > Number(line.qtyInvoiced) + Number(line.qtyReturned))
      const names = await this.orders.unitNames(open.map(line => ({ unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId) })), transaction, false)
      return open.map(line => ({
        receiptId: String(line.receiptId), receiptNumber: numbers.get(String(line.receiptId)) ?? 0, receiptLineId: String(line.id),
        unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId), unitName: names.get(`${String(line.unitType)}:${String(line.unitId)}`) ?? null,
        pending: Number(line.qty) - Number(line.qtyInvoiced) - Number(line.qtyReturned), unitCost: formatMinor(big(line.unitCostMinor))
      })).sort((a, b) => a.receiptNumber - b.receiptNumber)
    })
  }

  private async view (row: Row, transaction: Transaction): Promise<SupplierInvoiceView> {
    const lines = await this.invoiceLines.findAll({ attributes: INVOICE_LINE_ATTRIBUTES, where: { invoiceId: String(row.id) }, order: [['lineNo', 'ASC']], raw: true, transaction }) as unknown as Row[]
    const names = await this.orders.unitNames(lines.map(line => ({ unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId) })), transaction, false)
    const supplier = await this.orders.requireSupplier(String(row.thirdPartyId), transaction).catch(() => null)
    const total = big(row.totalMinor)
    const paid = big(row.paidMinor)
    return {
      id: String(row.id), number: Number(row.number), thirdPartyId: String(row.thirdPartyId), supplierName: supplier?.name ?? null,
      docKind: row.docKind as SupplierDocKind, docPrefix: String(row.docPrefix ?? ''), docNumber: String(row.docNumber), cufe: (row.cufe as string | null) ?? null,
      issueDate: String(row.issueDate), dueDate: String(row.dueDate), accountingDate: String(row.accountingDate), status: row.status as 'POSTED' | 'VOIDED',
      subtotal: formatMinor(big(row.subtotalMinor)), tax: formatMinor(big(row.taxMinor)), deductible: formatMinor(big(row.deductibleMinor)),
      nonRecoverable: formatMinor(big(row.nonRecoverableMinor)), total: formatMinor(total), paid: formatMinor(paid),
      credited: formatMinor(big(row.creditedMinor)), balance: formatMinor(row.status === 'POSTED' ? total - paid - big(row.creditedMinor) : 0n), notes: (row.notes as string | null) ?? null, createdBy: String(row.createdBy),
      voidedBy: (row.voidedBy as string | null) ?? null, voidedAt: row.voidedAt == null ? null : new Date(row.voidedAt as string).toISOString(), voidReason: (row.voidReason as string | null) ?? null,
      lines: lines.map(line => ({
        id: String(line.id), lineNo: Number(line.lineNo), receiptLineId: String(line.receiptLineId), unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId),
        unitName: names.get(`${String(line.unitType)}:${String(line.unitId)}`) ?? null, qty: Number(line.qty), unitPrice: formatMinor(big(line.unitPriceMinor)),
        base: formatMinor(big(line.baseMinor)), taxCode: (line.taxCode as string | null) ?? null, destination: line.destination as Destination, tax: formatMinor(big(line.taxMinor)),
        deductible: formatMinor(big(line.deductibleMinor)), nonRecoverable: formatMinor(big(line.nonRecoverableMinor)), deductReason: line.deductReason as DeductReason,
        provisional: formatMinor(big(line.provisionalMinor)), costAdjustment: formatMinor(big(line.deltaInStockMinor)), soldAdjustment: formatMinor(big(line.deltaSoldMinor))
      }))
    }
  }
}
