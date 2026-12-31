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

describe('C5: en comercio el domicilio sigue la tarifa del pedido (art. 447 ET)', () => {
  const retail = store({ activity: 'RETAIL_IVA', defaultTaxCode: 'IVA_19' })
  const withCart = (s: TaxProfile, cartTaxes: Array<{ code: string, kind: string, rate: number }>) =>
    resolveDeliveryTax({ store: s, ownDelivery: '5000.00', at, resolve: resolveLineTax, cartTaxes })
  const iva19 = { code: 'IVA_19', kind: 'PERCENT', rate: 19 }
  const iva5 = { code: 'IVA_5', kind: 'PERCENT', rate: 5 }
  const excluded = { code: 'IVA_EXCLUIDO', kind: 'PERCENT', rate: 0 }
  const bag = { code: 'INC_BOLSA', kind: 'PER_UNIT', rate: 0 }

  it('pedido sin ninguna línea gravada: el domicilio no causa impuesto', () => {
    expect(withCart(retail, [excluded, excluded])).toBeNull()
    expect(withCart(retail, [{ code: 'NO_GRAVADO', kind: 'PERCENT', rate: 0 }, bag])).toBeNull()
    expect(withCart(retail, [])).toBeNull()
  })

  it('todas las líneas gravadas al 5 %: el domicilio va al 5 % (5.000 → base 4.761,90, IVA 238,10)', () => {
    expect(withCart(retail, [iva5, iva5, excluded])).toEqual({ code: 'IVA_5', rate: 5, base: '4761.90', amount: '238.10', amountMinor: 23810n })
  })

  it('todas las gravadas al 19 % (con excluidos y bolsa en el pedido): igual que el default', () => {
    expect(withCart(retail, [iva19, excluded, bag])).toEqual(run(retail))
  })

  it('tarifas mezcladas: conserva el default de la tienda', () => {
    expect(withCart(retail, [iva19, iva5])).toEqual(run(retail))
  })

  it('tienda con default excluido y pedido gravado al 19 %: el domicilio sigue al pedido', () => {
    const fruver = store({ activity: 'RETAIL_IVA', defaultTaxCode: 'IVA_EXCLUIDO' })

    expect(run(fruver)).toBeNull()
    expect(withCart(fruver, [iva19])).toMatchObject({ code: 'IVA_19', amount: '798.32' })
    expect(withCart(fruver, [excluded])).toBeNull()
  })

  it('restaurante (default INC): el pedido no cambia el impuesto del domicilio', () => {
    expect(withCart(store(), [excluded])).toEqual(run(store()))
    expect(withCart(store(), [iva19])).toEqual(run(store()))
  })

  it('no responsable de IVA: sin impuesto aunque el pedido traiga líneas', () => {
    expect(withCart(store({ activity: 'RETAIL_IVA', regime: 'NO_RESPONSABLE_IVA' as never, defaultTaxCode: 'NO_GRAVADO' }), [iva19])).toBeNull()
  })

  it('sin `cartTaxes` se mantiene el comportamiento previo', () => {
    expect(resolveDeliveryTax({ store: retail, ownDelivery: '5000.00', at, resolve: resolveLineTax, cartTaxes: null })).toEqual(run(retail))
  })
})
