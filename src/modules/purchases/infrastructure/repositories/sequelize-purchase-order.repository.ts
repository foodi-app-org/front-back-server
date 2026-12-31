import { createHash, randomUUID } from 'node:crypto'

import { formatMinor } from 'exact-cart-totals'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { SequelizeCategoryProductModel } from '@modules/category_products/infrastructure/db/sequelize/models/sequelize-model'
import { SequelizeProductExtra } from '@modules/product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import { normalizeSku } from '@modules/products/domain/services/sku.service'
import { SequelizeProductModel } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product.model'
import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { bogotaDate, isIsoDate } from '@modules/third_parties/domain/third-party'
import { SequelizeThirdPartyModel } from '@modules/third_parties/infrastructure/db/sequelize/models/sequelize-third-party.model'
import {
 foldedNameColumn, foldName, NAME_FOLDS
} from '@shared/infrastructure/db/sequelize/name-search'
import { getTenantName } from '@shared/utils/tenant.utils'
import {
 col, fn, literal, Op, type Transaction, where as sqlWhere, type WhereOptions
} from 'sequelize'
import { validate as isUuid } from 'uuid'

import {
  assertTransition,
  type InventoryUnitType,
  priceLines,
  PURCHASE_ORDER_STATUSES,
  purchaseFail,
  type PurchaseOrderInput,
  type PurchaseOrderStatus,
  sumMinor
} from '../../domain/purchase-order'
import {
  SequelizePurchaseCounterModel,
  SequelizePurchaseOrderLineModel,
  SequelizePurchaseOrderModel,
  SequelizeSupplierProductModel
} from '../db/sequelize/models/sequelize-purchase-order.models'

const ORDER_ATTRIBUTES = [
  'id', 'number', 'thirdPartyId', 'status', 'issueDate', 'expectedDate', 'notes', 'currency', 'subtotalMinor', 'taxMinor',
  'totalMinor', 'createdBy', 'approvedBy', 'approvedAt', 'closedBy', 'closedAt', 'closeReason', 'createdAt', 'updatedAt', 'requestHash'
]
const LINE_ATTRIBUTES = ['id', 'orderId', 'lineNo', 'unitType', 'unitId', 'description', 'qtyOrdered', 'qtyReceived', 'qtyInvoiced', 'unitPriceMinor', 'taxCode', 'baseMinor', 'taxMinor']
const SUPPLIER_PRODUCT_ATTRIBUTES = ['id', 'thirdPartyId', 'unitType', 'unitId', 'supplierSku', 'purchaseUnit', 'conversionFactor', 'lastCostMinor', 'preferred', 'updatedAt']

type Row = Record<string, unknown>

export interface PurchaseOrderListFilter {
  status?: string | null
  thirdPartyId?: string | null
  search?: string | null
  overdueOnly?: boolean | null
  limit?: number | null
  offset?: number | null
}

export interface PurchaseOrderSummary {
  asOf: string
  total: number
  draft: number
  approved: number
  partiallyReceived: number
  received: number
  closed: number
  cancelled: number
  overdue: number
}

const AWAITING_GOODS: PurchaseOrderStatus[] = ['APPROVED', 'PARTIALLY_RECEIVED']

export interface PurchaseOrderLineView {
  id: string
  lineNo: number
  unitType: InventoryUnitType
  unitId: string
  unitName: string | null
  description: string | null
  qtyOrdered: number
  qtyReceived: number
  qtyInvoiced: number
  unitPrice: string
  taxCode: string | null
  base: string
  tax: string
}

export interface PurchaseOrderView {
  id: string
  number: number
  thirdPartyId: string
  supplierName: string | null
  status: PurchaseOrderStatus
  issueDate: string
  expectedDate: string | null
  notes: string | null
  currency: string
  subtotal: string
  tax: string
  total: string
  createdBy: string
  approvedBy: string | null
  approvedAt: string | null
  closedBy: string | null
  closedAt: string | null
  closeReason: string | null
  createdAt: string
  updatedAt: string
  lines: PurchaseOrderLineView[]
}

export interface SupplierProductView {
  id: string
  thirdPartyId: string
  supplierName: string | null
  unitType: InventoryUnitType
  unitId: string
  unitName: string | null
  supplierSku: string | null
  purchaseUnit: string | null
  conversionFactor: number
  lastCost: string | null
  preferred: boolean
  updatedAt: string
}

export interface SupplierProductCandidate {
  id: string
  name: string
  sku: string | null
  barcode: string | null
  linked: boolean
  /** Nombre de archivo de la imagen tal como se guardó; null si no tiene. */
  image: string | null
  categoryId: string | null
  categoryName: string | null
}

export type SupplierProductSearchMode = 'NAME' | 'CODE' | 'ANY'

const CANDIDATE_PAGE_SIZE = 25

export { foldName, NAME_FOLDS }
const SUPPLIER_PRODUCT_MAX_ROWS = 500
/** Igual al tope de página de `thirdParties`. */
const SUPPLIER_COUNT_MAX_IDS = 200

/** Un NUL trunca la sentencia en SQLite y ningún carácter de control es texto de búsqueda válido. */
export const CONTROL_CHARS = /[\u0000-\u001F\u007F]/

/** [name, id] es la fase de prefijo (formato previo); ['C', name, id] es la fase de códigos exactos del modo ANY. */
const decodeCandidateCursor = (cursor: string): { name: string, id: string, codePhase: boolean } => {
  try {
    if (cursor.length > 2048) throw new Error()
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    const codePhase = Array.isArray(value) && value.length === 3 && value[0] === 'C'
    const keys: unknown = Array.isArray(value) ? (codePhase ? value.slice(1) : value) : null

    if (Array.isArray(keys) && keys.length === 2 && typeof keys[0] === 'string' && typeof keys[1] === 'string' && !keys[0].includes('\u0000') && !keys[1].includes('\u0000')) {
      return { name: keys[0], id: keys[1], codePhase }
    }
  } catch { /* Invalid cursor is a recoverable search error. */ }

  return purchaseFail('PURCHASE_PRODUCT_CURSOR_INVALID', 'Vuelve a iniciar la búsqueda de productos')
}
const big = (value: unknown): bigint => BigInt(String(value ?? '0'))
const isoOrNull = (value: unknown): string | null => (value == null ? null : new Date(value as string).toISOString())
const bool = (value: unknown): boolean => value === true || value === 1 || value === '1'

/** Huella estable de la petición: mismo contenido → mismo hash (idempotencia de `createPurchaseOrder`). */
export const requestHashOf = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/**
 * Órdenes de compra y producto-proveedor por modelos Sequelize, en la unidad de trabajo del comercio. Orden de
 * bloqueo de compras (roadmap §48.3 punto 6): OC → factura → capa de valoración → mapeos → contador del diario.
 */
export class SequelizePurchaseOrderRepository {
  private readonly schema: string

  private readonly unit: SequelizeCashRepository

  constructor (readonly storeId: string, unit?: SequelizeCashRepository) {
    this.schema = getTenantName(storeId)
    this.unit = unit ?? new SequelizeCashRepository(storeId)
  }

  private get orders () { return SequelizePurchaseOrderModel.schema(this.schema) }

  private get lines () { return SequelizePurchaseOrderLineModel.schema(this.schema) }

  private get counters () { return SequelizePurchaseCounterModel.schema(this.schema) }

  private get supplierProducts () { return SequelizeSupplierProductModel.schema(this.schema) }

  private get parties () { return SequelizeThirdPartyModel.schema(this.schema) }

  /** Siguiente consecutivo del tipo de documento, con la fila del contador bloqueada hasta el commit. */
  async nextNumber (kind: string, transaction: Transaction): Promise<number> {
    const counter = await this.counters.findOne({ attributes: ['nextNumber'], where: { idStore: this.storeId, kind }, lock: transaction.LOCK.UPDATE, transaction })

    if (!counter) {
      await this.counters.create({ idStore: this.storeId, kind, nextNumber: 2 }, { transaction })

      return 1
    }
    const number = Number(counter.get('nextNumber'))

    await this.counters.update({ nextNumber: number + 1 }, { where: { idStore: this.storeId, kind }, transaction })

    return number
  }

  /** Proveedor activo con rol proveedor; lo exige toda operación de compra. */
  async requireSupplier (thirdPartyId: string, transaction: Transaction, lockSupplier = false): Promise<{ id: string, name: string, paymentTermDays: number }> {
    const party = await this.parties.findOne({
      attributes: ['id', 'name', 'status', 'isSupplier', 'paymentTermDays'], where: { id: thirdPartyId, idStore: this.storeId },
      lock: lockSupplier ? transaction.LOCK.SHARE : undefined, raw: true, transaction
    }) as unknown as Row | null

    if (!party) return purchaseFail('PURCHASE_SUPPLIER_NOT_FOUND', 'El proveedor no existe')
    if (party.status !== 'ACTIVE' || !bool(party.isSupplier)) purchaseFail('PURCHASE_SUPPLIER_INACTIVE', 'El tercero no es un proveedor activo')

    return { id: String(party.id), name: String(party.name), paymentTermDays: Number(party.paymentTermDays ?? 0) }
  }

  /** Proveedor de una deuda ya registrada: existe en el comercio, aunque esté archivado o sin el rol. */
  async requireDebtSupplier (thirdPartyId: string, transaction: Transaction): Promise<{ id: string, name: string, active: boolean }> {
    const party = await this.parties.findOne({ attributes: ['id', 'name', 'status', 'isSupplier'], where: { id: thirdPartyId, idStore: this.storeId }, raw: true, transaction }) as unknown as Row | null

    if (!party) return purchaseFail('PURCHASE_SUPPLIER_NOT_FOUND', 'El proveedor no existe')

    return { id: String(party.id), name: String(party.name), active: party.status === 'ACTIVE' && bool(party.isSupplier) }
  }

  /** Nombres de las unidades de inventario; lanza si alguna no existe en el comercio. */
  async unitNames (units: ReadonlyArray<{ unitType: InventoryUnitType, unitId: string }>, transaction: Transaction, strict = true, activeOnly = false): Promise<Map<string, string>> {
    const names = new Map<string, string>()
    // pId es UUID en PostgreSQL; un identificador inválido se trata como producto inexistente.
    const postgres = SequelizeProductModel.sequelize?.getDialect() === 'postgres'
    const productIds = [...new Set(units.filter(unit => unit.unitType === 'PRODUCT' && (!postgres || isUuid(unit.unitId))).map(unit => unit.unitId))]
    const extraIds = [...new Set(units.filter(unit => unit.unitType === 'EXTRA').map(unit => unit.unitId))]

    if (productIds.length) {
      const where: WhereOptions = { idStore: this.storeId, pId: { [Op.in]: productIds } }

      if (activeOnly) Object.assign(where, { pState: { [Op.gt]: 0 } })
      const rows = await SequelizeProductModel.schema(this.schema).findAll({ attributes: ['pId', 'pName'], where, raw: true, transaction }) as unknown as Row[]

      for (const row of rows) names.set(`PRODUCT:${String(row.pId)}`, String(row.pName))
    }
    if (extraIds.length) {
      const where: WhereOptions = { idStore: this.storeId, exPid: { [Op.in]: extraIds } }

      if (activeOnly) Object.assign(where, { exState: { [Op.gt]: 0 } })
      const rows = await SequelizeProductExtra.schema(this.schema).findAll({ attributes: ['exPid', 'extraName'], where, raw: true, transaction }) as unknown as Row[]

      for (const row of rows) names.set(`EXTRA:${String(row.exPid)}`, String(row.extraName))
    }
    if (strict) {
      const missing = units.find(unit => !names.has(`${unit.unitType}:${unit.unitId}`))

      if (missing) purchaseFail('PURCHASE_UNIT_NOT_FOUND', activeOnly ? 'El producto no existe, está inactivo o fue archivado en este comercio' : 'Uno de los productos no existe en el comercio')
    }

    return names
  }

  private async view (order: Row, transaction: Transaction): Promise<PurchaseOrderView> {
    return (await this.views([order], transaction))[0]
  }

  private async supplierNames (rows: readonly Row[], transaction: Transaction): Promise<Map<string, string>> {
    const ids = [...new Set(rows.map(row => String(row.thirdPartyId)))]

    if (!ids.length) return new Map()
    const parties = await this.parties.findAll({
      attributes: ['id', 'name'], where: { idStore: this.storeId, id: { [Op.in]: ids } }, raw: true, transaction
    })

    return new Map(parties.map(row => [row.id, row.name]))
  }

  /** El histórico conserva los proveedores archivados y resuelve los datos relacionados por página. */
  private async views (orders: readonly Row[], transaction: Transaction): Promise<PurchaseOrderView[]> {
    if (!orders.length) return []
    const lines = await this.lines.findAll({
      attributes: LINE_ATTRIBUTES, where: { idStore: this.storeId, orderId: { [Op.in]: orders.map(order => String(order.id)) } },
      order: [['orderId', 'ASC'], ['lineNo', 'ASC']], raw: true, transaction
    })
    const names = await this.unitNames(lines.map(row => ({ unitType: row.unitType as InventoryUnitType, unitId: row.unitId })), transaction, false)
    const suppliers = await this.supplierNames(orders, transaction)
    const byOrder = new Map<string, SequelizePurchaseOrderLineModel[]>()

    for (const line of lines) {
      const bucket = byOrder.get(line.orderId) ?? []

      bucket.push(line)
      byOrder.set(line.orderId, bucket)
    }

    return orders.map(order => this.toView(order, byOrder.get(String(order.id)) ?? [], names, suppliers.get(String(order.thirdPartyId)) ?? null))
  }

  private toView (order: Row, lineRows: readonly SequelizePurchaseOrderLineModel[], names: Map<string, string>, supplierName: string | null): PurchaseOrderView {
    return {
      id: String(order.id),
      number: Number(order.number),
      thirdPartyId: String(order.thirdPartyId),
      supplierName,
      status: order.status as PurchaseOrderStatus,
      issueDate: String(order.issueDate),
      expectedDate: (order.expectedDate as string | null) ?? null,
      notes: (order.notes as string | null) ?? null,
      currency: String(order.currency),
      subtotal: formatMinor(big(order.subtotalMinor)),
      tax: formatMinor(big(order.taxMinor)),
      total: formatMinor(big(order.totalMinor)),
      createdBy: String(order.createdBy),
      approvedBy: (order.approvedBy as string | null) ?? null,
      approvedAt: isoOrNull(order.approvedAt),
      closedBy: (order.closedBy as string | null) ?? null,
      closedAt: isoOrNull(order.closedAt),
      closeReason: (order.closeReason as string | null) ?? null,
      createdAt: new Date(order.createdAt as string).toISOString(),
      updatedAt: new Date(order.updatedAt as string).toISOString(),
      lines: lineRows.map(row => ({
        id: String(row.id),
        lineNo: Number(row.lineNo),
        unitType: row.unitType as InventoryUnitType,
        unitId: String(row.unitId),
        unitName: names.get(`${String(row.unitType)}:${String(row.unitId)}`) ?? null,
        description: (row.description as string | null) ?? null,
        qtyOrdered: Number(row.qtyOrdered),
        qtyReceived: Number(row.qtyReceived),
        qtyInvoiced: Number(row.qtyInvoiced),
        unitPrice: formatMinor(big(row.unitPriceMinor)),
        taxCode: (row.taxCode as string | null) ?? null,
        base: formatMinor(big(row.baseMinor)),
        tax: formatMinor(big(row.taxMinor))
      }))
    }
  }

  private async lockedOrder (id: string, transaction: Transaction): Promise<Row> {
    const order = await this.orders.findOne({ attributes: ORDER_ATTRIBUTES, where: { id, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as Row | null

    return order ?? purchaseFail('PURCHASE_ORDER_NOT_FOUND', 'La orden de compra no existe')
  }

  private async writeLines (orderId: string, input: PurchaseOrderInput, issueDate: Date, transaction: Transaction): Promise<{ subtotal: bigint, tax: bigint }> {
    const priced = priceLines(input.lines, issueDate)

    await this.unitNames(priced, transaction)
    await this.lines.destroy({ where: { orderId }, transaction })
    await this.lines.bulkCreate(priced.map(line => ({
      id: randomUUID(), idStore: this.storeId, orderId, lineNo: line.lineNo, unitType: line.unitType, unitId: line.unitId,
      description: line.description, qtyOrdered: line.qty, qtyReceived: 0, qtyInvoiced: 0, unitPriceMinor: String(line.unitPriceMinor),
      taxCode: line.taxCode, baseMinor: String(line.baseMinor), taxMinor: String(line.taxMinor)
    })), { transaction })

    return { subtotal: sumMinor(priced.map(line => line.baseMinor)), tax: sumMinor(priced.map(line => line.taxMinor)) }
  }

  private static header (input: PurchaseOrderInput): { expectedDate: string | null, notes: string | null } {
    const expectedDate = input.expectedDate?.trim() || null

    if (expectedDate && !isIsoDate(expectedDate)) purchaseFail('PURCHASE_ORDER_DATE_INVALID', 'La fecha esperada debe ser AAAA-MM-DD')
    const notes = (input.notes ?? '').trim()

    if (notes.length > 500) purchaseFail('PURCHASE_ORDER_NOTES_TOO_LONG', 'Las notas admiten máximo 500 caracteres')

    return { expectedDate, notes: notes || null }
  }

  /** Crea una OC en borrador. Idempotente por `idempotencyKey`: mismo contenido → la misma OC; otro → conflicto. */
  async create (input: PurchaseOrderInput & { idempotencyKey: string }, actorId: string): Promise<PurchaseOrderView> {
    const key = (input.idempotencyKey ?? '').trim()

    if (key.length < 8 || key.length > 100) purchaseFail('PURCHASE_IDEMPOTENCY_KEY_INVALID', 'Falta la clave de idempotencia (8 a 100 caracteres)')
    const { idempotencyKey: _ignored, ...content } = input
    const hash = requestHashOf(content)

    return await this.unit.transaction(async (_tx, transaction) => {
      const existing = await this.orders.findOne({ attributes: ORDER_ATTRIBUTES, where: { idempotencyKey: key }, raw: true, transaction }) as unknown as Row | null

      if (existing) {
        if (existing.requestHash !== hash) purchaseFail('PURCHASE_IDEMPOTENCY_CONFLICT', 'La clave ya se usó con otro contenido')

        return await this.view(existing, transaction)
      }
      await this.requireSupplier(input.thirdPartyId, transaction)
      const header = SequelizePurchaseOrderRepository.header(input)
      const now = new Date()
      const id = randomUUID()
      const number = await this.nextNumber('PURCHASE_ORDER', transaction)

      await this.orders.create({
        id, idStore: this.storeId, number, thirdPartyId: input.thirdPartyId, status: 'DRAFT', issueDate: bogotaDate(now), ...header,
        currency: 'COP', subtotalMinor: '0', taxMinor: '0', totalMinor: '0', idempotencyKey: key, requestHash: hash, createdBy: actorId, createdAt: now, updatedAt: now
      }, { transaction })
      const totals = await this.writeLines(id, input, now, transaction)

      await this.orders.update({ subtotalMinor: String(totals.subtotal), taxMinor: String(totals.tax), totalMinor: String(totals.subtotal + totals.tax) }, { where: { id }, transaction })

      return await this.view(await this.lockedOrder(id, transaction), transaction)
    })
  }

  /** Quien edita, aprueba o cierra dice qué versión vio (`updatedAt`); si otra persona la cambió después, no se pisa ni se aprueba a ciegas. */
  private static assertUnchanged (order: Row, expectedUpdatedAt: string | null | undefined): void {
    if (expectedUpdatedAt == null) return
    if (new Date(order.updatedAt as string).getTime() !== new Date(expectedUpdatedAt).getTime()) {
      purchaseFail('PURCHASE_ORDER_CHANGED', 'Otra persona cambió esta orden después de que la abriste. Vuelve a abrirla y revisa los productos y precios antes de continuar')
    }
  }

  /** Reemplaza encabezado y líneas de una OC en borrador. */
  async update (id: string, input: PurchaseOrderInput, expectedUpdatedAt?: string | null): Promise<PurchaseOrderView> {
    return await this.unit.transaction(async (_tx, transaction) => {
      const order = await this.lockedOrder(id, transaction)

      assertTransition('edit', order.status as PurchaseOrderStatus)
      SequelizePurchaseOrderRepository.assertUnchanged(order, expectedUpdatedAt)
      await this.requireSupplier(input.thirdPartyId, transaction)
      const header = SequelizePurchaseOrderRepository.header(input)
      const totals = await this.writeLines(id, input, new Date(`${String(order.issueDate)}T12:00:00-05:00`), transaction)

      await this.orders.update({
        thirdPartyId: input.thirdPartyId, ...header, subtotalMinor: String(totals.subtotal), taxMinor: String(totals.tax),
        totalMinor: String(totals.subtotal + totals.tax), updatedAt: new Date()
      }, { where: { id }, transaction })

      return await this.view(await this.lockedOrder(id, transaction), transaction)
    })
  }

  async approve (id: string, actorId: string, expectedUpdatedAt?: string | null): Promise<PurchaseOrderView> {
    return await this.unit.transaction(async (_tx, transaction) => {
      const order = await this.lockedOrder(id, transaction)

      assertTransition('approve', order.status as PurchaseOrderStatus)
      SequelizePurchaseOrderRepository.assertUnchanged(order, expectedUpdatedAt)
      await this.requireSupplier(String(order.thirdPartyId), transaction)
      const now = new Date()

      await this.orders.update({ status: 'APPROVED', approvedBy: actorId, approvedAt: now, updatedAt: now }, { where: { id }, transaction })

      return await this.view(await this.lockedOrder(id, transaction), transaction)
    })
  }

  /** Cancela (borrador o aprobada sin recibir) o cierra (recibida total o parcialmente) con motivo. */
  async finish (id: string, action: 'cancel' | 'close', reason: string, actorId: string, expectedUpdatedAt?: string | null): Promise<PurchaseOrderView> {
    const text = (reason ?? '').trim()

    if (!text || text.length > 300) purchaseFail('PURCHASE_REASON_REQUIRED', 'Indica el motivo (máximo 300 caracteres)')

    return await this.unit.transaction(async (_tx, transaction) => {
      const order = await this.lockedOrder(id, transaction)

      assertTransition(action, order.status as PurchaseOrderStatus)
      SequelizePurchaseOrderRepository.assertUnchanged(order, expectedUpdatedAt)
      const now = new Date()

      await this.orders.update({ status: action === 'cancel' ? 'CANCELLED' : 'CLOSED', closedBy: actorId, closedAt: now, closeReason: text, updatedAt: now }, { where: { id }, transaction })

      return await this.view(await this.lockedOrder(id, transaction), transaction)
    })
  }

  async get (id: string): Promise<PurchaseOrderView | null> {
    return await this.unit.read(async (_tx, transaction) => {
      const order = await this.orders.findOne({ attributes: ORDER_ATTRIBUTES, where: { id, idStore: this.storeId }, raw: true, transaction }) as unknown as Row | null

      return order ? await this.view(order, transaction) : null
    })
  }

  private orderWhere (filter: PurchaseOrderListFilter): WhereOptions {
    const conditions: WhereOptions[] = [{ idStore: this.storeId }]

    if (filter.status) {
      if (!PURCHASE_ORDER_STATUSES.includes(filter.status as PurchaseOrderStatus)) purchaseFail('PURCHASE_ORDER_FILTER_INVALID', 'Estado de orden no válido')
      conditions.push({ status: filter.status })
    }
    if (filter.thirdPartyId) conditions.push({ thirdPartyId: filter.thirdPartyId })
    if (filter.overdueOnly) conditions.push({ status: { [Op.in]: AWAITING_GOODS }, expectedDate: { [Op.lt]: bogotaDate() } })
    const search = filter.search?.trim()

    if (search) {
      if (search.length > 80 || CONTROL_CHARS.test(search)) purchaseFail('PURCHASE_ORDER_FILTER_INVALID', 'La búsqueda admite hasta 80 caracteres')
      const number = /^(?:OC\s*)?#?\s*(\d{1,9})$/i.exec(search)
      const { named } = this.nameSearch(search)

      // Sin asociación Sequelize con terceros. La subconsulta evita truncar proveedores antes de paginar.
      conditions.push({ [Op.or]: [
        ...(number ? [{ number: Number(number[1]) }] : []),
        { thirdPartyId: { [Op.in]: literal(`(${named(this.parties.getTableName(), 'id', 'name')})`) } }
      ] })
    }

    return { [Op.and]: conditions }
  }

  /** Un grupo por estado. Los retrasos son un subconjunto de las entregas pendientes, nunca otro estado. */
  async summary (filter: Pick<PurchaseOrderListFilter, 'search' | 'thirdPartyId'>): Promise<PurchaseOrderSummary> {
    return await this.unit.read(async (_tx, transaction) => {
      const asOf = bogotaDate()
      const date = this.orders.sequelize!.escape(asOf)
      const rows = await this.orders.findAll({
        attributes: [
          'status', [fn('COUNT', col('id')), 'count'],
          [fn('SUM', literal(`CASE WHEN "expectedDate" < ${date} THEN 1 ELSE 0 END`)), 'late']
        ],
        where: this.orderWhere({ search: filter.search, thirdPartyId: filter.thirdPartyId }),
        group: ['status'], raw: true, transaction
      }) as unknown as Array<{ status: PurchaseOrderStatus, count: number | string, late: number | string }>
      const counts = new Map(rows.map(row => [row.status, Number(row.count)]))

      return {
        asOf, total: rows.reduce((sum, row) => sum + Number(row.count), 0),
        draft: counts.get('DRAFT') ?? 0, approved: counts.get('APPROVED') ?? 0,
        partiallyReceived: counts.get('PARTIALLY_RECEIVED') ?? 0, received: counts.get('RECEIVED') ?? 0,
        closed: counts.get('CLOSED') ?? 0, cancelled: counts.get('CANCELLED') ?? 0,
        overdue: rows.reduce((sum, row) => sum + (AWAITING_GOODS.includes(row.status) ? Number(row.late) : 0), 0)
      }
    })
  }

  async list (filter: PurchaseOrderListFilter): Promise<{ items: PurchaseOrderView[], total: number }> {
    return await this.unit.read(async (_tx, transaction) => {
      const where = this.orderWhere(filter)
      const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200)
      const { rows, count } = await this.orders.findAndCountAll({
        attributes: ORDER_ATTRIBUTES, where, order: [['number', 'DESC']], limit, offset: Math.max(filter.offset ?? 0, 0), raw: true, transaction
      }) as unknown as { rows: Row[], count: number }

      return { items: await this.views(rows, transaction), total: Number(count) }
    })
  }

  /* ---------------- Producto-proveedor ---------------- */

  async upsertSupplierProduct (input: { thirdPartyId: string, unitType: InventoryUnitType, unitId: string, supplierSku?: string | null, purchaseUnit?: string | null, conversionFactor?: number | null, preferred?: boolean | null, createOnly?: boolean | null, expectedUpdatedAt?: string | null }): Promise<SupplierProductView> {
    const factor = input.conversionFactor ?? 1

    // R5.06: el inventario es entero; un factor no entero redondearía unidades en silencio.
    if (!Number.isInteger(factor) || factor < 1 || factor > 10_000) purchaseFail('PURCHASE_CONVERSION_INVALID', 'El factor de conversión debe ser un entero entre 1 y 10.000')

    return await this.unit.transaction(async (port, transaction) => {
      // Evita que un archivado concurrente invalide el proveedor antes de guardar el vínculo.
      await this.requireSupplier(input.thirdPartyId, transaction, true)
      await this.unitNames([input], transaction)
      // Serializa el preferido por unidad entre proveedores, también bajo concurrencia PostgreSQL.
      await new InventoryLedger(port, this.storeId).lock([input])
      const now = new Date()
      const values = {
        supplierSku: (input.supplierSku ?? '').trim().slice(0, 60) || null,
        purchaseUnit: (input.purchaseUnit ?? '').trim().slice(0, 60) || null,
        conversionFactor: factor,
        preferred: Boolean(input.preferred),
        updatedAt: now
      }
      const unit = { idStore: this.storeId, unitType: input.unitType, unitId: input.unitId }
      const existing = await this.supplierProducts.findOne({ attributes: ['id', 'updatedAt'], where: { ...unit, thirdPartyId: input.thirdPartyId }, raw: true, transaction }) as unknown as Row | null

      if (existing && input.createOnly) purchaseFail('SUPPLIER_PRODUCT_ALREADY_LINKED', 'El producto ya está vinculado al proveedor')
      // Quien edita dice qué versión vio: si otra persona la cambió o quitó el vínculo, no se pisa ni se recrea.
      if (input.expectedUpdatedAt != null && (!existing || new Date(existing.updatedAt as string).getTime() !== new Date(input.expectedUpdatedAt).getTime())) {
        purchaseFail('SUPPLIER_PRODUCT_CHANGED', 'Este producto del proveedor cambió después de que lo abriste (condiciones o última compra). Vuelve a abrirlo y revísalo antes de guardar')
      }
      // Solo un vínculo nuevo exige unidad activa: las condiciones de uno existente se pueden
      // corregir (p. ej. quitar el preferido) aunque el producto quede inactivo después.
      if (!existing) await this.unitNames([input], transaction, true, true)
      // Un solo proveedor preferido por unidad.
      if (values.preferred) await this.supplierProducts.update({ preferred: false }, { where: { ...unit, preferred: true }, transaction })
      const id = existing ? String(existing.id) : randomUUID()

      if (existing) await this.supplierProducts.update(values, { where: { id, idStore: this.storeId }, transaction })
      else await this.supplierProducts.create({ id, idStore: this.storeId, thirdPartyId: input.thirdPartyId, unitType: input.unitType, unitId: input.unitId, lastCostMinor: null, createdAt: now, ...values }, { transaction })

      return (await this.supplierProductViews({ id, idStore: this.storeId }, transaction))[0]
    })
  }

  async removeSupplierProduct (id: string): Promise<boolean> {
    return await this.unit.transaction(async (_tx, transaction) => (await this.supplierProducts.destroy({ where: { id, idStore: this.storeId }, transaction })) > 0)
  }

  async listSupplierProducts (filter: { thirdPartyId?: string | null, unitType?: InventoryUnitType | null, unitId?: string | null, unitIds?: string[] | null, search?: string | null, limit?: number | null, offset?: number | null }): Promise<{ items: SupplierProductView[], total: number }> {
    const unitIds = filter.unitIds ?? []

    if (unitIds.length > SUPPLIER_PRODUCT_MAX_ROWS) purchaseFail('SUPPLIER_PRODUCT_FILTER_INVALID', `Consulta hasta ${SUPPLIER_PRODUCT_MAX_ROWS} artículos por vez`)
    // Un identificador no distingue producto de complemento: la lista exige el tipo.
    if (unitIds.length && !filter.unitType) purchaseFail('SUPPLIER_PRODUCT_FILTER_INVALID', 'Indica el tipo de artículo para consultar varios identificadores')
    const search = (filter.search ?? '').trim()

    if (search.length > 100) purchaseFail('SUPPLIER_PRODUCT_FILTER_INVALID', 'Ingresa hasta 100 caracteres para buscar')
    if (CONTROL_CHARS.test(search)) purchaseFail('SUPPLIER_PRODUCT_FILTER_INVALID', 'La búsqueda contiene caracteres no permitidos')
    const limit = filter.limit ?? SUPPLIER_PRODUCT_MAX_ROWS
    const offset = filter.offset ?? 0

    if (!Number.isInteger(limit) || limit < 1 || limit > SUPPLIER_PRODUCT_MAX_ROWS || !Number.isInteger(offset) || offset < 0) {
      purchaseFail('SUPPLIER_PRODUCT_FILTER_INVALID', `La página debe tener entre 1 y ${SUPPLIER_PRODUCT_MAX_ROWS} filas`)
    }

    return await this.unit.read(async (_tx, transaction) => {
      const where: WhereOptions = { idStore: this.storeId }

      if (filter.thirdPartyId) Object.assign(where, { thirdPartyId: filter.thirdPartyId })
      if (unitIds.length) Object.assign(where, { unitId: { [Op.in]: unitIds } })
      if (filter.unitType) Object.assign(where, { unitType: filter.unitType })
      if (filter.unitId && !unitIds.length) Object.assign(where, { unitId: filter.unitId })
      if (search) Object.assign(where, { [Op.and]: [this.supplierProductSearch(search)] })
      const items = await this.supplierProductViews(where, transaction, limit, offset)
      const total = await this.supplierProducts.count({ where, transaction })

      return { items, total }
    })
  }

  /**
   * Artículos asociados por proveedor, para el buscador de proveedores. Una sola consulta agrupada
   * (índice `(thirdPartyId, unitType, unitId)`), acotada al comercio: sin N+1 por resultado.
   * Los proveedores sin vínculos vuelven con 0.
   */
  async countSupplierProducts (thirdPartyIds: string[]): Promise<Array<{ thirdPartyId: string, total: number }>> {
    const ids = [...new Set(thirdPartyIds.filter(id => typeof id === 'string' && id.trim() !== ''))]

    if (ids.length > SUPPLIER_COUNT_MAX_IDS) purchaseFail('SUPPLIER_PRODUCT_FILTER_INVALID', `Consulta hasta ${SUPPLIER_COUNT_MAX_IDS} proveedores por vez`)
    if (ids.length === 0) return []

    return await this.unit.read(async (_tx, transaction) => {
      const rows = await this.supplierProducts.findAll({
        attributes: ['thirdPartyId', [fn('COUNT', col('id')), 'total']],
        where: { idStore: this.storeId, thirdPartyId: { [Op.in]: ids } },
        group: ['thirdPartyId'],
        raw: true,
        transaction
      }) as unknown as Array<{ thirdPartyId: string, total: number | string }>
      const totals = new Map(rows.map(row => [String(row.thirdPartyId), Number(row.total)]))

      return ids.map(thirdPartyId => ({ thirdPartyId, total: totals.get(thirdPartyId) ?? 0 }))
    })
  }

  /** El texto se escapa por dialecto y los comodines se buscan literalmente. */
  private nameSearch (search: string) {
    const sequelize = SequelizeProductModel.sequelize

    if (!sequelize) return purchaseFail('PURCHASE_STORE_UNAVAILABLE', 'La base de datos no está disponible')
    const generator = sequelize.getQueryInterface().queryGenerator as unknown as { quoteTable: (table: unknown) => string, quoteIdentifier: (name: string) => string }
    const pattern = sequelize.escape(`%${foldName(search).replace(/[\\%_]/g, match => `\\${match}`)}%`)
    // Mismo plegado que la búsqueda de candidatos: `lower()` de SQLite solo convierte ASCII.
    const like = (column: string): string =>
      `${NAME_FOLDS.reduce((expression, [from, to]) => `replace(${expression}, ${sequelize.escape(from)}, ${sequelize.escape(to)})`, `lower(${generator.quoteIdentifier(column)})`)} LIKE ${pattern} ESCAPE '\\'`
    // unitId es VARCHAR para admitir PRODUCT y EXTRA. PostgreSQL no compara un UUID con VARCHAR.
    const named = (table: unknown, id: string, name: string): string =>
      `SELECT CAST(${generator.quoteIdentifier(id)} AS TEXT) FROM ${generator.quoteTable(table)} WHERE ${generator.quoteIdentifier('idStore')} = ${sequelize.escape(this.storeId)} AND ${like(name)}`

    return { named, pattern }
  }

  /** Coincidencia parcial sin distinguir mayúsculas ni tildes en referencia, presentación o nombre del artículo. */
  private supplierProductSearch (search: string): WhereOptions {
    const { named, pattern } = this.nameSearch(search)

    // SQL plano: el nombre vive en las tablas de productos y complementos, sin asociación Sequelize con
    // supplier_products (constraints:false). La subconsulta filtra y pagina en el servidor sin traer
    // todos los vínculos; el valor va escapado por el dialecto y no admite comodines del usuario.
    return {
      [Op.or]: [
        sqlWhere(foldedNameColumn(col('supplierSku')), { [Op.like]: literal(`${pattern} ESCAPE '\\'`) }),
        sqlWhere(foldedNameColumn(col('purchaseUnit')), { [Op.like]: literal(`${pattern} ESCAPE '\\'`) }),
        { unitType: 'PRODUCT', unitId: { [Op.in]: literal(`(${named(SequelizeProductModel.schema(this.schema).getTableName(), 'pId', 'pName')})`) } },
        { unitType: 'EXTRA', unitId: { [Op.in]: literal(`(${named(SequelizeProductExtra.schema(this.schema).getTableName(), 'exPid', 'extraName')})`) } }
      ]
    }
  }

  /**
   * Página de productos activos para agregar al proveedor.
   * - Búsqueda vacía: explora el catálogo en orden alfabético (índice pState+pName).
   * - NAME: prefijo de nombre (mínimo 2). CODE: SKU o código exacto (mínimo 1).
   * - ANY: prefijo de nombre o código exacto en una sola caja de búsqueda (mínimo 1).
   * categoryId acota a una categoría (índice carProId+pState).
   */
  async searchSupplierProductCandidates (input: { thirdPartyId: string, search: string, mode?: SupplierProductSearchMode | null, after?: string | null, categoryId?: string | null }): Promise<{ items: SupplierProductCandidate[], nextCursor: string | null }> {
    const search = input.search.trim()
    const minLength = input.mode === 'CODE' || input.mode === 'ANY' ? 1 : 2

    if (search.length > 100 || (search.length > 0 && search.length < minLength) || (search.length === 0 && input.mode === 'CODE')) {
      purchaseFail('PURCHASE_PRODUCT_SEARCH_INVALID', `Ingresa entre ${minLength} y 100 caracteres para buscar`)
    }
    if (CONTROL_CHARS.test(search)) purchaseFail('PURCHASE_PRODUCT_SEARCH_INVALID', 'La búsqueda contiene caracteres no permitidos')
    const categoryId = input.categoryId?.trim() || null

    if (categoryId && (categoryId.length > 64 || CONTROL_CHARS.test(categoryId))) purchaseFail('PURCHASE_PRODUCT_SEARCH_INVALID', 'La categoría no es válida')
    const cursor = input.after ? decodeCandidateCursor(input.after) : null

    if (cursor?.id && SequelizeProductModel.sequelize?.getDialect() === 'postgres' && !isUuid(cursor.id)) {
      purchaseFail('PURCHASE_PRODUCT_CURSOR_INVALID', 'Vuelve a iniciar la búsqueda de productos')
    }
    const prefix = foldName(search)
    // «arbol» encuentra «Árbol» y «ÁRBOL». Costo medido en scripts/bench/supplier-candidates.js.
    const productPrefix = foldedNameColumn(fn('substr', col('pName'), 1, [...prefix].length))
    // Códigos exactos usan los índices existentes. El prefijo literal de nombre
    // no admite comodines y devuelve una página sin contar todo el catálogo.
    const byCode: WhereOptions = { [Op.or]: [{ pCode: normalizeSku(search) }, { ProBarCode: search }] }
    // ANY pagina en dos fases: primero códigos exactos (índices pCode/ProBarCode) y luego el
    // prefijo sin esos códigos. Un OR entre ambos impide usar los índices y recorre el catálogo.
    const byAnyCode = input.mode === 'ANY' && search.length > 0

    if (cursor?.codePhase && !byAnyCode) purchaseFail('PURCHASE_PRODUCT_CURSOR_INVALID', 'Vuelve a iniciar la búsqueda de productos')
    // Forma segura ante NULL: NOT(pCode = X OR ProBarCode = Y) descartaría productos sin código
    // de barras. pCode es NOT NULL; ProBarCode admite NULL.
    const notCode: WhereOptions = {
      [Op.and]: [
        { pCode: { [Op.ne]: normalizeSku(search) } },
        { [Op.or]: [{ ProBarCode: null }, { ProBarCode: { [Op.ne]: search } }] }
      ]
    }
    const after = (key: { name: string, id: string } | null): WhereOptions[] => {
      if (!key) return []
      if (!key.id) return [{ pName: { [Op.gte]: key.name } }]

      return [{ pName: { [Op.gte]: key.name }, [Op.or]: [{ pName: { [Op.gt]: key.name } }, { pName: key.name, pId: { [Op.gt]: key.id } }] }]
    }
    const scope: WhereOptions[] = categoryId ? [{ carProId: categoryId }] : []
    const match: WhereOptions[] = search.length === 0 ? [] : [input.mode === 'CODE' ? byCode : sqlWhere(productPrefix, prefix)]

    if (byAnyCode) match.push(notCode)
    const encode = (key: unknown[]): string => Buffer.from(JSON.stringify(key)).toString('base64url')

    return await this.unit.read(async (_tx, transaction) => {
      await this.requireSupplier(input.thirdPartyId, transaction)
      const find = async (conditions: WhereOptions[], limit: number) => await SequelizeProductModel.schema(this.schema).findAll({
        attributes: ['pId', 'pName', 'pCode', 'ProBarCode', 'ProImage', 'carProId'],
        where: { idStore: this.storeId, pState: 1, [Op.and]: conditions },
        order: [['pName', 'ASC'], ['pId', 'ASC']],
        limit,
        raw: true,
        transaction
      })
      let page: Awaited<ReturnType<typeof find>> = []
      let nextCursor: string | null = null
      let prefixCursor = cursor?.codePhase ? null : cursor

      if (byAnyCode && (!cursor || cursor.codePhase)) {
        const codeRows = await find([byCode, ...scope, ...after(cursor)], CANDIDATE_PAGE_SIZE + 1)

        page = codeRows.slice(0, CANDIDATE_PAGE_SIZE)
        const lastCode = page.at(-1)

        if (codeRows.length > CANDIDATE_PAGE_SIZE && lastCode) nextCursor = encode(['C', lastCode.pName, lastCode.pId])
        prefixCursor = null
      }
      const slots = CANDIDATE_PAGE_SIZE - page.length

      if (!nextCursor) {
        // El prefijo empieza desde el inicio al terminar los códigos; ['', ''] lo reinicia si no cupo ninguno.
        const rows = await find([...match, ...scope, ...after(prefixCursor)], slots + 1)
        const prefixPage = rows.slice(0, slots)

        page = [...page, ...prefixPage]
        const last = prefixPage.at(-1)

        if (rows.length > slots) nextCursor = encode(last ? [last.pName, last.pId] : ['', ''])
      }
      const related = page.length === 0 ? [] : await this.supplierProducts.findAll({
        attributes: ['unitId'],
        where: { idStore: this.storeId, thirdPartyId: input.thirdPartyId, unitType: 'PRODUCT', unitId: { [Op.in]: page.map(row => row.pId) } },
        raw: true,
        transaction
      })
      const linkedIds = new Set(related.map(row => row.unitId))
      // Una consulta por página (máx. 25 ids), nunca una por producto.
      const categoryIds = [...new Set(page.map(row => row.carProId).filter((id): id is string => Boolean(id)))]
      const categories = categoryIds.length === 0 ? [] : await SequelizeCategoryProductModel.schema(this.schema).findAll({
        attributes: ['carProId', 'pName'],
        where: { idStore: this.storeId, carProId: { [Op.in]: categoryIds } },
        raw: true,
        transaction
      })
      const categoryName = new Map(categories.map(row => [row.carProId, row.pName]))
      const items = page.map(row => ({
        id: row.pId,
        name: row.pName,
        sku: row.pCode ?? null,
        barcode: row.ProBarCode ?? null,
        linked: linkedIds.has(row.pId),
        image: row.ProImage ?? null,
        categoryId: row.carProId || null,
        categoryName: (row.carProId && categoryName.get(row.carProId)) || null
      }))

      return { items, nextCursor }
    })
  }

  private async supplierProductViews (where: WhereOptions, transaction: Transaction, limit = SUPPLIER_PRODUCT_MAX_ROWS, offset = 0): Promise<SupplierProductView[]> {
    // El id desempata para que las páginas no repitan ni omitan filas.
    const rows = await this.supplierProducts.findAll({ attributes: SUPPLIER_PRODUCT_ATTRIBUTES, where, order: [['preferred', 'DESC'], ['updatedAt', 'DESC'], ['id', 'ASC']], limit, offset, raw: true, transaction }) as unknown as Row[]
    const names = await this.unitNames(rows.map(row => ({ unitType: row.unitType as InventoryUnitType, unitId: String(row.unitId) })), transaction, false)
    const partyName = await this.supplierNames(rows, transaction)

    return rows.map(row => ({
      id: String(row.id),
      thirdPartyId: String(row.thirdPartyId),
      supplierName: partyName.get(String(row.thirdPartyId)) ?? null,
      unitType: row.unitType as InventoryUnitType,
      unitId: String(row.unitId),
      unitName: names.get(`${String(row.unitType)}:${String(row.unitId)}`) ?? null,
      supplierSku: (row.supplierSku as string | null) ?? null,
      purchaseUnit: (row.purchaseUnit as string | null) ?? null,
      conversionFactor: Number(row.conversionFactor),
      lastCost: row.lastCostMinor == null ? null : formatMinor(big(row.lastCostMinor)),
      preferred: bool(row.preferred),
      updatedAt: new Date(row.updatedAt as string).toISOString()
    }))
  }
}
