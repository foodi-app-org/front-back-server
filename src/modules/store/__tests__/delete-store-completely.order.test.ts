/** @jest-environment node */
const mockCalls: string[] = []
const mockState = { failTx: false, failDrop: false }
const mockModel = (name: string) => ({
  schema: () => ({
    update: jest.fn(async () => { mockCalls.push(`${name}.update`)

 return [1] }),
    destroy: jest.fn(async () => { mockCalls.push(`${name}.destroy`)

 return 1 }),
    findAll: jest.fn(async () => [])
  })
})
const mockBulkInsert = jest.fn(async () => undefined)
const mockSequelize = {
  getDialect: () => 'postgres',
  getQueryInterface: () => ({ bulkDelete: jest.fn(async () => undefined), bulkInsert: mockBulkInsert }),
  dropSchema: jest.fn(async () => {
    mockCalls.push('dropSchema')
    if (mockState.failDrop) throw new Error('drop failed')
  }),
  transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
    mockCalls.push('tx:begin')
    const result = await cb({})

    if (mockState.failTx) { mockCalls.push('tx:rollback'); throw new Error('tx failed') }
    mockCalls.push('tx:commit')

    return result
  })
}

jest.mock('../../../shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: () => mockSequelize }))
jest.mock('../../../shared/infrastructure/db/sequelize/orm/models', () => ({ models: { Store: mockModel('Store') } }))
jest.mock('../../user/infrastructure/db/sequelize/models/sequelize-user.model', () => ({ SequelizeUserModel: mockModel('User') }))
jest.mock('../../auth/infrastructure/db/sequelize/models/sequelize-session-audit.models', () => ({ SequelizeTemporarySessionModel: mockModel('TemporarySession') }))
jest.mock('../../auth/infrastructure/services/temporary-session.guard', () => ({ forgetTemporarySession: jest.fn() }))
jest.mock('../../employees/infrastructure/db/sequelize/models/sequelize-employee-access.model', () => ({ SequelizeEmployeeAccessCodeModel: mockModel('AccessCode') }))
jest.mock('../../employees/infrastructure/db/sequelize/models/sequelize-pending-invitation.model', () => ({ SequelizePendingInvitationModel: mockModel('Invitation') }))
jest.mock('../../employees/infrastructure/db/sequelize/models/sequelize-store-membership.model', () => ({ SequelizeStoreMembershipModel: mockModel('Membership') }))

import { SequelizeStoreRepository } from '../infrastructure/repositories/sequelize-store.controller.repository'

/** D6: lo público se borra en una tx y el schema del tenant DESPUÉS del commit. */
describe('deleteStoreCompletely: orden público → schema', () => {
  beforeEach(() => { mockCalls.length = 0; mockState.failTx = false; mockState.failDrop = false })

  it('borra el schema solo después de confirmar la transacción pública', async () => {
    await expect(new SequelizeStoreRepository('public').deleteStoreCompletely('st-1')).resolves.toEqual({ storesDeleted: 1, usersDeleted: 0 })
    expect(mockCalls.indexOf('dropSchema')).toBeGreaterThan(mockCalls.indexOf('tx:commit'))
  })

  it('si la transacción pública falla, el schema no se toca (Store y membresías intactos con su schema)', async () => {
    mockState.failTx = true
    await expect(new SequelizeStoreRepository('public').deleteStoreCompletely('st-1')).rejects.toThrow('tx failed')
    expect(mockCalls).not.toContain('dropSchema')
  })

  it('si el DROP falla tras el commit, la tienda queda borrada y el schema se registra como pendiente', async () => {
    mockState.failDrop = true
    mockBulkInsert.mockClear()
    await expect(new SequelizeStoreRepository('public').deleteStoreCompletely('st-1'))
      .resolves.toEqual({ storesDeleted: 1, usersDeleted: 0, schemaDropPending: true })
    expect(mockBulkInsert).toHaveBeenCalledWith(
      { tableName: 'pending_schema_drops', schema: 'public' },
      [expect.objectContaining({ idStore: 'st-1', lastError: 'drop failed', attempts: 1 })],
      expect.anything()
    )
  })
})
