/** @jest-environment node */
import { createTenantSandbox } from '../../../cash_management/__tests__/support/tenant-sandbox'
import { LEGAL_ENTITY_INC_ERROR, LEGAL_ENTITY_VAT_ERROR } from '../../domain/rules/legal-profile.rules'

/**
 * C2: el cambio del perfil fiscal respeta el tipo de persona del perfil guardado (caso de uso y
 * repositorio reales sobre SQLite). Un cambio rechazado no deja versión ni altera el perfil.
 */
const sandbox = createTenantSandbox('store-c2-responsibility', { id: 'owner-c2' })

jest.setTimeout(120_000)

describe('C2 responsabilidades fiscales según el tipo de persona', () => {
  beforeAll(async () => { await sandbox.setup() })
  afterAll(async () => { await sandbox.teardown() })

  const setup = async (idStore: string, personType: 'NATURAL' | 'JURIDICA') => {
    const { UpdateStoreLegalProfileUseCase } = require('./update-store-legal-profile.usecase')
    const { SequelizeStoreLegalProfileRepository } = require('../../infrastructure/repositories/sequelize-merchant-legal.repository')
    const now = new Date()

    await sandbox.db.models.StoreLegalProfile.schema('public').create({
      idStore, personType, documentType: personType === 'JURIDICA' ? 'NIT' : 'CC', documentNumber: idStore, businessName: 'Restaurante',
      taxRegime: 'RESPONSABLE_IVA', isFranchise: false, termsVersion: '1', acceptedTermsAt: now, acceptedPrivacyAt: now, acceptedFundsOriginAt: now
    })

    return new UpdateStoreLegalProfileUseCase(new SequelizeStoreLegalProfileRepository('public'), () => now)
  }
  const stored = async (idStore: string) => {
    const profile = await sandbox.db.models.StoreLegalProfile.schema('public').findOne({ where: { idStore } })
    const versions = await sandbox.db.models.StoreTaxProfileVersion.schema('public').count({ where: { idStore } })

    return { taxRegime: profile.get('taxRegime'), incResponsible: profile.get('incResponsible') ?? null, versions }
  }

  it('C1: persona jurídica en SIMPLE se declara no responsable de IVA y el perfil fiscal lo resuelve', async () => {
    const STORE = 'store-c1-simple'
    const useCase = await setup(STORE, 'JURIDICA')
    const { version } = await useCase.execute(STORE, 'owner-c2', { taxRegime: 'REGIMEN_SIMPLE', isFranchise: false, vatResponsible: false, reason: 'Solo numeral 1 del art. 908' })

    expect(version.snapshot).toMatchObject({ taxRegime: 'REGIMEN_SIMPLE', vatResponsible: false })
    expect(version.previousSnapshot).toMatchObject({ taxRegime: 'RESPONSABLE_IVA', vatResponsible: null })
    const profile = await sandbox.db.models.StoreLegalProfile.schema('public').findOne({ where: { idStore: STORE } })

    expect(profile.get('vatResponsible')).toBe(false)

    const { loadTaxProfile } = require('../../../taxes/infrastructure/load-tax-profile')
    const resolved = await loadTaxProfile(STORE)

    expect(resolved.regime).toBe('REGIMEN_SIMPLE')
    expect(resolved.vatResponsible).toBe(false)
  })

  it('C1: fuera del SIMPLE una persona jurídica no puede declararse no responsable de IVA', async () => {
    const STORE = 'store-c1-juridica-ordinaria'
    const useCase = await setup(STORE, 'JURIDICA')

    await expect(useCase.execute(STORE, 'owner-c2', { taxRegime: 'RESPONSABLE_IVA', isFranchise: false, vatResponsible: false, reason: 'Prueba' }))
      .rejects.toThrow('La responsabilidad de IVA declarada no coincide con el régimen tributario')
    expect(await stored(STORE)).toEqual({ taxRegime: 'RESPONSABLE_IVA', incResponsible: null, versions: 0 })
  })

  it('persona jurídica no puede declararse no responsable de INC: sin versión ni cambio', async () => {
    const STORE = 'store-c2-juridica-inc'
    const useCase = await setup(STORE, 'JURIDICA')

    await expect(useCase.execute(STORE, 'owner-c2', { taxRegime: 'RESPONSABLE_IVA', isFranchise: false, incResponsible: false, reason: 'Prueba' }))
      .rejects.toThrow(LEGAL_ENTITY_INC_ERROR)
    expect(await stored(STORE)).toEqual({ taxRegime: 'RESPONSABLE_IVA', incResponsible: null, versions: 0 })
  })

  it('persona jurídica no puede pasar a no responsable de IVA, tampoco en un cambio programado', async () => {
    const STORE = 'store-c2-juridica-iva'
    const useCase = await setup(STORE, 'JURIDICA')
    const future = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString()

    await expect(useCase.execute(STORE, 'owner-c2', { taxRegime: 'NO_RESPONSABLE_IVA', isFranchise: false, reason: 'Prueba', effectiveFrom: future }))
      .rejects.toThrow(LEGAL_ENTITY_VAT_ERROR)
    expect(await stored(STORE)).toEqual({ taxRegime: 'RESPONSABLE_IVA', incResponsible: null, versions: 0 })
  })

  it('persona jurídica responsable de INC y persona natural no responsable se aceptan', async () => {
    const juridica = await setup('store-c2-juridica-ok', 'JURIDICA')

    await juridica.execute('store-c2-juridica-ok', 'owner-c2', { taxRegime: 'RESPONSABLE_IVA', isFranchise: false, incResponsible: true, reason: 'Declara INC' })
    expect(await stored('store-c2-juridica-ok')).toEqual({ taxRegime: 'RESPONSABLE_IVA', incResponsible: true, versions: 1 })

    const natural = await setup('store-c2-natural', 'NATURAL')

    await natural.execute('store-c2-natural', 'owner-c2', { taxRegime: 'NO_RESPONSABLE_IVA', isFranchise: false, incResponsible: false, reason: 'Ingresos bajo el tope' })
    expect(await stored('store-c2-natural')).toEqual({ taxRegime: 'NO_RESPONSABLE_IVA', incResponsible: false, versions: 1 })
  })
})
