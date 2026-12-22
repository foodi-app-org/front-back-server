/** @jest-environment node */
const mockUpdates: Array<{ schema: string, values: unknown, transaction: unknown }> = []
const mockTx = { id: 'tx' }
const mockState = { tenantRows: 1 }

jest.mock('../../../../shared/infrastructure/db/sequelize/sequelize.connect', () => ({
  __esModule: true,
  default: () => ({ transaction: async (cb: (tx: unknown) => Promise<unknown>) => await cb(mockTx) })
}))
jest.mock('../../../../shared/infrastructure/db/sequelize/orm/models', () => ({
  models: {
    Store: {
      schema: (schema: string) => ({
        update: jest.fn(async (values: unknown, options: { transaction: unknown }) => {
          mockUpdates.push({ schema, values, transaction: options.transaction })

          return [schema === 'public' ? 1 : mockState.tenantRows]
        }),
        findOne: jest.fn(async () => ({ idStore: 'st-1', scheduleOpenAll: true }))
      })
    }
  }
}))
jest.mock('../../../user/infrastructure/db/sequelize/models/sequelize-user.model', () => ({ SequelizeUserModel: {} }))
jest.mock('../../../auth/infrastructure/db/sequelize/models/sequelize-session-audit.models', () => ({ SequelizeTemporarySessionModel: {} }))
jest.mock('../../../auth/infrastructure/services/temporary-session.guard', () => ({ forgetTemporarySession: jest.fn() }))
jest.mock('../../../employees/infrastructure/db/sequelize/models/sequelize-employee-access.model', () => ({ SequelizeEmployeeAccessCodeModel: {} }))
jest.mock('../../../employees/infrastructure/db/sequelize/models/sequelize-pending-invitation.model', () => ({ SequelizePendingInvitationModel: {} }))
jest.mock('../../../employees/infrastructure/db/sequelize/models/sequelize-store-membership.model', () => ({ SequelizeStoreMembershipModel: {} }))

import { SequelizeStoreRepository } from './sequelize-store.controller.repository'

/** «Abierto 24/7»: getStore lee el esquema público; el resto de módulos, el del tenant. */
describe('updateScheduleOpenAll: ambos esquemas en una transacción', () => {
  beforeEach(() => { mockUpdates.length = 0; mockState.tenantRows = 1 })

  it('escribe tenant y público con la misma transacción', async () => {
    await expect(new SequelizeStoreRepository('tenant_a').updateScheduleOpenAll('st-1', true)).resolves.toEqual(expect.objectContaining({ idStore: 'st-1' }))
    expect(mockUpdates.map(update => update.schema)).toEqual(['tenant_a', 'public'])
    expect(mockUpdates.every(update => update.transaction === mockTx)).toBe(true)
    expect(mockUpdates[0].values).toEqual({ scheduleOpenAll: true })
  })

  it('desde el esquema público no duplica la escritura', async () => {
    await new SequelizeStoreRepository('public').updateScheduleOpenAll('st-1', false)
    expect(mockUpdates.map(update => update.schema)).toEqual(['public'])
  })

  it('si el comercio no existe en su esquema devuelve null', async () => {
    mockState.tenantRows = 0
    await expect(new SequelizeStoreRepository('tenant_a').updateScheduleOpenAll('st-x', true)).resolves.toBeNull()
  })
})
