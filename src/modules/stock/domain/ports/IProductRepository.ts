// File: ports/IProductRepository.ts
import { Transaction } from 'sequelize'

import { ProductStockRow, type StockSourceDocument } from '../types'

/**
 * Port: repository interface for product stock operations
 */
export interface IProductRepository {
  /**
   * Start a transaction (optional).
   */
  startTransaction: () => Promise<Transaction>

  /**
   * Find product row by pId with FOR UPDATE lock if transaction provided.
   * Should return null if not found.
   * @param pId product id
   * @param transaction optional transaction
   */
  findByIdForUpdate: (pId: string, transaction?: Transaction) => Promise<ProductStockRow | null>

  /**
   * Atomically update stock and previousStock fields on product
   */
  updateStock: (
    pId: string,
    newStock: number,
    previousStock: number,
    transaction?: Transaction
  ) => Promise<void>

  /**
   * Create a stock history row
   */
  createStockHistory: (
    payload: {
      pId: string
      delta: number
      type: 'RESERVE' | 'RELEASE' | 'DECREMENT' | 'RESTOCK' | 'ADJUST'
      meta?: Record<string, unknown>
      /** 2.4: documento de origen del movimiento (venta, devolución). */
      source?: StockSourceDocument | null
    },
    transaction?: Transaction
  ) => Promise<void>

  /**
   * Get current stock without locks
   */
  getStock: (pId: string) => Promise<number | null>

  /** Units committed to active orders (reservations), read in the same transaction. Absent = 0. */
  reservedQuantity?: (id: string, transaction?: Transaction) => Promise<number>
  /** Part of `reservedQuantity` set aside for damage or expiry (not waiting for any tab or order). */
  blockedQuantity?: (id: string, transaction?: Transaction) => Promise<number>
  /** Units (up to `quantity`) this transaction already took from the reservations of the order it charges. */
  takeConsumedUnits?: (id: string, quantity: number, transaction?: Transaction) => number

  /** Records (outbox) that the availability of this unit changed, in the same transaction. */
  recordAvailabilityChange?: (id: string, idStore?: string, transaction?: Transaction) => Promise<void>
}
