import { randomUUID } from 'node:crypto'

import { minor } from 'exact-cart-totals'
import { postEntry } from '@modules/accounting/application/ledger'
import { inventoryOpeningEntry } from '@modules/accounting/domain/purchase-posting-rules'
import type { CashRepository, TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { CategoryProductRepositoryServicesTenantFactory } from '@modules/category_products/main/factories/category_products-services.factory'
import { InventoryValuation } from '@modules/inventory_valuation/application/inventory-valuation'
import type { IProduct } from '@modules/products/domain/entities/products.entity'
import { DUPLICATE_BARCODE_MESSAGE } from '@modules/products/domain/errors/duplicate-barcode.error'
import { DUPLICATE_SKU_MESSAGE } from '@modules/products/domain/services/sku.service'
import { ProductServicesTenantFactory } from '@modules/products/main/factories/products-services.factory'
import { PurchaseError } from '@modules/purchases/domain/purchase-order'
import type { Destination, SupplierDocKind } from '@modules/purchases/domain/supplier-invoice'
import { SequelizeInventoryOpeningModel } from '@modules/purchases/infrastructure/db/sequelize/models/sequelize-goods-receipt.models'
import { requestHashOf, SequelizePurchaseOrderRepository } from '@modules/purchases/infrastructure/repositories/sequelize-purchase-order.repository'
import { directPurchase } from '@modules/purchases/main/factories/direct-purchase.factory'
import { AdjustInventoryUseCase } from '@modules/stock/application/use-cases/adjust-inventory.usecase'
import { scheduleInventoryFlush } from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { applyValuedMovement } from '@modules/stock/infrastructure/valued-movement'
import { bogotaDate } from '@modules/third_parties/domain/third-party'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'
import { Op } from 'sequelize'

import type {
 ImportWriter, NewProduct, ProductFields, PurchaseInput, PurchaseOutcome, SettleInput
} from '../../application/product-import.processor'
import {
 foldName, importFail, type RowResult
} from '../../domain/product-import'

type Row = Record<string, unknown>

/**
 * Escrituras de la importación con los casos de uso y primitivas existentes: no reimplementa reglas de producto,
 * categoría, vínculo, valoración, kardex, ajuste, compra ni asientos.
 *
 * Inventario inicial (OPENING): NO se usa `openValuation` del repositorio de recepciones porque (1) abre su propia
 * transacción y no puede ir en la de la fila, (2) valora TODAS las existencias sin costo de la unidad —no agrega
 * unidades— y (3) falla si la unidad ya está valorada. Se reutilizan sus mismas piezas dentro de UNA transacción
 * por fila: bloqueo de la unidad, capa de costo (`InventoryValuation.receive`, costo definitivo), UN movimiento de
 * kardex valorado (`applyValuedMovement`), el registro de apertura (`inventory_openings`, idempotente por la clave
 * de la fila) y SU asiento (`inventoryOpeningEntry`: Dr Inventario / Cr Apertura de inventario). Así no se duplica
 * kardex ni asiento, y si falta el mapeo contable la transacción completa se revierte (nada a medias).
 */
export class SequelizeImportWriter implements ImportWriter {
  private readonly unit: SequelizeCashRepository

  private readonly tenant: string

  private moved = false

  constructor (private readonly storeId: string) {
    this.unit = new SequelizeCashRepository(storeId)
    this.tenant = getTenantName(storeId)
  }

  async ensureCategory (name: string, actorId: string): Promise<{ id: string, created: boolean }> {
    const find = async (): Promise<string | null> => {
      const rows = await models.CategoryProduct.schema(this.tenant).findAll({ attributes: ['carProId', 'pName'], raw: true }) as unknown as Row[]
      const found = rows.find(row => foldName(String(row.pName ?? '')) === foldName(name))

      return found ? String(found.carProId) : null
    }
    const existing = await find()

    if (existing !== null) return { id: existing, created: false }
    const response = await CategoryProductRepositoryServicesTenantFactory(this.storeId).create.execute({ idStore: this.storeId, id: actorId, pName: name, pState: 1 })
    const id = response.category?.carProId ?? await find()

    if (!id) return importFail('PRODUCT_IMPORT_CATEGORY_REJECTED', `No se pudo crear la categoría «${name}»: ${response.message}`)

    return { id: String(id), created: response.success }
  }

  /** Crea el producto sin existencias (entran después, valoradas). Si el id determinista ya existe, es de esta fila. */
  async ensureProduct (product: NewProduct, actorId: string): Promise<{ created: boolean }> {
    const existing = await models.Product.schema(this.tenant).findOne({ attributes: ['pId'], where: { pId: product.id, idStore: this.storeId }, raw: true })

    if (existing) return { created: false }
    const input: IProduct = {
      pId: product.id, idStore: this.storeId, id: actorId, pName: product.name, pState: 1, stock: 0, manageStock: true,
      ...(product.barcode !== null ? { ProBarCode: product.barcode } : {}),
      ...(product.sku !== null ? { pCode: product.sku } : {}),
      ...(product.categoryId !== null ? { carProId: product.categoryId } : {}),
      // El catálogo guarda el precio como número de dos decimales: es una conversión de representación, no un cálculo.
      ...(product.salePrice !== null ? { ProPrice: Number(product.salePrice) } : {}),
      ...(product.taxCode !== null ? { taxCode: product.taxCode } : {}),
      ...(product.supplyType !== null ? { supplyType: product.supplyType } : {})
    }
    const response = await ProductServicesTenantFactory(this.storeId).create.execute(input, { actorId, source: 'BULK' })

    if (!response?.success) {
      const known = response?.message === DUPLICATE_BARCODE_MESSAGE || response?.message === DUPLICATE_SKU_MESSAGE

      return importFail('PRODUCT_IMPORT_PRODUCT_REJECTED', known && response ? response.message : 'No se pudo crear el producto.')
    }

    return { created: true }
  }

  async updateProduct (productId: string, fields: ProductFields, actor: { id: string, canEditTax: boolean }): Promise<void> {
    const response = await ProductServicesTenantFactory(this.storeId).edit.execute({
      pId: productId,
      ...(fields.name !== undefined ? { pName: fields.name } : {}),
      ...(fields.salePrice !== undefined ? { ProPrice: Number(fields.salePrice) } : {}),
      ...(fields.categoryId !== undefined ? { carProId: fields.categoryId } : {}),
      ...(fields.taxCode !== undefined ? { taxCode: fields.taxCode } : {}),
      ...(fields.barcode !== undefined ? { ProBarCode: fields.barcode } : {})
    }, { actorId: actor.id, canEditTax: actor.canEditTax })

    if (!response.success) importFail('PRODUCT_IMPORT_PRODUCT_REJECTED', response.message)
  }

  /** true si el vínculo se creó; «ya vinculado» es correcto y nunca se sobrescribe. */
  async linkSupplier (supplierId: string, productId: string, supplierSku: string | null): Promise<boolean> {
    try {
      await new SequelizePurchaseOrderRepository(this.storeId).upsertSupplierProduct({ thirdPartyId: supplierId, unitType: 'PRODUCT', unitId: productId, supplierSku, createOnly: true })

      return true
    } catch (error) {
      if (error instanceof PurchaseError && error.code === 'SUPPLIER_PRODUCT_ALREADY_LINKED') return false
      throw error
    }
  }

  /** SQL plano: los asientos no tienen modelo Sequelize; solo se cuentan. */
  private async journalEntries (port: TransactionPort, sourceIds?: readonly string[]): Promise<number> {
    const params: Record<string, unknown> = { store: this.storeId }
    const sources = (sourceIds ?? []).map((id, index) => { params[`s${index}`] = id

 return `:s${index}` })
    const [row] = await port.query<{ n: number | string }>(
      `SELECT COUNT("id") AS "n" FROM ${port.table('journal_entries')} WHERE "idStore"=:store${sourceIds ? ` AND "sourceId" IN (${sources.join(',')})` : ''}`, params)

    return Number(row?.n ?? 0)
  }

  async settle (input: SettleInput): Promise<RowResult> {
    const { row, productId, actor } = input
    const unit = { unitType: 'PRODUCT' as const, unitId: productId }
    let moved = false
    const result = await this.unit.transaction(async (port, transaction) => {
      const result: RowResult = { ...input.result }

      if (input.opening) {
        const key = `${row.operationKey}-open`
        const openings = SequelizeInventoryOpeningModel.schema(this.tenant)
        const replay = await openings.findOne({ attributes: ['id', 'units', 'valueMinor'], where: { idempotencyKey: key }, raw: true, transaction }) as unknown as Row | null

        if (replay) {
          // La entrada de esta fila ya quedó registrada (reanudación): no se repite el movimiento ni el asiento.
          result.unitsIn = Number(replay.units)
          result.inventoryValueMinor = String(replay.valueMinor)
        } else {
          const ledger = new InventoryLedger(port, this.storeId)

          await ledger.lock([unit])
          const stock = (await ledger.stock([unit])).get(`PRODUCT:${productId}`) ?? importFail('PRODUCT_IMPORT_PRODUCT_MISSING', 'El producto ya no existe en el catálogo.')
          const units = input.opening.mode === 'SET' ? input.opening.quantity - stock.onHand : input.opening.quantity

          if (units <= 0) importFail('PRODUCT_IMPORT_STOCK_CHANGED', `Las existencias cambiaron desde que se validó la fila (ahora hay ${stock.onHand}). Revisa la cantidad y vuelve a importarla.`)
          const cost = minor(input.opening.unitCost, 'unitCost')
          const value = cost * BigInt(units)
          const valuation = new InventoryValuation(this.storeId, transaction)

          await valuation.receive(await valuation.lock(unit, stock.onHand), units, value, false)
          const openingId = randomUUID()

          await applyValuedMovement(port, transaction, this.storeId, {
            unit, delta: units, type: 'RESTOCK',
            meta: { reason: 'PRODUCT_IMPORT_OPENING', importJobId: input.jobId, importRow: row.rowNumber, operationKey: row.operationKey, actorId: actor.id },
            source: { type: 'INVENTORY_VALUATION', id: openingId }, unitCostMinor: cost, valueDeltaMinor: value
          })
          await openings.create({
            id: openingId, idStore: this.storeId, idempotencyKey: key, requestHash: requestHashOf([{ ...unit, unitCost: input.opening.unitCost, units }]),
            valueMinor: String(value), units, createdBy: actor.id, createdAt: new Date()
          }, { transaction })
          const draft = inventoryOpeningEntry({ openingId, accountingDate: bogotaDate(), createdBy: actor.id, valueMinor: value, units })
          const posted = draft ? await postEntry(port, this.storeId, draft) : null

          result.unitsIn = units
          result.inventoryValueMinor = String(value)
          result.stockMovements += 1
          result.journalEntries += posted && !posted.replayed ? 1 : 0
          moved = true
        }
      }
      if (input.adjust) {
        // El caso de uso de ajuste se ejecuta DENTRO de la transacción de la fila (misma unidad de trabajo).
        const joined = { transaction: async <T>(work: (tx: TransactionPort) => Promise<T>): Promise<T> => await work(port) } as unknown as CashRepository
        const before = await this.journalEntries(port)

        await new AdjustInventoryUseCase(this.storeId, joined).execute({ unitType: 'PRODUCT', unitId: productId, targetStock: input.adjust.target, reason: input.adjust.reason }, actor)
        result.stockMovements += 1
        result.journalEntries += await this.journalEntries(port) - before
        moved = true
      }
      const now = new Date()

      await models.ProductImportRow.schema(this.tenant).update(
        { state: 'DONE', productId, error: null, result: JSON.stringify(result), processedAt: now, updatedAt: now },
        { where: { id: row.id, jobId: input.jobId, idStore: this.storeId }, transaction })

      return result
    })

    this.moved = this.moved || moved

    return result
  }

  /** UNA compra por factura: recepción + factura en la transacción de `DirectPurchase`; la misma clave repite el resultado. */
  async purchase (input: PurchaseInput): Promise<PurchaseOutcome> {
    const { document } = input
    const invoice = await directPurchase(this.storeId).execute({
      thirdPartyId: document.supplierId, docKind: document.docKind as SupplierDocKind, docPrefix: document.docPrefix, docNumber: document.docNumber,
      issueDate: document.issueDate, dueDate: document.dueDate, notes: `Importación masiva ${input.jobId}`,
      lines: input.lines.map(line => ({
        unitType: 'PRODUCT' as const, unitId: line.productId, qty: line.qty, unitPrice: line.unitPrice,
        taxCode: line.taxCode, taxAmount: line.taxAmount, destination: line.destination as Destination | null
      }))
    }, input.key, input.actorId)

    this.moved = true
    const receipt = await models.GoodsReceipt.schema(this.tenant).findOne({ attributes: ['id'], where: { idStore: this.storeId, idempotencyKey: `direct-r:${input.key}` }, raw: true }) as unknown as Row | null
    const costs = await models.SupplierInvoiceLine.schema(this.tenant).findAll({
      attributes: ['baseMinor', 'nonRecoverableMinor'], where: { idStore: this.storeId, invoiceId: invoice.id }, order: [['lineNo', 'ASC']], raw: true
    }) as unknown as Row[]

    if (costs.length !== input.lines.length) throw new Error('La factura registrada no tiene las líneas de la importación.')
    const sources = [invoice.id, ...(receipt ? [String(receipt.id)] : [])]

    return {
      invoiceId: invoice.id,
      lineCostsMinor: costs.map(line => String(BigInt(String(line.baseMinor)) + BigInt(String(line.nonRecoverableMinor)))),
      stockMovements: await models.StockHistory.schema(this.tenant).count({ where: { sourceDocId: { [Op.in]: sources } } }),
      journalEntries: await this.unit.read(async port => await this.journalEntries(port, sources))
    }
  }

  flush (): void {
    if (!this.moved) return
    this.moved = false
    scheduleInventoryFlush(this.storeId)
  }
}
