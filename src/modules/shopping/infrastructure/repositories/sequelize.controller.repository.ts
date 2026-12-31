import { Transaction } from 'sequelize'

import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { sequelizeSqlPort } from '../../../../shared/infrastructure/persistence/partitioning'
import { removeTenantPrefix } from '../../../../shared/utils/tenant.utils'
import { partitionRouter } from '../../../partitioning/main/partition-catalog'
import { SaleHistoryReader } from '../../../status_order/infrastructure/persistence/sale-history.reader'
import { ShoppingCart } from '../../domain/entities/shopping.entity'
import { ShoppingCartRepository } from '../../domain/repositories/shopping.repository'

/**
 * Lines of a sale, read from the light history (ADR-P10). A line is written only by
 * SaleHistoryWriter while a sale is registered (register-sale.factory); this repository reads.
 */
export class SequelizeShoppingCartRepository implements ShoppingCartRepository {
  private readonly tenant: string

  constructor(tenant?: string) {
    this.tenant = tenant ?? MigrationFolder.Public
  }

  private get store (): string {
    return removeTenantPrefix(this.tenant)
  }

  async create(_data: ShoppingCart, _transaction?: Transaction): Promise<ShoppingCart | null> {
    throw new Error('SALE_LINE_DIRECT_CREATE: las líneas se registran con SaleHistoryWriter dentro de RegisterSaleUseCase')
  }

  /** First line of the sale whose cart reference is `cartRef` (kept for the former contract). */
  async findCodeRef(cartRef: string): Promise<ShoppingCart | null> {
    const sql = sequelizeSqlPort(this.store)

    for (const sale of await partitionRouter.forRange(sql, 'sale', null, null)) {
      const [row] = await sql.query<{ pCodeRef: string }>(`SELECT "pCodeRef" FROM ${sale} WHERE "shoppingCartRefCode" = :cartRef LIMIT 1`, { cartRef })

      if (!row) continue
      const reader = new SaleHistoryReader(this.store)
      const location = await reader.locate(sql, { pCodeRef: row.pCodeRef })
      const [line] = location ? await reader.lines(sql, location) : []

      return (line ?? null) as unknown as ShoppingCart | null
    }

    return null
  }

  async findById(id: string): Promise<ShoppingCart | null> {
    const sql = sequelizeSqlPort(this.store)

    for (const line of await partitionRouter.forRange(sql, 'sale_line', null, null)) {
      const [row] = await sql.query<{ saleNo: number }>(`SELECT "saleNo" FROM ${line} WHERE "lineId" = :id`, { id })

      if (!row) continue
      const [sale] = await sql.query<{ pCodeRef: string }>(`SELECT "pCodeRef" FROM ${sql.table('sale_index')} WHERE "partitionKey" = :key AND "saleNo" = :saleNo`,
        { key: line.partitionKey, saleNo: row.saleNo })

      if (!sale) return null
      const reader = new SaleHistoryReader(this.store)
      const location = await reader.locate(sql, { pCodeRef: sale.pCodeRef })
      const lines = location ? await reader.lines(sql, location) : []

      return (lines.find(candidate => candidate.shoppingCartId === id) ?? null) as unknown as ShoppingCart | null
    }

    return null
  }

  /** Merchandise of a sale (unit price × quantity of its lines), by cart reference. */
  async sumPrice(cartRef: string): Promise<number> {
    const sql = sequelizeSqlPort(this.store)
    let total = 0

    for (const sale of await partitionRouter.forRange(sql, 'sale', null, null)) {
      const line = await partitionRouter.forKey(sql, 'sale_line', sale.partitionKey)
      const [row] = await sql.query<{ total: number | null }>(`SELECT SUM(l."unitPrice" * l."quantity") AS "total" FROM ${line} l
        JOIN ${sale} s ON s."saleNo" = l."saleNo" WHERE s."shoppingCartRefCode" = :cartRef`, { cartRef })

      total += Number(row?.total ?? 0)
    }

    return total
  }

  /** Lines of one sale with their add-ons, in the shape the order and ticket views read. */
  async getAllByRefCode(_cartRef: string, pCodeRef: string): Promise<any[] | null> {
    const sql = sequelizeSqlPort(this.store)
    const reader = new SaleHistoryReader(this.store)
    const location = await reader.locate(sql, { pCodeRef })

    return location ? await reader.lines(sql, location) : []
  }
}
