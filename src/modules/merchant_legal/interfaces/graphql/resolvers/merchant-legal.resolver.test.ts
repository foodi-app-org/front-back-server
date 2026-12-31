/** @jest-environment node */
import { LogDanger } from '@shared/utils/logger.utils'

import { LegalProfileError } from '../../../domain/errors/legal-profile.error'
import { MerchantLegalServices } from '../../../infrastructure/services'
import { merchantLegalResolvers } from './merchant-legal.resolver'

jest.mock('@shared/utils/logger.utils', () => ({ LogDanger: jest.fn() }))
jest.mock('@modules/app_configurations/interfaces/graphql/resolvers/app-configuration.resolver', () => ({ getAuthenticatedUserId: () => 'user-1' }))
jest.mock('../../../infrastructure/services', () => ({
  MerchantLegalServices: { updateStoreLegalProfile: { execute: jest.fn(), cancelScheduled: jest.fn() } }
}))
const service = MerchantLegalServices.updateStoreLegalProfile as unknown as { execute: jest.Mock, cancelScheduled: jest.Mock }
const context = { restaurant: 'store-1' } as never
const { updateStoreLegalProfile, cancelScheduledTaxProfileVersion } = merchantLegalResolvers.Mutation

describe('N17: errores de merchant-legal', () => {
  beforeEach(() => jest.clearAllMocks())

  it('rechazo de negocio → su mensaje, sin log', async () => {
    service.execute.mockRejectedValueOnce(new LegalProfileError('El motivo es obligatorio'))
    await expect(updateStoreLegalProfile(null, { input: {} as never }, context)).resolves.toMatchObject({ success: false, message: 'El motivo es obligatorio' })
    service.cancelScheduled.mockRejectedValueOnce(new LegalProfileError('No existe un cambio programado pendiente con ese identificador'))
    await expect(cancelScheduledTaxProfileVersion(null, { stpvId: 'v1' }, context))
      .resolves.toMatchObject({ success: false, message: 'No existe un cambio programado pendiente con ese identificador' })
    expect(LogDanger).not.toHaveBeenCalled()
  })

  it('error inesperado (BD) → mensaje genérico y LogDanger con tienda y operación', async () => {
    service.execute.mockRejectedValueOnce(Object.assign(new Error('relation "store_tax_profile_versions" does not exist'), { name: 'SequelizeDatabaseError' }))
    const result = await updateStoreLegalProfile(null, { input: {} as never }, context)

    expect(result).toMatchObject({ success: false, message: 'No se pudo actualizar el perfil fiscal' })
    expect(result.message).not.toMatch(/relation/)
    expect(LogDanger).toHaveBeenCalledWith(expect.stringMatching(/updateStoreLegalProfile store=store-1: SequelizeDatabaseError/))
    service.cancelScheduled.mockRejectedValueOnce(new Error('lock timeout'))
    await expect(cancelScheduledTaxProfileVersion(null, { stpvId: 'v1' }, context)).resolves.toMatchObject({ message: 'No se pudo cancelar el cambio programado' })
    expect(LogDanger).toHaveBeenCalledWith(expect.stringMatching(/cancelScheduledTaxProfileVersion store=store-1: Error: lock timeout/))
  })
})
