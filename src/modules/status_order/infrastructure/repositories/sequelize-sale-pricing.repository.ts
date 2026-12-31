import { literal, Op, type Transaction } from 'sequelize'
import { StateProductExtra } from '@modules/product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import { StateProduct } from '@modules/products/domain/entities/products.entity'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'

import {
 money, positiveQuantity, SaleValidationError
} from '../../application/sale-pricing-policy'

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

  /** El producto se desactivó o se borró con la cuenta abierta: nombra cuál y qué hacer. */
  private async unavailableProduct(pId: string, transaction: Transaction): Promise<string> {
    const row = await models.Product.schema(this.tenant).findOne({ attributes: ['pName'], where: { pId }, transaction, raw: true }) as unknown as { pName?: string | null } | null

    return row
      ? `«${row.pName ?? 'Un producto'}» está desactivado y no se puede cobrar. Restáuralo desde Productos eliminados o quítalo de la cuenta.`
      : 'Un producto de esta cuenta ya no existe en el catálogo. Quítalo de la cuenta para poder cobrar.'
  }

  async getProduct(pId: string, transaction: Transaction): Promise<{ unitPrice: number; name?: string; taxCode: string | null; priceIncludesTax: boolean | null; vat: unknown; category: { taxCode: string | null; eaId: string | null; activityCode: string | null } | null }> {
    const row = await models.Product.schema(this.tenant).findOne({
      where: { pId, pState: StateProduct.ACTIVE }, transaction, lock: transaction.LOCK.UPDATE
    })

    if (!row) throw new SaleValidationError(await this.unavailableProduct(pId, transaction))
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
  /** TAX-2.3: desglose por tarifa. UNIQUE (saleId, taxCode, taxKind, rate) impide duplicar en un reintento. */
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

      if (!row) throw new SaleValidationError('Un complemento de esta cuenta está eliminado o ya no pertenece al producto. Restáuralo desde la ficha del producto o quítalo de la cuenta.')

      // @ts-ignore
      return { exPid, quantity, extraName: String(row.extraName), extraPrice: money(row.extraPrice, `extra ${exPid}.price`) }
    })
  }

  /** Read the actual sold snapshots, not the live catalog, before committing. */
}
