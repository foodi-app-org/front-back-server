/** @jest-environment node */
import { unavailableUnits, type VersionLine } from '../application/use-cases/content-plan'
import { type CatalogStatus, unitKey } from '../domain/correction-work'

const line = { productId: 'pan', name: 'Pan', extras: [{ extraId: 'queso', name: 'Queso', quantity: 1, unitPrice: 1000 }] } as unknown as VersionLine
const messages = (extra: { state: number, productId: string } | null) => unavailableUnits([line], new Map<string, CatalogStatus>([
  [unitKey({ unitType: 'PRODUCT', unitId: 'pan' }), { state: 1, image: null, productId: 'pan' }],
  ...(extra ? [[unitKey({ unitType: 'EXTRA', unitId: 'queso' }), { ...extra, image: null }] as [string, CatalogStatus]] : [])
])).map(notice => notice.message)

describe('unavailableUnits: complementos', () => {
  it('activo y del mismo producto: no estorba', () => {
    expect(messages({ state: 1, productId: 'pan' })).toEqual([])
  })

  it('eliminado pero suyo: ofrece restaurarlo', () => {
    expect(messages({ state: 0, productId: 'pan' })).toEqual([expect.stringContaining('Restáuralo')])
  })

  it.each([
    ['activo en otro producto', { state: 1, productId: 'torta' }],
    ['eliminado en otro producto: restaurarlo no basta', { state: 0, productId: 'torta' }],
    ['ya no existe', null]
  ])('%s: ya no pertenece y solo se puede quitar', (_name, extra) => {
    expect(messages(extra)).toEqual(['El complemento «Queso» ya no pertenece a «Pan» en el catálogo. Quítalo de la venta.'])
  })
})
