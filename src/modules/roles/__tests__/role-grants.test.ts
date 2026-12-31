/** @jest-environment node */
/** Quien administra roles sin ser propietario no puede conceder lo que no tiene, ni ampliándose su propio rol. */
const service = { create: jest.fn(), update: jest.fn(), findById: jest.fn() }

jest.mock('../infrastructure/services', () => ({ RoleServicesTenantFactory: () => service }))
jest.mock('@modules/employees/infrastructure/realtime/notify-role-members', () => ({ notifyRoleMembers: jest.fn(async () => undefined) }))

import { rolesResolvers } from '../interfaces/graphql/resolvers/roles.resolver'

const { Mutation } = rolesResolvers as unknown as {
  Mutation: Record<'createRoleMutation' | 'updateRoleMutation', (parent: unknown, args: unknown, context: unknown) => Promise<unknown>>
}
const context = (permissions: Record<string, string[]>, isOwner = false) =>
  ({ restaurant: 'store-1', access: { idStore: 'store-1', isOwner, permissions }, pubsub: {} })
const manager = context({ roles: ['read', 'create', 'update'], orders: ['read'] })
const outcome = async (run: Promise<unknown>) => JSON.stringify(await run.catch((error: { message: string }) => ({ thrown: error.message })))

beforeEach(() => {
  jest.clearAllMocks()
  service.create.mockResolvedValue({ idRole: 'r-1' })
  service.update.mockResolvedValue({ idRole: 'r-1' })
  service.findById.mockResolvedValue({ idRole: 'r-1', permissions: { roles: ['read'], reports: ['read'] } })
})

describe('concesión de permisos', () => {
  it('rechaza crear o ampliar un rol con permisos que el actor no tiene', async () => {
    expect(await outcome(Mutation.createRoleMutation(null, { input: { name: 'X', permissions: { finance: ['read'] } } }, manager))).toContain('No puedes conceder permisos')
    expect(await outcome(Mutation.updateRoleMutation(null, { idRole: 'r-1', input: { permissions: { orders: ['read', 'delete'] } } }, manager))).toContain('No puedes conceder permisos')
    expect(service.create).not.toHaveBeenCalled()
    expect(service.update).not.toHaveBeenCalled()
  })

  it('permite conceder lo propio, conservar lo que el rol ya tenía y cambiar solo el nombre', async () => {
    await Mutation.createRoleMutation(null, { input: { name: 'X', permissions: { orders: ['read'] } } }, manager)
    await Mutation.updateRoleMutation(null, { idRole: 'r-1', input: { permissions: { reports: ['read'], orders: ['read'] } } }, manager)
    await Mutation.updateRoleMutation(null, { idRole: 'r-1', input: { name: 'Otro' } }, manager)
    expect(service.create).toHaveBeenCalledTimes(1)
    expect(service.update).toHaveBeenCalledTimes(2)
  })

  it('el propietario concede cualquier permiso', async () => {
    await Mutation.updateRoleMutation(null, { idRole: 'r-1', input: { permissions: { finance: ['read', 'update'] } } }, context({}, true))
    expect(service.update).toHaveBeenCalledTimes(1)
  })
})
