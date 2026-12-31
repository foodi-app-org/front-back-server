import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'

import { buildTaxProfile } from './tax-profile'
import {
 IMPACT_INVALID, IMPACT_NO_TAX, profileAfterChange, simulateTaxProfileImpact
} from './tax-profile-impact'

const at = new Date('2026-12-01T15:00:00.000Z')
const settings = { taxEnabled: true, taxDefaultCode: 'IVA_19' }
const current = buildTaxProfile(settings, 'RESPONSABLE_IVA')
const products = [
  { taxCode: null }, { taxCode: '' }, { taxCode: 'INC_8' }, { taxCode: null, carProId: 'cat-exento' }, { taxCode: 'NO_EXISTE' }
]
const categories = new Map([['cat-exento', { taxCode: 'IVA_EXENTO' }]])

describe('R10.03 taxProfileImpact (simulación con resolveLineTax)', () => {
  it('cambiar taxDefaultCode IVA_19 → INC_8 mueve solo los productos que heredan el default', () => {
    const after = profileAfterChange(settings, { taxDefaultCode: 'INC_8' }, current)

    expect(simulateTaxProfileImpact({ products, categories, before: current, after, at })).toEqual({
      total: 5,
      changed: 2,
      before: [{ code: 'INC_8', count: 1 }, { code: IMPACT_INVALID, count: 1 }, { code: 'IVA_19', count: 2 }, { code: 'IVA_EXENTO', count: 1 }],
      after: [{ code: 'INC_8', count: 3 }, { code: IMPACT_INVALID, count: 1 }, { code: 'IVA_EXENTO', count: 1 }]
    })
  })

  it('activar impuestos: antes todo SIN_IMPUESTO; llaves ausentes no cambian', () => {
    const off = { taxDefaultCode: 'IVA_19', taxEnabled: false }
    const before = buildTaxProfile(off, 'RESPONSABLE_IVA')
    const after = profileAfterChange(off, { taxEnabled: true, taxDefaultCode: undefined }, before)

    expect(after.defaultTaxCode).toBe('IVA_19')
    const impact = simulateTaxProfileImpact({ products, categories, before, after, at })

    expect(impact.before).toEqual([{ code: IMPACT_NO_TAX, count: 5 }])
    expect(impact.changed).toBe(5)
    expect(impact.after).toContainEqual({ code: 'IVA_19', count: 2 })
  })

  it('cambio de actividad sin taxDefaultCode deriva el default (RESTAURANT_INC → INC_8)', () => {
    const base = { taxEnabled: true }
    const before = buildTaxProfile({ ...base, taxActivity: 'RETAIL_IVA' }, 'RESPONSABLE_IVA')
    const after = profileAfterChange({ ...base, taxActivity: 'RETAIL_IVA' }, { taxActivity: 'RESTAURANT_INC' }, before)
    const impact = simulateTaxProfileImpact({ products: [{ taxCode: null }], categories: new Map(), before, after, at })

    expect(impact).toMatchObject({ changed: 1, before: [{ code: 'IVA_19', count: 1 }], after: [{ code: 'INC_8', count: 1 }] })
  })

  it('H10: restaurante que declaró no responder por INC conserva NO_GRAVADO al simular otro cambio', () => {
    // Persona natural CIIU 56 con incResponsible=false declarado y sin taxDefaultCode: el cobro da NO_GRAVADO.
    const base = { taxEnabled: true, taxActivity: 'RESTAURANT_INC', pricesIncludeTax: false }
    const before = buildTaxProfile(base, 'NO_RESPONSABLE_IVA', null, false, false)

    expect(before).toMatchObject({ incResponsible: false, incResponsibleDeclared: false, defaultTaxCode: 'NO_GRAVADO' })
    const after = profileAfterChange(base, { pricesIncludeTax: true }, before)

    expect(after).toMatchObject({ incResponsible: false, defaultTaxCode: 'NO_GRAVADO', pricesIncludeTax: true })
    expect(simulateTaxProfileImpact({ products: [{ taxCode: null }, { taxCode: '' }], categories, before, after, at })).toEqual({
      total: 2, changed: 0, before: [{ code: 'NO_GRAVADO', count: 2 }], after: [{ code: 'NO_GRAVADO', count: 2 }]
    })
    // Sin declarar (legacy) se sigue derivando de taxDefaultCode, como el cobro.
    const legacy = buildTaxProfile(base, 'NO_RESPONSABLE_IVA')

    expect(legacy.incResponsibleDeclared).toBeNull()
    expect(profileAfterChange(base, { pricesIncludeTax: true }, legacy).defaultTaxCode).toBe('INC_8')
    expect(profileAfterChange(base, { taxDefaultCode: 'NO_GRAVADO' }, legacy).incResponsible).toBe(false)
  })

  it('política: requiere settings.read', () => {
    expect(QUERY_POLICIES.taxProfileImpact).toEqual(QUERY_POLICIES.getConfigurationEvents)
  })
})
