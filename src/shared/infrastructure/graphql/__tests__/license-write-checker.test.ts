/** @jest-environment node */
import { LicensingServices } from '@modules/licensing/main/licensing.factory'

import { applyAuthorization } from '../../authorization/authorize'
import resolvers from '../resolvers'

jest.mock('../../authorization/access-resolver', () => ({
  ...jest.requireActual('../../authorization/access-resolver'),
  isValidStoreId: () => true,
  getMembership: async () => ({ idStore: 's1', isOwner: true, permissions: {} })
}))

/** The central resolvers register the plan gate on import: without it every store without a plan could write again. */
it('los resolvers reales, envueltos como en server.ts, rechazan una mutación cerrada de un comercio sin plan', async () => {
  const writeBlock = jest.spyOn(LicensingServices.license, 'writeBlock').mockResolvedValue('Sin plan')
  const { Mutation } = applyAuthorization(resolvers as unknown as Record<string, unknown>) as unknown as
    { Mutation: Record<string, (...args: unknown[]) => Promise<unknown>> }

  await expect(Mutation.updateStoreLegalProfile(null, {}, { User: { id: 'u1' }, restaurant: 's1' }, null))
    .rejects.toMatchObject({ message: 'Sin plan', extensions: { code: 'LICENSE_REQUIRED' } })
  expect(writeBlock).toHaveBeenCalledWith('s1', 'updateStoreLegalProfile')
})
