/** @jest-environment node */
import { createTenantSandbox } from '../../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Concurrencia del perfil fiscal (reproducido en el navegador): una pestaña con el perfil en caché no se entera de un
 * cambio hecho en otra; si guarda, reenvía el régimen que leyó y revierte el cambio ajeno en silencio. Con
 * `expectedVersionId` (la versión vigente que vio el formulario) el guardado basado en una versión vieja se rechaza
 * sin escribir nada. Omitirlo conserva el comportamiento anterior (clientes existentes).
 */
const sandbox = createTenantSandbox('store-tax-profile-concurrency', { id: 'owner-tpc' })

jest.setTimeout(120_000)

describe('perfil fiscal: guardado basado en una versión vieja', () => {
  beforeAll(async () => { await sandbox.setup() })
  afterAll(async () => { await sandbox.teardown() })

  const setup = async (idStore: string) => {
    const { UpdateStoreLegalProfileUseCase } = require('./update-store-legal-profile.usecase')
    const { SequelizeStoreLegalProfileRepository } = require('../../infrastructure/repositories/sequelize-merchant-legal.repository')
    let now = new Date('2026-12-19T15:00:00.000Z')

    await sandbox.db.models.StoreLegalProfile.schema('public').create({
      idStore, personType: 'NATURAL', documentType: 'CC', documentNumber: idStore, businessName: 'Comercio ficticio',
      taxRegime: 'NO_RESPONSABLE_IVA', isFranchise: false, termsVersion: '1', acceptedTermsAt: now, acceptedPrivacyAt: now, acceptedFundsOriginAt: now
    })
    const repository = new SequelizeStoreLegalProfileRepository('public')
    const useCase = new UpdateStoreLegalProfileUseCase(repository, () => now)
    const advance = (): void => { now = new Date(now.getTime() + 60_000) }
    const view = async () => await repository.findFiscalView(idStore, now, 20)

    return { useCase, advance, view }
  }
  const versions = async (idStore: string): Promise<number> =>
    await sandbox.db.models.StoreTaxProfileVersion.schema('public').count({ where: { idStore } })

  it('la vista expone la versión vigente (null antes del primer cambio)', async () => {
    const STORE = 'store-tpc-view'
    const { useCase, advance, view } = await setup(STORE)

    expect((await view()).currentVersionId).toBeNull()
    const { version } = await useCase.execute(STORE, 'owner-tpc', { taxRegime: 'REGIMEN_SIMPLE', isFranchise: false, reason: 'Primer cambio', expectedVersionId: null })

    advance()
    expect((await view()).currentVersionId).toBe(version.stpvId)
  })

  it('dos pestañas parten de la misma versión: la segunda en guardar se rechaza y no revierte la primera', async () => {
    const STORE = 'store-tpc-race'
    const { useCase, advance, view } = await setup(STORE)
    const seen = (await view()).currentVersionId

    await useCase.execute(STORE, 'owner-tpc', { taxRegime: 'REGIMEN_SIMPLE', isFranchise: false, reason: 'Pestaña 1', expectedVersionId: seen })
    advance()
    await expect(useCase.execute(STORE, 'owner-tpc', { taxRegime: 'NO_RESPONSABLE_IVA', isFranchise: false, tradeName: 'Otro nombre', reason: 'Pestaña 2 con caché vieja', expectedVersionId: seen }))
      .rejects.toThrow('El perfil fiscal cambió en otra sesión')
    expect((await view()).current.taxRegime).toBe('REGIMEN_SIMPLE')
    expect(await versions(STORE)).toBe(1)
  })

  it('con la versión vigente sí guarda; sin expectedVersionId se conserva el comportamiento anterior', async () => {
    const STORE = 'store-tpc-ok'
    const { useCase, advance, view } = await setup(STORE)
    const first = await useCase.execute(STORE, 'owner-tpc', { taxRegime: 'REGIMEN_SIMPLE', isFranchise: false, reason: 'Uno', expectedVersionId: null })

    advance()
    await useCase.execute(STORE, 'owner-tpc', { taxRegime: 'RESPONSABLE_IVA', isFranchise: false, reason: 'Dos', expectedVersionId: first.version.stpvId })
    advance()
    await useCase.execute(STORE, 'owner-tpc', { taxRegime: 'NO_RESPONSABLE_IVA', isFranchise: false, reason: 'Cliente antiguo' })
    advance()
    expect((await view()).current.taxRegime).toBe('NO_RESPONSABLE_IVA')
    expect(await versions(STORE)).toBe(3)
  })
})
