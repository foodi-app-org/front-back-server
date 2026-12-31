/** @jest-environment node */
import { OrderBoardError } from '../../domain/repositories/order-board.repository'
import { toOrderBoardError } from './sequelize-order-board.repository'

describe('toOrderBoardError', () => {
  it.each([
    ['deadlock (parent)', { parent: { code: '40P01' } }],
    ['serialización (original)', { original: { code: '40001' } }]
  ])('un %s de Postgres es un conflicto reintentable, no un error interno', (_label, error) => {
    const mapped = toOrderBoardError(Object.assign(new Error('pg'), error))

    expect(mapped).toBeInstanceOf(OrderBoardError)
    expect(mapped).toMatchObject({ code: 'POSITION_CONFLICT' })
  })

  it('cualquier otro error se propaga sin cambios', () => {
    const other = Object.assign(new Error('syntax'), { parent: { code: '42601' } })

    expect(toOrderBoardError(other)).toBe(other)
    const domain = new OrderBoardError('STATUS_CONFLICT', 'x')

    expect(toOrderBoardError(domain)).toBe(domain)
  })
})
