/** @jest-environment node */
import { createTenantSandbox } from '../../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Vista del perfil fiscal del propietario con el repositorio real sobre SQLite: estado vigente,
 * estado de cada versión y aislamiento por tienda.
 */
const sandbox = createTenantSandbox('store-legal-view', { id: 'owner-view' })

jest.setTimeout(120_000)

const DAY = 24 * 3600 * 1000

describe('storeLegalProfile: vista del perfil fiscal', () => {
  beforeAll(async () => { await sandbox.setup() })
  afterAll(async () => { await sandbox.teardown() })

  const setup = async (idStore: string, t0: Date) => {
    const { UpdateStoreLegalProfileUseCase } = require('./update-store-legal-profile.usecase')
    const { GetStoreLegalProfileUseCase } = require('./get-store-legal-profile.usecase')
    const { SequelizeStoreLegalProfileRepository } = require('../../infrastructure/repositories/sequelize-merchant-legal.repository')
    const clock = { now: t0 }
    const repository = new SequelizeStoreLegalProfileRepository('public')

    await sandbox.db.models.StoreLegalProfile.schema('public').create({
      idStore, personType: 'NATURAL', documentType: 'CC', documentNumber: idStore, businessName: `Negocio ${idStore}`,
      taxRegime: 'RESPONSABLE_IVA', isFranchise: false, termsVersion: '1', acceptedTermsAt: t0, acceptedPrivacyAt: t0, acceptedFundsOriginAt: t0
    })

    return {
      clock,
      update: new UpdateStoreLegalProfileUseCase(repository, () => clock.now),
      get: new GetStoreLegalProfileUseCase(repository, () => clock.now)
    }
  }

  it('sin perfil legal devuelve null; sin versiones devuelve el perfil guardado', async () => {
    const t0 = new Date()
    const { get } = await setup('store-view-empty', t0)

    expect(await get.execute('store-view-inexistente')).toBeNull()
    expect(await get.execute('store-view-empty')).toMatchObject({
      personType: 'NATURAL', businessName: 'Negocio store-view-empty',
      current: { taxRegime: 'RESPONSABLE_IVA', isFranchise: false, tradeName: null, incResponsible: null, vatResponsible: null, exemptProducer: null },
      versions: []
    })
  })

  it('cambio inmediato + programado: estados CURRENT y SCHEDULED; al llegar la fecha rige el programado', async () => {
    const STORE = 'store-view-versions'
    const t0 = new Date()
    const { get, update, clock } = await setup(STORE, t0)

    await update.execute(STORE, 'owner-view', { taxRegime: 'REGIMEN_SIMPLE', isFranchise: false, vatResponsible: false, tradeName: 'La Tienda', reason: 'Ingreso al SIMPLE' })
    clock.now = new Date(t0.getTime() + 1000)
    await update.execute(STORE, 'owner-view', { taxRegime: 'RESPONSABLE_IVA', isFranchise: false, reason: 'Sale del SIMPLE', effectiveFrom: new Date(t0.getTime() + 3 * DAY).toISOString() })

    const before = await get.execute(STORE)

    expect(before.current).toMatchObject({ taxRegime: 'REGIMEN_SIMPLE', vatResponsible: false, tradeName: 'La Tienda' })
    expect(before.versions.map((v: { status: string, reason: string }) => [v.status, v.reason])).toEqual([
      ['SCHEDULED', 'Sale del SIMPLE'],
      ['CURRENT', 'Ingreso al SIMPLE']
    ])

    clock.now = new Date(t0.getTime() + 4 * DAY)
    const after = await get.execute(STORE)

    expect(after.current).toMatchObject({ taxRegime: 'RESPONSABLE_IVA', vatResponsible: null })
    expect(after.versions.map((v: { status: string }) => v.status)).toEqual(['CURRENT', 'PAST'])
  })

  it('programado cancelado queda REPLACED y no cambia el estado vigente', async () => {
    const STORE = 'store-view-cancelled'
    const t0 = new Date()
    const { get, update } = await setup(STORE, t0)
    const { version } = await update.execute(STORE, 'owner-view', { taxRegime: 'NO_RESPONSABLE_IVA', isFranchise: false, reason: 'Programado', effectiveFrom: new Date(t0.getTime() + 2 * DAY).toISOString() })

    await update.cancelScheduled(STORE, version.stpvId)
    const view = await get.execute(STORE)

    expect(view.current.taxRegime).toBe('RESPONSABLE_IVA')
    expect(view.versions.map((v: { status: string }) => v.status)).toEqual(['REPLACED'])
  })

  it('C3: declarar no productor de bienes exentos queda en el perfil vigente y en la resolución', async () => {
    const STORE = 'store-view-exempt'
    const { get, update } = await setup(STORE, new Date())

    await update.execute(STORE, 'owner-view', { taxRegime: 'RESPONSABLE_IVA', isFranchise: false, exemptProducer: false, reason: 'Minorista' })
    expect((await get.execute(STORE)).current.exemptProducer).toBe(false)
    const { loadTaxProfile } = require('../../../taxes/infrastructure/load-tax-profile')

    expect((await loadTaxProfile(STORE)).exemptProducer).toBe(false)
  })

  it('no mezcla versiones de otra tienda', async () => {
    const t0 = new Date()
    const a = await setup('store-view-a', t0)
    const b = await setup('store-view-b', t0)

    await a.update.execute('store-view-a', 'owner-view', { taxRegime: 'NO_RESPONSABLE_IVA', isFranchise: false, reason: 'Solo A' })
    expect((await b.get.execute('store-view-b')).versions).toEqual([])
    expect((await b.get.execute('store-view-b')).current.taxRegime).toBe('RESPONSABLE_IVA')
  })
})
