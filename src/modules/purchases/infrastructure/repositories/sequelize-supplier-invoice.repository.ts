import { randomUUID } from 'node:crypto'

import { formatMinor, minor } from 'exact-cart-totals'
import { postEntry, reverseEntry } from '@modules/accounting/application/ledger'
import { supplierInvoiceEntry } from '@modules/accounting/domain/purchase-posting-rules'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { type CostSource, InventoryValuation, physicalStock, type UnitRef } from '@modules/inventory_valuation/application/inventory-valuation'
import { ValuationError } from '@modules/inventory_valuation/domain/valuation'
import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { InventoryMovementError, recordValueAdjustment } from '@modules/stock/infrastructure/valued-movement'
import { getTaxCategory, isTaxCode, type TaxCode } from '@modules/taxes/domain/tax-catalog'
import { isVatResponsible } from '@modules/taxes/domain/tax-profile'
import { loadTaxProfile } from '@modules/taxes/infrastructure/load-tax-profile'
import { bogotaDate, isIsoDate, profileAt, type TaxProfileFlags } from '@modules/third_parties/domain/third-party'
import { SequelizeThirdPartyModel, SequelizeThirdPartyTaxProfileModel } from '@modules/third_parties/infrastructure/db/sequelize/models/sequelize-third-party.model'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'
import {
 col, fn, literal, Op, type Transaction, where, type WhereOptions
} from 'sequelize'

import {
 previewInvoiceTax, type TaxPreview, type TaxPreviewLineInput
} from '../../application/invoice-tax-preview'
import {
 estimatedTaxMinor, type InventoryUnitType, MAX_LINES, MAX_QTY, PurchaseError, purchaseFail, sumMinor
} from '../../domain/purchase-order'
import {
  type BuyerTaxFacts, checkInvoicedTax, type DeductReason, type Destination, destinationMatters, DESTINATIONS, dueDateOf, resolvePurchaseLineTax,
  splitCostDelta, SUPPLIER_DOC_KINDS, type SupplierDocKind
} from '../../domain/supplier-invoice'
import { SequelizeGoodsReceiptLineModel, SequelizeGoodsReceiptModel } from '../db/sequelize/models/sequelize-goods-receipt.models'
import { SequelizePurchaseOrderLineModel } from '../db/sequelize/models/sequelize-purchase-order.models'
import { SequelizeSupplierInvoiceLineModel, SequelizeSupplierInvoiceModel } from '../db/sequelize/models/sequelize-supplier-invoice.models'
import {
 documentKeys, documentLabel, sameDocument, sameDocumentLabel
} from '../document-identity'
import type { PurchaseTransaction } from './purchase-transaction'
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

export type InvoiceDueState = 'OVERDUE' | 'DUE_SOON' | 'CURRENT'
export type InvoiceSortKey = 'number' | 'issueDate' | 'dueDate' | 'total' | 'balance'
const DUE_STATES: readonly InvoiceDueState[] = ['OVERDUE', 'DUE_SOON', 'CURRENT']

/** Ventana de «próximos vencimientos» (días calendario desde hoy, inclusive). */
export const DUE_SOON_DAYS = 7
const MAX_SEARCH_PARTIES = 200
const SORT_COLUMNS: Record<InvoiceSortKey, string> = { number: 'number', issueDate: 'issueDate', dueDate: 'dueDate', total: 'totalMinor', balance: 'totalMinor' }
/** Saldo abierto en centavos (mismas columnas que `toView`). Identificadores entre comillas: válido en SQLite y PostgreSQL. */
const BALANCE_SQL = '("totalMinor" - "paidMinor" - "creditedMinor")'
/** Saldo para ordenar: igual que el mostrado (anuladas = 0). Constante, sin entrada del cliente. */
const SORT_BALANCE_SQL = `(CASE WHEN "status" = 'POSTED' THEN ${BALANCE_SQL} ELSE 0 END)`
/** Ajustes de costo de la factura: deltas con signo (precio facturado menor al provisional → negativo). Mismo formato que en recepciones. */
const signedMinor = (value: bigint): string => value < 0n ? `-${formatMinor(-value)}` : formatMinor(value)

export interface SupplierInvoiceListFilter {
  purchaseOrderId?: string | null
  status?: string | null
  thirdPartyId?: string | null
  onlyOpen?: boolean | null
  /** Número interno, documento del proveedor (prefijo/número/CUFE) o proveedor (nombre, razón social, NIT). */
  search?: string | null
  dueState?: InvoiceDueState | null
  /** Fecha contable desde/hasta (AAAA-MM-DD, inclusivas): la misma fecha que agrupa la tendencia de compras. */
  accountingFrom?: string | null
  accountingTo?: string | null
  sortBy?: InvoiceSortKey | null
  sortDir?: 'ASC' | 'DESC' | null
  limit?: number | null
  offset?: number | null
}

export interface SupplierInvoiceSummary {
  asOf: string
  dueSoonDays: number
  openBalance: string
  openCount: number
  overdueBalance: string
  overdueCount: number
  dueSoonBalance: string
  dueSoonCount: number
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

  /** Misma factura del proveedor (`sameDocument`) o mismo CUFE, entre las no anuladas. El mensaje nombra con cuál choca. */
  private async assertNotDuplicate (thirdPartyId: string, header: { docPrefix: string, docNumber: string, cufe: string | null }, transaction: Transaction): Promise<void> {
    const named = (row: Row): string => `#${String(row.number)}, documento ${[row.docPrefix, row.docNumber].filter(Boolean).map(String).join(' ')} del ${String(row.issueDate)}`
    const attributes = ['number', 'docPrefix', 'docNumber', 'issueDate', 'cufe']
    const candidates = await this.invoices.findAll({
      attributes, where: { idStore: this.storeId, thirdPartyId, status: 'POSTED', [Op.and]: [sameDocumentLabel(documentLabel(header.docPrefix, header.docNumber))] }, raw: true, transaction
    }) as unknown as Array<Row & { docPrefix: string, docNumber: string, cufe: string | null }>
    const sameNumber = candidates.find(row => sameDocument(header, row))

    if (sameNumber) purchaseFail('PURCHASE_INVOICE_DUPLICATE', `Esa factura del proveedor ya está registrada (${named(sameNumber)})`)
    if (!header.cufe) return
    const sameCufe = await this.invoices.findOne({
      attributes, where: { idStore: this.storeId, status: 'POSTED', [Op.and]: [where(fn('UPPER', col('cufe')), header.cufe.toUpperCase())] }, raw: true, transaction
    }) as unknown as Row | null

    if (sameCufe) purchaseFail('PURCHASE_INVOICE_DUPLICATE', `Ese CUFE ya está registrado en otra factura (${named(sameCufe)})`)
  }

  private async registerIn (
    port: Parameters<Parameters<SequelizeCashRepository['transaction']>[0]>[0], transaction: Transaction, input: SupplierInvoiceInput,
    header: ReturnType<SequelizeSupplierInvoiceRepository['validateHeader']>, buyer: BuyerTaxFacts, key: string, hash: string, actorId: string
  ): Promise<SupplierInvoiceView> {
    // Bloqueo compartido del proveedor: su perfil tributario no se corrige mientras una factura lo está usando.
    const supplier = await this.orders.requireSupplier(input.thirdPartyId, transaction, true)

    await this.assertNotDuplicate(input.thirdPartyId, header, transaction)
    const keys = documentKeys(input.thirdPartyId, header)
    const taken = new Set((await this.invoices.findAll({ attributes: ['docKey'], where: { docKey: { [Op.in]: keys } }, raw: true, transaction }) as unknown as Row[]).map(row => String(row.docKey)))
    const docKey = keys.find(candidate => !taken.has(candidate)) ?? keys[0]
    const supplierProfile = await this.supplierProfile(input.thirdPartyId, header.issueDate, transaction)
    const issueAt = new Date(`${header.issueDate}T12:00:00-05:00`)
    // 1. Recepciones bloqueadas (orden determinista) y saldo por facturar de cada línea.
    const ids = input.lines.map(line => line.receiptLineId)

    if (new Set(ids).size !== ids.length) purchaseFail('PURCHASE_LINE_DUPLICATE', 'Una línea de recepción aparece dos veces')
    const readReceiptLines = async (): Promise<Row[]> => await this.receiptLines.findAll({
      attributes: ['id', 'receiptId', 'purchaseOrderLineId', 'unitType', 'unitId', 'qty', 'unitCostMinor', 'qtyInvoiced', 'qtyReturned'], where: { id: ids }, raw: true, transaction
    }) as unknown as Row[]
    // FV-03: la primera lectura solo ubica las recepciones. Las cantidades se leen DESPUÉS de bloquearlas: en PostgreSQL
    // (READ COMMITTED) otra factura o devolución puede confirmar entre la lectura y el bloqueo.
    const receiptIds = [...new Set((await readReceiptLines()).map(row => String(row.receiptId)))].sort()
    const headers = new Map<string, Row>()

    for (const receiptId of receiptIds) {
      const row = await this.receipts.findOne({ attributes: ['id', 'status', 'thirdPartyId'], where: { id: receiptId, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as Row

      headers.set(receiptId, row)
    }
    const byId = new Map((await readReceiptLines()).map(row => [String(row.id), row]))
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
      const chosen = line.destination ?? null

      if (chosen !== null && !DESTINATIONS.includes(chosen)) purchaseFail('PURCHASE_LINE_DESTINATION_INVALID', `Línea ${lineNo}: destinación inválida (el uso común con prorrateo aún no está habilitado)`)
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
      // Sin destinación solo se registra si no cambia el tratamiento del impuesto (entonces el valor guardado es indiferente).
      if (chosen === null && destinationMatters({ buyer, docKind: header.docKind, family, taxMinor })) {
        purchaseFail('PURCHASE_LINE_DESTINATION_REQUIRED', `Línea ${lineNo}: indica cómo vendes el producto; de eso depende si el IVA se descuenta o se suma al costo`)
      }
      const destination: Destination = chosen ?? 'TAXED'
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
        // FV-03: la orden no está bloqueada aquí (dos recepciones de la misma línea se facturan en paralelo): incremento atómico.
        await this.poLines.increment('qtyInvoiced', { by: line.qty, where: { id: String(line.receiptLine.purchaseOrderLineId) }, transaction })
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
      let layer = await valuation.lock(unit, physicalStock(stock.get(unitKey(unit))))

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
        if (big(invoice.creditedMinor) !== 0n) purchaseFail('PURCHASE_INVOICE_HAS_PAYMENTS', 'La factura tiene notas crédito y ya no se puede anular: corrige la diferencia con otra nota crédito')
        if (big(invoice.paidMinor) !== 0n) purchaseFail('PURCHASE_INVOICE_HAS_PAYMENTS', 'La factura tiene pagos: anula primero el pago en Cuentas por pagar')
        const lines = await this.invoiceLines.findAll({ attributes: INVOICE_LINE_ATTRIBUTES, where: { invoiceId: id }, raw: true, transaction }) as unknown as Row[]
        const units = [...new Map(lines.map(line => [`${String(line.unitType)}:${String(line.unitId)}`, { unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId) }])).values()].sort(byUnit)
        // FV-03: `qtyInvoiced` se lee con la recepción bloqueada (mismo orden por id que el registro de la factura).
        const located = await this.receiptLines.findAll({ attributes: ['id', 'receiptId'], where: { id: lines.map(line => String(line.receiptLineId)) }, raw: true, transaction }) as unknown as Row[]

        for (const receiptId of [...new Set(located.map(row => String(row.receiptId)))].sort()) {
          await this.receipts.findOne({ attributes: ['id'], where: { id: receiptId, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, raw: true, transaction })
        }
        for (const line of lines) {
          const receiptLine = await this.receiptLines.findOne({ attributes: ['qtyInvoiced', 'purchaseOrderLineId'], where: { id: String(line.receiptLineId) }, raw: true, transaction }) as unknown as Row

          await this.receiptLines.update({ qtyInvoiced: Number(receiptLine.qtyInvoiced) - Number(line.qty) }, { where: { id: String(line.receiptLineId) }, transaction })
          if (receiptLine.purchaseOrderLineId) {
            await this.poLines.decrement('qtyInvoiced', { by: Number(line.qty), where: { id: String(receiptLine.purchaseOrderLineId) }, transaction })
          }
        }
        const ledger = new InventoryLedger(port, this.storeId)

        await ledger.lock(units)
        const stock = await ledger.stock(units)
        const valuation = new InventoryValuation(this.storeId, transaction)

        for (const unit of units) {
          const own = lines.filter(line => line.unitType === unit.unitType && String(line.unitId) === unit.unitId)
          const layer = await valuation.lock(unit, physicalStock(stock.get(unitKey(unit))))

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

  /**
   * Listado paginado en servidor: búsqueda, estado de pago/vencimiento y orden se resuelven en SQL,
   * de modo que `total` y las páginas son coherentes. Líneas, productos y proveedores se cargan por lote (sin N+1).
   */
  async list (filter: SupplierInvoiceListFilter): Promise<{ items: SupplierInvoiceView[], total: number }> {
    return await this.unit.read(async (_port, transaction) => {
      const filterWhere = await this.listWhere(filter, transaction)
      const direction = filter.sortDir === 'ASC' ? 'ASC' : 'DESC'
      const sortBy = filter.sortBy && Object.hasOwn(SORT_COLUMNS, filter.sortBy) ? filter.sortBy : 'number'
      const primary = sortBy === 'balance' ? [literal(SORT_BALANCE_SQL), direction] : [SORT_COLUMNS[sortBy], direction]
      const { rows, count } = await this.invoices.findAndCountAll({
        attributes: INVOICE_ATTRIBUTES,
        where: filterWhere,
        order: sortBy === 'number' ? [['number', direction]] : [primary as [string, string], ['number', 'DESC']],
        limit: Math.min(Math.max(filter.limit ?? 50, 1), 200),
        offset: Math.max(filter.offset ?? 0, 0),
        raw: true,
        transaction
      }) as unknown as { rows: Row[], count: number }

      return { items: await this.views(rows, transaction), total: Number(count) }
    })
  }

  /**
   * Saldos abiertos de facturas a una fecha (acumulados, no del periodo): por pagar, vencido y por vencer en `dueSoonDays`.
   * Agregación en la base (SUM/COUNT con CASE): no carga las facturas en memoria.
   */
  async summary (asOf: string = bogotaDate(), dueSoonDays = DUE_SOON_DAYS): Promise<SupplierInvoiceSummary> {
    if (!isIsoDate(asOf)) purchaseFail('PURCHASE_REPORT_RANGE_INVALID', 'Fecha de corte AAAA-MM-DD')
    const days = Math.min(Math.max(Math.trunc(dueSoonDays), 1), 90)
    const limit = dueDateOf(asOf, days)

    return await this.unit.read(async (_port, transaction) => {
      const sql = connect()
      const from = sql.escape(asOf)
      const until = sql.escape(limit)
      const row = await this.invoices.findOne({
        attributes: [
          [fn('COUNT', col('id')), 'openCount'],
          [fn('SUM', literal(BALANCE_SQL)), 'openMinor'],
          [fn('SUM', literal(`CASE WHEN "dueDate" < ${from} THEN 1 ELSE 0 END`)), 'overdueCount'],
          [fn('SUM', literal(`CASE WHEN "dueDate" < ${from} THEN ${BALANCE_SQL} ELSE 0 END`)), 'overdueMinor'],
          [fn('SUM', literal(`CASE WHEN "dueDate" >= ${from} AND "dueDate" <= ${until} THEN 1 ELSE 0 END`)), 'dueSoonCount'],
          [fn('SUM', literal(`CASE WHEN "dueDate" >= ${from} AND "dueDate" <= ${until} THEN ${BALANCE_SQL} ELSE 0 END`)), 'dueSoonMinor']
        ],
        where: { idStore: this.storeId, status: 'POSTED', [Op.and]: [where(literal(BALANCE_SQL), Op.gt, 0)] },
        raw: true,
        transaction
      }) as unknown as Row | null

      return {
        asOf,
        dueSoonDays: days,
        openBalance: formatMinor(big(row?.openMinor)),
        openCount: Number(row?.openCount ?? 0),
        overdueBalance: formatMinor(big(row?.overdueMinor)),
        overdueCount: Number(row?.overdueCount ?? 0),
        dueSoonBalance: formatMinor(big(row?.dueSoonMinor)),
        dueSoonCount: Number(row?.dueSoonCount ?? 0)
      }
    })
  }

  /** Vista previa tributaria (sin escribir): mismas reglas y perfiles que `register`. */
  async taxPreview (input: { thirdPartyId?: string | null, docKind: SupplierDocKind, issueDate: string, lines: TaxPreviewLineInput[] }): Promise<TaxPreview> {
    if (!isIsoDate(input.issueDate)) purchaseFail('PURCHASE_INVOICE_DATE_INVALID', 'Fecha de emisión AAAA-MM-DD')
    const profile = await loadTaxProfile(this.storeId, undefined, new Date(`${input.issueDate}T12:00:00-05:00`))
    const buyer: BuyerTaxFacts = { vatResponsible: isVatResponsible(profile), activity: profile.activity, isFranchise: profile.isFranchise === true }
    const thirdPartyId = input.thirdPartyId ?? null
    let supplierVatResponsible: boolean | null = null
    let supplierIssue: string | null = null

    if (thirdPartyId) {
      try {
        supplierVatResponsible = (await this.unit.read(async (_port, transaction) => await this.supplierProfile(thirdPartyId, input.issueDate, transaction))).vatResponsible
      } catch (error) {
        // Solo el perfil ausente es un rechazo esperado del registro; cualquier otro error (BD, etc.) se propaga.
        if (!(error instanceof PurchaseError) || error.code !== 'PURCHASE_SUPPLIER_PROFILE_MISSING') throw error
        supplierIssue = error.code
      }
    }

    return previewInvoiceTax(input, { buyer, supplierVatResponsible, supplierIssue })
  }

  private async listWhere (filter: SupplierInvoiceListFilter, transaction: Transaction): Promise<WhereOptions> {
    const and: unknown[] = []
    const base: Record<string | symbol, unknown> = { idStore: this.storeId }

    if (filter.status) base.status = filter.status
    if (filter.thirdPartyId) base.thirdPartyId = filter.thirdPartyId
    if (filter.purchaseOrderId) {
      // Sin asociaciones Sequelize entre estas líneas. IN conserva una factura por documento, aunque incluya
      // varias entregas de la orden. El filtro se aplica al conteo y a la página antes de cargar las líneas.
      const db = connect()
      const generator = db.getQueryInterface().queryGenerator as unknown as { quoteTable: (table: unknown) => string }
      const store = db.escape(this.storeId)

      base.id = { [Op.in]: literal(`(
        SELECT i."invoiceId" FROM ${generator.quoteTable(this.invoiceLines.getTableName())} i
        JOIN ${generator.quoteTable(this.receiptLines.getTableName())} l ON l."id" = i."receiptLineId" AND l."idStore" = i."idStore"
        JOIN ${generator.quoteTable(this.receipts.getTableName())} r ON r."id" = l."receiptId" AND r."idStore" = l."idStore"
        WHERE i."idStore" = ${store} AND r."purchaseOrderId" = ${db.escape(filter.purchaseOrderId)}
      )`) }
    }
    const dueState = filter.dueState ?? null

    if (dueState !== null && !DUE_STATES.includes(dueState)) purchaseFail('PURCHASE_INVOICE_FILTER_INVALID', 'Filtro de vencimiento inválido')
    if (filter.onlyOpen || dueState) {
      // Saldo abierto: solo facturas registradas con total − pagado − acreditado > 0.
      base.status = 'POSTED'
      and.push(where(literal(BALANCE_SQL), Op.gt, 0))
    }
    if (dueState) {
      const asOf = bogotaDate()

      if (dueState === 'OVERDUE') base.dueDate = { [Op.lt]: asOf }
      if (dueState === 'CURRENT') base.dueDate = { [Op.gte]: asOf }
      if (dueState === 'DUE_SOON') base.dueDate = { [Op.between]: [asOf, dueDateOf(asOf, DUE_SOON_DAYS)] }
    }
    const accountingFrom = filter.accountingFrom ?? null
    const accountingTo = filter.accountingTo ?? null

    if ((accountingFrom !== null && !isIsoDate(accountingFrom)) || (accountingTo !== null && !isIsoDate(accountingTo)) || (accountingFrom && accountingTo && accountingTo < accountingFrom)) {
      purchaseFail('PURCHASE_INVOICE_FILTER_INVALID', 'Rango de fecha contable inválido')
    }
    if (accountingFrom && accountingTo) base.accountingDate = { [Op.between]: [accountingFrom, accountingTo] }
    else if (accountingFrom) base.accountingDate = { [Op.gte]: accountingFrom }
    else if (accountingTo) base.accountingDate = { [Op.lte]: accountingTo }
    const term = (filter.search ?? '').trim().slice(0, 60)

    if (term) {
      const like = connect().getDialect() === 'postgres' ? Op.iLike : Op.like
      const clean = term.replace(/[%_\\]/g, '')
      const pattern = `%${clean}%`
      const or: unknown[] = [{ docNumber: { [like]: pattern } }, { docPrefix: { [like]: pattern } }, { cufe: { [like]: pattern } }]
      // «FE-1001» o «FE1001»: prefijo y número del documento del proveedor.
      const doc = /^([A-Za-z]{1,10})[-\s]?(\d[\w-]*)$/.exec(clean)

      if (doc) or.push({ docPrefix: { [like]: doc[1] }, docNumber: { [like]: `${doc[2]}%` } })
      const internal = /^#?(\d{1,9})$/.exec(clean)

      if (internal) or.push({ number: Number(internal[1]) })
      // Proveedor por nombre, razón social o documento (lote acotado de terceros del comercio).
      const parties = await SequelizeThirdPartyModel.schema(this.schema).findAll({
        attributes: ['id'],
        where: { idStore: this.storeId, [Op.or]: [{ name: { [like]: pattern } }, { tradeName: { [like]: pattern } }, { docNumber: { [like]: pattern } }] },
        limit: MAX_SEARCH_PARTIES,
        raw: true,
        transaction
      }) as unknown as Row[]

      if (parties.length) or.push({ thirdPartyId: { [Op.in]: parties.map(party => String(party.id)) } })
      and.push({ [Op.or]: or })
    }
    if (and.length) base[Op.and] = and

    return base as WhereOptions
  }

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
    return (await this.views([row], transaction))[0]
  }

  /** Vistas por lote: una consulta de líneas, una de nombres de unidades y una de proveedores para toda la página. */
  private async views (rows: readonly Row[], transaction: Transaction): Promise<SupplierInvoiceView[]> {
    if (rows.length === 0) return []
    const invoiceIds = rows.map(row => String(row.id))
    const lines = await this.invoiceLines.findAll({ attributes: ['invoiceId', ...INVOICE_LINE_ATTRIBUTES], where: { invoiceId: { [Op.in]: invoiceIds } }, order: [['invoiceId', 'ASC'], ['lineNo', 'ASC']], raw: true, transaction }) as unknown as Row[]
    const names = await this.orders.unitNames(lines.map(line => ({ unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId) })), transaction, false)
    // Nombre del proveedor aunque esté archivado: el histórico no pierde a quién se le debe.
    const partyIds = [...new Set(rows.map(row => String(row.thirdPartyId)))]
    const parties = await SequelizeThirdPartyModel.schema(this.schema).findAll({ attributes: ['id', 'name'], where: { id: { [Op.in]: partyIds }, idStore: this.storeId }, raw: true, transaction }) as unknown as Row[]
    const supplierNames = new Map(parties.map(party => [String(party.id), String(party.name)]))
    const linesBy = new Map<string, Row[]>()

    for (const line of lines) {
      const key = String(line.invoiceId)
      const bucket = linesBy.get(key) ?? []

      bucket.push(line)
      linesBy.set(key, bucket)
    }

    return rows.map(row => this.toView(row, linesBy.get(String(row.id)) ?? [], names, supplierNames.get(String(row.thirdPartyId)) ?? null))
  }

  private toView (row: Row, lines: readonly Row[], names: Map<string, string>, supplierName: string | null): SupplierInvoiceView {
    const total = big(row.totalMinor)
    const paid = big(row.paidMinor)

    return {
      id: String(row.id), number: Number(row.number), thirdPartyId: String(row.thirdPartyId), supplierName,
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
        provisional: formatMinor(big(line.provisionalMinor)), costAdjustment: signedMinor(big(line.deltaInStockMinor)), soldAdjustment: signedMinor(big(line.deltaSoldMinor))
      }))
    }
  }
}
