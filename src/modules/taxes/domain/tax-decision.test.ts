import {
 blocksSaleByTaxDecision, buildTaxProfile, isTaxDecisionPending, requiresTaxDecision
} from './tax-profile'

const profile = (settings: Record<string, unknown>, regime: string | null, inc: boolean | null = null, vat: boolean | null = null) =>
  buildTaxProfile(settings, regime, null, false, inc, vat)

describe('decisión de impuestos (H-04)', () => {
  it.each([
    ['responsable de IVA', 'RESPONSABLE_IVA', null, null, true],
    ['SIMPLE sin declarar IVA', 'REGIMEN_SIMPLE', null, null, true],
    ['SIMPLE que declaró no responder por IVA', 'REGIMEN_SIMPLE', null, false, false],
    ['no responsable', 'NO_RESPONSABLE_IVA', null, null, false],
    ['no responsable de IVA que declaró INC', 'NO_RESPONSABLE_IVA', true, null, true],
    ['sin perfil legal', null, null, null, false]
  ])('%s', (_name, regime, inc, vat, required) => {
    expect(requiresTaxDecision(profile({}, regime, inc, vat))).toBe(required)
    expect(isTaxDecisionPending(profile({}, regime, inc, vat))).toBe(required)
    // Un valor guardado se respeta, también «no».
    expect(isTaxDecisionPending(profile({ taxEnabled: false }, regime, inc, vat))).toBe(false)
    expect(isTaxDecisionPending(profile({ taxEnabled: true }, regime, inc, vat))).toBe(false)
  })

  it('solo detiene la primera venta: a quien ya vende se le advierte', () => {
    const pending = profile({}, 'RESPONSABLE_IVA')

    expect(blocksSaleByTaxDecision(pending)).toBe(true)
    expect(blocksSaleByTaxDecision({ ...pending, hasSales: false })).toBe(true)
    expect(blocksSaleByTaxDecision({ ...pending, hasSales: true })).toBe(false)
    expect(blocksSaleByTaxDecision(profile({ taxEnabled: false }, 'RESPONSABLE_IVA'))).toBe(false)
  })

  it('sin definir no cambia el cálculo: taxEnabled sigue siendo false', () => {
    expect(profile({}, 'RESPONSABLE_IVA')).toMatchObject({ taxEnabled: false, taxEnabledDeclared: null })
    expect(profile({ taxEnabled: 'sí' }, 'RESPONSABLE_IVA').taxEnabledDeclared).toBeNull()
  })
})
