
import { DateRange } from '@shared/utils/date-range.utils'
import { StatusOrder } from '../../domain/entities/status_order.entity'
import { StatusOrderRepository } from '../../domain/repositories/status_order.repository'

interface ResponseOrderStatusType {
  success: boolean
  message: string
  data: StatusOrder[] | null
}

/** Largest page a client may ask for. */
export const MAX_PAGE_SIZE = 1000

export interface GetAllSalesStoreFilters {
  idStore?: string
  search?: string
  min?: number
  max?: number
  fromDate?: string
  toDate?: string
  channel?: number
  tableId?: string
  first?: number
  after?: string
}

export class GetAllByStatusTypeUseCase {
  constructor(
    private readonly statusOrderRepository: StatusOrderRepository
  ) {}

  async execute(
    filters: GetAllSalesStoreFilters = {}
  ): Promise<ResponseOrderStatusType> {
    try {
      if (filters.first !== undefined && filters.first !== null && (!Number.isInteger(filters.first) || filters.first < 1 || filters.first > MAX_PAGE_SIZE)) {
        throw new Error('INVALID_PAGE_SIZE')
      }
      if (filters.after && (filters.first === undefined || filters.first === null)) throw new Error('PAGE_SIZE_REQUIRED')
      const fromDate = filters.fromDate?.trim()
      const toDate = filters.toDate?.trim()

      // Se requieren ambas fechas o ninguna.
      if (Boolean(fromDate) !== Boolean(toDate)) {
        throw new Error('DATE_RANGE_REQUIRES_BOTH_DATES')
      }

      if (fromDate && toDate) {
        const startTimestamp = Date.parse(fromDate)
        const endTimestamp = Date.parse(toDate)

        if (
          !Number.isFinite(startTimestamp) ||
          !Number.isFinite(endTimestamp)
        ) {
          throw new Error('INVALID_DATE_RANGE')
        }

        if (startTimestamp > endTimestamp) {
          throw new Error('INVALID_DATE_RANGE_ORDER')
        }

        // El frontend debe enviar fechas ISO con zona horaria.
        const hasTimezone = (value: string) =>
          /(Z|[+-]\d{2}:\d{2})$/i.test(value)

        if (!hasTimezone(fromDate) || !hasTimezone(toDate)) {
          throw new Error('DATE_TIMEZONE_REQUIRED')
        }
      }

      const dateRange = new DateRange()

      const { start, end } = dateRange.getRange(
        fromDate && toDate
          ? {
              start: fromDate,
              end: toDate
            }
          : undefined
      )

      const orders = await this.statusOrderRepository.getAllByStatusType({
        ...filters,
        // Never the whole range: a range of months holds hundreds of thousands of sales.
        first: filters.first ?? MAX_PAGE_SIZE,
        search: filters.search?.trim() || undefined,
        fromDate: start,
        toDate: end
      })

      return {
        success: true,
        message: 'Orders retrieved successfully',
        data: orders ?? []
      }
    } catch (error) {
      return {
        success: false,
        message: error instanceof Error
          ? error.message
          : String(error),
        data: null
      }
    }
  }
}
