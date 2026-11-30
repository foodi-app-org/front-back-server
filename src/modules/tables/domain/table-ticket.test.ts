import type { TableSession, TableSessionItem } from './table-session'
import { tableTicket } from './table-ticket'

const session = { sessionId: 'abcdef12-0000', status: 'OPEN', guests: 3 } as unknown as TableSession
const item = (overrides: Partial<TableSessionItem>): TableSessionItem => ({
  itemId: 'i', sessionId: 's', orderNumber: 1, pId: 'p', productName: 'Hamburguesa', quantity: 2, unitPriceMinor: '700000',
  lineTotalMinor: '1500000', extras: [{ exPid: 'e', name: 'Queso', unitPriceMinor: '100000', quantity: 1 }], optionals: [],
  comment: 'sin cebolla', status: 'ACTIVE', addedBy: 'w', addedAt: '', voidedBy: null, voidedAt: null, voidReason: null, ...overrides
})

describe('tableTicket', () => {
  it('precuenta: todos los productos activos con subtotal, extras y total exactos', () => {
    const doc = tableTicket({ kind: 'PRE_BILL', tableName: 'Mesa 1', section: 'Salón', session, items: [
      item({}), item({ itemId: 'v', status: 'VOID' }), item({ itemId: 'b', orderNumber: 2, productName: 'Gaseosa', quantity: 1, unitPriceMinor: '350050', lineTotalMinor: '350050', extras: [], comment: null })
    ] })
    expect(doc.products).toHaveLength(2)
    expect(doc.products[0]).toMatchObject({ cantProducts: 2, comments: 'sin cebolla', products: { pName: 'Hamburguesa', ProPrice: 7000, dataExtra: [{ extraName: 'Queso', extraPrice: 1000, quantity: 1 }] } })
    expect(doc.totals).toEqual({ subtotal: 17500.5, totalExtras: 1000, grandTotalAfterGlobalDiscount: 18500.5, paymentMethod: 'Pendiente de pago' })
    expect(doc.info).toMatchObject({ title: 'PRECUENTA', pCodeRef: 'ABCDEF12' })
    expect(doc.info.lines).toEqual(['Mesa: Mesa 1 · Salón', 'Comensales: 3', 'Documento no válido como factura'])
  })

  it('comanda: solo el pedido indicado y sin totales', () => {
    const doc = tableTicket({ kind: 'KITCHEN_ORDER', tableName: 'Mesa 1', section: null, session, orderNumber: 2, items: [item({}), item({ itemId: 'b', orderNumber: 2 })] })
    expect(doc.products).toHaveLength(1)
    expect(doc.totals).toBeNull()
    expect(doc.info).toMatchObject({ title: 'COMANDA', referenceLabel: 'Pedido N°', pCodeRef: '2' })
  })

  it('rechaza imprimir un pedido inexistente', () => {
    expect(() => tableTicket({ kind: 'KITCHEN_ORDER', tableName: 'Mesa 1', section: null, session, orderNumber: 9, items: [item({})] })).toThrow('El pedido no existe')
  })
})
