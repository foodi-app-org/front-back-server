import { randomUUID } from 'node:crypto'

import { conceptAccounts, trialBalance } from '@modules/accounting/application/accounting-queries'
import { ensureAccountingSchema } from '@modules/accounting/infrastructure/accounting-schema'
import { loadUnitCosts } from '@modules/inventory_valuation/application/unit-costs'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { DEFAULT_TIMEZONE, getPeriodRange } from '@shared/utils/period-range.utils'
import { getTenantName } from '@shared/utils/tenant.utils'

import { buildProfitAndLoss, PL_REVENUE_CONCEPTS, type PlRevenueConcept, type ProfitAndLoss } from './report-data.helpers'

/**
 * R3.04: P&G of [from, to] (accounting dates, YYYY-MM-DD) from the journal,
 * aggregated per account in SQL by the trial balance. Same read path as the
 * accounting API (the first read may create the tenant ledger schema).
 */
export async function loadProfitAndLoss (storeId: string, from: string, to: string): Promise<ProfitAndLoss> {
  const { balance, conceptByCode } = await new SequelizeCashRepository(storeId).transaction(async tx => {
    const balance = await trialBalance(tx, storeId, { from, to })
    // Concept → accounts of the tenant (vigente + anteriores, H2): the P&G classifies INCOME by
    // concept, so a remapped account keeps its meaning and the previous one keeps its history.
    const mapped = (await conceptAccounts(tx, storeId))
      .filter((row): row is typeof row & { concept: PlRevenueConcept } => (PL_REVENUE_CONCEPTS as readonly string[]).includes(row.concept))
    return { balance, conceptByCode: new Map(mapped.map(row => [row.code, row.concept])) }
  })
  return buildProfitAndLoss(balance.rows, conceptByCode, { uncostedUnits: await uncostedUnits(storeId, from, to) })
}

/**
 * Unidades vendidas netas sin costo congelado en [from, to]. Las fechas contables se fijan en hora de Bogotá
 * (journal.businessDate), así que el rango de instantes es el de esos días en esa zona. Solo marca el resultado
 * como incompleto; ningún monto del P&G sale de aquí.
 */
async function uncostedUnits (storeId: string, from: string, to: string): Promise<number> {
  const range = getPeriodRange({ preset: 'custom', from, to, timezone: DEFAULT_TIMEZONE })
  const costs = await loadUnitCosts(storeId, new Date(range.startAt), new Date(range.endAt))
  let units = 0
  for (const total of costs.values()) units += total.unknownQty
  return units
}

/** Journal entry that posted a sale collection or a refund (R3.08 drill-down). */
export interface SaleEntryRef { saleId: string, sourceType: string, sourceId: string, number: number }

/** R3.08 (RPT-10): journal entries carrying any line of the given sales. */
export async function loadEntriesBySale (storeId: string, saleIds: readonly string[]): Promise<SaleEntryRef[]> {
  if (!saleIds.length) return []
  return new SequelizeCashRepository(storeId).transaction(async tx => {
    await ensureAccountingSchema(tx, connect().getDialect() === 'postgres' ? 'postgres' : 'sqlite', getTenantName(storeId), randomUUID)
    const rows = await tx.query<{ saleId: string, sourceType: string, sourceId: string, number: number | string }>(
      `SELECT DISTINCT l."saleId", e."sourceType", e."sourceId", e."number"
       FROM ${tx.table('journal_entry_lines')} l JOIN ${tx.table('journal_entries')} e ON e."id" = l."entryId"
       WHERE e."idStore" = :store AND l."saleId" IN (:ids)
       ORDER BY e."number"`, { store: storeId, ids: [...new Set(saleIds)] })
    return rows.map(r => ({ ...r, number: Number(r.number) }))
  })
}
