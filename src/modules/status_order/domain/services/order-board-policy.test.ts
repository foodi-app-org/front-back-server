import { OrderBoardError } from '../repositories/order-board.repository'
import {
 assertBoardTransitionAllowed, boardColumnOf, buildBoardColumns, CORRECTED_BOARD_COLUMN, REFUNDED_BOARD_COLUMN
} from './order-board-policy'

describe('order board financial invariants', () => {
  it('allows a paid order to enter an operational preparation column', () => {
    expect(() => assertBoardTransitionAllowed('paid-id', 4, 'preparing-id', 2)).not.toThrow()
  })
  it('allows a paid order to return to the concluded column', () => {
    expect(() => assertBoardTransitionAllowed('paid-id', 4, 'paid-id', 4)).not.toThrow()
  })
  it('prevents marking an unpaid order as concluded by drag', () => {
    expect(() => assertBoardTransitionAllowed('accepted-id', 1, 'paid-id', 4))
      .toThrow(OrderBoardError)
  })
  it('prevents rejection by drag', () => {
    expect(() => assertBoardTransitionAllowed('paid-id', 4, 'rejected-id', 5))
      .toThrow(OrderBoardError)
  })
  it('prevents reopening a financially rejected order', () => {
    expect(() => assertBoardTransitionAllowed('rejected-id', 5, 'accepted-id', 1))
      .toThrow(OrderBoardError)
  })
  it('rechazar una venta cobrada pide el flujo de cancelación con reembolso', () => {
    expect(() => assertBoardTransitionAllowed('paid-id', 4, 'rejected-id', 5)).toThrow(expect.objectContaining({ code: 'REQUIRES_PAID_CANCELLATION' }))
  })
  it('rechazar un pedido sin cobro pide el flujo de cancelación sin cobro', () => {
    expect(() => assertBoardTransitionAllowed('accepted-id', 1, 'rejected-id', 5)).toThrow(expect.objectContaining({ code: 'REQUIRES_UNPAID_CANCELLATION' }))
  })
  it('una venta devuelta totalmente no se mueve', () => {
    expect(() => assertBoardTransitionAllowed('paid-id', 4, 'preparing-id', 2, true)).toThrow(expect.objectContaining({ code: 'SALE_REFUNDED' }))
  })
  it('las columnas internas siguen libres para una venta concluida', () => {
    expect(() => assertBoardTransitionAllowed('paid-id', 4, 'ready-id', 3)).not.toThrow()
  })
})

describe('board columns', () => {
  const statuses = [
    { idStatus: 's5', name: 'RECHAZADA', state: 5, priority: 5 },
    { idStatus: 's0', name: 'ESPERA', state: 0, priority: 0 },
    { idStatus: 's4', name: 'CONCLUIDA', state: 4, priority: 4 },
    { idStatus: 'custom', name: 'EMPACANDO', state: 2, priority: 2 }
  ]

  it('ordena por prioridad e inserta DEVUELTAS y CORREGIDAS justo después de CONCLUIDA', () => {
    expect(buildBoardColumns(statuses).map(c => c.title)).toEqual(['ESPERA', 'EMPACANDO', 'CONCLUIDA', 'DEVUELTAS', 'CORREGIDAS', 'RECHAZADA'])
  })
  it('DEVUELTAS es derivada: no recibe ni suelta tarjetas; RECHAZADA no suelta', () => {
    const columns = buildBoardColumns(statuses)

    expect(columns.find(c => c.id === REFUNDED_BOARD_COLUMN)).toMatchObject({ kind: 'DERIVED', acceptsDrop: false, itemsDraggable: false, tone: 'danger' })
    expect(columns.find(c => c.id === CORRECTED_BOARD_COLUMN)).toMatchObject({ kind: 'DERIVED', acceptsDrop: false, itemsDraggable: false, tone: 'neutral' })
    expect(columns.find(c => c.id === 's5')).toMatchObject({ kind: 'STATUS', acceptsDrop: true, itemsDraggable: false })
    expect(columns.find(c => c.id === 'custom')).toMatchObject({ acceptsDrop: true, itemsDraggable: true })
  })
  it('la columna de cada orden la decide el backend', () => {
    expect(boardColumnOf({ idStatus: 's4', boardStatusId: null }, true)).toBe(REFUNDED_BOARD_COLUMN)
    expect(boardColumnOf({ idStatus: 's4', boardStatusId: 'custom' }, true, true)).toBe(CORRECTED_BOARD_COLUMN)
    expect(boardColumnOf({ idStatus: 's4', boardStatusId: 'custom' }, false)).toBe('custom')
    expect(boardColumnOf({ idStatus: 's4', boardStatusId: null }, false)).toBe('s4')
  })
})
