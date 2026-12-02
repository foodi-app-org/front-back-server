/** @jest-environment node */
import type { GraphQLContext } from '@shared/types/context'

// No database: the cash repository only exposes a spy transaction; the outbox flush is a no-op.
const transaction = jest.fn(async () => ({ unitType: 'PRODUCT', unitId: 'combo', dryRun: true, released: 0, origins: [] }))
jest.mock('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository', () => ({
  SequelizeCashRepository: jest.fn().mockImplementation(() => ({ transaction }))
}))
jest.mock('../../../infrastructure/outbox/inventory-outbox.relay', () => ({ scheduleInventoryFlush: jest.fn() }))

import { ReleaseAnomalousCommitmentsUseCase } from '../../../application/use-cases/release-anomalous-commitments.usecase'
import { inventoryAvailabilityResolvers } from './inventory-availability.resolver'

describe('releaseAnomalousCommitments (permiso de liberación)', () => {
  const execute = jest.spyOn(ReleaseAnomalousCommitmentsUseCase.prototype, 'execute')
  const run = (permissions: unknown, isOwner = false) => inventoryAvailabilityResolvers.Mutation.releaseAnomalousCommitments({},
    { input: { unitType: 'PRODUCT', unitId: 'combo', dryRun: false } },
    { restaurant: 'store-1', User: { id: 'user-1' }, access: { idStore: 'store-1', isOwner, permissions } } as unknown as GraphQLContext)

  beforeEach(() => { execute.mockClear(); transaction.mockClear() })

  it('ve todo pero sin inventory.approve → FORBIDDEN y no abre transacción', async () => {
    const result = await run({ tables: ['read_all'], orders: ['read_all'], inventory: ['update'] })
    expect(result).toMatchObject({ success: false, code: 'FORBIDDEN', released: 0, origins: [] })
    expect(execute.mock.calls[0][1]).toMatchObject({ canRelease: false })
    expect(transaction).not.toHaveBeenCalled()
  })

  it('dueño → canRelease true (se ejecuta)', async () => {
    const result = await run({}, true)
    expect(execute.mock.calls[0][1]).toEqual({ id: 'user-1', canRelease: true })
    expect(transaction).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ success: true })
  })

  it('read_all solo en una vista (aunque apruebe inventario) → FORBIDDEN', async () => {
    expect(await run({ tables: ['read_all'], orders: ['read'], inventory: ['approve'] })).toMatchObject({ success: false, code: 'FORBIDDEN' })
    expect(transaction).not.toHaveBeenCalled()
  })

  it('read_all en ambas + inventory.approve → se ejecuta', async () => {
    expect(await run({ tables: ['read_all'], orders: ['read_all'], inventory: ['approve'] })).toMatchObject({ success: true })
    expect(execute.mock.calls[0][1]).toMatchObject({ canRelease: true })
  })
})
