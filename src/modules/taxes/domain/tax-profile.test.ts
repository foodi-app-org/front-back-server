import { resolveLineTax } from './resolve-line-tax'
import { computeTaxPreview } from './tax-preview'
import { buildTaxProfile, defaultTaxCodeFor } from './tax-profile'

describe('R4.06 franquicia (art. 426 par. E.T.)', () => {
  it('restaurante franquicia → IVA_19; sin franquicia sigue INC_8; no responsable de IVA no cobra IVA', () => {
    expect(defaultTaxCodeFor('RESTAURANT_INC', 'RESPONSABLE_IVA', true)).toBe('IVA_19')
    expect(defaultTaxCodeFor('RESTAURANT_INC', 'REGIMEN_SIMPLE', true)).toBe('IVA_19')
    expect(defaultTaxCodeFor('RESTAURANT_INC', 'RESPONSABLE_IVA', false)).toBe('INC_8')
    expect(defaultTaxCodeFor('RESTAURANT_INC', 'NO_RESPONSABLE_IVA', true)).toBe('NO_GRAVADO')
    expect(defaultTaxCodeFor('RETAIL_IVA', 'RESPONSABLE_IVA', true)).toBe('IVA_19')
  })

  it('CIIU 56 + franquicia: producto sin taxCode a 119.000 con IVA incluido → base 100.000, IVA 19.000', () => {
    const store = buildTaxProfile({ taxEnabled: true, pricesIncludeTax: true }, 'RESPONSABLE_IVA', { code: '5611', name: 'Restaurante' }, true)

    expect(store).toMatchObject({ activity: 'RESTAURANT_INC', activitySource: 'MERCHANT', isFranchise: true, defaultTaxCode: 'IVA_19' })
    const tax = resolveLineTax({ product: { taxCode: null }, store, at: new Date('2026-12-01T15:00:00Z') })

    expect(tax).toMatchObject({ code: 'IVA_19', rate: 19, included: true })
    expect(computeTaxPreview(119_000, tax!)).toEqual({ base: 100_000, tax: 19_000 })
  })

  it('taxDefaultCode explícito gana sobre la franquicia; valor no booleano = sin franquicia', () => {
    expect(buildTaxProfile({ taxDefaultCode: 'INC_8' }, 'RESPONSABLE_IVA', { code: '5611', name: 'R' }, true).defaultTaxCode).toBe('INC_8')
    expect(buildTaxProfile({}, 'RESPONSABLE_IVA', { code: '5611', name: 'R' }, 'true')).toMatchObject({ isFranchise: false, defaultTaxCode: 'INC_8' })
  })
})

describe('defaultTaxCodeFor', () => {
  it('por actividad y régimen', () => {
    expect(defaultTaxCodeFor('RESTAURANT_INC', 'RESPONSABLE_IVA')).toBe('INC_8')
    expect(defaultTaxCodeFor('RESTAURANT_INC', 'REGIMEN_SIMPLE')).toBe('INC_8')
    expect(defaultTaxCodeFor('RETAIL_IVA', 'RESPONSABLE_IVA')).toBe('IVA_19')
    expect(defaultTaxCodeFor('RETAIL_IVA', 'REGIMEN_SIMPLE')).toBe('IVA_19')
    expect(defaultTaxCodeFor('RETAIL_IVA', 'NO_RESPONSABLE_IVA')).toBe('NO_GRAVADO')
    expect(defaultTaxCodeFor('RESTAURANT_INC', 'NO_RESPONSABLE_IVA')).toBe('INC_8')
    expect(defaultTaxCodeFor(null, 'RESPONSABLE_IVA')).toBeNull()
    expect(defaultTaxCodeFor('RETAIL_IVA', null)).toBe('IVA_19')
  })
})

describe('buildTaxProfile', () => {
  it('sin configuración: impuestos desactivados (nada cambia)', () => {
    expect(buildTaxProfile({}, null)).toEqual({
      taxEnabled: false, taxEnabledDeclared: null, activity: null, activitySource: null, primaryActivity: null, regime: null, isFranchise: false, vatResponsible: true, exemptProducer: null, incResponsible: true, incResponsibleDeclared: null, defaultTaxCode: null, pricesIncludeTax: null, deliveryTaxable: true
    })
  })

  it('lee las llaves de StoreSettings y el régimen; taxDefaultCode explícito gana', () => {
    const settings = { taxEnabled: true, taxActivity: 'RESTAURANT_INC', pricesIncludeTax: false, deliveryTaxable: false }

    expect(buildTaxProfile(settings, 'REGIMEN_SIMPLE')).toMatchObject({
      taxEnabled: true, activity: 'RESTAURANT_INC', regime: 'REGIMEN_SIMPLE', defaultTaxCode: 'INC_8', pricesIncludeTax: false, deliveryTaxable: false
    })
    expect(buildTaxProfile({ ...settings, taxDefaultCode: 'IVA_5' }, 'RESPONSABLE_IVA').defaultTaxCode).toBe('IVA_5')
  })

  it('valores inválidos caen al default seguro', () => {
    const p = buildTaxProfile({ taxEnabled: 'yes', taxActivity: 'X', taxDefaultCode: 'IVA_16', pricesIncludeTax: 1 }, 'OTRO')

    expect(p).toMatchObject({ taxEnabled: false, activity: null, regime: null, defaultTaxCode: null, pricesIncludeTax: null })
  })
})

describe('buildTaxProfile: actividad efectiva desde el CIIU principal', () => {
  const ciiu = (code: string) => ({ code, name: 'Actividad ' + code })

  it('sin taxActivity: deriva del CIIU (source MERCHANT) y el default sigue al régimen', () => {
    expect(buildTaxProfile({}, 'RESPONSABLE_IVA', ciiu('5611'))).toMatchObject({
      activity: 'RESTAURANT_INC', activitySource: 'MERCHANT', primaryActivity: ciiu('5611'), defaultTaxCode: 'INC_8'
    })
    expect(buildTaxProfile({}, 'REGIMEN_SIMPLE', ciiu('4711'))).toMatchObject({ activity: 'RETAIL_IVA', activitySource: 'MERCHANT', defaultTaxCode: 'IVA_19' })
    expect(buildTaxProfile({}, 'NO_RESPONSABLE_IVA', ciiu('5611')).defaultTaxCode).toBe('INC_8')
  })

  it('taxActivity explícito gana sobre el CIIU (source CONFIG); taxDefaultCode explícito gana sobre ambos', () => {
    expect(buildTaxProfile({ taxActivity: 'RETAIL_IVA' }, 'RESPONSABLE_IVA', ciiu('5611'))).toMatchObject({
      activity: 'RETAIL_IVA', activitySource: 'CONFIG', defaultTaxCode: 'IVA_19', primaryActivity: ciiu('5611')
    })
    expect(buildTaxProfile({ taxDefaultCode: 'IVA_5' }, 'RESPONSABLE_IVA', ciiu('5611')).defaultTaxCode).toBe('IVA_5')
  })

  it('taxActivity inválido no bloquea la derivación; sin CIIU → null', () => {
    expect(buildTaxProfile({ taxActivity: 'X' }, null, ciiu('5630'))).toMatchObject({ activity: 'RESTAURANT_INC', activitySource: 'MERCHANT' })
    expect(buildTaxProfile({}, 'RESPONSABLE_IVA', null)).toMatchObject({ activity: null, activitySource: null, defaultTaxCode: null })
  })
})
