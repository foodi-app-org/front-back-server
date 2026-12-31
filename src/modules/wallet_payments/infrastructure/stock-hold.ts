import { randomUUID } from 'node:crypto'

import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { expandRecipeLines } from '@modules/recipes/infrastructure/expand-recipe-lines'
import { InventoryLotError, parseStockOrigin } from '@modules/stock/domain/inventory-lots'
import { scheduleInventoryFlush } from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import { InventoryLedger, InventoryUnavailableError } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import type { Transaction } from 'sequelize'

import type { StockHold, WalletCheckout } from '../domain/ports'
import { WalletError } from '../domain/wallet-payment'

interface SaleLine { pId?: unknown, cantProducts?: unknown, stockOrigin?: unknown, dataExtra?: Array<{ exPid?: unknown, quantity?: unknown }> | null }
interface Command { input?: SaleLine[], tableSessionId?: string | null, pendingSaleId?: string | null }

const units = (value: unknown): number => { const count = Number(value)

 return Number.isSafeInteger(count) && count > 0 ? count : 0 }

/** Una mesa o un pedido en espera ya apartaron sus unidades: apartarlas otra vez las contaría dos veces. */
export const ownsStock = (command: Command): boolean => !command.tableSessionId?.trim() && !command.pendingSaleId?.trim()

/**
 * Inventario apartado mientras el cliente paga, con las mismas reservas que mesas y pedidos en espera: vive en la base,
 * sobrevive al cierre de la aplicación y las demás cajas dejan de ver esas unidades como disponibles.
 */
export function stockHold (storeId: string): StockHold<Transaction> & { consume: (checkout: WalletCheckout, transaction: Transaction) => Promise<void> } {
  const ledger = (transaction: Transaction): InventoryLedger => new InventoryLedger(new SequelizeCashRepository(storeId).bind(transaction), storeId)
  const announce = (transaction: Transaction): void => { transaction.afterCommit(() => { scheduleInventoryFlush(storeId) }) }

  return {
    async reserve (checkout, transaction) {
      const command = JSON.parse(checkout.command) as Command

      if (!ownsStock(command)) return
      const lines = (command.input ?? []).map(line => ({
        itemId: randomUUID(), pId: String(line.pId), quantity: units(line.cantProducts), stockOrigin: parseStockOrigin(line.stockOrigin),
        extras: (line.dataExtra ?? []).map(extra => ({ exPid: String(extra.exPid ?? ''), quantity: units(extra.quantity) })).filter(extra => extra.exPid && extra.quantity > 0)
      })).filter(line => line.quantity > 0)

      try {
        // Un plato con receta aparta sus insumos: es lo que descuenta su venta.
        const expanded = await expandRecipeLines(storeId, new SequelizeCashRepository(storeId).bind(transaction), lines)

        await ledger(transaction).reserve({ sessionId: checkout.id, tableId: 'POS_WALLET', actorId: checkout.openedBy, sourceType: 'WALLET_CHECKOUT_LINE', lines: expanded.map(line => ({ ...line, itemId: randomUUID() })) })
      } catch (error) {
        if (error instanceof InventoryUnavailableError || error instanceof InventoryLotError) throw new WalletError('WALLET_STOCK_UNAVAILABLE', error.message)
        throw error
      }
      announce(transaction)
    },
    async release (checkoutId, transaction) {
      await ledger(transaction).releaseSession(checkoutId)
      announce(transaction)
    },
    async consume (checkout, transaction) { await ledger(transaction).consumeSession(checkout.id) }
  }
}
