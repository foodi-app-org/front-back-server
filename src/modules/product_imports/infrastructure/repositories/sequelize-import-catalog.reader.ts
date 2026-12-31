import { formatMinor, minor } from 'exact-cart-totals'
import { ConfigurationScope } from '@modules/app_configurations/domain/entities/app-configuration.entity'
import { ConfigurationEventSource } from '@modules/app_configurations/domain/entities/configuration-event.entity'
import { AppConfigurationServices } from '@modules/app_configurations/main/factories/app-configuration-services.factory'
import type { Destination, SupplierDocKind } from '@modules/purchases/domain/supplier-invoice'
import { NAME_FOLDS } from '@modules/purchases/infrastructure/repositories/sequelize-purchase-order.repository'
import { SequelizeSupplierInvoiceRepository } from '@modules/purchases/infrastructure/repositories/sequelize-supplier-invoice.repository'
import type { TaxProfile } from '@modules/taxes/domain/tax-profile'
import { loadCategoryTaxes } from '@modules/taxes/infrastructure/load-category-taxes'
import { loadTaxProfile } from '@modules/taxes/infrastructure/load-tax-profile'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'
import {
 col, fn, Op, where as sqlWhere, type WhereOptions
} from 'sequelize'

import type {
 CatalogLookup, ImportCatalogReader, ImportSettings, PurchaseTaxPreviewInput, PurchaseTaxPreviewResult
} from '../../application/product-import.service'
import { parsePercentToBasisPoints } from '../../domain/money'
import {
 type CatalogCategory, type CatalogProduct, type CatalogSupplier, type CostLayer, foldName
} from '../../domain/product-import'

type Row = Record<string, unknown>

const PRODUCT_ATTRIBUTES = ['pId', 'pName', 'pCode', 'ProBarCode', 'pState', 'stock', 'ProPrice', 'carProId', 'taxCode', 'priceIncludesTax']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Tamaño de cada conjunto de un IN: muy por debajo del límite de variables de SQLite y PostgreSQL. */
const BATCH = 500
const text = (value: unknown): string | null => (value === null || value === undefined || value === '' ? null : String(value))
const flag = (value: unknown): boolean | null => (value === null || value === undefined ? null : value === true || value === 1 || value === '1')
/** Precio de catálogo (DECIMAL con dos decimales) como decimal canónico; no pasa por aritmética de coma flotante. */
const price = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null
  try { return formatMinor(minor(typeof value === 'number' ? value.toFixed(2) : String(value), 'ProPrice')) } catch { return null }
}
const toProduct = (row: Row): CatalogProduct => ({
  id: String(row.pId), name: String(row.pName ?? ''), sku: text(row.pCode), barcode: text(row.ProBarCode), state: Number(row.pState), stock: Number(row.stock ?? 0),
  salePrice: price(row.ProPrice), categoryId: text(row.carProId), taxCode: text(row.taxCode), priceIncludesTax: flag(row.priceIncludesTax)
})
const batches = <T>(values: readonly T[]): T[][] => Array.from({ length: Math.ceil(values.length / BATCH) }, (_, index) => values.slice(index * BATCH, (index + 1) * BATCH))
/**
 * Nombre de producto plegado en SQL igual que `foldName`: `lower()` de SQLite solo convierte ASCII, por eso las
 * vocales acentuadas se pliegan aparte (mismas equivalencias que la búsqueda de productos de compras).
 */
const foldedName = () => NAME_FOLDS.reduce((expression, [from, to]) => fn('replace', expression, from, to), fn('lower', col('pName')))

/** Lecturas del catálogo del comercio para validar una importación. Solo lee; todas por conjuntos. */
export class SequelizeImportCatalogReader implements ImportCatalogReader {
  private readonly tenant: string

  constructor (private readonly storeId: string) {
    this.tenant = getTenantName(storeId)
  }

  private async products (conditions: WhereOptions[]): Promise<CatalogProduct[]> {
    if (conditions.length === 0) return []
    const rows = await models.Product.schema(this.tenant).findAll({
      attributes: PRODUCT_ATTRIBUTES, where: { idStore: this.storeId, [Op.or]: conditions }, raw: true
    }) as unknown as Row[]

    return rows.map(toProduct)
  }

  /**
   * Una consulta de productos por lote de filas (código de barras, referencia, nombre plegado o id elegido) y, si
   * el lote trae referencias de proveedor, una de vínculos más —solo si hace falta— la de los productos vinculados.
   */
  async lookup (keys: CatalogLookup): Promise<{ products: CatalogProduct[], links: Array<{ supplierId: string, supplierSku: string, productId: string }> }> {
    const conditions: WhereOptions[] = []

    for (const barcodes of batches(keys.barcodes)) conditions.push({ ProBarCode: { [Op.in]: barcodes } })
    for (const skus of batches(keys.skus)) conditions.push({ pCode: { [Op.in]: skus } })
    for (const ids of batches(keys.productIds.filter(id => UUID.test(id)))) conditions.push({ pId: { [Op.in]: ids } })
    for (const names of batches(keys.nameKeys)) conditions.push(sqlWhere(foldedName(), { [Op.in]: names }))
    const products = await this.products(conditions)
    const links: Array<{ supplierId: string, supplierSku: string, productId: string }> = []

    for (const supplierSkus of batches(keys.supplierSkus)) {
      const rows = await models.SupplierProduct.schema(this.tenant).findAll({
        attributes: ['thirdPartyId', 'unitId', 'supplierSku'],
        where: { [Op.and]: [{ idStore: this.storeId, unitType: 'PRODUCT' }, sqlWhere(fn('lower', col('supplierSku')), { [Op.in]: supplierSkus })] },
        raw: true
      }) as unknown as Row[]

      for (const row of rows) {
        const supplierSku = text(row.supplierSku)

        if (supplierSku !== null && supplierSkus.includes(foldName(supplierSku))) links.push({ supplierId: String(row.thirdPartyId), supplierSku, productId: String(row.unitId) })
      }
    }
    const known = new Set(products.map(product => product.id))
    const missing = [...new Set(links.map(link => link.productId))].filter(id => !known.has(id) && UUID.test(id))

    if (missing.length > 0) products.push(...await this.products(batches(missing).map(ids => ({ pId: { [Op.in]: ids } }))))

    return { products, links }
  }

  async layers (productIds: readonly string[]): Promise<Map<string, CostLayer>> {
    const layers = new Map<string, CostLayer>()

    for (const ids of batches([...new Set(productIds)])) {
      const rows = await models.InventoryCostLayer.schema(this.tenant).findAll({
        attributes: ['unitId', 'qtyOnHand', 'valueMinor'], where: { idStore: this.storeId, unitType: 'PRODUCT', unitId: { [Op.in]: ids } }, raw: true
      }) as unknown as Row[]

      for (const row of rows) layers.set(String(row.unitId), { qtyOnHand: Number(row.qtyOnHand ?? 0), valueMinor: row.valueMinor === null || row.valueMinor === undefined ? null : BigInt(String(row.valueMinor)) })
    }

    return layers
  }

  async categories (): Promise<CatalogCategory[]> {
    const [rows, taxes] = await Promise.all([
      models.CategoryProduct.schema(this.tenant).findAll({ attributes: ['carProId', 'pName'], raw: true }) as unknown as Promise<Row[]>,
      loadCategoryTaxes(this.storeId)
    ])

    return rows.filter(row => text(row.pName) !== null).map(row => {
      const tax = taxes.get(String(row.carProId))

      return { id: String(row.carProId), name: String(row.pName), taxCode: tax?.taxCode ?? null, activityCode: tax?.activityCode ?? null }
    })
  }

  async suppliers (): Promise<CatalogSupplier[]> {
    const rows = await models.ThirdParty.schema(this.tenant).findAll({
      attributes: ['id', 'name', 'tradeName', 'docNumber', 'status'], where: { idStore: this.storeId, isSupplier: true }, raw: true
    }) as unknown as Row[]

    return rows.map(row => ({ id: String(row.id), name: String(row.name), tradeName: text(row.tradeName), docNumber: String(row.docNumber ?? ''), active: row.status === 'ACTIVE' }))
  }

  async taxProfile (): Promise<TaxProfile> {
    return await loadTaxProfile(this.storeId)
  }

  async userName (userId: string): Promise<string | null> {
    const user = await models.User.schema('public').findOne({
      attributes: ['name'], where: { id: userId }, raw: true
    }) as unknown as { name: string | null } | null

    return user?.name?.trim().slice(0, 150) || null
  }

  /** Vista previa tributaria de compras (mismas reglas que el registro manual de la factura). */
  async purchaseTaxPreview (input: PurchaseTaxPreviewInput): Promise<PurchaseTaxPreviewResult> {
    const preview = await new SequelizeSupplierInvoiceRepository(this.storeId).taxPreview({
      thirdPartyId: input.thirdPartyId, docKind: input.docKind as SupplierDocKind, issueDate: input.issueDate,
      lines: input.lines.map(line => ({ key: line.key, qty: line.qty, unitPrice: line.unitPrice, taxCode: line.taxCode, taxAmount: line.taxAmount, destination: line.destination as Destination | null }))
    })

    return { lines: preview.lines.map(line => ({ key: line.key, issue: line.issue, destinationRequired: line.destinationRequired, base: line.base, nonRecoverable: line.nonRecoverable })) }
  }
}

const TARGET_MARGIN = { scope: ConfigurationScope.STORE, componentName: 'ProductImportSettings', key: 'targetMarginPercent' } as const

/** Margen objetivo del comercio en `app_configurations` (alcance STORE, con su historial). Sin valor = sin objetivo. */
export class StoreImportSettings implements ImportSettings {
  constructor (private readonly storeId: string) {}

  private get identity () { return { ...TARGET_MARGIN, ownerId: this.storeId } }

  async targetMarginBps (): Promise<bigint | null> {
    const found = await AppConfigurationServices.get.execute(this.identity)

    return typeof found?.value === 'string' ? parsePercentToBasisPoints(found.value) : null
  }

  async setTargetMargin (percent: string | null, actorId: string): Promise<void> {
    if (percent !== null) {
      await AppConfigurationServices.upsert.execute({ ...this.identity, value: percent, actorId, source: ConfigurationEventSource.USER })
    } else if (await AppConfigurationServices.get.execute(this.identity)) {
      await AppConfigurationServices.reset.execute(this.identity, actorId, ConfigurationEventSource.USER)
    }
  }
}
