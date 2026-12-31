/** @jest-environment node */
import type { GraphQLContext } from '@shared/types/context'

// No database: the cash repository only exposes a spy transaction; the outbox flush is a no-op.
const transaction = jest.fn(async () => ({ unitType: 'PRODUCT', unitId: 'combo', dryRun: true, released: 0, origins: [] }))

jest.mock('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository', () => ({
  SequelizeCashRepository: jest.fn().mockImplementation(() => ({ transaction }))
}))
jest.mock('../../../infrastructure/outbox/inventory-outbox.relay', () => ({ scheduleInventoryFlush: jest.fn(), publishInventoryRemoval: jest.fn() }))

import { DisableProductError, DisableProductInventoryUseCase } from '../../../application/use-cases/disable-product-inventory.usecase'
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

describe('disableProductWithInventory (permisos)', () => {
  const execute = jest.spyOn(DisableProductInventoryUseCase.prototype, 'execute')
  const done = { pId: 'combo', stateChanged: true, mode: 'WRITE_OFF' as const, writtenOff: [], keptUnits: 0, committedUnits: 0, affected: [] }
  const run = (inventory: 'KEEP' | 'WRITE_OFF', permissions: unknown, access: Record<string, unknown> = {}) =>
    inventoryAvailabilityResolvers.Mutation.disableProductWithInventory({}, { input: { pId: 'combo', inventory, reason: 'x' } },
      { restaurant: 'store-1', User: { id: 'user-1' }, access: { idStore: 'store-1', isOwner: false, permissions, ...access } } as unknown as GraphQLContext)

  beforeEach(() => { execute.mockReset().mockResolvedValue(done) })

  it('WRITE_OFF sin inventory.update devuelve INVENTORY_PERMISSION_DENIED sin excepción y no ejecuta nada', async () => {
    expect(await run('WRITE_OFF', { products: ['update'] })).toEqual({
      success: false, code: 'INVENTORY_PERMISSION_DENIED', details: null, message: 'Dar de baja inventario requiere permiso de inventario'
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it('WRITE_OFF con inventory.update se ejecuta; KEEP no exige el permiso de inventario', async () => {
    expect(await run('WRITE_OFF', { inventory: ['update'] })).toMatchObject({ success: true })
    expect(await run('KEEP', { products: ['update'] })).toMatchObject({ success: true })
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('canApprove: inventory.approve o dueño de la misma tienda; no si el acceso es de otra tienda', async () => {
    const canApprove = async (...args: Parameters<typeof run>) => { execute.mockClear(); await run(...args)

 return (execute.mock.calls[0][1] as { canApprove: boolean }).canApprove }

    expect(await canApprove('KEEP', { inventory: ['approve'] })).toBe(true)
    expect(await canApprove('KEEP', {}, { isOwner: true })).toBe(true)
    expect(await canApprove('KEEP', { inventory: ['update'] })).toBe(false)
    expect(await canApprove('KEEP', { inventory: ['approve'] }, { idStore: 'otra' })).toBe(false)
    expect(await canApprove('KEEP', {}, { isOwner: true, idStore: 'otra' })).toBe(false)
  })

  it('mensajes reflejan lo realmente dado de baja y lo comprometido', async () => {
    execute.mockResolvedValue({ ...done, writtenOff: [{ unitType: 'PRODUCT', unitId: 'combo', name: 'c', units: 7 }], committedUnits: 3 })
    expect(await run('WRITE_OFF', { inventory: ['update'] })).toMatchObject({ writtenOffUnits: 7, message: expect.stringContaining('Se dieron de baja 7 unidades') })
    execute.mockResolvedValue({ ...done, committedUnits: 3 })
    const none = await run('WRITE_OFF', { inventory: ['update'] }) as { message: string, writtenOffUnits: number }

    expect(none.writtenOffUnits).toBe(0)
    expect(none.message).toContain('No había unidades libres para dar de baja')
    expect(none.message).toContain('3 unidades comprometidas')
    expect(none.message).not.toContain('se conserva')
  })

  it('un DisableProductError se devuelve como resultado con su código', async () => {
    execute.mockRejectedValue(new DisableProductError('PRODUCT_ARCHIVED', 'archivado'))
    expect(await run('KEEP', {})).toMatchObject({ success: false, code: 'PRODUCT_ARCHIVED', message: 'archivado' })
  })
})
