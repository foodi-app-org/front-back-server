import { decimalMinor } from '@modules/cash_management/domain/services/cash-money'
import { StateProductExtra } from '@modules/product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import { StateProduct } from '@modules/products/domain/entities/products.entity'
import { money } from '@modules/status_order/application/sale-pricing-policy'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'
import { Op, type Transaction } from 'sequelize'

import type { SessionCatalog } from '../../application/table-sessions.ports'
import { failSession, fiscalKey } from '../../domain/table-session'

/** Catalog price (decimal COP, validated by the sale's own money rule) → exact minor units. */
const toMinor = (value: unknown, label: string): string => decimalMinor(String(money(value, label))).toString()

/**
 * Current catalog prices for table sessions: same models, states and money rules
 * as the sale pricing repository, so a snapshot equals what the sale will charge.
 */
export class SequelizeSessionCatalog implements SessionCatalog {
  private readonly tenant: string

  constructor (idStore: string) {
    this.tenant = getTenantName(idStore)
  }

  async product (pId: string) {
    const row = await models.Product.schema(this.tenant).findOne({ where: { pId, pState: StateProduct.ACTIVE }, raw: true }) as
      { pId: string; pName: string; ProPrice: unknown; taxCode?: unknown; priceIncludesTax?: unknown } | null

    if (!row) return null

    return {
      pId: String(row.pId), name: String(row.pName), unitPriceMinor: toMinor(row.ProPrice, `product ${pId}.ProPrice`),
      taxKey: fiscalKey(row.taxCode, row.priceIncludesTax)
    }
  }

  async extras (pId: string, selections: readonly { exPid: string; quantity: number }[]) {
    if (selections.length === 0) return []
    const requested = new Map<string, number>()

    for (const selection of selections) {
      if (requested.has(selection.exPid)) failSession('TABLE_SESSION_INVALID_INPUT', 'Extra repetido en el mismo producto')
      requested.set(selection.exPid, selection.quantity)
    }
    const rows = await models.ProductExtra.schema(this.tenant).findAll({
      where: { pId, exPid: { [Op.in]: [...requested.keys()] }, exState: StateProductExtra.ACTIVE }, raw: true
    }) as unknown as Array<{ exPid: string; extraName: string; extraPrice: unknown }>
    const found = new Map(rows.map(row => [String(row.exPid), row]))

    return [...requested].map(([exPid, quantity]) => {
      const row = found.get(exPid)

      if (!row) return failSession('TABLE_PRODUCT_UNAVAILABLE', 'Uno de los extras ya no está disponible')

      return { exPid, name: String(row.extraName), unitPriceMinor: toMinor(row.extraPrice, `extra ${exPid}.price`), quantity }
    })
  }

  /** Current extra price inside the sale transaction (used when the tab is settled). */
  async extraPriceIn (pId: string, exPid: string, transaction: Transaction): Promise<string | null> {
    const row = await models.ProductExtra.schema(this.tenant).findOne({
      where: { pId, exPid, exState: StateProductExtra.ACTIVE }, transaction, raw: true
    }) as { extraPrice: unknown } | null

    return row ? toMinor(row.extraPrice, `extra ${exPid}.price`) : null
  }

  /** Current product price inside the sale transaction (used when the tab is settled). */
  async productPriceIn (pId: string, transaction: Transaction): Promise<string | null> {
    const row = await models.Product.schema(this.tenant).findOne({ where: { pId, pState: StateProduct.ACTIVE }, transaction, raw: true }) as
      { ProPrice: unknown } | null

    return row ? toMinor(row.ProPrice, `product ${pId}.ProPrice`) : null
  }

  /** Current product fiscal category inside the sale transaction (TBL-2: re-checked when the tab is settled). */
  async productTaxKeyIn (pId: string, transaction: Transaction): Promise<string | null> {
    const row = await models.Product.schema(this.tenant).findOne({ where: { pId, pState: StateProduct.ACTIVE }, transaction, raw: true }) as
      { taxCode?: unknown; priceIncludesTax?: unknown } | null

    return row ? fiscalKey(row.taxCode, row.priceIncludesTax) : null
  }
}
