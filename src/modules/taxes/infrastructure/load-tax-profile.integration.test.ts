/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * H12a: cableado REAL de loadTaxProfile (sin mocks): StoreSettings vía AppConfigurationServices
 * y taxRegime de StoreLegalProfile (public) sobre un tenant SQLite temporal.
 */
const STORE = 'store-tax-profile-it'
const owner = { id: 'owner-tax-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, owner)

jest.setTimeout(120_000)

/** R4.08: activar impuestos exige tienda en Colombia (countries.cCalCod = '57'). */
const colombianStore = async (idStore: string) => {
  const Countries = sandbox.db.models.Countries.schema('public')
  const co = (await Countries.findOne({ where: { cCalCod: '57' } })) ?? await Countries.create({ cName: 'Colombia', cCalCod: '57' })
  const Store = sandbox.db.models.Store.schema('public')
  const cId = co.get('cId')

  if (await Store.findOne({ where: { idStore } })) await Store.update({ cId }, { where: { idStore } })
  else {
    const userId = `user-${idStore}`

    await sandbox.db.models.User.schema('public').create({ id: userId, email: `${userId}@test.local`, name: userId })
    await Store.create({ idStore, id: userId, storeName: idStore, deliveryTimeMinutes: 30, emailStore: `${idStore}@test.local`, storePhone: '3000000000', cId })
  }
}

describe('loadTaxProfile — integración SQLite', () => {
  beforeAll(async () => {
    await sandbox.setup()
    for (const idStore of [STORE, 'store-tax-profile-ciiu', 'store-tax-profile-versions']) await colombianStore(idStore)
  })

  it('lee las llaves reales de StoreSettings y el régimen del perfil legal', async () => {
    const { loadTaxProfile } = require('./load-tax-profile')
    const { AppConfigurationServices } = require('@modules/app_configurations/main/factories/app-configuration-services.factory')
    const { ConfigurationScope } = require('@modules/app_configurations/domain/entities/app-configuration.entity')

    expect(await loadTaxProfile(STORE)).toMatchObject({ taxEnabled: false, taxEnabledDeclared: null, defaultTaxCode: null, regime: null })

    const key = (k: string, value: unknown) => ({ scope: ConfigurationScope.STORE, ownerId: STORE, componentName: 'StoreSettings', key: k, value })

    await AppConfigurationServices.upsertMany.execute([
      key('taxEnabled', true), key('taxActivity', 'RESTAURANT_INC'), key('pricesIncludeTax', true), key('deliveryTaxable', false)
    ])
    expect(await loadTaxProfile(STORE)).toEqual({
      taxEnabled: true, taxEnabledDeclared: true, activity: 'RESTAURANT_INC', activitySource: 'CONFIG', primaryActivity: null, regime: null, isFranchise: false, vatResponsible: true, exemptProducer: null, incResponsible: true, incResponsibleDeclared: null, defaultTaxCode: 'INC_8', pricesIncludeTax: true, deliveryTaxable: false
    })

    const at = new Date()

    await sandbox.db.models.StoreLegalProfile.schema('public').create({
      idStore: STORE, personType: 'NATURAL', documentType: 'CC', documentNumber: '1000', businessName: 'Tienda',
      taxRegime: 'NO_RESPONSABLE_IVA', termsVersion: '1', acceptedTermsAt: at, acceptedPrivacyAt: at, acceptedFundsOriginAt: at
    })
    expect(await loadTaxProfile(STORE)).toMatchObject({ regime: 'NO_RESPONSABLE_IVA', defaultTaxCode: 'INC_8' }) // restaurante: la no responsabilidad de IVA no quita el INC
  })

  it('sin taxActivity deriva la actividad del CIIU principal (join real); taxActivity explícito gana', async () => {
    const { loadTaxProfile } = require('./load-tax-profile')
    const { AppConfigurationServices } = require('@modules/app_configurations/main/factories/app-configuration-services.factory')
    const { ConfigurationScope } = require('@modules/app_configurations/domain/entities/app-configuration.entity')
    const CIIU_STORE = 'store-tax-profile-ciiu'
    const at = new Date()
    const EA = sandbox.db.models.EconomicActivity.schema('public')
    const SEA = sandbox.db.models.StoreEconomicActivity.schema('public')
    // El catálogo CIIU puede venir sembrado por la migración: reutiliza la fila si existe.
    const ciiu = async (eaCode: string, eaName: string, eaSection: string) =>
      (await EA.findOne({ where: { eaCode } })) ?? await EA.create({ eaCode, eaName, eaSection, eaSectionName: eaSection })
    const restaurant = await ciiu('5611', 'Expendio a la mesa de comidas preparadas', 'I')
    const retail = await ciiu('4711', 'Comercio al por menor en establecimientos no especializados', 'G')

    await sandbox.db.models.StoreLegalProfile.schema('public').create({
      idStore: CIIU_STORE, personType: 'NATURAL', documentType: 'CC', documentNumber: '2000', businessName: 'Restaurante',
      taxRegime: 'RESPONSABLE_IVA', termsVersion: '1', acceptedTermsAt: at, acceptedPrivacyAt: at, acceptedFundsOriginAt: at
    })
    await SEA.bulkCreate([
      { idStore: CIIU_STORE, eaId: retail.eaId, isPrimary: false },
      { idStore: CIIU_STORE, eaId: restaurant.eaId, isPrimary: true }
    ])

    expect(await loadTaxProfile(CIIU_STORE)).toMatchObject({
      activity: 'RESTAURANT_INC', activitySource: 'MERCHANT', defaultTaxCode: 'INC_8', regime: 'RESPONSABLE_IVA',
      primaryActivity: { code: '5611', name: restaurant.eaName }
    })

    // Solo cuenta la principal: invertir isPrimary cambia la actividad derivada.
    await SEA.update({ isPrimary: false }, { where: { idStore: CIIU_STORE, eaId: restaurant.eaId } })
    await SEA.update({ isPrimary: true }, { where: { idStore: CIIU_STORE, eaId: retail.eaId } })
    expect(await loadTaxProfile(CIIU_STORE)).toMatchObject({ activity: 'RETAIL_IVA', activitySource: 'MERCHANT', primaryActivity: { code: '4711' } })

    // Activar impuestos sin taxActivity: la validación cruzada acepta la actividad derivada del CIIU.
    const key = (k: string, value: unknown) => ({ scope: ConfigurationScope.STORE, ownerId: CIIU_STORE, componentName: 'StoreSettings', key: k, value })

    await expect(AppConfigurationServices.upsert.execute(key('taxEnabled', true))).resolves.toBeDefined()

    await AppConfigurationServices.upsert.execute(key('taxActivity', 'RESTAURANT_INC'))
    expect(await loadTaxProfile(CIIU_STORE)).toMatchObject({ activity: 'RESTAURANT_INC', activitySource: 'CONFIG', defaultTaxCode: 'INC_8' })
  })

  it('R4.02/R4.04/R4.06: cambio inmediato y programado con versión; cada venta usa el perfil vigente en su fecha', async () => {
    const { loadTaxProfile } = require('./load-tax-profile')
    const { AppConfigurationServices } = require('@modules/app_configurations/main/factories/app-configuration-services.factory')
    const { ConfigurationScope } = require('@modules/app_configurations/domain/entities/app-configuration.entity')
    const { MerchantLegalServices } = require('@modules/merchant_legal/infrastructure/services')
    const VERSIONED = 'store-tax-profile-versions'
    const created = new Date()

    await sandbox.db.models.StoreLegalProfile.schema('public').create({
      idStore: VERSIONED, personType: 'NATURAL', documentType: 'CC', documentNumber: '3000', businessName: 'Rest',
      taxRegime: 'NO_RESPONSABLE_IVA', termsVersion: '1', acceptedTermsAt: created, acceptedPrivacyAt: created, acceptedFundsOriginAt: created
    })
    await AppConfigurationServices.upsertMany.execute(['taxEnabled', 'taxActivity'].map((k, i) => ({
      scope: ConfigurationScope.STORE, ownerId: VERSIONED, componentName: 'StoreSettings', key: k, value: i === 0 ? true : 'RETAIL_IVA'
    })))
    const beforeChange = new Date()

    expect(await loadTaxProfile(VERSIONED, undefined, beforeChange)).toMatchObject({ regime: 'NO_RESPONSABLE_IVA', defaultTaxCode: 'NO_GRAVADO' })

    // Inmediato: pasa a responsable de IVA; deja versión con actor, motivo y el perfil anterior.
    await new Promise(resolve => setTimeout(resolve, 5))
    const immediate = await MerchantLegalServices.updateStoreLegalProfile.execute(VERSIONED, 'owner-tax-1', {
      taxRegime: 'RESPONSABLE_IVA', isFranchise: false, reason: 'Superó el tope de ingresos'
    })

    expect(immediate).toMatchObject({ supersededCount: 0, version: { actorId: 'owner-tax-1', reason: 'Superó el tope de ingresos', previousSnapshot: { taxRegime: 'NO_RESPONSABLE_IVA' } } })
    expect(await loadTaxProfile(VERSIONED)).toMatchObject({ regime: 'RESPONSABLE_IVA', defaultTaxCode: 'IVA_19' })
    // Una venta fechada antes del cambio sigue resolviendo el perfil anterior.
    expect(await loadTaxProfile(VERSIONED, undefined, beforeChange)).toMatchObject({ regime: 'NO_RESPONSABLE_IVA', defaultTaxCode: 'NO_GRAVADO' })

    // Programado para mañana: no afecta las ventas de hoy; rige desde la fecha.
    const tomorrow = new Date(Date.now() + 24 * 3600 * 1000)

    await MerchantLegalServices.updateStoreLegalProfile.execute(VERSIONED, 'owner-tax-1', {
      taxRegime: 'NO_RESPONSABLE_IVA', isFranchise: false, reason: 'Cambio programado', effectiveFrom: tomorrow.toISOString()
    })
    expect(await loadTaxProfile(VERSIONED)).toMatchObject({ regime: 'RESPONSABLE_IVA', defaultTaxCode: 'IVA_19' })
    expect(await loadTaxProfile(VERSIONED, undefined, new Date(tomorrow.getTime() + 1000))).toMatchObject({ regime: 'NO_RESPONSABLE_IVA', defaultTaxCode: 'NO_GRAVADO' })
    const row = await sandbox.db.models.StoreLegalProfile.schema('public').findOne({ where: { idStore: VERSIONED }, raw: true })

    expect(row.taxRegime).toBe('RESPONSABLE_IVA') // el programado no toca el perfil vigente
    expect(await sandbox.db.models.StoreTaxProfileVersion.schema('public').count({ where: { idStore: VERSIONED } })).toBe(2)

    await expect(MerchantLegalServices.updateStoreLegalProfile.execute(VERSIONED, 'owner-tax-1', {
      taxRegime: 'RESPONSABLE_IVA', isFranchise: false, reason: 'x', effectiveFrom: '2020-01-01T00:00:00Z'
    })).rejects.toThrow('retroactiva')
    await expect(MerchantLegalServices.updateStoreLegalProfile.execute('sin-perfil', 'owner-tax-1', {
      taxRegime: 'RESPONSABLE_IVA', isFranchise: false, reason: 'x'
    })).rejects.toThrow('perfil legal')
  })

  it('H4/H5: la programada vigente se materializa y es el previousSnapshot; un cambio inmediato reemplaza las pendientes', async () => {
    const { loadTaxProfile } = require('./load-tax-profile')
    const { UpdateStoreLegalProfileUseCase } = require('@modules/merchant_legal/application/use-cases/update-store-legal-profile.usecase')
    const { SequelizeStoreLegalProfileRepository } = require('@modules/merchant_legal/infrastructure/repositories/sequelize-merchant-legal.repository')
    const STORE_H = 'store-tax-profile-h4h5'
    const DAY = 24 * 3600 * 1000
    const t0 = new Date()
    let clock = t0
    const useCase = new UpdateStoreLegalProfileUseCase(new SequelizeStoreLegalProfileRepository('public'), () => clock)
    const Profile = sandbox.db.models.StoreLegalProfile.schema('public')
    const rowRegime = async () => (await Profile.findOne({ where: { idStore: STORE_H }, raw: true })).taxRegime

    await Profile.create({
      idStore: STORE_H, personType: 'NATURAL', documentType: 'CC', documentNumber: '4000', businessName: 'Rest',
      taxRegime: 'REGIMEN_SIMPLE', termsVersion: '1', acceptedTermsAt: t0, acceptedPrivacyAt: t0, acceptedFundsOriginAt: t0
    })

    // H4: RS→RC programado para mañana; avanzo el reloj dos días.
    await useCase.execute(STORE_H, 'owner-tax-1', { taxRegime: 'RESPONSABLE_IVA', isFranchise: false, reason: 'RS a RC', effectiveFrom: new Date(t0.getTime() + DAY).toISOString() })
    expect(await rowRegime()).toBe('REGIMEN_SIMPLE')
    clock = new Date(t0.getTime() + 2 * DAY)
    expect(await loadTaxProfile(STORE_H, undefined, clock)).toMatchObject({ regime: 'RESPONSABLE_IVA' })
    // El siguiente cambio (programado) parte del perfil vigente (RC) y materializa la fila.
    const scheduled = await useCase.execute(STORE_H, 'owner-tax-1', { taxRegime: 'NO_RESPONSABLE_IVA', isFranchise: false, reason: 'Programado', effectiveFrom: new Date(t0.getTime() + 3 * DAY).toISOString() })

    expect(scheduled).toMatchObject({ supersededCount: 0, version: { previousSnapshot: { taxRegime: 'RESPONSABLE_IVA' } } })
    expect(await rowRegime()).toBe('RESPONSABLE_IVA')

    // H5: un cambio inmediato posterior reemplaza la programada pendiente; el día 3 no revierte.
    const fix = await useCase.execute(STORE_H, 'owner-tax-1', { taxRegime: 'REGIMEN_SIMPLE', isFranchise: true, reason: 'Corrección' })

    expect(fix).toMatchObject({ supersededCount: 1, version: { previousSnapshot: { taxRegime: 'RESPONSABLE_IVA' } } })
    const Version = sandbox.db.models.StoreTaxProfileVersion.schema('public')

    expect(await Version.findOne({ where: { stpvId: scheduled.version.stpvId }, raw: true })).toMatchObject({ supersededBy: fix.version.stpvId })
    expect(await loadTaxProfile(STORE_H, undefined, new Date(t0.getTime() + 4 * DAY))).toMatchObject({ regime: 'REGIMEN_SIMPLE', isFranchise: true })
    expect(await rowRegime()).toBe('REGIMEN_SIMPLE')

    // Cancelación explícita de una programada pendiente; no se cancela dos veces.
    const again = await useCase.execute(STORE_H, 'owner-tax-1', { taxRegime: 'RESPONSABLE_IVA', isFranchise: false, reason: 'Otra', effectiveFrom: new Date(t0.getTime() + 5 * DAY).toISOString() })

    await useCase.cancelScheduled(STORE_H, again.version.stpvId)
    expect(await loadTaxProfile(STORE_H, undefined, new Date(t0.getTime() + 6 * DAY))).toMatchObject({ regime: 'REGIMEN_SIMPLE' })
    await expect(useCase.cancelScheduled(STORE_H, again.version.stpvId)).rejects.toThrow('programado pendiente')
    await expect(useCase.cancelScheduled('otra-tienda', fix.version.stpvId)).rejects.toThrow('programado pendiente')
  })
})
