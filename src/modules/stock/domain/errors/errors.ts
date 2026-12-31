// File: domain/errors.ts

import { StockErrorCodes } from './helpers'

/**
 * Domain error classes for Stock module
 */
export class InsufficientStockError extends Error {
  public code = StockErrorCodes.INSUFFICIENT_STOCK

  public payload: {
    requested: number
    available: number
    pId: string
    /** Physical units (existencias). */
    onHand?: number
    /** Units committed to active orders (open table tabs). */
    reserved?: number
    /** Part of `reserved` set aside for damage or expiry. */
    blocked?: number
    unitType?: 'PRODUCT' | 'EXTRA'
    name?: string
  }

  /**
   * @param pId Product id
   * @param requested Requested quantity
   * @param available Available quantity (on hand − reserved)
   * @param detail Optional breakdown for structured errors in the UI
   */
  constructor(pId: string, requested: number, available: number, detail: { onHand?: number; reserved?: number; blocked?: number; unitType?: 'PRODUCT' | 'EXTRA'; name?: string } = {}) {
    super(`Insufficient stock for pId=${pId}. requested=${requested}, available=${available}`)
    this.payload = { requested, available, pId, ...detail }
    Object.setPrototypeOf(this, InsufficientStockError.prototype)
  }
}

export class StockValidationError extends Error {
  public code = StockErrorCodes.STOCK_VALIDATION_ERROR

  public payload?: unknown

  constructor(message: string, payload?: unknown) {
    super(message)
    this.payload = payload
    Object.setPrototypeOf(this, StockValidationError.prototype)
  }
}
