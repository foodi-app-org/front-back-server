import { QueryTypes } from 'sequelize'

import connect from '../../../../shared/infrastructure/db/sequelize/sequelize.connect'
import { sequelizeSqlPort } from '../../../../shared/infrastructure/persistence/partitioning'
import { removeTenantPrefix } from '../../../../shared/utils/tenant.utils'
import { partitionRouter } from '../../../partitioning/main/partition-catalog'
import {
  type GetOrderBoardHistoryQuery,
  OrderBoardHistoryError,
  type OrderBoardHistoryItem,
  type OrderBoardHistoryPage,
  type OrderBoardHistoryRepository
} from '../../domain/repositories/order-board-history.repository'

type HistoryRow = Omit<OrderBoardHistoryItem, 'createdAt'> & {
  createdAt: string | Date
}

const normalizeDate = (value: Date | string): string => {
  const parsed = new Date(value)

  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

/** The schema comes exclusively from the authenticated store factory. */
export class SequelizeOrderBoardHistoryRepository implements OrderBoardHistoryRepository {
  constructor(private readonly tenantSchema: string) {}

  async getByOrder(query: GetOrderBoardHistoryQuery): Promise<OrderBoardHistoryPage> {
    const db = connect()
    // Authorization scope: both the tenant schema and order.idStore must match.
    // A nonexistent order is NOT an empty history.
    const sql = sequelizeSqlPort(removeTenantPrefix(this.tenantSchema))
    const [sale] = await sql.query<{ saleId: string, partitionKey: string, saleNo: number }>(
      `SELECT "saleId","partitionKey","saleNo" FROM ${sql.table('sale_index')} WHERE "pCodeRef" = :ref`, { ref: query.pCodeRef })

    if (!sale) {
      throw new OrderBoardHistoryError('NOT_FOUND', 'No se encontró esta orden en tu comercio.')
    }
    const history = await partitionRouter.forKey(sql, 'sale_board_history', sale.partitionKey)
    const statusTypes = sql.table('order_status_types')
    const users = sql.table('users')
    const replacements = {
      storeId: query.storeId,
      stPId: sale.saleId,
      pCodeRef: query.pCodeRef,
      saleNo: sale.saleNo,
      pageSize: query.pageSize,
      offset: (query.page - 1) * query.pageSize
    }
    // Read-only, tenant-isolated SQL; no interpolation of client-supplied values.
    // LEFT JOIN keeps old audit rows even if a status or user was removed.
    const selectSql = `
      SELECT
        CAST(h."moveNo" AS TEXT) AS "id", :storeId AS "idStore", :stPId AS "stPId", :pCodeRef AS "pCodeRef",
        h."fromStatusId", h."toStatusId", h."movedBy", h."atMs",
        origin."name" AS "fromStatusName",
        destination."name" AS "toStatusName",
        origin."color" AS "fromStatusColor",
        origin."backgroundColor" AS "fromStatusBackgroundColor",
        destination."color" AS "toStatusColor",
        destination."backgroundColor" AS "toStatusBackgroundColor",
        COALESCE(
          NULLIF(TRIM(COALESCE(u."name", '') || ' ' || COALESCE(u."lastName", '')), ''),
          NULLIF(u."username", '')
        ) AS "movedByName"
      FROM ${history} h
      LEFT JOIN ${statusTypes} origin ON origin."idStatus" = h."fromStatusId"
      LEFT JOIN ${statusTypes} destination ON destination."idStatus" = h."toStatusId"
      LEFT JOIN ${users} u ON u."id" = h."movedBy" AND u."idStore" = :storeId
      WHERE h."saleNo" = :saleNo
      ORDER BY h."atMs" DESC, h."moveNo" DESC
      LIMIT :pageSize OFFSET :offset
    `
    const countSql = `SELECT COUNT(*) AS "totalRecords" FROM ${history} h WHERE h."saleNo" = :saleNo`

    try {
      const [rows, counts] = await Promise.all([
        db.query<HistoryRow & { atMs: number }>(selectSql, { type: QueryTypes.SELECT, replacements }),
        db.query<{ totalRecords: number | string }>(countSql, { type: QueryTypes.SELECT, replacements })
      ])
      const totalRecords = Number(counts[0]?.totalRecords ?? 0)
      const items: OrderBoardHistoryItem[] = rows.map(({ atMs, ...row }) => ({
        ...row,
        createdAt: normalizeDate(new Date(Number(atMs)))
      } as unknown as OrderBoardHistoryItem))

      return {
        pCodeRef: query.pCodeRef,
        items,
        totalRecords,
        totalPages: Math.ceil(totalRecords / query.pageSize),
        currentPage: query.page,
        pageSize: query.pageSize,
        hasMore: query.page * query.pageSize < totalRecords
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)

      if (/no such table|does not exist|no description found/i.test(message)) {
        throw new OrderBoardHistoryError(
          'HISTORY_NOT_AVAILABLE',
          'El historial de órdenes no está disponible para este comercio. Verifica las migraciones.'
        )
      }
      throw error
    }
  }
}
