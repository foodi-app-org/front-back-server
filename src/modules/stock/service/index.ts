// File: service/StockService.ts
import { SocketEvents } from '@shared/constants/socket-events'
import { Transaction } from 'sequelize'

import { InsufficientStockError, StockValidationError } from '../domain/errors/errors'
import { IEventPublisher } from '../domain/ports/IEventPublisher'
import { IProductRepository } from '../domain/ports/IProductRepository'
import { StockEventType, StockServiceOptions } from '../domain/types'

/**
 * StockService use-cases (mini-hexagon application service).
 *
 * Public APIs:
 * - reserveStock
 * - decrementStock
 * - releaseReservation
 * - restock
 * - getStock
 *
 * All methods accept an optional transaction to allow the caller to orchestrate atomic flows.
 */
export class StockService {
  private readonly repo: IProductRepository

  private readonly publisher: IEventPublisher

  private readonly defaultConfig: Required<Pick<StockServiceOptions, 'allowNegativeStock' | 'reservationTTL' | 'stockThresholdAlert'>>

  constructor(opts: {
    repository: IProductRepository
    publisher?: IEventPublisher
    config?: Partial<StockServiceOptions>
  }) {
    this.repo = opts.repository
    this.publisher = opts.publisher ?? { publish: async () => undefined }
    this.defaultConfig = {
      allowNegativeStock: opts.config?.allowNegativeStock ?? false,
      reservationTTL: opts.config?.reservationTTL ?? 5 * 60 * 1000,
      stockThresholdAlert: opts.config?.stockThresholdAlert ?? 5
    }
  }

  /** Publica después del commit de `transaction` (o ya, sin transacción). Nunca bloquea ni falla la operación. */
  private afterCommit (transaction: Transaction | undefined, event: string, payload: Record<string, unknown>): void {
    if (transaction) transaction.afterCommit(() => { void this.publisher.publish(event, payload) })
    else void this.publisher.publish(event, payload)
  }

  /**
   * Reserve stock for a product (pessimistic locking).
   * Decrements stock by quantity (logical reservation).
   * Throws InsufficientStockError when not allowed and stock insufficient.
   *
   * @param pId product id
   * @param quantity amount to reserve
   * @param transaction optional sequelize transaction — recommended to pass from caller
   * @param options overrides
   */
  reserveStock = async (
    pId: string,
    quantity: number,
    transaction?: Transaction,
    _options?: Partial<StockServiceOptions>
  ): Promise<{ pId: string; reserved: number; remaining: number }> => {
    if (!pId) throw new StockValidationError('pId is required')
    if (!Number.isFinite(quantity) || quantity <= 0) throw new StockValidationError('quantity must be a positive number')

    const cfg = { ...this.defaultConfig, ...(_options ?? {}) }
    // Fetch row FOR UPDATE when transaction provided (pessimistic lock)
    const row = await this.repo.findByIdForUpdate(pId, transaction)

    if (!row) throw new StockValidationError(`Product not found pId=${pId}`)

    const manageStock = Boolean(row.manageStock ?? true)
    const currentStock = Number(row.stock ?? 0)

    if (!manageStock) {
      // Bypass decrement when stock is not managed
      await this.repo.createStockHistory({ pId, delta: 0, type: StockEventType.RESERVE, meta: { bypassed: true } }, transaction)

      return { pId, reserved: 0, remaining: currentStock }
    }

    const available = currentStock

    if (!cfg.allowNegativeStock && quantity > available) {
      throw new InsufficientStockError(pId, quantity, available)
    }

    const newStock = currentStock - quantity

    await this.repo.updateStock(pId, newStock, currentStock, transaction)
    await this.repo.createStockHistory({ pId, delta: -quantity, type: StockEventType.RESERVE, meta: { requested: quantity } }, transaction)

    // emit metric/event (non-blocking) — R5: solo tras el commit.
    this.afterCommit(transaction, 'stock.reserved', { pId, quantity, remaining: newStock })

    // threshold alert
    if (newStock <= cfg.stockThresholdAlert) {
      this.afterCommit(transaction, 'stock.threshold', { pId, remaining: newStock })
    }

    return { pId, reserved: quantity, remaining: newStock }
  }

  /**
   * Permanently decrement stock (on confirmed payment).
   */
  decrementStock = async (
    pId: string,
    quantity: number,
    idStore: string,
    transaction?: Transaction,
    _options: Partial<StockServiceOptions> = {}
  ): Promise<{ pId: string; decremented: number; remaining: number }> => {
    if (!pId) throw new StockValidationError('pId is required')
    if (!Number.isFinite(quantity) || quantity <= 0) throw new StockValidationError('quantity must be a positive number')

    const cfg = { ...this.defaultConfig, ..._options }
    const row = await this.repo.findByIdForUpdate(pId, transaction)

    if (!row) throw new StockValidationError(`Product not found pId=${pId}`)

    const manageStock = Boolean(row.manageStock ?? true)
    const currentStock = Number(row.stock ?? 0)

    if (!manageStock) {
      await this.repo.createStockHistory({ pId, delta: 0, type: StockEventType.DECREMENT, meta: { bypassed: true }, source: cfg.source }, transaction)

      return { pId, decremented: 0, remaining: currentStock }
    }

    // Every channel sells from what is AVAILABLE: units committed to open tabs are not for sale.
    // A tab being charged consumes its own reservations first, so it never competes with itself.
    const reserved = this.repo.reservedQuantity ? await this.repo.reservedQuantity(pId, transaction) : 0
    // Its own units are honoured against what is physically there: after an approved shortage the reservations of the
    // other tabs may exceed the stock, and each tab still charges what it reserved while units last.
    const own = this.repo.takeConsumedUnits?.(pId, quantity, transaction) ?? 0
    const available = Math.max(0, currentStock - reserved, Math.min(own, currentStock))

    if (!cfg.allowNegativeStock && quantity > available) {
      throw new InsufficientStockError(pId, quantity, available, { onHand: currentStock, reserved, blocked: await this.repo.blockedQuantity?.(pId, transaction) ?? 0 })
    }

    const newStock = currentStock - quantity

    await this.repo.updateStock(pId, newStock, currentStock, transaction)
    await this.repo.createStockHistory({ pId, delta: -quantity, type: StockEventType.DECREMENT, meta: { requested: quantity }, source: cfg.source }, transaction)
    await this.repo.recordAvailabilityChange?.(pId, idStore, transaction)
    // Realtime only after the sale commits (never for a rolled-back sale).
    const emit = (event: string, payload: Record<string, unknown>): void => {
      if (transaction) transaction.afterCommit(() => { void this.publisher.publish(event, payload) })
      else void this.publisher.publish(event, payload)
    }

    emit(SocketEvents.STOCK_UPDATED_BY_ID, { [SocketEvents.STOCK_UPDATED_BY_ID]: { pId, newStock: newStock, idStore } })
    emit(SocketEvents.ALL_STOCK_UPDATED, { [SocketEvents.ALL_STOCK_UPDATED]: { pId, newStock: newStock, idStore } })

    if (newStock <= cfg.stockThresholdAlert) {
      // await this.publisher.publish('stock.threshold', { pId, remaining: newStock })
      emit(SocketEvents.STOCK_UPDATED_BY_ID, {
        [SocketEvents.STOCK_UPDATED_BY_ID]:
        {
          pId,
          newStock: newStock,
          // RT-06-01: los sockets de stock filtran por tenant; sin idStore la alerta no llega.
          idStore,
          event: 'THRESHOLD_ALERT',
          meta: {
            alertThreshold: cfg.stockThresholdAlert
          }
        }
      })
      emit(SocketEvents.ALL_STOCK_UPDATED, {
        [SocketEvents.ALL_STOCK_UPDATED]:
        {
          pId,
          newStock: newStock,
          // RT-06-01: los sockets de stock filtran por tenant; sin idStore la alerta no llega.
          idStore,
          event: 'THRESHOLD_ALERT',
          meta: {
            alertThreshold: cfg.stockThresholdAlert
          }
        }
      })
    }

    return { pId, decremented: quantity, remaining: newStock }
  }

  /**
   * Release a previously reserved quantity (adds back to stock).
   */
  releaseReservation = async (
    pId: string,
    quantity: number,
    transaction?: Transaction,
    _options?: Partial<StockServiceOptions>
  ): Promise<{ pId: string; released: number; remaining: number }> => {
    if (!pId) throw new StockValidationError('pId is required')
    if (!Number.isFinite(quantity) || quantity <= 0) throw new StockValidationError('quantity must be a positive number')

    const row = await this.repo.findByIdForUpdate(pId, transaction)

    if (!row) throw new StockValidationError(`Product not found pId=${pId}`)

    const manageStock = Boolean(row.manageStock ?? true)
    const currentStock = Number(row.stock ?? 0)

    if (!manageStock) {
      await this.repo.createStockHistory({ pId, delta: 0, type: StockEventType.RELEASE, meta: { bypassed: true } }, transaction)

      return { pId, released: 0, remaining: currentStock }
    }

    const newStock = currentStock + quantity

    await this.repo.updateStock(pId, newStock, currentStock, transaction)
    await this.repo.createStockHistory({ pId, delta: quantity, type: StockEventType.RELEASE, meta: { releasedBy: 'releaseReservation' } }, transaction)
    this.afterCommit(transaction, 'stock.released', { pId, quantity, remaining: newStock })

    return { pId, released: quantity, remaining: newStock }
  }

  /**
   * Manual restock (admin)
   */
  restock = async (
    pId: string,
    quantity: number,
    transaction?: Transaction,
    _options?: Partial<StockServiceOptions>
  ): Promise<{ pId: string; restocked: number; remaining: number }> => {
    if (!pId) throw new StockValidationError('pId is required')
    if (!Number.isFinite(quantity) || quantity <= 0) throw new StockValidationError('quantity must be a positive number')

    const row = await this.repo.findByIdForUpdate(pId, transaction)

    if (!row) throw new StockValidationError(`Product not found pId=${pId}`)

    const currentStock = Number(row.stock ?? 0)
    const newStock = currentStock + quantity

    await this.repo.updateStock(pId, newStock, currentStock, transaction)
    await this.repo.createStockHistory({ pId, delta: quantity, type: StockEventType.RESTOCK, meta: { by: 'manual', ...(_options?.actorId ? { actorId: _options.actorId } : {}) } }, transaction)
    // More units on hand ⇒ availability changed for every device (outbox, same transaction).
    await this.repo.recordAvailabilityChange?.(pId, undefined, transaction)
    // R5: un restock revertido nunca se anuncia (mismo patrón que decrementStock).
    this.afterCommit(transaction, 'stock.restock', { pId, quantity, remaining: newStock })

    return { pId, restocked: quantity, remaining: newStock }
  }

  /**
   * Read-only get stock
   */
  getStock = async (pId: string): Promise<number | null> => {
    if (!pId) throw new StockValidationError('pId is required')

    return await this.repo.getStock(pId)
  }
}
