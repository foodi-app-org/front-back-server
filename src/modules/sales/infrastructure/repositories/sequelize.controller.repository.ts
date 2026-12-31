import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { DateRange } from '../../../../shared/utils/date-range.utils'
import { removeTenantPrefix } from '../../../../shared/utils/tenant.utils'
import { GetSalesIndicatorsUseCase } from '../../application/use-cases/get-sales-indicators.usecase'
import { SalesRepository } from '../../domain/repositories/sales.repository'
import { SequelizeSalesFactsRepository } from './sequelize-sales-facts.repository'

/** `2026-11-28 05:00:00.000 +00:00` (DateRange / Sequelize) → `2026-11-28T05:00:00.000Z`. */
const storedUtcToIso = (value: string): string => {
  const iso = new Date(value.trim().replace(' ', 'T').replace(/ ?\+00:00$/, 'Z'))

  if (Number.isNaN(iso.getTime())) throw new Error(`Invalid stored UTC date: ${value}`)

  return iso.toISOString()
}

/**
 * Legacy day-based API kept for existing callers. Both figures come from the
 * single sales-indicators engine; nothing is computed here.
 */
export class SequelizeSalesRepository implements SalesRepository {
  private readonly dateRange = new DateRange()

  private readonly tenant: string

  constructor (tenant: string) {
    this.tenant = tenant ?? MigrationFolder.Public
  }

  private indicators () {
    return new GetSalesIndicatorsUseCase(new SequelizeSalesFactsRepository(removeTenantPrefix(this.tenant)))
  }

  /** DateRange returns an inclusive end (…23:59:59.999); the engine uses [start, end). */
  private range (start: Date, end: Date) {
    const { start: from, end: to } = this.dateRange.getRange({ start, end })

    return { startAt: storedUtcToIso(from), endAt: new Date(Date.parse(storedUtcToIso(to)) + 1).toISOString() }
  }

  /** Effective sales created that day: concluded and not fully refunded as of now. */
  async countSales (start: Date, end: Date): Promise<number> {
    return (await this.indicators().execute(this.range(start, end), 'NOW')).effectiveSalesCount
  }

  /** Net sales of the day: gross of the day's sales minus refunds confirmed that day (COP). */
  async countSalesAmountToday (start: Date, end: Date): Promise<number> {
    const { netSalesAmountMinor } = await this.indicators().execute(this.range(start, end), 'NOW')

    return Number(netSalesAmountMinor) / 100
  }
}
