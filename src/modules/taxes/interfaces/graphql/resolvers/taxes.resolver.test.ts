/** @jest-environment node */
import { TaxProfile } from '../../../domain/tax-profile'
import { loadCategoryTaxes } from '../../../infrastructure/load-category-taxes'
import { loadTaxProfile } from '../../../infrastructure/load-tax-profile'
import {
 buildProductTaxPreview, taxCategoriesAt, taxesResolvers
} from './taxes.resolver'

jest.mock('../../../infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn() }))
jest.mock('../../../infrastructure/load-category-taxes', () => ({ loadCategoryTaxes: jest.fn() }))
const load = loadTaxProfile as jest.MockedFunction<typeof loadTaxProfile>
const loadCategories = loadCategoryTaxes as jest.MockedFunction<typeof loadCategoryTaxes>
const at = new Date('2026-11-30T15:00:00Z')
const profile = (over: Partial<TaxProfile> = {}): TaxProfile => ({
  taxEnabled: true, activity: 'RESTAURANT_INC', activitySource: 'CONFIG', primaryActivity: null, regime: 'REGIMEN_SIMPLE', defaultTaxCode: 'INC_8', pricesIncludeTax: null, deliveryTaxable: true, ...over
})

describe('taxes resolver', () => {
  beforeEach(() => load.mockReset())

  it('taxCategories expone la tasa vigente por tipo', () => {
    const list = taxCategoriesAt(at)

    expect(list).toHaveLength(7)
    expect(list.find(c => c.code === 'IVA_19')).toMatchObject({ family: 'IVA', kind: 'PERCENT', dianCode: '01', rate: 19, amountPerUnit: null })
    expect(list.find(c => c.code === 'INC_BOLSA')).toMatchObject({ kind: 'PER_UNIT', rate: null, amountPerUnit: 73 })
  })

  it('preview del ProPrice con la categoría heredada (string DECIMAL)', () => {
    expect(buildProductTaxPreview({ ProPrice: '10800.00', taxCode: null }, profile(), at)).toEqual({
      code: 'INC_8', label: 'Impuesto al consumo 8%', rate: 8, amountPerUnit: null, included: true, base: 10000, tax: 800, warning: null, source: 'STORE'
    })
  })

  it('preview null con impuestos desactivados; aviso legacy sin categoría', () => {
    expect(buildProductTaxPreview({ ProPrice: 1000, taxCode: 'IVA_19' }, profile({ taxEnabled: false }), at)).toBeNull()
    expect(buildProductTaxPreview({ ProPrice: 1000, vat: 19 }, profile({ defaultTaxCode: null }), at))
      .toMatchObject({ code: 'NO_GRAVADO', base: 1000, tax: 0, warning: 'LEGACY_VAT_IGNORED' })
    // H1: sin código en ningún nivel → NO_GRAVADO (igual que el cobro), con el included del producto ?? tienda.
    expect(buildProductTaxPreview({ ProPrice: 1000 }, profile({ defaultTaxCode: null }), at))
      .toMatchObject({ code: 'NO_GRAVADO', base: 1000, tax: 0, included: true, warning: null })
    expect(buildProductTaxPreview({ ProPrice: 1000 }, profile({ defaultTaxCode: null, pricesIncludeTax: false }), at))
      .toMatchObject({ code: 'NO_GRAVADO', tax: 0, included: false })
  })

  it('H1: la categoría INC_8 manda sobre el default IVA_19 de la tienda e included sale de la tienda (como el cobro)', () => {
    const store = profile({ defaultTaxCode: 'IVA_19', pricesIncludeTax: false })

    expect(buildProductTaxPreview({ ProPrice: 10000 }, store, at, { taxCode: 'INC_8' }))
      .toMatchObject({ code: 'INC_8', included: false, base: 10000, tax: 800 })
    expect(buildProductTaxPreview({ ProPrice: 11900 }, profile({ defaultTaxCode: 'IVA_19', pricesIncludeTax: true }), at, { taxCode: 'INC_8' }))
      .toMatchObject({ code: 'INC_8', included: true, base: 11018.52, tax: 881.48 })
  })

  it('ProductFood.taxPreview carga el perfil una vez por request y no rompe ante errores', async () => {
    load.mockResolvedValue(profile())
    const context = { restaurant: 'store-1' } as never

    await taxesResolvers.ProductFood.taxPreview({ ProPrice: 100 }, {}, context)
    await taxesResolvers.ProductFood.taxPreview({ ProPrice: 200 }, {}, context)
    expect(load).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledWith('store-1')

    const bad = await taxesResolvers.ProductFood.taxPreview({ ProPrice: 100, taxCode: 'IVA_16' }, {}, context)

    expect(bad).toBeNull()

    load.mockRejectedValueOnce(new Error('db down'))
    await expect(taxesResolvers.ProductFood.taxPreview({ ProPrice: 1 }, {}, { restaurant: 'store-2' } as never)).resolves.toBeNull()
  })

  it('storeTaxProfile sin tienda → null', async () => {
    await expect(taxesResolvers.Query.storeTaxProfile(null, null, {} as never)).resolves.toBeNull()
    load.mockResolvedValue(profile())
    await expect(taxesResolvers.Query.storeTaxProfile(null, null, { restaurant: 's' } as never)).resolves.toMatchObject({ defaultTaxCode: 'INC_8' })
  })

  it('StoreTaxProfile expone el CIIU principal y el origen del régimen', () => {
    const r = taxesResolvers.StoreTaxProfile
    const withCiiu = { ...profile(), primaryActivity: { code: '5611', name: 'Restaurantes' }, regime: 'RESPONSABLE_IVA' } as never

    expect(r.primaryActivityCode(withCiiu)).toBe('5611')
    expect(r.primaryActivityName(withCiiu)).toBe('Restaurantes')
    expect(r.regimeSource(withCiiu)).toBe('MERCHANT')
    const bare = { ...profile(), primaryActivity: null, regime: null } as never

    expect(r.primaryActivityCode(bare)).toBeNull()
    expect(r.primaryActivityName(bare)).toBeNull()
    expect(r.regimeSource(bare)).toBeNull()
  })

  it('R5.01: taxPreview usa la categoría del producto (una carga por request) y cae al default de la tienda sin ella', async () => {
    load.mockResolvedValue(profile({ activity: 'RETAIL_IVA', regime: 'RESPONSABLE_IVA', defaultTaxCode: 'IVA_19' }))
    loadCategories.mockResolvedValue(new Map([['cat-rest', { taxCode: null, activityCode: '5611' }]]))
    const context = { restaurant: 'store-9' } as never
    const restaurant = await taxesResolvers.ProductFood.taxPreview({ ProPrice: 10800, carProId: 'cat-rest' }, {}, context)

    expect(restaurant).toMatchObject({ code: 'INC_8', base: 10000, tax: 800 })
    const grocery = await taxesResolvers.ProductFood.taxPreview({ ProPrice: 11900, carProId: 'cat-other' }, {}, context)

    expect(grocery).toMatchObject({ code: 'IVA_19', base: 10000, tax: 1900 })
    expect(loadCategories).toHaveBeenCalledTimes(1)
    expect(loadCategories).toHaveBeenCalledWith('store-9')
  })

  it('R5.07: ProductFood.itemType = guardado; si no, por la actividad de la categoría y luego la de la tienda', async () => {
    load.mockResolvedValue(profile({ activity: 'RETAIL_IVA', regime: 'RESPONSABLE_IVA', defaultTaxCode: 'IVA_19' }))
    loadCategories.mockResolvedValue(new Map([['cat-rest', { taxCode: null, activityCode: '5611' }]]))
    const context = { restaurant: 'store-7' } as never

    await expect(taxesResolvers.ProductFood.itemType({ itemType: 'BIEN', carProId: 'cat-rest' }, {}, context)).resolves.toBe('BIEN')
    await expect(taxesResolvers.ProductFood.itemType({ carProId: 'cat-rest' }, {}, context)).resolves.toBe('SERVICIO')
    await expect(taxesResolvers.ProductFood.itemType({ carProId: 'cat-x' }, {}, context)).resolves.toBe('BIEN')
    load.mockResolvedValue(profile({ activity: 'RESTAURANT_INC' }))
    await expect(taxesResolvers.ProductFood.itemType({}, {}, { restaurant: 'store-8' } as never)).resolves.toBe('SERVICIO')
  })
})

describe('D-13 (RT-03-04): taxPreview expone el origen del código', () => {
  const at = new Date('2026-11-30T15:00:00Z')
  const base = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: 'RESPONSABLE_IVA' as never, pricesIncludeTax: true, deliveryTaxable: true }

  it('sin código en ningún nivel → NO_GRAVADO 11.900 / 0 marcado UNCLASSIFIED', () => {
    expect(buildProductTaxPreview({ ProPrice: '11900.00', taxCode: null }, { ...base, defaultTaxCode: null }, at))
      .toMatchObject({ code: 'NO_GRAVADO', base: 11900, tax: 0, source: 'UNCLASSIFIED' })
  })
  it('NO_GRAVADO legal (código del producto) → source PRODUCT', () => {
    expect(buildProductTaxPreview({ ProPrice: '11900.00', taxCode: 'NO_GRAVADO' }, { ...base, defaultTaxCode: null }, at))
      .toMatchObject({ code: 'NO_GRAVADO', base: 11900, tax: 0, source: 'PRODUCT' })
  })
})
