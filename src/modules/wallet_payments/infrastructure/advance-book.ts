import { recordCustomerAdvance, reverseCustomerAdvance } from '@modules/accounting/application/record-operations'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import type { Transaction } from 'sequelize'

import type { AdvanceBook } from '../domain/ports'
import type { WalletRepository } from './wallet.repository'

/**
 * Anticipo del cliente. Solo se contabiliza si el comercio lo activó con su contador; cerrar revierte el asiento original y
 * no hace nada si nunca existió, así que cambiar la decisión con cobros abiertos no descuadra el libro.
 */
export function advanceBook (storeId: string, repository: WalletRepository): AdvanceBook<Transaction> {
  return {
    async receive (receipt, actorId, atMs, transaction) {
      if (!(await repository.settings(transaction)).advancePosting) return
      await recordCustomerAdvance(new SequelizeCashRepository(storeId).bind(transaction), storeId, { receiptId: receipt.id, amountMinor: receipt.amountMinor, actorId, at: new Date(atMs) })
    },
    async close (receiptIds, actorId, atMs, transaction) {
      for (const receiptId of receiptIds) await reverseCustomerAdvance(new SequelizeCashRepository(storeId).bind(transaction), storeId, { receiptId, actorId, at: new Date(atMs) })
    }
  }
}
