/** @jest-environment node */
import { mergeDeliveryTax, resolveDeliveryTax } from './delivery-tax'
import { resolveLineTax } from './resolve-line-tax'
import type { TaxProfile } from './tax-profile'

const at = new Date('2026-11-30T15:00:00Z')
const store = (over: Partial<TaxProfile> = {}): TaxProfile => ({
  taxEnabled: true, activity: 'RESTAURANT_INC', activitySource: 'CONFIG', primaryActivity: null, regime: 'RESPONSABLE_IVA' as never, defaultTaxCode: 'INC_8', pricesIncludeTax: false, deliveryTaxable: true, ...over
})
const run = (s: TaxProfile, ownDelivery: string | null = '5000.00') => resolveDeliveryTax({ store: s, ownDelivery, at, resolve: resolveLineTax })

describe('resolveDeliveryTax (H5)', () => {
  it('domicilio 5.000 con INC_8, siempre incluido aunque pricesIncludeTax=false → base 4.629,63, impuesto 370,37', () => {
    expect(run(store())).toEqual({ code: 'INC_8', rate: 8, base: '4629.63', amount: '370.37', amountMinor: 37037n })
  })

  it('comercio → IVA_19 sobre el default efectivo', () => {
    expect(run(store({ activity: 'RETAIL_IVA', defaultTaxCode: 'IVA_19' }))).toMatchObject({ code: 'IVA_19', base: '4201.68', amount: '798.32' })
  })

  it('sin impuesto: deliveryTaxable=false, taxEnabled=false, NO_RESPONSABLE (NO_GRAVADO), sin domicilio propio', () => {
    expect(run(store({ deliveryTaxable: false }))).toBeNull()
    expect(run(store({ taxEnabled: false }))).toBeNull()
    expect(run(store({ regime: 'NO_RESPONSABLE_IVA' as never, defaultTaxCode: 'NO_GRAVADO' }))).toBeNull()
    expect(run(store(), null)).toBeNull()
    expect(run(store(), '0.00')).toBeNull()
  })
})

describe('mergeDeliveryTax (H5)', () => {
  const inc = { code: 'INC_8', kind: 'PERCENT' as const, rate: 8, base: 10000, tax: 800, lines: 1 }
  it('misma clave code/kind/rate → se fusiona en la fila de la mercancía (lines no cambia)', () => {
    expect(mergeDeliveryTax([inc], run(store()))).toEqual([{ ...inc, base: 14629.63, tax: 1170.37 }])
  })
  it('sin fila de la misma tarifa → fila nueva con lines=0; sin impuesto → igual', () => {
    const iva = { ...inc, code: 'IVA_19', rate: 19, tax: 1900 }
    expect(mergeDeliveryTax([iva], run(store()))).toEqual([iva, { code: 'INC_8', kind: 'PERCENT', rate: 8, base: 4629.63, tax: 370.37, lines: 0 }])
    expect(mergeDeliveryTax([iva], null)).toEqual([iva])
  })
})
