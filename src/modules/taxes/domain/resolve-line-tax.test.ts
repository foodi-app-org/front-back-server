import {
 legacyVatWarning, resolveLineTax, TaxResolutionError
} from './resolve-line-tax'
import { computeTaxPreview } from './tax-preview'
import { buildTaxProfile, TaxProfile } from './tax-profile'

const at = new Date('2026-11-30T15:00:00Z')
const store = (over: Partial<TaxProfile> = {}): TaxProfile => ({
  taxEnabled: true, activity: 'RETAIL_IVA', activitySource: 'CONFIG', primaryActivity: null, regime: 'RESPONSABLE_IVA', defaultTaxCode: 'IVA_19', pricesIncludeTax: null, deliveryTaxable: true, ...over
})

describe('resolveLineTax', () => {
  it('taxEnabled false → null aunque el producto tenga categoría', () => {
    expect(resolveLineTax({ product: { taxCode: 'IVA_19', vat: 19 }, store: store({ taxEnabled: false }), at })).toBeNull()
  })

  it('el producto gana sobre el default de la tienda; sin categoría hereda', () => {
    expect(resolveLineTax({ product: { taxCode: 'IVA_5' }, store: store(), at })).toEqual({
      code: 'IVA_5', kind: 'PERCENT', rate: 5, included: true, deductible: true, source: 'PRODUCT'
    })
    expect(resolveLineTax({ product: { taxCode: null }, store: store(), at })?.code).toBe('IVA_19')
  })

  it('H8: taxCode \'\' o blancos hereda el default (no TaxResolutionError); default \'\' = sin default', () => {
    expect(resolveLineTax({ product: { taxCode: '' }, store: store(), at })?.code).toBe('IVA_19')
    expect(resolveLineTax({ product: { taxCode: '  ' }, store: store(), at })?.code).toBe('IVA_19')
    expect(resolveLineTax({ product: { taxCode: '' }, store: store({ defaultTaxCode: '' as never }), at })).toBeNull()
  })

  it('sin categoría de producto ni default → null; el vat legacy no cobra', () => {
    expect(resolveLineTax({ product: { taxCode: null, vat: 19 }, store: store({ defaultTaxCode: null }), at })).toBeNull()
  })

  it('included: producto ?? tienda ?? true', () => {
    expect(resolveLineTax({ product: {}, store: store(), at })?.included).toBe(true)
    expect(resolveLineTax({ product: {}, store: store({ pricesIncludeTax: false }), at })?.included).toBe(false)
    expect(resolveLineTax({ product: { priceIncludesTax: true }, store: store({ pricesIncludeTax: false }), at })?.included).toBe(true)
  })

  it('NO_RESPONSABLE_IVA: familia IVA → NO_GRAVADO; INC se mantiene', () => {
    const s = store({ regime: 'NO_RESPONSABLE_IVA' })

    expect(resolveLineTax({ product: { taxCode: 'IVA_19' }, store: s, at })).toMatchObject({ code: 'NO_GRAVADO', rate: 0, deductible: false })
    expect(resolveLineTax({ product: { taxCode: 'IVA_EXENTO' }, store: s, at })?.code).toBe('NO_GRAVADO')
    expect(resolveLineTax({ product: { taxCode: 'INC_8' }, store: s, at })?.code).toBe('INC_8')
  })

  it('régimen SIMPLE restaurante: INC 8% no descontable', () => {
    expect(resolveLineTax({ product: {}, store: store({ activity: 'RESTAURANT_INC', regime: 'REGIMEN_SIMPLE', defaultTaxCode: 'INC_8' }), at }))
      .toEqual({ code: 'INC_8', kind: 'PERCENT', rate: 8, included: true, deductible: false, source: 'STORE' })
  })

  it('bolsa: PER_UNIT con valor vigente', () => {
    expect(resolveLineTax({ product: { taxCode: 'INC_BOLSA' }, store: store(), at }))
      .toEqual({ code: 'INC_BOLSA', kind: 'PER_UNIT', rate: 0, amountPerUnit: 73, included: true, deductible: false, source: 'PRODUCT' })
  })

  it('categoría desconocida o sin tasa vigente → TaxResolutionError', () => {
    expect(() => resolveLineTax({ product: { taxCode: 'IVA_16' }, store: store(), at })).toThrow(TaxResolutionError)
    expect(() => resolveLineTax({ product: { taxCode: 'INC_BOLSA' }, store: store(), at: new Date('2025-06-01T12:00:00Z') }))
      .toThrow(TaxResolutionError)
  })
})

describe('legacyVatWarning', () => {
  it('avisa solo si el vat legacy 19/5 es lo único configurado', () => {
    const noDefault = store({ defaultTaxCode: null })

    expect(legacyVatWarning({ taxCode: null, vat: '19.00' }, noDefault)).toBe('LEGACY_VAT_IGNORED')
    expect(legacyVatWarning({ taxCode: null, vat: 5 }, noDefault)).toBe('LEGACY_VAT_IGNORED')
    expect(legacyVatWarning({ taxCode: null, vat: 0 }, noDefault)).toBeNull()
    expect(legacyVatWarning({ taxCode: 'IVA_19', vat: 19 }, noDefault)).toBeNull()
    expect(legacyVatWarning({ taxCode: null, vat: 19 }, store())).toBeNull()
    expect(legacyVatWarning({ taxCode: null, vat: 19 }, store({ taxEnabled: false, defaultTaxCode: null }))).toBeNull()
  })
})

describe('R5.01/R5.02 jerarquía producto → categoría → actividad de la categoría → tienda', () => {
  const restaurant = { activityCode: '5611' }
  const grocery = { activityCode: '4711' }

  it('nivel 1: el código explícito del producto gana sobre categoría, actividad y tienda', () => {
    expect(resolveLineTax({ product: { taxCode: 'IVA_5' }, category: { taxCode: 'INC_8', ...restaurant }, store: store(), at })?.code).toBe('IVA_5')
  })

  it('nivel 2: sin código de producto (null o blancos) se usa el de la categoría', () => {
    expect(resolveLineTax({ product: { taxCode: '  ' }, category: { taxCode: 'IVA_EXENTO', ...restaurant }, store: store(), at })?.code).toBe('IVA_EXENTO')
  })

  it('nivel 3: sin código de categoría, la actividad (CIIU) de la categoría: división 56 → INC_8, otra → IVA_19', () => {
    expect(resolveLineTax({ product: {}, category: { taxCode: '', ...restaurant }, store: store(), at })).toMatchObject({ code: 'INC_8', rate: 8, deductible: false })
    expect(resolveLineTax({ product: {}, category: grocery, store: store({ activity: 'RESTAURANT_INC', defaultTaxCode: 'INC_8' }), at })).toMatchObject({ code: 'IVA_19', rate: 19 })
  })

  it('nivel 3 respeta el régimen: NO_RESPONSABLE_IVA → actividad comercial NO_GRAVADO; restaurante sigue INC_8', () => {
    const s = store({ regime: 'NO_RESPONSABLE_IVA' as TaxProfile['regime'] })

    expect(resolveLineTax({ product: {}, category: grocery, store: s, at })?.code).toBe('NO_GRAVADO')
    expect(resolveLineTax({ product: {}, category: restaurant, store: s, at })?.code).toBe('INC_8')
  })

  it('nivel 4: sin categoría, sin código ni CIIU válido en la categoría → default de la tienda', () => {
    expect(resolveLineTax({ product: {}, category: null, store: store(), at })?.code).toBe('IVA_19')
    expect(resolveLineTax({ product: {}, category: { taxCode: null, activityCode: '56' }, store: store(), at })?.code).toBe('IVA_19')
    expect(resolveLineTax({ product: {}, category: {}, store: store({ defaultTaxCode: null }), at })).toBeNull()
  })

  it('código de categoría desconocido lanza, igual que el del producto', () => {
    expect(() => resolveLineTax({ product: {}, category: { taxCode: 'IVA_99' }, store: store(), at })).toThrow(TaxResolutionError)
  })

  it('tienda sin impuestos activos → null aunque la categoría tenga código', () => {
    expect(resolveLineTax({ product: {}, category: { taxCode: 'IVA_19', ...restaurant }, store: store({ taxEnabled: false }), at })).toBeNull()
  })

  it('caso 6 (AUDIT-BRIEF §24): la línea del restaurante resuelve INC_8 y la del supermercado IVA_19 en la misma tienda', () => {
    const s = store({ activity: 'RETAIL_IVA', defaultTaxCode: 'IVA_19' })

    expect(resolveLineTax({ product: {}, category: restaurant, store: s, at })?.code).toBe('INC_8')
    expect(resolveLineTax({ product: {}, category: grocery, store: s, at })?.code).toBe('IVA_19')
  })

  it('legacyVatWarning no avisa si la categoría aporta código', () => {
    expect(legacyVatWarning({ taxCode: null, vat: 19 }, store({ defaultTaxCode: null }), { taxCode: 'IVA_19' })).toBeNull()
    expect(legacyVatWarning({ taxCode: null, vat: 19 }, store({ defaultTaxCode: null }), restaurant)).toBeNull()
    expect(legacyVatWarning({ taxCode: null, vat: 19 }, store({ defaultTaxCode: null }), null)).toBe('LEGACY_VAT_IGNORED')
  })
})

describe('D-11 (RT-03-01): responsable de INC y default de actividad CIIU 56', () => {
  const restaurant = { activityCode: '5611' }
  const preview = (s: TaxProfile, price: number, product = {}) => {
    const tax = resolveLineTax({ product, category: restaurant, store: s, at })

    return tax ? { code: tax.code, ...computeTaxPreview(price, tax) } : null
  }

  it('tienda con NO_GRAVADO explícito y responsable sin declarar (legacy) → 11.900 sin INC (0)', () => {
    const s = buildTaxProfile({ taxEnabled: true, pricesIncludeTax: true, taxDefaultCode: 'NO_GRAVADO' }, 'NO_RESPONSABLE_IVA', { code: '5611', name: 'Restaurante' })

    expect(s.incResponsible).toBe(false)
    expect(preview(s, 11900)).toEqual({ code: 'NO_GRAVADO', base: 11900, tax: 0 })
    expect(resolveLineTax({ product: {}, category: restaurant, store: s, at })?.source).toBe('STORE')
  })

  it('restaurante responsable (sin declarar, sin NO_GRAVADO explícito) sigue en INC_8: 10.800 → base 10.000 / INC 800', () => {
    const s = buildTaxProfile({ taxEnabled: true, pricesIncludeTax: true }, 'REGIMEN_SIMPLE', { code: '5611', name: 'Restaurante' })

    expect(s.incResponsible).toBe(true)
    expect(preview(s, 10800)).toEqual({ code: 'INC_8', base: 10000, tax: 800 })
    expect(resolveLineTax({ product: {}, category: restaurant, store: s, at })?.source).toBe('ACTIVITY')
  })

  it('declarado responsable en el perfil legal gana sobre la derivación: NO_GRAVADO explícito + categoría CIIU 56 → INC 800', () => {
    const s = buildTaxProfile({ taxEnabled: true, pricesIncludeTax: true, taxDefaultCode: 'NO_GRAVADO' }, 'NO_RESPONSABLE_IVA', null, false, true)

    expect(preview(s, 10800)).toEqual({ code: 'INC_8', base: 10000, tax: 800 })
  })

  it('declarado NO responsable sin default explícito → el default de la tienda restaurante es NO_GRAVADO', () => {
    const s = buildTaxProfile({ taxEnabled: true, pricesIncludeTax: true }, 'REGIMEN_SIMPLE', { code: '5611', name: 'Restaurante' }, false, false)

    expect(s.defaultTaxCode).toBe('NO_GRAVADO')
    expect(preview(s, 10800)).toEqual({ code: 'NO_GRAVADO', base: 10800, tax: 0 })
  })

  it('código explícito del producto o de la categoría sigue ganando aunque no sea responsable de INC', () => {
    const s = store({ activity: 'RESTAURANT_INC', defaultTaxCode: 'NO_GRAVADO', incResponsible: false, pricesIncludeTax: true })

    expect(preview(s, 10800, { taxCode: 'INC_8' })).toEqual({ code: 'INC_8', base: 10000, tax: 800 })
    expect(resolveLineTax({ product: {}, category: { ...restaurant, taxCode: 'INC_8' }, store: s, at })).toMatchObject({ code: 'INC_8', source: 'CATEGORY' })
  })

  it('franquicia no responsable de INC conserva IVA_19 (el gate solo aplica al INC)', () => {
    const s = store({ incResponsible: false, isFranchise: true, defaultTaxCode: null })

    expect(resolveLineTax({ product: {}, category: restaurant, store: s, at })?.code).toBe('IVA_19')
  })

  it('legacyVatWarning sigue la misma regla: categoría CIIU 56 sin INC y tienda sin default → avisa', () => {
    expect(legacyVatWarning({ taxCode: null, vat: 19 }, store({ defaultTaxCode: null, incResponsible: false }), restaurant)).toBe('LEGACY_VAT_IGNORED')
  })
})

describe('D-13 (RT-03-04): origen del código (taxSource)', () => {
  it('marca el nivel del que salió el código; sin ninguno → null (el llamador lo marca UNCLASSIFIED)', () => {
    expect(resolveLineTax({ product: { taxCode: 'IVA_5' }, store: store(), at })?.source).toBe('PRODUCT')
    expect(resolveLineTax({ product: {}, category: { taxCode: 'IVA_EXENTO' }, store: store(), at })?.source).toBe('CATEGORY')
    expect(resolveLineTax({ product: {}, store: store(), at })?.source).toBe('STORE')
    expect(resolveLineTax({ product: {}, category: {}, store: store({ defaultTaxCode: null }), at })).toBeNull()
  })
})

describe('C1: responsable de IVA declarado (SIMPLE del numeral 1 del art. 908 ET)', () => {
  const retail = { code: '4711', name: 'Tienda' }
  const settings = { taxEnabled: true }

  it('SIMPLE sin declarar conserva el comportamiento previo: comercio → IVA_19', () => {
    const profile = buildTaxProfile(settings, 'REGIMEN_SIMPLE', retail)

    expect(profile.vatResponsible).toBe(true)
    expect(profile.defaultTaxCode).toBe('IVA_19')
    expect(resolveLineTax({ product: { taxCode: null }, store: profile, at })?.code).toBe('IVA_19')
  })

  it('SIMPLE declarado no responsable: default NO_GRAVADO y los códigos IVA del producto no cobran', () => {
    const profile = buildTaxProfile(settings, 'REGIMEN_SIMPLE', retail, false, null, false)

    expect(profile.vatResponsible).toBe(false)
    expect(profile.defaultTaxCode).toBe('NO_GRAVADO')
    expect(resolveLineTax({ product: { taxCode: 'IVA_19' }, store: profile, at })).toMatchObject({ code: 'NO_GRAVADO', rate: 0 })
    expect(resolveLineTax({ product: { taxCode: 'IVA_5' }, store: profile, at })?.code).toBe('NO_GRAVADO')
  })

  it('SIMPLE declarado responsable y RESPONSABLE_IVA: cobran IVA', () => {
    expect(buildTaxProfile(settings, 'REGIMEN_SIMPLE', retail, false, null, true).defaultTaxCode).toBe('IVA_19')
    expect(buildTaxProfile(settings, 'RESPONSABLE_IVA', retail).vatResponsible).toBe(true)
  })

  it('NO_RESPONSABLE_IVA sin declarar sigue derivando no responsable', () => {
    const profile = buildTaxProfile(settings, 'NO_RESPONSABLE_IVA', retail)

    expect(profile.vatResponsible).toBe(false)
    expect(resolveLineTax({ product: { taxCode: 'IVA_19' }, store: profile, at })?.code).toBe('NO_GRAVADO')
  })

  it('restaurante SIMPLE no responsable de IVA mantiene INC 8 %; la franquicia queda NO_GRAVADO', () => {
    const restaurant = { code: '5611', name: 'Restaurante' }

    expect(buildTaxProfile(settings, 'REGIMEN_SIMPLE', restaurant, false, null, false).defaultTaxCode).toBe('INC_8')
    expect(buildTaxProfile(settings, 'REGIMEN_SIMPLE', restaurant, true, null, false).defaultTaxCode).toBe('NO_GRAVADO')
  })

  it('categoría con CIIU de comercio en tienda no responsable: el default de actividad no cobra IVA', () => {
    const profile = buildTaxProfile({ taxEnabled: true, taxDefaultCode: 'NO_GRAVADO' }, 'REGIMEN_SIMPLE', retail, false, null, false)

    expect(resolveLineTax({ product: { taxCode: null }, category: { activityCode: '4711' }, store: profile, at })?.code).toBe('NO_GRAVADO')
  })

  it('perfil armado sin el campo (dobles de prueba) deriva del régimen', () => {
    expect(resolveLineTax({ product: { taxCode: 'IVA_19' }, store: store({ regime: 'NO_RESPONSABLE_IVA' as never }), at })?.code).toBe('NO_GRAVADO')
    expect(resolveLineTax({ product: { taxCode: 'IVA_19' }, store: store(), at })?.code).toBe('IVA_19')
  })
})

describe('C6: el impuesto de bolsas solo lo recauda el responsable de IVA (art. 512-15 ET)', () => {
  it('responsable de IVA: INC_BOLSA por unidad', () => {
    expect(resolveLineTax({ product: { taxCode: 'INC_BOLSA' }, store: store(), at })).toMatchObject({ code: 'INC_BOLSA', kind: 'PER_UNIT', amountPerUnit: 73 })
  })

  it('no responsable de IVA (régimen o declarado en SIMPLE): la bolsa pasa a NO_GRAVADO', () => {
    expect(resolveLineTax({ product: { taxCode: 'INC_BOLSA' }, store: store({ regime: 'NO_RESPONSABLE_IVA' as never }), at })).toMatchObject({ code: 'NO_GRAVADO', kind: 'PERCENT', rate: 0 })
    expect(resolveLineTax({ product: { taxCode: 'INC_BOLSA' }, store: store({ regime: 'REGIMEN_SIMPLE' as never, vatResponsible: false }), at })?.code).toBe('NO_GRAVADO')
  })

  it('el INC del 8 % no depende de la responsabilidad de IVA', () => {
    expect(resolveLineTax({ product: { taxCode: 'INC_8' }, store: store({ regime: 'NO_RESPONSABLE_IVA' as never }), at })?.code).toBe('INC_8')
  })
})

describe('C3: bienes exentos solo para productores (arts. 439 y 477 ET)', () => {
  const retail = { code: '4711', name: 'Tienda' }
  const profile = (exemptProducer: boolean | null) => buildTaxProfile({ taxEnabled: true }, 'RESPONSABLE_IVA', retail, false, null, null, exemptProducer)

  it('sin declarar o productor: IVA_EXENTO se conserva', () => {
    expect(profile(null).exemptProducer).toBeNull()
    expect(resolveLineTax({ product: { taxCode: 'IVA_EXENTO' }, store: profile(null), at })?.code).toBe('IVA_EXENTO')
    expect(resolveLineTax({ product: { taxCode: 'IVA_EXENTO' }, store: profile(true), at })?.code).toBe('IVA_EXENTO')
    expect(resolveLineTax({ product: { taxCode: 'IVA_EXENTO' }, store: store(), at })?.code).toBe('IVA_EXENTO')
  })

  it('declarado no productor: IVA_EXENTO se vende como IVA_EXCLUIDO (tasa 0, no descontable)', () => {
    expect(resolveLineTax({ product: { taxCode: 'IVA_EXENTO' }, store: profile(false), at }))
      .toEqual({ code: 'IVA_EXCLUIDO', kind: 'PERCENT', rate: 0, included: true, deductible: false, source: 'PRODUCT' })
  })

  it('no productor: el resto de códigos no cambia; el default exento de la tienda también se convierte', () => {
    expect(resolveLineTax({ product: { taxCode: 'IVA_19' }, store: profile(false), at })?.code).toBe('IVA_19')
    expect(resolveLineTax({ product: { taxCode: 'IVA_EXCLUIDO' }, store: profile(false), at })?.code).toBe('IVA_EXCLUIDO')
    const exemptDefault = buildTaxProfile({ taxEnabled: true, taxDefaultCode: 'IVA_EXENTO' }, 'RESPONSABLE_IVA', retail, false, null, null, false)

    expect(resolveLineTax({ product: { taxCode: null }, store: exemptDefault, at })).toMatchObject({ code: 'IVA_EXCLUIDO', source: 'STORE' })
  })

  it('no responsable de IVA: sigue pasando a NO_GRAVADO, sea o no productor', () => {
    const notResponsible = buildTaxProfile({ taxEnabled: true }, 'NO_RESPONSABLE_IVA', retail, false, null, null, false)

    expect(resolveLineTax({ product: { taxCode: 'IVA_EXENTO' }, store: notResponsible, at })?.code).toBe('NO_GRAVADO')
  })
})
