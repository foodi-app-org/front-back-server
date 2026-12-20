import type { SaleFacts } from '../../domain/sale-settlement'
import type { MoneyMovement, PeriodRefund, SalesIndicators, SalesIndicatorsInput } from '../../domain/sales-indicators'
import { computeSalesIndicators } from '../../domain/sales-indicators'

export type IndicatorsRange = { startAt: string; endAt: string }

/** Reads the authoritative facts; implemented by SequelizeSalesFactsRepository. */
export interface SalesFactsPort {
  cohort(range: IndicatorsRange): Promise<SaleFacts[]>
  periodRefunds(range: IndicatorsRange): Promise<PeriodRefund[]>
  movements(range: IndicatorsRange): Promise<MoneyMovement[]>
  /** All three in one consistent read, when the adapter supports it. */
  snapshot?(range: IndicatorsRange): Promise<{ cohort: SaleFacts[]; periodRefunds: PeriodRefund[]; movements: MoneyMovement[]; withoutRefunds?: SalesIndicatorsInput['withoutRefunds'] }>
}

/**
 * PERIOD_CLOSE: the cohort as it stood when the period ended (closed periods
 *   never change afterwards). NOW: the same cohort with every refund confirmed
 *   up to this moment (current financial state of those sales).
 * Period flows (gross, refunds, net, money) do not depend on the cut-off.
 */
export type IndicatorsAsOf = 'PERIOD_CLOSE' | 'NOW'

export class GetSalesIndicatorsUseCase {
  constructor (private readonly facts: SalesFactsPort, private readonly clock: () => Date = () => new Date()) {}

  async execute (range: IndicatorsRange, asOf: IndicatorsAsOf = 'NOW'): Promise<SalesIndicators & { cutoff: string }> {
    if (!(Date.parse(range.startAt) < Date.parse(range.endAt))) throw new Error('SALES_INDICATORS_RANGE_INVALID')
    const now = this.clock().toISOString()
    const cutoff = asOf === 'NOW'
      ? now
      : new Date(Math.min(Date.parse(range.endAt), Date.parse(now))).toISOString()
    const { cohort, periodRefunds, movements, withoutRefunds } = this.facts.snapshot
      ? await this.facts.snapshot(range)
      : { cohort: await this.facts.cohort(range), periodRefunds: await this.facts.periodRefunds(range), movements: await this.facts.movements(range) }

    return { ...computeSalesIndicators({ cohort, periodRefunds, movements, cutoff, withoutRefunds }), cutoff }
  }

  /**
   * D-02 (auditoría 2026-12): el periodo AL CORTE (lo que se muestra como indicador del periodo: un periodo cerrado no
   * cambia después) y el MISMO grupo de ventas actualizado a hoy (neto que dejan las devoluciones confirmadas después),
   * con una sola lectura de los hechos.
   */
  async executeAtCloseAndNow (range: IndicatorsRange): Promise<{ atClose: SalesIndicators & { cutoff: string }, now: SalesIndicators & { cutoff: string } }> {
    if (!(Date.parse(range.startAt) < Date.parse(range.endAt))) throw new Error('SALES_INDICATORS_RANGE_INVALID')
    const now = this.clock().toISOString()
    const close = new Date(Math.min(Date.parse(range.endAt), Date.parse(now))).toISOString()
    const { cohort, periodRefunds, movements, withoutRefunds } = this.facts.snapshot
      ? await this.facts.snapshot(range)
      : { cohort: await this.facts.cohort(range), periodRefunds: await this.facts.periodRefunds(range), movements: await this.facts.movements(range) }
    return {
      atClose: { ...computeSalesIndicators({ cohort, periodRefunds, movements, cutoff: close, withoutRefunds }), cutoff: close },
      now: { ...computeSalesIndicators({ cohort, periodRefunds, movements, cutoff: now, withoutRefunds }), cutoff: now }
    }
  }
}
