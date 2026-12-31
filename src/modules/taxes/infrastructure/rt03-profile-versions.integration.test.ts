/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * RED TEAM 03 — versionado del perfil fiscal (R4.04/R9.06) con el caso de uso y el repositorio reales
 * sobre SQLite: dos cambios programados, cancelación del primero, franquicia y régimen. Oráculo a mano.
 */
const sandbox = createTenantSandbox('store-rt03-versions', { id: 'owner-rt03' })

jest.setTimeout(120_000)

const DAY = 24 * 3600 * 1000

describe('RT-03 versionado del perfil fiscal', () => {
  beforeAll(async () => { await sandbox.setup() })
  afterAll(async () => { await sandbox.teardown() })

  const setup = async (idStore: string, t0: Date) => {
    const { UpdateStoreLegalProfileUseCase } = require('@modules/merchant_legal/application/use-cases/update-store-legal-profile.usecase')
    const { SequelizeStoreLegalProfileRepository } = require('@modules/merchant_legal/infrastructure/repositories/sequelize-merchant-legal.repository')
    const clock = { now: t0 }
    const useCase = new UpdateStoreLegalProfileUseCase(new SequelizeStoreLegalProfileRepository('public'), () => clock.now)

    await sandbox.db.models.StoreLegalProfile.schema('public').create({
      idStore, personType: 'NATURAL', documentType: 'CC', documentNumber: idStore, businessName: 'Rest',
      taxRegime: 'RESPONSABLE_IVA', isFranchise: false, termsVersion: '1', acceptedTermsAt: t0, acceptedPrivacyAt: t0, acceptedFundsOriginAt: t0
    })

    return { useCase, clock }
  }
  /** Régimen/franquicia que resuelve loadTaxProfile real (readLegal real) en `at`. */
  const regimeAt = async (idStore: string, at: Date) => {
    const { loadTaxProfile } = require('./load-tax-profile')
    const p = await loadTaxProfile(idStore, undefined, at)

    return { regime: p.regime, isFranchise: p.isFranchise }
  }

  it('dos cambios programados (A día+2 franquicia, B día+4 no responsable) y cancelación de A: cada fecha resuelve su perfil', async () => {
    const STORE = 'store-rt03-v1'
    const t0 = new Date()
    const { useCase, clock } = await setup(STORE, t0)
    const A = await useCase.execute(STORE, 'owner-rt03', { taxRegime: 'RESPONSABLE_IVA', isFranchise: true, reason: 'Franquicia', effectiveFrom: new Date(t0.getTime() + 2 * DAY).toISOString() })
    const B = await useCase.execute(STORE, 'owner-rt03', { taxRegime: 'NO_RESPONSABLE_IVA', isFranchise: false, reason: 'Régimen', effectiveFrom: new Date(t0.getTime() + 4 * DAY).toISOString() })

    expect(B.version.previousSnapshot).toMatchObject({ taxRegime: 'RESPONSABLE_IVA', isFranchise: false })
    expect(await regimeAt(STORE, new Date(t0.getTime() + DAY))).toEqual({ regime: 'RESPONSABLE_IVA', isFranchise: false })
    expect(await regimeAt(STORE, new Date(t0.getTime() + 3 * DAY))).toEqual({ regime: 'RESPONSABLE_IVA', isFranchise: true })
    expect(await regimeAt(STORE, new Date(t0.getTime() + 5 * DAY))).toEqual({ regime: 'NO_RESPONSABLE_IVA', isFranchise: false })

    clock.now = new Date(t0.getTime() + DAY)
    await useCase.cancelScheduled(STORE, A.version.stpvId)
    // Sin A: entre día+2 y día+4 rige el perfil previo a B (responsable, sin franquicia).
    expect(await regimeAt(STORE, new Date(t0.getTime() + 3 * DAY))).toEqual({ regime: 'RESPONSABLE_IVA', isFranchise: false })
    expect(await regimeAt(STORE, new Date(t0.getTime() + 5 * DAY))).toEqual({ regime: 'NO_RESPONSABLE_IVA', isFranchise: false })
    // Antes de cualquier versión: el perfil original.
    expect(await regimeAt(STORE, new Date(t0.getTime() - DAY))).toEqual({ regime: 'RESPONSABLE_IVA', isFranchise: false })
  })

  it('perfil → default efectivo: restaurante 5611 responsable INC_8; franquicia IVA_19; franquicia + no responsable NO_GRAVADO (D-7)', () => {
    const { buildTaxProfile } = require('@modules/taxes/domain/tax-profile')
    const ciiu = { code: '5611', name: 'R' }

    expect(buildTaxProfile({ taxEnabled: true }, 'RESPONSABLE_IVA', ciiu, false).defaultTaxCode).toBe('INC_8')
    expect(buildTaxProfile({ taxEnabled: true }, 'RESPONSABLE_IVA', ciiu, true).defaultTaxCode).toBe('IVA_19')
    expect(buildTaxProfile({ taxEnabled: true }, 'NO_RESPONSABLE_IVA', ciiu, true).defaultTaxCode).toBe('NO_GRAVADO')
    expect(buildTaxProfile({ taxEnabled: true }, 'NO_RESPONSABLE_IVA', ciiu, false).defaultTaxCode).toBe('INC_8')
  })

  it('el mismo instante exacto del cambio (effectiveFrom == at) ya usa la versión nueva (límite inclusivo)', async () => {
    const STORE = 'store-rt03-v2'
    const t0 = new Date()
    const { useCase } = await setup(STORE, t0)
    const at = new Date(t0.getTime() + 2 * DAY)

    await useCase.execute(STORE, 'owner-rt03', { taxRegime: 'NO_RESPONSABLE_IVA', isFranchise: false, reason: 'x', effectiveFrom: at.toISOString() })
    expect((await regimeAt(STORE, new Date(at.getTime() - 1))).regime).toBe('RESPONSABLE_IVA')
    expect((await regimeAt(STORE, at)).regime).toBe('NO_RESPONSABLE_IVA')
  })
})
