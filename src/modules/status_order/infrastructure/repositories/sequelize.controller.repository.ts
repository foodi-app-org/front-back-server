import { QueryTypes, Transaction } from 'sequelize'

import { connect } from '../../../../shared/infrastructure/db'
import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { sequelizeSqlPort } from '../../../../shared/infrastructure/persistence/partitioning'
import { removeTenantPrefix } from '../../../../shared/utils/tenant.utils'
import { partitionRouter } from '../../../partitioning/main/partition-catalog'
import { StatusOrder, StatusOrderPagination } from '../../domain/entities/status_order.entity'
import { GetAllByStatusTypeFilters, StatusOrderRepository } from '../../domain/repositories/status_order.repository'
import { SaleHistoryReader } from '../persistence/sale-history.reader'

/**
 * Sale headers from the light history (ADR-P10): located through `sale_index`, read from their
 * partition. Writing a sale goes through SaleHistoryWriter (register-sale.factory), never here.
 */
export class SequelizeStatusOrderRepository implements StatusOrderRepository {
  private readonly tenant: string

  private readonly reader: SaleHistoryReader

  constructor(tenant: string) {
    this.tenant = tenant || MigrationFolder.Public
    this.reader = new SaleHistoryReader(removeTenantPrefix(this.tenant))
  }

  private port (transaction?: Transaction) {
    return sequelizeSqlPort(removeTenantPrefix(this.tenant), transaction)
  }

  async create(_data: StatusOrder, _transaction?: Transaction): Promise<StatusOrder | null> {
    throw new Error('SALE_HEADER_DIRECT_CREATE: una venta se registra con SaleHistoryWriter dentro de RegisterSaleUseCase')
  }

  async findCodeRef(pCodeRef: string): Promise<StatusOrder | null> {
    return await this.reader.header(this.port(), { pCodeRef }) as unknown as StatusOrder | null
  }

  async getAll(_idStore: string): Promise<StatusOrderPagination | null> {
    throw new Error('SALE_LIST_UNBOUNDED: usa getAllByStatusType con un rango de fechas')
  }

  async findById(id: string): Promise<StatusOrder | null> {
    return await this.reader.header(this.port(), { saleId: id }) as unknown as StatusOrder | null
  }

  /**
   * Listing over sale_index (state, date, channel, table) joined with the headers of the partitions
   * that intersect the range. Same columns, order and keyset paging as before.
   */
  async getAllByStatusType(filters?: GetAllByStatusTypeFilters): Promise<any[] | null> {
    const sequelize = connect()
    const sql = this.port()
    const fromMs = filters?.fromDate ? Date.parse(String(filters.fromDate).replace(' +00:00', 'Z').replace(' ', 'T')) : null
    const toMs = filters?.toDate ? Date.parse(String(filters.toDate).replace(' +00:00', 'Z').replace(' ', 'T')) : null
    const partitions = await partitionRouter.forRange(sql, 'sale', fromMs == null ? null : new Date(fromMs), toMs == null ? null : new Date(toMs + 1))

    if (partitions.length === 0) return []
    const index = sql.table('sale_index')
    const typesTable = sql.table('order_status_types')
    const where: string[] = []
    const replacements: Record<string, unknown> = {}

    if (filters?.search) {
      const compare = sequelize.getDialect() === 'postgres' ? 'ILIKE' : 'LIKE'

      where.push(`i."pCodeRef" ${compare} :search`)
      replacements.search = `%${filters.search}%`
    }
    if (fromMs != null) { where.push('i."createdAtMs" >= :fromMs'); replacements.fromMs = fromMs }
    if (toMs != null) { where.push('i."createdAtMs" <= :toMs'); replacements.toMs = toMs }
    if (filters?.channel !== undefined) { where.push('i."channel" = :channel'); replacements.channel = filters.channel }
    if (filters?.tableId) { where.push('i."tableId" = :tableId'); replacements.tableId = filters.tableId }
    const sortPriority = 'COALESCE(ost."priority", 2147483647)'

    if (filters?.after) {
      const anchor = `(SELECT COALESCE(t2."priority", 2147483647) AS "p", i2."createdAtMs" AS "c", i2."saleId" AS "id" FROM ${index} AS i2
        LEFT JOIN ${typesTable} AS t2 ON t2."idStatus" = COALESCE(i2."boardStatusId", i2."idStatus") WHERE i2."pCodeRef" = :after)`

      where.push(`EXISTS (SELECT 1 FROM ${anchor} AS a WHERE ${sortPriority} > a."p" OR (${sortPriority} = a."p" AND (i."createdAtMs", i."saleId") < (a."c", a."id")))`)
      replacements.after = filters.after
    }
    // The header columns come from the sale's own partition.
    const headers = partitions.map(table => `SELECT "saleId","pCodeRef","tableNameSnapshot","tableSectionSnapshot","tableSessionId","totalProductsPrice",
      "discountType","discountValue","discountAmount","netTotal" FROM ${table}`).join(' UNION ALL ')
    const query = `
      SELECT
        ost."name" AS "status",
        i."saleId" AS "stPId", i."idStatus", i."boardStatusId", i."pCodeRef", i."pSState", :idStore AS "idStore",
        i."tableId", s."tableNameSnapshot", s."tableSectionSnapshot", s."tableSessionId",
        COALESCE(s."totalProductsPrice", 0) AS "totalProductsPrice",
        s."discountType", s."discountValue", s."discountAmount",
        COALESCE(s."netTotal", s."totalProductsPrice", 0) AS "netTotal",
        i."createdAtMs", i."updatedAtMs"
      FROM ${index} AS i
      JOIN (${headers}) AS s ON s."saleId" = i."saleId"
      LEFT JOIN ${typesTable} AS ost ON ost."idStatus" = COALESCE(i."boardStatusId", i."idStatus")
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY ${sortPriority} ASC, i."createdAtMs" DESC, i."saleId" DESC
      ${filters?.first ? 'LIMIT :first' : ''}
    `

    replacements.idStore = filters?.idStore ?? removeTenantPrefix(this.tenant)
    if (filters?.first) replacements.first = filters.first
    const rows = await sequelize.query<Record<string, unknown>>(query, { type: QueryTypes.SELECT, replacements })

    return rows.map(({ createdAtMs, updatedAtMs, ...row }) => {
      const createdAt = new Date(Number(createdAtMs))
      const updatedAt = new Date(Number(updatedAtMs ?? createdAtMs))

      return { ...row, createdAt, pDatCre: createdAt, updatedAt, pDatMod: updatedAt }
    })
  }
}
