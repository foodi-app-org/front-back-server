/** @jest-environment node */
import { loadTaxProfile } from './load-tax-profile'

jest.mock('@modules/app_configurations/main/factories/app-configuration-services.factory', () => ({ AppConfigurationServices: {} }))
jest.mock('@shared/infrastructure/db/sequelize/orm/models', () => ({ models: {} }))
jest.mock('./read-primary-activity', () => ({ readPrimaryActivity: jest.fn() }))

describe('loadTaxProfile', () => {
  it('combina StoreSettings y el régimen legal de la tienda', async () => {
    const readSettings = jest.fn(async () => ({ taxEnabled: true, taxActivity: 'RETAIL_IVA' }))
    const readLegal = jest.fn(async () => ({ taxRegime: 'NO_RESPONSABLE_IVA' }))
    const readPrimaryActivity = jest.fn(async () => null)
    const at = new Date('2026-12-01T15:00:00Z')
    const profile = await loadTaxProfile('store-1', { readSettings, readLegal, readPrimaryActivity }, at)

    expect(readPrimaryActivity).toHaveBeenCalledWith('store-1')
    expect(readSettings).toHaveBeenCalledWith('store-1')
    expect(readLegal).toHaveBeenCalledWith('store-1', at)
    expect(profile).toMatchObject({ taxEnabled: true, activity: 'RETAIL_IVA', regime: 'NO_RESPONSABLE_IVA', defaultTaxCode: 'NO_GRAVADO' })
  })

  it('R4.06: la franquicia del perfil vigente pasa al perfil y cambia el default del restaurante', async () => {
    const profile = await loadTaxProfile('s', {
      readSettings: async () => ({ taxEnabled: true, taxActivity: 'RESTAURANT_INC' }),
      readLegal: async () => ({ taxRegime: 'RESPONSABLE_IVA', isFranchise: true }),
      readPrimaryActivity: async () => null
    })

    expect(profile).toMatchObject({ isFranchise: true, defaultTaxCode: 'IVA_19' })
  })

  it('propaga errores de lectura (no los convierte en "sin impuestos")', async () => {
    await expect(loadTaxProfile('s', { readSettings: async () => { throw new Error('db') }, readLegal: async () => null, readPrimaryActivity: async () => null }))
      .rejects.toThrow('db')
  })
})
