import { randomUUID } from 'node:crypto'

import { insert } from '@modules/cash_management/application/use-cases/cash-operations'
import type { CashRepository } from '@modules/cash_management/domain/repositories/cash.repository'

import {
 type CommitmentAnomaly, type CommitmentSource, locateCommitments
} from '../../domain/commitment-locator'
import type { InventoryUnitRef } from '../../domain/inventory-reservation'
import { InventoryLedger } from '../../infrastructure/reservations/inventory-ledger'
import { loadCommitmentRows } from './locate-commitments.usecase'

export interface ReleaseAnomaliesInput { unitType: string; unitId: string; dryRun?: boolean | null }

export interface ReleaseAnomaliesResult {
  unitType: 'PRODUCT' | 'EXTRA'
  unitId: string
  dryRun: boolean
  /** Units freed (or that would be freed with dryRun). */
  released: number
  origins: Array<{ source: CommitmentSource; anomaly: CommitmentAnomaly; outstanding: number }>
}

export class ReleaseAnomaliesError extends Error {
  constructor (readonly code: 'INVALID_UNIT' | 'FORBIDDEN', message: string) {
    super(message)
    this.name = 'ReleaseAnomaliesError'
  }
}

const UNIT_ID = /^[a-zA-Z0-9_-]{1,64}$/
/**
 * Administrative resolution of anomalous commitments of ONE unit: frees the ACTIVE reservations whose
 * origin is not live (orphan, closed tab, finished/cancelled order). Live origins are never touched:
 * UNKNOWN_OWNER is a live tab/order without an identifiable handler (reassign it, do not release it). Anomalies are re-derived inside the transaction with the unit locked (no stale preview
 * can release a reservation that became live). dryRun reports without writing. Idempotent.
 * Audited in the kardex (ADJUST, delta 0) and published through the outbox.
 */
/** Anomalies whose origin is no longer live (UNKNOWN_OWNER is excluded: its origin is still live). */
const RELEASABLE: readonly CommitmentAnomaly[] = ['ORPHAN_RESERVATION', 'CLOSED_TABLE_WITH_ACTIVE_RESERVATIONS', 'COMPLETED_SALE_WITH_ACTIVE_RESERVATIONS', 'INVALID_RESERVATION_REFERENCE']

export class ReleaseAnomalousCommitmentsUseCase {
  constructor (private readonly storeId: string, private readonly repository: CashRepository) {}

  async execute (input: ReleaseAnomaliesInput, actor: { id: string; canRelease: boolean }): Promise<ReleaseAnomaliesResult> {
    // Needs the full view (ALL on tabs and waitlist) plus inventory approval (see releaseAnomaliesAccess).
    if (!actor.canRelease) throw new ReleaseAnomaliesError('FORBIDDEN', 'Liberar reservas anómalas requiere ver todas las mesas y pedidos y permiso para aprobar ajustes de inventario.')
    const unitId = String(input.unitId ?? '').trim()

    if (!UNIT_ID.test(unitId)) throw new ReleaseAnomaliesError('INVALID_UNIT', 'Producto no válido.')
    const unit: InventoryUnitRef = { unitType: input.unitType === 'EXTRA' ? 'EXTRA' : 'PRODUCT', unitId }
    const dryRun = input.dryRun !== false

    return this.repository.transaction(async tx => {
      const ledger = new InventoryLedger(tx, this.storeId)

      await ledger.lock([unit])
      const rows = await loadCommitmentRows(tx, this.storeId, unit.unitType, unit.unitId)
      const anomalous = locateCommitments(rows, { userId: actor.id, scopes: { tables: 'ALL', orders: 'ALL' } })
        .filter(entry => entry.anomaly !== null && RELEASABLE.includes(entry.anomaly) && entry.detail !== null)
      const origins = anomalous.map(entry => ({ source: entry.source, anomaly: entry.anomaly as CommitmentAnomaly, outstanding: entry.outstanding }))
      const expected = origins.reduce((sum, origin) => sum + origin.outstanding, 0)

      if (dryRun || anomalous.length === 0) return { ...unit, dryRun, released: dryRun ? expected : 0, origins }

      const released = await ledger.releaseUnitOrigins(unit, anomalous.map(entry => ({ source: entry.source, sessionId: entry.detail?.sessionId as string })))
      const at = new Date().toISOString()

      await insert(tx, 'stock_history', {
        id: randomUUID(), pId: unit.unitId, delta: 0, type: 'ADJUST',
        meta: JSON.stringify({ reason: 'anomalous-reservations-released', actorId: actor.id, released, unitType: unit.unitType,
          origins: origins.map(origin => ({ source: origin.source, anomaly: origin.anomaly, outstanding: origin.outstanding })) }),
        createdAt: at, updatedAt: at
      })

      return { ...unit, dryRun, released, origins }
    })
  }
}
