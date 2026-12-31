/** @jest-environment node */
import { applyAuthorization } from '@shared/infrastructure/authorization/authorize'

const membership = { idStore: 's1', isOwner: false, permissions: { settings: ['read', 'update', 'create', 'delete'], finance: ['read', 'update'] } }

jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({
  isValidStoreId: () => true,
  getMembership: async () => membership
}))
const mockService = { renewal: jest.fn(async () => ({ renews: true })), setRenewal: jest.fn(async () => ({ renews: false })) }

jest.mock('../../../main/licensing.factory', () => ({ LicensingServices: { license: mockService } }))

import { licenseResolvers } from '../license.resolver'

/** Renovación del plan: solo el propietario, sobre el comercio de su sesión. */
describe('permisos de la renovación', () => {
  const wrapped = applyAuthorization(licenseResolvers as never) as unknown as
    Record<'Query' | 'Mutation', Record<string, (...args: unknown[]) => Promise<unknown>>>
  const context = () => ({ User: { id: 'u1' }, restaurant: 's1' })
  const args = { renew: false, idempotencyKey: 'renewal-key-1', idStore: 'otro' }

  it('un empleado con todos los permisos no la consulta ni la cambia', async () => {
    membership.isOwner = false
    await expect(wrapped.Query.licenseRenewal(null, {}, context(), null)).rejects.toThrow()
    await expect(wrapped.Mutation.setLicenseRenewal(null, args, context(), null)).rejects.toThrow()
    expect(mockService.renewal).not.toHaveBeenCalled()
    expect(mockService.setRenewal).not.toHaveBeenCalled()
  })

  it('sin sesión tampoco', async () => {
    await expect(wrapped.Mutation.setLicenseRenewal(null, args, {}, null)).rejects.toThrow()
    expect(mockService.setRenewal).not.toHaveBeenCalled()
  })

  it('el propietario sí, y siempre sobre el comercio de la sesión', async () => {
    membership.isOwner = true
    await expect(wrapped.Mutation.setLicenseRenewal(null, args, context(), null)).resolves.toEqual({ renews: false })
    expect(mockService.setRenewal).toHaveBeenCalledWith('s1', false, 'renewal-key-1')
  })
})
