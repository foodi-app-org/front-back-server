import { Transaction } from 'sequelize'

import { StatusOrder, StatusOrderPagination } from '../entities/status_order.entity'

export interface GetAllByStatusTypeFilters {
  idStore?: string
  search?: string
  min?: number
  max?: number
  fromDate?: string
  toDate?: string
  channel?: number
  /** Sales registered on this table. */
  tableId?: string
  /** Page size (1–1000). Without it the whole filtered range is returned, as before. */
  first?: number
  /** pCodeRef of the last sale of the previous page: the next page starts right after it. */
  after?: string
}

export interface StatusOrderRepository {
  create(data: StatusOrder, transaction?: Transaction): Promise<StatusOrder | null>
  findCodeRef(pCodeRef: string): Promise<StatusOrder | null>
  getAll(idStore: string): Promise<StatusOrderPagination | null>
  findById(id: string): Promise<StatusOrder | null>
  getAllByStatusType(filters?: GetAllByStatusTypeFilters): Promise<StatusOrder[] | null>
}
