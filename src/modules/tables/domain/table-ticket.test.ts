import { NON_FISCAL_RECEIPT_LEGEND } from '@modules/pos_print_core/domain/receipt-settings'
import { ReceiptPrinter } from '@modules/pos_print_core/infrastructure/adapters/helpers/receipt-printer'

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
    // H10: el subtotal incluye los complementos (lineTotalMinor), igual que el ticket de venta.
    expect(doc.totals).toEqual({ subtotal: 18500.5, grandTotalAfterGlobalDiscount: 18500.5, paymentMethod: 'Pendiente de pago' })
    expect(doc.info).toMatchObject({ title: 'PRECUENTA', pCodeRef: 'ABCDEF12' })
    expect(doc.info.lines).toEqual(['Mesa: Mesa 1 · Salón', 'Comensales: 3'])
  })

  it.each([32, 48])('precuenta impresa a %i columnas: el rótulo no fiscal sale una sola vez; la comanda no lo lleva', width => {
    const print = (kind: 'PRE_BILL' | 'KITCHEN_ORDER'): string => {
      const out: string[] = []
      const none = (): void => undefined
      const printer = { feed: none, justify: none, selectPrintMode: none, setEmphasis: none, qrCode: none, printBase64Image: none, text: (value: string) => { out.push(value.replace(/\n$/, '')) } }

      new ReceiptPrinter(printer as never, { width }).printDocument({ store: { storeName: 'Tienda' }, ...tableTicket({ kind, tableName: 'Mesa 1', section: null, session, orderNumber: 1, items: [item({})] }) })

      return out.join(' ').replace(/\s+/g, ' ')
    }

    expect(print('PRE_BILL').split(NON_FISCAL_RECEIPT_LEGEND)).toHaveLength(2)
    expect(print('PRE_BILL')).not.toContain('no válido como factura')
    expect(print('KITCHEN_ORDER')).not.toContain('Comprobante interno')
  })

  it('H10: precuenta impresa con complemento y sin descuento: Subtotal cobrable == TOTAL', () => {
    const doc = tableTicket({ kind: 'PRE_BILL', tableName: 'Mesa 1', section: null, session, items: [item({})] })
    const out: string[] = []
    const printer = { feed: () => undefined, justify: () => undefined, selectPrintMode: () => undefined, setEmphasis: () => undefined, text: (value: string) => { out.push(value.replace(/\n$/, '')) }, qrCode: () => undefined, printBase64Image: () => undefined }

    new ReceiptPrinter(printer as never, { width: 48 }).printTotals(doc.totals)
    const text = out.join('\n')

    expect(text).toMatch(/^Subtotal cobrable\s+\$15\.000$/m)
    expect(text).toMatch(/^TOTAL\s+\$15\.000$/m)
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
