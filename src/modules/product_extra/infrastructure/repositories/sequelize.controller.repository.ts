import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { SequelizeCostLayerModel } from '@modules/inventory_valuation/infrastructure/db/sequelize/models/sequelize-cost-layer.model'
import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import { literal, Op, type Transaction } from 'sequelize'

import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { GenericService } from '../../../../shared/infrastructure/persistence'
import { ProductExtra, ProductExtraPagination } from '../../domain/entities/product-optional-extra.entity'
import { ExtraInOpenAccountsError, IProductExtraRepo } from '../../domain/repositories/product-optional-extra.repository'
import { type SequelizeProductExtra,StateProductExtra } from '../db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import { openAccountsWithExtra } from '../open-accounts-with-extra'
import { ownerProductActiveSql } from '../owner-product-active.sql'

export class SequelizeProductExtraRepository implements IProductExtraRepo {
  private readonly genericService: GenericService<SequelizeProductExtra>

  private readonly tenant: string

  constructor(tenant?: string) {
    this.tenant = tenant ?? MigrationFolder.Public
    this.genericService = new GenericService(models.ProductExtra)
  }

  async create(data: ProductExtra, transaction?: unknown): Promise<ProductExtra | null> {
    try {
      const created = await models.ProductExtra.schema(this.tenant).create({
        ...data,
        idStore: String(data.idStore),
        exState: StateProductExtra.ACTIVE
      }, { transaction: transaction as Transaction | undefined })

      return created
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async deactivateIfEmpty(id: string, allowOpenAccounts = false): Promise<ProductExtra | null> {
    const storeId = removeTenantPrefix(this.tenant)

    return await new SequelizeCashRepository(storeId).transaction(async (tx, transaction) => {
      const ledger = new InventoryLedger(tx, storeId)
      const unit = { unitType: 'EXTRA' as const, unitId: id }

      await ledger.lock([unit])
      const held = (await ledger.stock([unit])).get(`EXTRA:${id}`)
      // Con el control apagado `stock` no cuenta mercancía, pero la capa sigue valorada en 1435.
      const layer = await SequelizeCostLayerModel.schema(this.tenant).findOne({ attributes: ['valueMinor'], where: { unitType: 'EXTRA', unitId: id }, raw: true, transaction }) as { valueMinor: unknown } | null

      if ((held?.managed && held.onHand > 0) || BigInt(String(layer?.valueMinor ?? 0)) > BigInt(0)) return null
      if (!allowOpenAccounts) {
        const { tabs, orders } = await openAccountsWithExtra(tx, storeId, id)

        if (tabs + orders > 0) throw new ExtraInOpenAccountsError(tabs, orders)
      }
      const row = await models.ProductExtra.schema(this.tenant).findOne({ where: { exPid: id }, transaction })

      return row ? await row.update({ updatedAt: new Date(), exState: StateProductExtra.INACTIVE }, { transaction }) : null
    })
  }

  async getDeletedByProductId(id: string): Promise<ProductExtra[] | null> {
    try {
      return await models.ProductExtra.schema(this.tenant).findAll({
        where: { pId: id, exState: StateProductExtra.INACTIVE },
        order: [['updatedAt', 'DESC']]
      })
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async getAllByProductId(id: string): Promise<ProductExtra[] | null> {
    try {
      const extras = await models.ProductExtra.schema(this.tenant).findAll({
        where: {
          pId: id,
          exState: StateProductExtra.ACTIVE
        }
      })

      return extras
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  /**
   * Devuelve todos los complementos (extras) ACTIVOS de la tienda que se
   * manejan por inventario y tienen existencias (`manageStock = true` y
   * `stock > 0`). Es la misma regla que usa el KPI "Unidades en inventario"
   * (ver `findTotalProductsInStock` en el módulo stock), por lo que esta
   * consulta es el detalle navegable de ese indicador para complementos.
   *
   * No recibe `pId`: a diferencia de `getAllByProductId`, lista TODO el
   * catálogo de la tienda, que es justo lo que la vista de inventario necesita.
   */
  async getAllInStockByStore(): Promise<ProductExtra[] | null> {
    try {
      // Solo extras de productos ACTIVOS: los de un producto desactivado no cuentan como inventario.
      const owner = models.Product.schema(this.tenant)
      const generator = (owner.sequelize?.getQueryInterface() as unknown as { queryGenerator: { quoteTable: (table: unknown) => string } }).queryGenerator
      const productTable = generator.quoteTable(owner.getTableName())
      const extras = await models.ProductExtra.schema(this.tenant).findAll({
        where: {
          exState: StateProductExtra.ACTIVE,
          manageStock: true,
          stock: { [Op.gt]: 0 },
          [Op.and]: [literal(ownerProductActiveSql(productTable))]
        },
        order: [['extraName', 'ASC']]
      })

      return extras
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async getAll(idStore: string): Promise<ProductExtraPagination | null> {
    try {
      const result = await this.genericService.getAll({
        searchFields: [''],
        idStore,
        where: {
          exState: { [Op.gt]: StateProductExtra.ACTIVE }
        }
      })

      return result
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async update(id: string, data: Partial<ProductExtra>, transaction?: unknown): Promise<ProductExtra | null> {
    try {
      const updated = await models.ProductExtra.schema(this.tenant).findOne({
        where: { exPid: id },
        transaction: transaction as Transaction | undefined
      })

      if (!updated) {
        throw new Error('Product not found')
      }
      await updated.update(data, { transaction: transaction as Transaction | undefined })

      return updated
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async findById(id: string, transaction?: unknown): Promise<ProductExtra | null> {
    try {
      const product = await models.ProductExtra.schema(this.tenant).findOne({
        where: { exPid: id },
        transaction: transaction as Transaction | undefined
      })

      return product
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

}
