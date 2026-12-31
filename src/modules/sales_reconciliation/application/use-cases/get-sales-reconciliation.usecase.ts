import type { ReconciliationRepository } from '../../domain/repositories/reconciliation.repository'
import { dateRange, makeReport } from '../reconciliation'
export class GetSalesReconciliationUseCase {
  /** D8: `timezoneOf` = zona regional del comercio (StoreSettings.timezone, default America/Bogota). */
  constructor(
    private readonly repository: ReconciliationRepository,
    private readonly timezoneOf: () => Promise<string> = async () => 'America/Bogota'
  ) {}

  async execute(from: string, to: string, channel = 1) {
    if (channel !== 1) throw new Error('INVALID_CHANNEL')
    const range = dateRange(from, to, await this.timezoneOf())

    return makeReport(await this.repository.load(range, channel), range, channel)
  }
}
