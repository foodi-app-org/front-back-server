import { literal, Op, type Transaction } from 'sequelize'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
import { StateProduct } from '@modules/products/domain/entities/products.entity'
import { StateProductExtra } from '@modules/product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import type { PricingRow } from '../../application/sale-pricing'
import { money, positiveQuantity, SaleValidationError } from '../../application/sale-pricing-policy'
import { frozenTaxCategory, soldLineTax, type SoldTaxSnapshot } from '@modules/taxes/domain/sale-tax-snapshot'
import type { TaxSummaryRow } from 'exact-cart-totals'

type CatalogExtra = { exPid: string; extraName: string; extraPrice: number }
type Selection = { exPid?: unknown; quantity?: unknown }

/** All catalog and read-back queries are scoped to the authenticated tenant and sale transaction. */
export class SequelizeSalePricingRepository {
  private readonly tenant: string
  constructor(idStore: string) { this.tenant = getTenantName(idStore) }

  /**
   * Portable row lock, same mechanism as refunds: a no-op UPDATE takes the write lock on
   * Postgres and makes SQLite start the transaction as a writer. Call with sorted ids.
   */
  async lockProducts(pIds: readonly string[], transaction: Transaction): Promise<void> {
    for (const pId of pIds) {
      await models.Product.schema(this.tenant).update({ stock: literal('"stock"') } as never,
        { where: { pId }, transaction, silent: true, hooks: false, validate: false })
    }
  }

  async lockExtras(exPids: readonly string[], transaction: Transaction): Promise<void> {
    for (const exPid of exPids) {
      await models.ProductExtra.schema(this.tenant).update({ stock: literal('"stock"') } as never,
        { where: { exPid }, transaction, silent: true, hooks: false, validate: false })
    }
  }

  async getProduct(pId: string, transaction: Transaction): Promise<{ unitPrice: number; name?: string; taxCode: string | null; priceIncludesTax: boolean | null; vat: unknown; category: { taxCode: string | null; eaId: string | null; activityCode: string | null } | null }> {
    const row = await models.Product.schema(this.tenant).findOne({
      where: { pId, pState: StateProduct.ACTIVE }, transaction, lock: transaction.LOCK.UPDATE
    })
    if (!row) throw new SaleValidationError(`Active product not found: ${pId}`)
    const plain = row.get({ plain: true }) as { taxCode?: string | null; priceIncludesTax?: boolean | number | null; vat?: unknown; carProId?: string | null }
    const includes = plain.priceIncludesTax
    return {
      unitPrice: money(row.ProPrice, `product ${pId}.ProPrice`), name: row.pName ?? undefined,
      taxCode: plain.taxCode ?? null,
      priceIncludesTax: includes == null ? null : includes === true || includes === 1,
      vat: plain.vat ?? null,
      category: plain.carProId ? await this.getCategoryTax(plain.carProId, transaction) : null
    }
  }

  /** R5.01/R5.02: impuesto y actividad (CIIU por eaId) de la categoría, dentro de la transacción de la venta. */
  private async getCategoryTax(carProId: string, transaction: Transaction): Promise<{ taxCode: string | null; eaId: string | null; activityCode: string | null } | null> {
    const category = await models.CategoryProduct.schema(this.tenant).findOne({
      where: { carProId }, attributes: ['taxCode', 'eaId'], transaction, raw: true
    }) as { taxCode?: string | null; eaId?: string | null } | null
    if (!category) return null
    const eaId = category.eaId ?? null
    const activity = eaId
      ? await models.EconomicActivity.schema(MigrationFolder.Public).findOne({ where: { eaId }, attributes: ['eaCode'], transaction, raw: true }) as { eaCode?: string | null } | null
      : null
    return { taxCode: category.taxCode ?? null, eaId, activityCode: activity?.eaCode ?? null }
  }

  /** TAX-2.3: snapshot fiscal de cada línea vendida (solo ventas con impuestos). */
  async recordLineTaxes(lines: ReadonlyArray<{ soldPid: string; pCodeRef: string; snapshot: SoldTaxSnapshot }>, transaction: Transaction): Promise<void> {
    for (const { soldPid, pCodeRef, snapshot } of lines) {
      const [updated] = await models.ProductSold.schema(this.tenant).update(snapshot as never, { where: { pId: soldPid, pCodeRef }, transaction })
      if (updated !== 1) throw new Error(`Snapshot fiscal no aplicado a la línea ${soldPid}`)
    }
  }

  /** TAX-2.3: desglose por tarifa. UNIQUE (saleId, taxCode, taxKind, rate) impide duplicar en un reintento. */
  async recordSaleTaxLines(input: { saleId: string; pCodeRef: string; idStore: string; rows: ReadonlyArray<TaxSummaryRow & { eaId?: string | null }> }, transaction: Transaction): Promise<void> {
    if (!input.rows.length) return
    const createdAt = new Date()
    await models.SaleTaxLine.schema(this.tenant).bulkCreate(input.rows.map(row => {
      // R9.06: familia/tributo DIAN congelados al vender.
      const { taxFamily, taxDianCode } = frozenTaxCategory(row.code)
      return {
        idStore: input.idStore, saleId: input.saleId, pCodeRef: input.pCodeRef,
        taxCode: row.code, taxKind: row.kind, rate: row.rate, base: row.base, tax: row.tax, lineCount: row.lines, eaId: row.eaId ?? null,
        family: taxFamily, dianCode: taxDianCode, createdAt
      }
    }), { transaction })
  }

  async getExtras(pId: string, selections: readonly Selection[], transaction: Transaction): Promise<(CatalogExtra & { quantity: number })[]> {
    if (!selections.length) return []
    const requested = new Map<string, number>()
    for (const entry of selections) {
      if (typeof entry.exPid !== 'string' || !entry.exPid.trim()) throw new SaleValidationError('Missing extra identifier')
      if (requested.has(entry.exPid)) throw new SaleValidationError(`Duplicate extra: ${entry.exPid}`)
      requested.set(entry.exPid, positiveQuantity(entry.quantity, `extra ${entry.exPid}.quantity`))
    }
    const rows = await models.ProductExtra.schema(this.tenant).findAll({
      where: { pId, exPid: { [Op.in]: [...requested.keys()] }, exState: StateProductExtra.ACTIVE },
      transaction, lock: transaction.LOCK.UPDATE, order: [['exPid', 'ASC']]
    })
    const found = new Map(rows.map(row => [String(row.exPid), row]))
    return [...requested].map(([exPid, quantity]) => {
      const row = found.get(exPid)
      if (!row) throw new SaleValidationError(`Active extra ${exPid} does not belong to product ${pId}`)
      // @ts-ignore
      return { exPid, quantity, extraName: String(row.extraName), extraPrice: money(row.extraPrice, `extra ${exPid}.price`) }
    })
  }

  /** Read the actual sold snapshots, not the live catalog, before committing. */
  async readSoldRows(shoppingCartRefCode: string, pCodeRef: string, transaction: Transaction): Promise<PricingRow[]> {
    // Match the existing getAllByRefCode lookup; assertSoldRows rejects another sale sharing this ref.
    const carts = await models.ShoppingCart.schema(this.tenant).findAll({
      where: { shoppingCartRefCode }, transaction, raw: true
    })
    const ids = carts.map(row => String(row.pId))
    if (!ids.length) return []
    const sold = await models.ProductSold.schema(this.tenant).findAll({
      where: { pId: { [Op.in]: ids }, pCodeRef }, transaction, raw: true
    })
    const extras = await models.ProductExtraSold.schema(this.tenant).findAll({
      where: { pId: { [Op.in]: ids }, pCodeRef }, transaction, raw: true
    })
    // Raw models are structurally different from the application DTO. Only project required fields.
    const byId = new Map(sold.map(row => [String(row.pId), row]))
    const extrasById = new Map<string, typeof extras>()
    for (const extra of extras) {
      const id = String(extra.pId)
      const group = extrasById.get(id) ?? []
      group.push(extra); extrasById.set(id, group)
    }
    return carts.map(cart => {
      const product = byId.get(String(cart.pId))
      if (!product) throw new Error(`Missing sold product ${cart.pId}`)
      return {
        shoppingCartId: String(cart.shoppingCartId), idStore: String(cart.idStore),
        priceProduct: money(cart.priceProduct, 'sold.priceProduct'),
        cantProducts: positiveQuantity(cart.cantProducts, 'sold.cantProducts'),
        free: cart.free,
        // Snapshot fiscal persistido (no el catálogo): el motor recalcula con él.
        ...(soldLineTax(product as never) ? { tax: soldLineTax(product as never)! } : {}),
        products: {
          ProPrice: money(product.ProPrice, 'sold.ProPrice'), free: product.free,
          dataExtra: (extrasById.get(String(cart.pId)) ?? []).map(extra => ({
            // @ts-ignore
            exPid: String(extra.exPid), extraPrice: money(extra.extraPrice, 'sold.extraPrice'),
            quantity: positiveQuantity(extra.quantity, 'sold.extra.quantity')
          }))
        }
      }
    })
  }
}
