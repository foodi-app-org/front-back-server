import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { scheduleInventoryFlush } from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import { accountBeingCharged } from '@modules/wallet_payments/infrastructure/sale-gate'
import type { Transaction } from 'sequelize'

import { PendingSalesService } from '../../application/pending-sales.service'

/**
 * Servicio de la lista de espera del comercio. Reutiliza el puerto
 * transaccional por tenant (Postgres/SQLite) que ya usan caja y mesas.
 * @param storeId Comercio de la sesión.
 * @param licenseGate Licencia: crear es venta nueva; editar una existente, solo dentro de la gracia.
 * @returns Servicio listo para usar.
 */
export function PendingSalesFactory (storeId: string, viewer?: { id: string, scope: 'ALL' | 'OWN' }, licenseGate?: () => Promise<{ newSale: string | null, openOrder: (openedAt: Date) => string | null }>): PendingSalesService {
  const repository = new SequelizeCashRepository(storeId)

  return new PendingSalesService(storeId, {
    transaction: async work => {
      const result = await repository.transaction(work)

      // Confirmado: publica la nueva disponibilidad (reservas apartadas o liberadas).
      scheduleInventoryFlush(storeId)

      return result
    },
    read: work => (repository.read ? repository.read(work) : repository.transaction(work))
  }, undefined, viewer, licenseGate, async (id, tx) => await accountBeingCharged(storeId, { pendingSaleId: id }, tx.transaction as Transaction))
}

/**
 * Puerto para la venta: marca la orden en espera como cobrada dentro de la
 * misma transacción de `registerSalesStore`.
 * @param storeId Comercio de la sesión.
 * @returns Puerto de liquidación.
 */
export function pendingSaleSettlement (storeId: string, scope?: 'ALL' | 'OWN'): PendingSaleSettlement {
  const repository = new SequelizeCashRepository(storeId)

  return {
    complete: async (input, tx) => await PendingSalesService.complete(repository.bind(tx), { ...input, storeId, scope })
  }
}

export interface PendingSaleSettlement {
  complete: (input: { id: string, saleReference: string, actorId: string, expectedVersion?: number | null }, tx: unknown) => Promise<{ discountSavedBy: string | null, openedAt: string }>
}
