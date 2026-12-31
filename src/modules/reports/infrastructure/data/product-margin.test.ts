import { productMarginRows } from './report-data.helpers'

describe('productMarginRows (F12)', () => {
  it('calcula margen con costo completo, deja pendiente sin costo y marca sin control', () => {
    const rows = productMarginRows([
      { type: 'Producto', unitId: 'a', product: 'Arroz', units: 2, soldUnits: 2, total: 200 },
      { type: 'Producto', unitId: 'b', product: 'Frijol', units: 1, soldUnits: 1, total: 100 },
      { type: 'Complemento', unitId: 'c', product: 'Salsa', units: 1, soldUnits: 1, total: 10 }
    ], new Map([
      ['PRODUCT:a', { costMinor: 6666n, unknownQty: 0, soldQty: 2 }],
      ['PRODUCT:b', { costMinor: 0n, unknownQty: 1, soldQty: 1 }]
    ]))

    expect(rows[0]).toEqual({ type: 'Producto', product: 'Arroz', units: 2, revenue: 200, cost: 66.66, margin: 133.34, marginPct: '66.67 %', costStatus: 'Costeado' })
    expect(rows.find(row => row.product === 'Frijol')).toMatchObject({ cost: null, margin: null, marginPct: '—', costStatus: 'Pendiente: costo incompleto' })
    expect(rows.find(row => row.product === 'Salsa')).toMatchObject({ cost: null, costStatus: 'Sin control de costo' })
  })

  it('con ventas sin línea de costo no declara «Costeado», aunque una devolución deje las netas iguales a las costeadas', () => {
    const cost = new Map([['PRODUCT:a', { costMinor: 5000n, unknownQty: 0, soldQty: 5 }]])
    const row = (units: number, soldUnits: number) => productMarginRows([{ type: 'Producto', unitId: 'a', product: 'Arroz', units, soldUnits, total: 100 }], cost)[0]

    expect(row(10, 10)).toMatchObject({ cost: null, margin: null, costStatus: 'Pendiente: costo incompleto' })
    expect(row(5, 10)).toMatchObject({ cost: null, costStatus: 'Pendiente: costo incompleto' })
    expect(row(4, 5)).toMatchObject({ cost: 50, margin: 50, costStatus: 'Costeado' })
  })
})
