import { col, literal, Op, type Transaction, where as sqlWhere, type WhereOptions } from 'sequelize'
import { formatMinor } from '@modules/accounting/application/accounting-queries'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { divHalfUp } from '@modules/inventory_valuation/domain/valuation'
import { SequelizeGoodsReceiptLineModel, SequelizeGoodsReceiptModel } from '@modules/purchases/infrastructure/db/sequelize/models/sequelize-goods-receipt.models'
import { SequelizePurchaseReturnModel, SequelizeSupplierCreditNoteLineModel, SequelizeSupplierCreditNoteModel } from '@modules/purchases/infrastructure/db/sequelize/models/sequelize-supplier-credit-note.models'
import { SequelizeSupplierInvoiceLineModel, SequelizeSupplierInvoiceModel } from '@modules/purchases/infrastructure/db/sequelize/models/sequelize-supplier-invoice.models'
import { SequelizeSaleRefundModel } from '@modules/sales_refunds/infrastructure/db/sequelize/models/sequelize-sale-refunds.model'
import { SequelizeThirdPartyModel } from '@modules/third_parties/infrastructure/db/sequelize/models/sequelize-third-party.model'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import {
 InventoryLotError, LOT_ORIGINS, type LotGroup, lotGroupOf, type LotOrigin
} from '../../domain/inventory-lots'
import type { InventoryUnitRef } from '../../domain/inventory-reservation'
import { describeStockMovement } from '../../domain/stock-movement'
import { SequelizeInventoryLotModel, SequelizeInventoryLotMoveModel } from '../db/sequelize/models/sequelize-inventory-lot.models'
import { SequelizeStockHistory } from '../db/sequelize/models/sequelize-stock-history.model'
import { KARDEX_TIME_SQLITE } from '../repositories/stock-history.queries'
import { InventoryLedger } from '../reservations/inventory-ledger'
import { InventoryLots, lotsReady } from './inventory-lots'

type Row = Record<string, unknown>
const text = (value: unknown): string | null => value === null || value === undefined || value === '' ? null : String(value)
const big = (value: unknown): bigint => BigInt(String(value ?? '0'))
const money = (value: bigint | null): string | null => value === null ? null : formatMinor(value)
const iso = (value: unknown): string => {
  const date = value instanceof Date ? value : new Date(String(value).includes('T') ? String(value) : String(value).replace(' ', 'T').replace(' ', ''))

  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString()
}
const LOTS_PAGE = 100
const COST_CHUNK = 500

/** PENDING: comprado sin factura completa; FINAL: ya facturado; KNOWN: declarado al entrar; UNKNOWN: nadie lo registró. */
export type LotCostStatus = 'PENDING' | 'FINAL' | 'KNOWN' | 'UNKNOWN'

export interface LotView {
  id: string
  origin: LotOrigin
  group: LotGroup
  qtyInitial: number
  qtyOnHand: number
  blockedQty: number
  blockReason: string | null
  reservedQty: number
  availableQty: number
  unitCost: string | null
  costStatus: LotCostStatus | null
  lotCode: string | null
  expiresAt: string | null
  expired: boolean
  receivedAt: string
  supplierId: string | null
  supplierName: string | null
  documentType: string | null
  documentId: string | null
  documentLabel: string | null
}

export interface MovementView {
  id: string
  kind: string
  label: string
  delta: number
  reason: string | null
  createdAt: string
  before: number
  after: number
  documentType: string | null
  documentId: string | null
  documentLabel: string | null
  saleReference: string | null
  supplierName: string | null
  userName: string | null
  unitCost: string | null
  lots: Array<{ lotId: string, origin: LotOrigin, group: LotGroup, qty: number, lotCode: string | null, receivedAt: string, supplierName: string | null }>
}

interface DocumentInfo { label: string, userId: string | null, supplierId: string | null, saleReference: string | null }

/** Lecturas de procedencia de un producto o complemento. `showCosts` lo decide el permiso de quien consulta. */
export class InventoryLotReader {
  private readonly schema: string

  constructor (private readonly storeId: string, private readonly showCosts: boolean) { this.schema = getTenantName(storeId) }

  private async read<T> (work: (port: TransactionPort, transaction: Transaction) => Promise<T>): Promise<T> {
    return await new SequelizeCashRepository(this.storeId).read(async (port, transaction) => await work(port, transaction as Transaction))
  }

  /** Lotes con unidades (y, si se pide, los agotados más recientes) con el resumen que concilia con el total. */
  async summary (unit: InventoryUnitRef, includeEmpty: boolean, today: string) {
    return await this.read(async (port, transaction) => {
      const row = (await new InventoryLedger(port, this.storeId).stock([unit])).get(`${unit.unitType}:${unit.unitId}`)

      if (!row) throw new InventoryLotError('INVENTORY_UNIT_NOT_FOUND', 'El producto no existe')
      const base = { ready: false, managed: row.managed, onHand: Math.max(0, row.onHand), own: 0, supplier: 0, other: 0, blocked: 0, reserved: 0, hasMore: false, lots: [] as LotView[] }

      if (!row.managed || !await lotsReady(this.storeId, transaction)) return base
      const attributes = ['id', 'origin', 'qtyInitial', 'qtyOnHand', 'blockedQty', 'blockReason', 'unitCostMinor', 'lotCode', 'expiresAt', 'thirdPartyId', 'sourceDocType', 'sourceDocId', 'receiptLineId', 'receivedAtMs']
      const model = SequelizeInventoryLotModel.schema(this.schema)
      const open = await model.findAll({ attributes, where: { ...unit, qtyOnHand: { [Op.gt]: 0 } }, order: [['receivedAtMs', 'ASC'], ['id', 'ASC']], raw: true, transaction }) as unknown as Row[]
      const empty = includeEmpty
        ? await model.findAll({ attributes, where: { ...unit, qtyOnHand: 0 }, order: [['receivedAtMs', 'DESC'], ['id', 'DESC']], limit: LOTS_PAGE, raw: true, transaction }) as unknown as Row[]
        : []
      const blocked = open.reduce((sum, lot) => sum + Number(lot.blockedQty), 0)
      const total = (await new InventoryLedger(port, this.storeId).reserved([unit])).get(`${unit.unitType}:${unit.unitId}`) ?? 0
      const reserved = Math.max(0, total - blocked)
      const allocated = await new InventoryLots(this.storeId, transaction).allocated('"idStore"=:store AND "status"=\'ACTIVE\' AND "unitType"=:unitType AND "unitId"=:unitId', { store: this.storeId, ...unit })
      const spread = new Map(allocated.map(item => [item.lotId, item.qty]))
      const sum = (group: LotGroup): number => open.filter(lot => lotGroupOf(lot.origin as LotOrigin) === group).reduce((acc, lot) => acc + Number(lot.qtyOnHand), 0)
      const [own, supplier] = [sum('OWN'), sum('SUPPLIER')]

      return {
        ...base, ready: true, own, supplier, blocked, reserved,
        // Unidades movidas antes de que este producto tuviera lotes: cuentan como «sin origen registrado», no se pierden.
        other: Math.max(0, base.onHand - own - supplier),
        hasMore: open.length > LOTS_PAGE,
        lots: await this.lotViews([...open.slice(0, LOTS_PAGE), ...empty], spread, today, port, transaction)
      }
    })
  }

  private async lotViews (rows: Row[], reserved: Map<string, number>, today: string, port: TransactionPort, transaction: Transaction): Promise<LotView[]> {
    const costs = this.showCosts ? await this.finalCosts(rows.map(row => text(row.receiptLineId)).filter((id): id is string => id !== null), transaction) : new Map<string, { cost: bigint, final: boolean }>()
    const suppliers = await this.supplierNames(rows.map(row => text(row.thirdPartyId)), transaction)
    const documents = await this.documents(rows.map(row => [text(row.sourceDocType), text(row.sourceDocId)]), port, transaction)

    return rows.map(row => {
      const origin = row.origin as LotOrigin
      const id = String(row.id)
      const [qtyOnHand, blockedQty, reservedQty] = [Number(row.qtyOnHand), Number(row.blockedQty), reserved.get(String(row.id)) ?? 0]
      const purchase = row.receiptLineId == null ? undefined : costs.get(String(row.receiptLineId))
      const unitCost = purchase?.cost ?? (row.unitCostMinor == null ? null : big(row.unitCostMinor))
      const document = documents.get(`${String(row.sourceDocType)}:${String(row.sourceDocId)}`)
      const expiresAt = text(row.expiresAt)

      return {
        id, origin, group: lotGroupOf(origin), qtyInitial: Number(row.qtyInitial), qtyOnHand, blockedQty, blockReason: text(row.blockReason), reservedQty,
        availableQty: expiresAt !== null && expiresAt < today ? 0 : Math.max(0, qtyOnHand - blockedQty - reservedQty),
        unitCost: this.showCosts ? money(unitCost) : null,
        costStatus: !this.showCosts ? null : unitCost === null ? 'UNKNOWN' : purchase ? (purchase.final ? 'FINAL' : 'PENDING') : 'KNOWN',
        lotCode: text(row.lotCode), expiresAt, expired: expiresAt !== null && expiresAt < today, receivedAt: new Date(Number(row.receivedAtMs)).toISOString(),
        supplierId: this.showCosts ? text(row.thirdPartyId) : null, supplierName: this.showCosts ? suppliers.get(String(row.thirdPartyId)) ?? null : null,
        documentType: text(row.sourceDocType), documentId: text(row.sourceDocId), documentLabel: document?.label ?? null
      }
    })
  }

  /**
   * Costo de cada línea recibida: lo facturado (base + impuesto no recuperable) menos las rebajas del proveedor y, por
   * lo que falta facturar, el provisional. Lo devuelto sin facturar ya no se va a facturar: no cuenta.
   * Se calcula al leer: anular o corregir una factura se refleja sin reescribir el lote ni periodos cerrados.
   */
  private async finalCosts (lineIds: string[], transaction: Transaction): Promise<Map<string, { cost: bigint, final: boolean }>> {
    const result = new Map<string, { cost: bigint, final: boolean }>()

    if (lineIds.length === 0) return result
    const lines = await SequelizeGoodsReceiptLineModel.schema(this.schema).findAll({ attributes: ['id', 'qty', 'unitCostMinor', 'qtyInvoiced', 'qtyReturned'], where: { id: lineIds }, raw: true, transaction }) as unknown as Row[]
    const invoiced = await SequelizeSupplierInvoiceLineModel.schema(this.schema).findAll({ attributes: ['id', 'invoiceId', 'receiptLineId', 'qty', 'baseMinor', 'nonRecoverableMinor'], where: { receiptLineId: lineIds }, raw: true, transaction }) as unknown as Row[]
    const posted = new Set((invoiced.length === 0
      ? []
      : await SequelizeSupplierInvoiceModel.schema(this.schema).findAll({ attributes: ['id'], where: { id: [...new Set(invoiced.map(line => String(line.invoiceId)))], status: 'POSTED' }, raw: true, transaction }) as unknown as Row[]
    ).map(invoice => String(invoice.id)))

    const billedLines = invoiced.filter(item => posted.has(String(item.invoiceId)))
    const rebates = await this.rebates(billedLines, transaction)

    for (const line of lines) {
      const own = billedLines.filter(item => String(item.receiptLineId) === String(line.id))
      const qty = own.reduce((sum, item) => sum + Number(item.qty), 0)
      const billed = own.reduce((sum, item) => sum + big(item.baseMinor) + big(item.nonRecoverableMinor) - (rebates.get(String(item.id)) ?? 0n), 0n)
      const pending = Math.max(0, Number(line.qty) - qty - Number(line.qtyReturned))
      const units = BigInt(qty + pending)

      result.set(String(line.id), { cost: units === 0n ? big(line.unitCostMinor) : divHalfUp(billed + big(line.unitCostMinor) * BigInt(pending), units), final: qty > 0 && pending === 0 })
    }

    return result
  }

  /**
   * Rebajas de precio (notas crédito sin devolución) por línea de factura. Se resta `capitalMinor` completo, lo que bajó
   * el costo de compra (base + impuesto no recuperable): `inStockMinor` es solo la parte de lo que aún había en
   * existencia, y el costo de entrada es el mismo para lo vendido y lo que queda. Cada rebaja se reparte entre las
   * unidades sin devolver en ese momento, como al contabilizarla, y se expresa sobre las facturadas (medio hacia arriba).
   */
  private async rebates (lines: Row[], transaction: Transaction): Promise<Map<string, bigint>> {
    const result = new Map<string, bigint>()

    if (lines.length === 0) return result
    const credits = await SequelizeSupplierCreditNoteLineModel.schema(this.schema).findAll({ attributes: ['creditNoteId', 'invoiceLineId', 'qty', 'capitalMinor'], where: { invoiceLineId: lines.map(line => String(line.id)) }, raw: true, transaction }) as unknown as Row[]

    if (credits.length === 0) return result
    const notes = await SequelizeSupplierCreditNoteModel.schema(this.schema).findAll({ attributes: ['id', 'number'], where: { id: [...new Set(credits.map(credit => String(credit.creditNoteId)))] }, raw: true, transaction }) as unknown as Row[]
    const numbers = new Map(notes.map(note => [String(note.id), Number(note.number)]))
    const orderOf = (credit: Row): number => numbers.get(String(credit.creditNoteId))!

    for (const line of lines) {
      const own = credits.filter(credit => String(credit.invoiceLineId) === String(line.id))
      const [qty, billed] = [Number(line.qty), big(line.baseMinor) + big(line.nonRecoverableMinor)]
      const total = own.filter(credit => Number(credit.qty) === 0).reduce((sum, rebate) => {
        const remaining = qty - own.filter(credit => orderOf(credit) < orderOf(rebate)).reduce((units, credit) => units + Number(credit.qty), 0)

        return remaining > 0 ? sum + divHalfUp(big(rebate.capitalMinor) * BigInt(qty), BigInt(remaining)) : sum
      }, 0n)

      // Una rebaja mayor que lo que costaron las unidades restantes las deja en cero, no en negativo.
      if (total > 0n) result.set(String(line.id), total < billed ? total : billed)
    }

    return result
  }

  /** Lotes de los que salió el producto en cada venta, netos de lo reintegrado. Incluye lo que salió como insumo de una receta: el movimiento no los distingue. */
  async soldLots (productId: string, refs: string[]): Promise<Map<string, Array<{ lotId: string, qty: number }>>> {
    const rows = refs.length === 0
      ? []
      : await SequelizeInventoryLotMoveModel.schema(this.schema).findAll({ attributes: ['saleRef', 'lotId', 'qty'], where: { saleRef: refs, unitType: 'PRODUCT', unitId: productId }, raw: true }) as unknown as Row[]
    const result = new Map<string, Array<{ lotId: string, qty: number }>>()

    for (const row of rows) {
      const list = result.get(String(row.saleRef)) ?? []
      const known = list.find(item => item.lotId === String(row.lotId))

      if (known) known.qty -= Number(row.qty)
      else list.push({ lotId: String(row.lotId), qty: -Number(row.qty) })
      result.set(String(row.saleRef), list)
    }

    return result
  }

  /** Procedencia y costo por unidad de cada lote; en lo comprado, el de su factura (o el provisional si falta). */
  async lotCosts (lotIds: string[]): Promise<Map<string, { origin: LotOrigin, supplierId: string | null, supplierName: string | null, unitCostMinor: bigint | null, provisional: boolean }>> {
    return await this.read(async (_port, transaction) => await this.costsOf(lotIds, transaction))
  }

  private async costsOf (lotIds: string[], transaction: Transaction): Promise<Map<string, { origin: LotOrigin, supplierId: string | null, supplierName: string | null, unitCostMinor: bigint | null, provisional: boolean }>> {
    const result = new Map<string, { origin: LotOrigin, supplierId: string | null, supplierName: string | null, unitCostMinor: bigint | null, provisional: boolean }>()

    for (let index = 0; index < lotIds.length; index += COST_CHUNK) {
      const rows = await SequelizeInventoryLotModel.schema(this.schema).findAll({
        attributes: ['id', 'origin', 'thirdPartyId', 'receiptLineId', 'unitCostMinor'], where: { id: lotIds.slice(index, index + COST_CHUNK) }, raw: true, transaction
      }) as unknown as Row[]
      const costs = await this.finalCosts(rows.map(row => text(row.receiptLineId)).filter((id): id is string => id !== null), transaction)
      const names = await this.supplierNames(rows.map(row => text(row.thirdPartyId)), transaction)

      for (const row of rows) {
        const purchase = row.receiptLineId == null ? undefined : costs.get(String(row.receiptLineId))
        const supplierId = text(row.thirdPartyId)

        result.set(String(row.id), {
          origin: row.origin as LotOrigin, supplierId, supplierName: supplierId ? names.get(supplierId) ?? null : null,
          unitCostMinor: purchase?.cost ?? (row.unitCostMinor == null ? null : big(row.unitCostMinor)), provisional: purchase !== undefined && !purchase.final
        })
      }
    }

    return result
  }

  private async supplierNames (ids: Array<string | null>, transaction: Transaction): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => id !== null))]

    if (!this.showCosts || unique.length === 0) return new Map()
    const rows = await SequelizeThirdPartyModel.schema(this.schema).findAll({ attributes: ['id', 'name', 'tradeName'], where: { id: unique }, raw: true, transaction }) as unknown as Row[]

    return new Map(rows.map(row => [String(row.id), text(row.tradeName) ?? String(row.name)]))
  }

  /** Nombre legible, autor y venta de los documentos que originaron entradas o salidas. */
  private async documents (refs: Array<[string | null, string | null]>, port: TransactionPort, transaction: Transaction): Promise<Map<string, DocumentInfo>> {
    const result = new Map<string, DocumentInfo>()
    const idsOf = (...types: string[]): string[] => [...new Set(refs.filter(([type, id]) => type !== null && id !== null && types.includes(type)).map(([, id]) => id!))]
    const put = (types: string[], id: unknown, info: DocumentInfo): void => { for (const type of types) result.set(`${type}:${String(id)}`, info) }
    const receipts = idsOf('GOODS_RECEIPT', 'GOODS_RECEIPT_REVERSAL')

    if (receipts.length > 0) {
      const rows = await SequelizeGoodsReceiptModel.schema(this.schema).findAll({ attributes: ['id', 'number', 'thirdPartyId', 'createdBy', 'reversedBy'], where: { id: receipts }, raw: true, transaction }) as unknown as Row[]

      for (const row of rows) {
        const info = { label: `Recepción ${Number(row.number)}`, supplierId: text(row.thirdPartyId), saleReference: null }

        put(['GOODS_RECEIPT'], row.id, { ...info, userId: text(row.createdBy) })
        put(['GOODS_RECEIPT_REVERSAL'], row.id, { ...info, label: `Anulación de la recepción ${Number(row.number)}`, userId: text(row.reversedBy) })
      }
    }
    const returns = idsOf('PURCHASE_RETURN')

    if (returns.length > 0) {
      const rows = await SequelizePurchaseReturnModel.schema(this.schema).findAll({ attributes: ['id', 'createdBy'], where: { id: returns }, raw: true, transaction }) as unknown as Row[]

      for (const row of rows) put(['PURCHASE_RETURN'], row.id, { label: 'Devolución al proveedor', userId: text(row.createdBy), supplierId: null, saleReference: null })
    }
    const notes = idsOf('SUPPLIER_CREDIT_NOTE')

    if (notes.length > 0) {
      const rows = await SequelizeSupplierCreditNoteModel.schema(this.schema).findAll({ attributes: ['id', 'createdBy'], where: { id: notes }, raw: true, transaction }) as unknown as Row[]

      for (const row of rows) put(['SUPPLIER_CREDIT_NOTE'], row.id, { label: 'Nota crédito del proveedor', userId: text(row.createdBy), supplierId: null, saleReference: null })
    }
    const invoices = idsOf('SUPPLIER_INVOICE')

    if (invoices.length > 0) {
      const rows = await SequelizeSupplierInvoiceModel.schema(this.schema).findAll({ attributes: ['id', 'docPrefix', 'docNumber', 'thirdPartyId', 'createdBy'], where: { id: invoices }, raw: true, transaction }) as unknown as Row[]

      for (const row of rows) put(['SUPPLIER_INVOICE'], row.id, { label: `Factura ${text(row.docPrefix) ?? ''}${String(row.docNumber)}`, userId: text(row.createdBy), supplierId: text(row.thirdPartyId), saleReference: null })
    }
    const refunds = idsOf('REFUND')

    if (refunds.length > 0) {
      const rows = await SequelizeSaleRefundModel.schema(this.schema).findAll({ attributes: ['id', 'saleReference', 'requestedBy', 'confirmedBy'], where: { id: refunds }, raw: true, transaction }) as unknown as Row[]

      for (const row of rows) put(['REFUND'], row.id, { label: `Venta ${String(row.saleReference)}`, userId: text(row.confirmedBy) ?? text(row.requestedBy), supplierId: null, saleReference: text(row.saleReference) })
    }
    const sales = idsOf('SALE')

    if (sales.length > 0) {
      for (const ref of sales) put(['SALE'], ref, { label: `Venta ${ref}`, userId: null, supplierId: null, saleReference: ref })
      // SQL plano: `sale_index` (índice de las ventas particionadas) no tiene modelo registrado.
      const rows = await port.query<Row>(`SELECT i."pCodeRef",MIN(p."actorId") AS "actorId" FROM ${port.table('sale_index')} i JOIN ${port.table('sale_payments')} p ON p."saleId"=i."saleId" AND p."direction"='COLLECTION'
        WHERE i."pCodeRef" IN (${sales.map((_, index) => `:s${index}`).join(',')}) GROUP BY i."pCodeRef"`, Object.fromEntries(sales.map((ref, index) => [`s${index}`, ref])))

      for (const row of rows) put(['SALE'], row.pCodeRef, { ...result.get(`SALE:${String(row.pCodeRef)}`)!, userId: text(row.actorId) })
    }

    return result
  }

  /**
   * Kardex detallado, del más reciente al más antiguo. El saldo se ancla en la existencia actual y retrocede con cada
   * movimiento; el cursor lo lleva, así una página no recorre todo el historial.
   */
  async movements (unit: InventoryUnitRef, first: number, cursor: string | null) {
    const from = cursor ? decodeCursor(cursor) : null

    return await this.read(async (port, transaction) => {
      const stock = (await new InventoryLedger(port, this.storeId).stock([unit])).get(`${unit.unitType}:${unit.unitId}`)

      if (!stock) throw new InventoryLotError('INVENTORY_UNIT_NOT_FOUND', 'El producto no existe')
      const kardex = SequelizeStockHistory.schema(this.schema)
      const where: WhereOptions = { pId: unit.unitId }
      const postgres = connect().getDialect() === 'postgres'
      const time = postgres ? col('createdAt') : literal(KARDEX_TIME_SQLITE)

      if (from) {
        const at = postgres ? from.at : from.at.replace('T', ' ').slice(0, 23)

        Object.assign(where, { [Op.or]: [sqlWhere(time, { [Op.lt]: at }), { [Op.and]: [sqlWhere(time, at), { id: { [Op.lt]: from.id } }] }] })
      }
      const rows = await kardex.findAll({
        attributes: ['id', 'type', 'delta', 'meta', 'createdAt', 'sourceDocType', 'sourceDocId', 'unitCostMinor'], where, order: [[time, 'DESC'], ['id', 'DESC']], limit: first + 1, raw: true, transaction
      }) as unknown as Row[]
      const page = rows.slice(0, first)
      const documents = await this.documents(page.map(row => [text(row.sourceDocType), text(row.sourceDocId)]), port, transaction)
      const lots = await this.movementLots(page.map(row => String(row.id)), transaction)
      const metaActor = (meta: unknown): string | null => {
        try { return text((typeof meta === 'string' ? JSON.parse(meta) : meta as Row | null)?.actorId) } catch { return null }
      }
      const actorOf = (row: Row): string | null => documents.get(`${String(row.sourceDocType)}:${String(row.sourceDocId)}`)?.userId ?? metaActor(row.meta)
      const users = await this.userNames(page.map(actorOf), transaction)
      const suppliers = await this.supplierNames([...documents.values()].map(document => document.supplierId), transaction)
      let balance = from ? from.balance : stock.onHand
      const items: MovementView[] = []

      for (const row of page) {
        const view = describeStockMovement(row as never)
        const after = balance

        balance -= Number(row.delta) || 0
        if (!view) continue
        const document = documents.get(`${String(row.sourceDocType)}:${String(row.sourceDocId)}`)
        // Una nota del proveedor sin unidades es una rebaja: la mercancía no volvió.
        const rebate = row.sourceDocType === 'SUPPLIER_CREDIT_NOTE' && !(Number(row.delta) || 0)
        const label = rebate ? 'Rebaja del proveedor' : DOCUMENT_LABELS[String(row.sourceDocType)] ?? view.label

        items.push({
          ...view, label, createdAt: iso(row.createdAt), before: balance, after, documentType: text(row.sourceDocType), documentId: text(row.sourceDocId), documentLabel: document?.label ?? null,
          saleReference: document?.saleReference ?? null, supplierName: this.showCosts && document?.supplierId ? suppliers.get(document.supplierId) ?? null : null,
          userName: users.get(actorOf(row) ?? '') ?? null, unitCost: this.showCosts && row.unitCostMinor != null ? money(big(row.unitCostMinor)) : null, lots: lots.get(view.id) ?? []
        })
      }
      const last = page[page.length - 1]

      return { items, nextCursor: rows.length > first && last ? encodeCursor({ at: iso(last.createdAt), id: String(last.id), balance }) : null }
    })
  }

  private async movementLots (movementIds: string[], transaction: Transaction): Promise<Map<string, MovementView['lots']>> {
    const result = new Map<string, MovementView['lots']>()

    if (movementIds.length === 0 || !await lotsReady(this.storeId, transaction)) return result
    const moves = await SequelizeInventoryLotMoveModel.schema(this.schema).findAll({ attributes: ['lotId', 'movementId', 'qty'], where: { movementId: movementIds }, order: [['atMs', 'ASC'], ['id', 'ASC']], raw: true, transaction }) as unknown as Row[]

    return await this.groupLots(moves, move => String(move.movementId), transaction)
  }

  private async groupLots (moves: Row[], keyOf: (move: Row) => string, transaction: Transaction): Promise<Map<string, MovementView['lots']>> {
    const result = new Map<string, MovementView['lots']>()

    if (moves.length === 0) return result
    const lots = await SequelizeInventoryLotModel.schema(this.schema).findAll({
      attributes: ['id', 'origin', 'lotCode', 'thirdPartyId', 'receivedAtMs'], where: { id: [...new Set(moves.map(move => String(move.lotId)))] }, raw: true, transaction
    }) as unknown as Row[]
    const byId = new Map(lots.map(lot => [String(lot.id), lot]))
    const suppliers = await this.supplierNames(lots.map(lot => text(lot.thirdPartyId)), transaction)

    for (const move of moves) {
      const lot = byId.get(String(move.lotId))

      if (!lot) continue
      const list = result.get(keyOf(move)) ?? []
      const known = list.find(item => item.lotId === String(lot.id))

      if (known) known.qty += Number(move.qty)
      else {
        const origin = lot.origin as LotOrigin

        list.push({ lotId: String(lot.id), origin, group: lotGroupOf(origin), qty: Number(move.qty), lotCode: text(lot.lotCode), receivedAt: new Date(Number(lot.receivedAtMs)).toISOString(), supplierName: suppliers.get(String(lot.thirdPartyId)) ?? null })
      }
      result.set(keyOf(move), list)
    }

    return result
  }

  private async userNames (ids: Array<string | null>, transaction: Transaction): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => id !== null))]

    if (unique.length === 0) return new Map()
    const rows = await models.User.schema('public').findAll({ attributes: ['id', 'name'], where: { id: unique }, raw: true, transaction }) as unknown as Row[]

    return new Map(rows.filter(row => text(row.name) !== null).map(row => [String(row.id), String(row.name)]))
  }

  /** De qué lotes salió cada producto de una venta, neto de lo que ya volvió. */
  async sale (saleReference: string) {
    return await this.read(async (port, transaction) => {
      if (!await lotsReady(this.storeId, transaction)) return []
      const moves = await SequelizeInventoryLotMoveModel.schema(this.schema).findAll({ attributes: ['lotId', 'unitType', 'unitId', 'qty'], where: { saleRef: saleReference }, order: [['atMs', 'ASC'], ['id', 'ASC']], raw: true, transaction }) as unknown as Row[]

      if (moves.length === 0) return []
      const key = (move: Row): string => `${String(move.unitType)}:${String(move.unitId)}`
      const lots = await this.groupLots(moves, key, transaction)
      const units = [...lots.keys()].map((value): InventoryUnitRef => ({ unitType: value.startsWith('EXTRA:') ? 'EXTRA' : 'PRODUCT', unitId: value.slice(value.indexOf(':') + 1) }))
      const names = await new InventoryLedger(port, this.storeId).stock(units)

      return units.map(unit => {
        const id = `${unit.unitType}:${unit.unitId}`

        return { ...unit, name: names.get(id)?.name ?? 'Producto retirado', lots: (lots.get(id) ?? []).map(lot => ({ ...lot, qty: -lot.qty })) }
      })
    })
  }

  /** Movimiento por origen y proveedor en un periodo. El costo es el de entrada de cada lote, no el costo contable. */
  async report (fromMs: number, toMs: number) {
    return await this.read(async (port, transaction) => {
      if (!await lotsReady(this.storeId, transaction)) return { ready: false, rows: [] }
      // SQL plano: agregación de todo el periodo en el motor, por el índice de fecha; por el modelo traería cada movimiento.
      const moves = await port.query<Row>(`SELECT l."origin",l."thirdPartyId",
          SUM(CASE WHEN m."kind"='ENTRY' THEN m."qty" ELSE 0 END) AS "entered",
          SUM(CASE WHEN m."saleRef" IS NOT NULL THEN -m."qty" ELSE 0 END) AS "sold",
          SUM(CASE WHEN m."kind" IN ('EXIT','RETURN') AND m."saleRef" IS NULL THEN -m."qty" ELSE 0 END) AS "otherOut",
          CAST(COALESCE(SUM(CASE WHEN m."saleRef" IS NOT NULL AND l."receiptLineId" IS NULL THEN -m."qty"*l."unitCostMinor" END),0) AS TEXT) AS "fixedCost",
          SUM(CASE WHEN m."saleRef" IS NOT NULL AND l."receiptLineId" IS NULL AND l."unitCostMinor" IS NULL THEN -m."qty" ELSE 0 END) AS "missing"
        FROM ${port.table('inventory_lot_moves')} m JOIN ${port.table('inventory_lots')} l ON l."id"=m."lotId"
        WHERE m."atMs" >= :from AND m."atMs" < :to AND m."kind" IN ('ENTRY','EXIT','RETURN') GROUP BY l."origin",l."thirdPartyId"`, { from: fromMs, to: toMs })
      const stock = await port.query<Row>(`SELECT "origin","thirdPartyId",SUM("qtyOnHand") AS "onHand",SUM("blockedQty") AS "blocked"
        FROM ${port.table('inventory_lots')} WHERE "qtyOnHand">0 GROUP BY "origin","thirdPartyId"`)
      // El costo se resuelve por lote con la misma regla que la ficha: una factura posterior corrige lo provisional.
      const costs = new Map<string, { minor: bigint, missing: number }>()

      if (this.showCosts) {
        // Sin recepción el costo del lote es definitivo y ya viene sumado; solo lo comprado se resuelve lote a lote.
        for (const row of moves) costs.set(`${String(row.origin)}|${text(row.thirdPartyId) ?? ''}`, { minor: big(row.fixedCost), missing: Number(row.missing) })
        const soldByLot = await port.query<Row>(`SELECT m."lotId",-SUM(m."qty") AS "sold" FROM ${port.table('inventory_lot_moves')} m JOIN ${port.table('inventory_lots')} l ON l."id"=m."lotId" AND l."receiptLineId" IS NOT NULL
          WHERE m."atMs" >= :from AND m."atMs" < :to AND m."kind" IN ('EXIT','RETURN') AND m."saleRef" IS NOT NULL GROUP BY m."lotId"`, { from: fromMs, to: toMs })
        const lots = await this.costsOf(soldByLot.map(row => String(row.lotId)), transaction)

        for (const row of soldByLot) {
          const lot = lots.get(String(row.lotId))

          if (!lot) continue
          const id = `${lot.origin}|${lot.supplierId ?? ''}`
          const total = costs.get(id) ?? { minor: 0n, missing: 0 }

          if (lot.unitCostMinor === null) total.missing += Number(row.sold)
          else total.minor += lot.unitCostMinor * BigInt(Number(row.sold))
          costs.set(id, total)
        }
      }
      const key = (row: Row): string => `${String(row.origin)}|${text(row.thirdPartyId) ?? ''}`
      const suppliers = await this.supplierNames([...moves, ...stock].map(row => text(row.thirdPartyId)), transaction)
      const keys = [...new Set([...moves, ...stock].map(key))]
      const rows = keys.map(id => {
        const move = moves.find(row => key(row) === id)
        const held = stock.find(row => key(row) === id)
        const origin = String((move ?? held)!.origin) as LotOrigin
        const supplierId = text((move ?? held)!.thirdPartyId)
        const [sold, soldWithoutCost] = [Number(move?.sold ?? 0), costs.get(id)?.missing ?? 0]

        return {
          key: id, origin, group: lotGroupOf(origin), supplierId: this.showCosts ? supplierId : null, supplierName: supplierId ? suppliers.get(supplierId) ?? null : null,
          entered: Number(move?.entered ?? 0), sold, otherOut: Number(move?.otherOut ?? 0), onHand: Number(held?.onHand ?? 0), blocked: Number(held?.blocked ?? 0),
          // Con unidades sin costo no hay total: se informa cuántas faltan en vez de sumar cero.
          soldCost: this.showCosts && soldWithoutCost === 0 && sold > 0 ? formatMinor(costs.get(id)?.minor ?? 0n) : null, soldWithoutCost
        }
      })

      return { ready: true, rows: rows.sort((a, b) => LOT_ORIGINS.indexOf(a.origin) - LOT_ORIGINS.indexOf(b.origin) || b.sold - a.sold || a.key.localeCompare(b.key)) }
    })
  }
}

const DOCUMENT_LABELS: Record<string, string> = {
  GOODS_RECEIPT: 'Compra recibida', GOODS_RECEIPT_REVERSAL: 'Recepción anulada', PURCHASE_RETURN: 'Devuelto al proveedor', SUPPLIER_CREDIT_NOTE: 'Devuelto al proveedor',
  SUPPLIER_INVOICE: 'Costo actualizado por factura', SUPPLIER_INVOICE_VOID: 'Costo actualizado por factura anulada'
}

interface Cursor { at: string, id: string, balance: number }
const encodeCursor = (cursor: Cursor): string => Buffer.from(JSON.stringify([cursor.at, cursor.id, cursor.balance])).toString('base64url')
const decodeCursor = (value: string): Cursor => {
  try {
    const [at, id, balance] = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as [string, string, number]

    if (typeof id === 'string' && Number.isSafeInteger(balance) && !Number.isNaN(Date.parse(at))) return { at, id, balance }
  } catch { /* cursor ajeno */ }
  throw new InventoryLotError('INVENTORY_CURSOR_INVALID', 'La página solicitada no es válida')
}
