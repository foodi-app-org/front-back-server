/** @jest-environment node */
import { calculateDeliveryDistribution, type DeliveryMode } from 'exact-cart-totals'

import { computeSaleReceiptTotals } from '../application/sale-receipt-totals'
import { buildReceiptTotals, receiptTaxLabel } from '../domain/services/receipt-totals'
import { buildWhatsappReceiptText } from '../domain/services/whatsapp-receipt.service'
import { ReceiptPrinter } from '../infrastructure/adapters/helpers/receipt-printer'

const fakePrinter = () => {
  const out: string[] = []

  return {
    out,
    feed: () => undefined,
    justify: () => undefined,
    selectPrintMode: () => undefined,
    setEmphasis: () => undefined,
    text: (value: string) => { out.push(value.replace(/\n$/, '')) },
    qrCode: () => undefined,
    printBase64Image: () => undefined
  }
}
const line = (products: Record<string, unknown>, cantProducts = 1) => ({ cantProducts, products: { dataExtra: [], dataOptional: [], ...products } })
const printTotals = (totals: object) => {
  const printer = fakePrinter()

  new ReceiptPrinter(printer as never, { width: 48 }).printTotals(totals)

  return printer.out.join('\n')
}
const whatsapp = (totals: ReturnType<typeof computeSaleReceiptTotals>) => buildWhatsappReceiptText({
  storeName: 'Remo', code: 'V1', lines: [],
  totals: { ...totals, total: totals.grandTotalAfterGlobalDiscount }
})

describe('TAX-2.6 totales del ticket desde lo persistido', () => {
  it('R3/H11: venta legacy con tip/valueDelivery/discountAmount NULL se reimprime (ausente = 0, normalizado en mapSaleFinancials)', () => {
    const totals = computeSaleReceiptTotals(
      { totalProductsPrice: 20000, netTotal: 20000, discountAmount: 0, valueDelivery: null, tip: null },
      [line({ ProPrice: 10000, vat: 19, discount: 0 }, 2)],
      null
    )

    expect(totals).toMatchObject({ subtotal: 20000, delivery: 0, tip: 0, globalDiscountValue: 0, grandTotalAfterGlobalDiscount: 20000 })
    expect(printTotals(totals)).toMatch(/TOTAL\s+\$20\.000/)
    // Cabecera legacy sin totales (gross NULL): se reconstruye desde las líneas, nunca 0 ni excepción.
    const legacy = computeSaleReceiptTotals(
      { totalProductsPrice: null, netTotal: null, discountAmount: null, valueDelivery: undefined, tip: undefined },
      [{ ...line({ ProPrice: 10000, vat: 19, discount: 0 }, 2), shoppingCartId: 's1', priceProduct: 10000 }],
      null
    )

    expect(legacy).toMatchObject({ subtotal: 20000, delivery: 0, tip: 0, grandTotalAfterGlobalDiscount: 20000, valid: false })
  })

  it('R3/H11: un monto no numérico ("abc", NaN) no se imprime como 0', () => {
    for (const bad of ['abc', '1,000', Number.NaN]) {
      expect(() => computeSaleReceiptTotals({ totalProductsPrice: 20000, netTotal: 20000, discountAmount: 0, tip: bad }, [line({ ProPrice: 10000 }, 2)], null)).toThrow()
      expect(() => computeSaleReceiptTotals({ totalProductsPrice: 20000, netTotal: 20000, discountAmount: 0, valueDelivery: bad }, [line({ ProPrice: 10000 }, 2)], null)).toThrow()
    }
    const view = { gross: 1000, discountAmount: 0, delivery: 0, tip: 0, payableTotal: 1000, breakdownVerified: true, calculated: null, tax: null }

    expect(() => buildReceiptTotals({ ...view, tip: 'abc' as unknown as number }, null)).toThrow(/monto inválido/)
  })

  it('H1: venta legada con descuento > bruto o montos negativos no tumba el recibo; omite "Neto de mercancía"', () => {
    const view = { gross: 1000, discountAmount: 0, delivery: 0, tip: 0, payableTotal: 1000, breakdownVerified: true, calculated: null, tax: null }

    expect(buildReceiptTotals({ ...view, discountAmount: 200 }, null).merchandiseNet).toBe(800)
    for (const bad of [{ discountAmount: 1500 }, { discountAmount: -50 }, { gross: -1000, discountAmount: 10 }]) {
      const totals = buildReceiptTotals({ ...view, ...bad }, null)

      expect(totals.merchandiseNet).toBeNull()
      expect(printTotals(totals)).not.toContain('Neto de mercancía')
    }
  })

  it('venta antigua con vat=19 en ProductSold: total = lo cobrado (sin +19%), con domicilio y propina', () => {
    const totals = computeSaleReceiptTotals(
      { totalProductsPrice: 20000, netTotal: 20000, discountAmount: 0, valueDelivery: 3000, tip: 1000 },
      [line({ ProPrice: 10000, vat: 19, discount: 0 }, 2)],
      null
    )

    expect(totals).toMatchObject({ subtotal: 20000, totalVat: 0, delivery: 3000, tip: 1000, grandTotalAfterGlobalDiscount: 24000, taxLines: [] })
    const ticket = printTotals(totals)

    expect(ticket).toMatch(/TOTAL\s+\$24\.000/)
    expect(ticket).not.toContain('23.800')
    expect(ticket).not.toMatch(/\bIVA\b/)
    expect(ticket).toMatch(/Propina\s+\$1\.000/)
    expect(ticket).toMatch(/Domicilio\s+\$3\.000/)
    expect(whatsapp(totals)).toContain('*Total: $24.000*')
  })

  it('descuento AMOUNT: usa discountType/discountValue persistidos, no `discount` como %', () => {
    const totals = computeSaleReceiptTotals(
      { totalProductsPrice: 50000, discountType: 'AMOUNT', discountValue: 5000, discountAmount: 5000, netTotal: 45000, discount: 10 },
      [line({ ProPrice: 50000 })],
      null
    )

    expect(totals).toMatchObject({ subtotal: 50000, globalDiscountValue: 5000, globalDiscountPercent: 0, grandTotalAfterGlobalDiscount: 45000 })
    const ticket = printTotals(totals)

    expect(ticket).toMatch(/Descuento comercial\s+-\$5\.000/)
    expect(ticket).not.toContain('Descuento comercial (')
    expect(ticket).toMatch(/TOTAL\s+\$45\.000/)
    expect(whatsapp(totals)).toContain('Descuento comercial: -$5.000')
    expect(whatsapp(totals)).toContain('*Total: $45.000*')
  })

  it('IVA incluido: desglose por tarifa y leyenda; total sin sumar el impuesto', () => {
    const totals = computeSaleReceiptTotals(
      { totalProductsPrice: 11900, netTotal: 11900, discountAmount: 0, taxEngineVersion: 1, taxIncludedTotal: 1900, taxAddedTotal: 0 },
      [line({ ProPrice: 11900, taxCode: 'IVA_19', taxKind: 'PERCENT', taxRate: 19, taxIncluded: true, taxBase: 10000, taxAmount: 1900 })],
      [{ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 10000, tax: 1900 }]
    )

    expect(totals).toMatchObject({
      totalVat: 0, taxIncluded: 1900, pricesIncludeTax: true, grandTotalAfterGlobalDiscount: 11900,
      taxLines: [{ label: 'IVA 19%', base: 10000, tax: 1900 }]
    })
    const ticket = printTotals(totals)

    expect(ticket).toMatch(/IVA 19%\s+\$1\.900/)
    expect(ticket).toMatch(/Base\s+\$10\.000/)
    expect(ticket).toContain('IMPUESTOS INCLUIDOS')
    expect(ticket).toMatch(/TOTAL\s+\$11\.900/)
    const text = whatsapp(totals)

    expect(text).toContain('IVA 19% Base $10.000 Imp $1.900')
    expect(text).toContain('_Precios con impuestos incluidos_')
    expect(text).toContain('*Total: $11.900*')
  })

  it('IVA excluido: se imprime como IVA cobrado encima y sin leyenda de incluidos', () => {
    const totals = computeSaleReceiptTotals(
      { totalProductsPrice: 10000, netTotal: 11900, discountAmount: 0, taxEngineVersion: 1, taxIncludedTotal: 0, taxAddedTotal: 1900 },
      [line({ ProPrice: 10000, taxCode: 'IVA_19', taxKind: 'PERCENT', taxRate: 19, taxIncluded: false, taxBase: 10000, taxAmount: 1900 })],
      [{ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 10000, tax: 1900 }]
    )

    expect(totals).toMatchObject({ subtotal: 10000, totalVat: 1900, pricesIncludeTax: false, grandTotalAfterGlobalDiscount: 11900 })
    const ticket = printTotals(totals)

    expect(ticket).toMatch(/^IVA\s+\$1\.900$/m)
    expect(ticket).not.toContain('IMPUESTOS INCLUIDOS')
    const text = whatsapp(totals)

    expect(text).toContain('IVA: $1.900')
    expect(text).not.toContain('Precios con impuestos incluidos')
  })

  it('R1: INC_8 excluido se rotula INC, nunca IVA', () => {
    const totals = computeSaleReceiptTotals(
      { totalProductsPrice: 10000, netTotal: 10800, discountAmount: 0, taxEngineVersion: 1, taxIncludedTotal: 0, taxAddedTotal: 800 },
      [line({ ProPrice: 10000, taxCode: 'INC_8', taxKind: 'PERCENT', taxRate: 8, taxIncluded: false, taxBase: 10000, taxAmount: 800 })],
      [{ taxCode: 'INC_8', taxKind: 'PERCENT', rate: 8, base: 10000, tax: 800 }]
    )

    expect(totals.taxAddedRows).toEqual([{ label: 'INC:', amount: 800 }])
    const ticket = printTotals(totals)

    expect(ticket).toMatch(/^INC\s+\$800$/m)
    expect(ticket).not.toMatch(/\bIVA\b/)
    const text = whatsapp(totals)

    expect(text).toContain('INC: $800')
    expect(text).not.toContain('IVA:')
  })

  it('R1: venta mixta IVA_19 + INC_8 excluidos: una fila por familia que suma totalVat', () => {
    const totals = computeSaleReceiptTotals(
      { totalProductsPrice: 20000, netTotal: 22700, discountAmount: 0, taxEngineVersion: 1, taxIncludedTotal: 0, taxAddedTotal: 2700 },
      [line({ ProPrice: 10000, taxCode: 'IVA_19', taxKind: 'PERCENT', taxRate: 19, taxIncluded: false, taxBase: 10000, taxAmount: 1900 }),
        line({ ProPrice: 10000, taxCode: 'INC_8', taxKind: 'PERCENT', taxRate: 8, taxIncluded: false, taxBase: 10000, taxAmount: 800 })],
      [{ taxCode: 'INC_8', taxKind: 'PERCENT', rate: 8, base: 10000, tax: 800 }, { taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 10000, tax: 1900 }]
    )

    expect(totals.taxAddedRows).toEqual([{ label: 'IVA:', amount: 1900 }, { label: 'INC:', amount: 800 }])
    const text = whatsapp(totals)

    expect(text).toContain('IVA: $1.900')
    expect(text).toContain('INC: $800')
  })

  it('H5: el impuesto del domicilio (incluido) en el desglose no se mezcla con lo excluido → "Impuestos:"', async () => {
    const { taxAddedRows } = await import('../domain/services/receipt-totals')

    // Mercancía INC_8 excluido 800 + domicilio INC_8 incluido 370,37 fusionado en la fila.
    expect(taxAddedRows(800, 0, [{ taxCode: 'INC_8', taxKind: 'PERCENT', rate: 8, base: 14629.63, tax: 1170.37 }]))
      .toEqual([{ label: 'Impuestos:', amount: 800 }])
  })

  it('R1: con impuesto incluido y excluido a la vez no se puede atribuir → "Impuestos:"', async () => {
    const { taxAddedRows } = await import('../domain/services/receipt-totals')

    expect(taxAddedRows(800, 1900, [{ taxCode: 'INC_8', taxKind: 'PERCENT', rate: 8, base: 10000, tax: 800 }, { taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 10000, tax: 1900 }]))
      .toEqual([{ label: 'Impuestos:', amount: 800 }])
  })

  it('venta sin snapshot ignora un taxSummary recibido', () => {
    const totals = computeSaleReceiptTotals({ totalProductsPrice: 1000, discountAmount: 0, netTotal: 1000 }, [line({ ProPrice: 1000 })],
      [{ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 1, tax: 1 }])

    expect(totals.taxLines).toEqual([])
  })

  it('58 mm: el desglose no supera el ancho del papel', () => {
    const printer = fakePrinter()

    new ReceiptPrinter(printer as never, { width: 32 }).printTaxSummary([{ label: 'IVA 19%', base: 1000000, tax: 190000 }], true)
    expect(Math.max(...printer.out.map(l => l.length))).toBeLessThanOrEqual(32)
    expect(printer.out.join('\n')).toContain('$1.000.000')
  })

  it('etiquetas por tarifa', () => {
    expect(receiptTaxLabel({ taxCode: 'INC_8', taxKind: 'PERCENT', rate: 8 })).toBe('INC 8%')
    expect(receiptTaxLabel({ taxCode: 'IVA_EXCLUIDO', taxKind: 'PERCENT', rate: 0 })).toBe('Excluido de IVA')
  })

  it('R9.09: suma por familia exacta (0,1 + 0,2 y 3 × 33,33) sin error binario', async () => {
    const { taxAddedRows } = await import('../domain/services/receipt-totals')
    const row = (taxCode: string, tax: number) => ({ taxCode, taxKind: 'PERCENT', rate: 19, base: 1, tax })

    expect(taxAddedRows(0.3, 0, [row('IVA_19', 0.1), row('IVA_5', 0.2)])).toEqual([{ label: 'IVA:', amount: 0.3 }])
    expect(taxAddedRows(99.99, 0, [row('IVA_19', 33.33), row('IVA_19', 33.33), row('IVA_19', 33.33)]))
      .toEqual([{ label: 'IVA:', amount: 99.99 }])
    // Un centavo de diferencia con el total no se oculta: vuelve al rótulo genérico.
    expect(taxAddedRows(100, 0, [row('IVA_19', 33.33), row('IVA_19', 33.33), row('IVA_19', 33.33)]))
      .toEqual([{ label: 'Impuestos:', amount: 100 }])
  })
})

describe('detalle por línea para el ticket', () => {
  it('el motor entrega unitario, cortesía y extras alineados con el carrito', () => {
    const cart = [
      { shoppingCartId: 'c1', priceProduct: 10000, cantProducts: 2, products: { ProPrice: 10000, dataExtra: [{ extraName: 'Papas', extraPrice: 3000, quantity: 1 }], dataOptional: [] } },
      { shoppingCartId: 'c2', priceProduct: 9000, cantProducts: 1, free: true, products: { ProPrice: 9000, free: 1, dataExtra: [], dataOptional: [] } }
    ]
    const totals = computeSaleReceiptTotals({ totalProductsPrice: 23000, discountAmount: 0, netTotal: 23000 }, cart, null)

    expect(totals.lines).toHaveLength(2)
    expect(totals.lines[0]).toMatchObject({ unitPrice: 10000, quantity: 2, productGross: 20000, free: false })
    expect(totals.lines[0].extras?.[0]).toMatchObject({ gross: 3000 })
    expect(totals.lines[1]).toMatchObject({ free: true, productGross: 0 })
  })
})

describe('ticket: tres escenarios de domicilio ($100.000 de mercancía, domicilio $5.000)', () => {
  const ticket = (mode: DeliveryMode, fee = '5000.00', cost: string | null = null) => {
    const d = calculateDeliveryDistribution(mode, fee, cost)
    const deliveryTerms = { mode, currency: 'COP' as const, policyVersion: 1, ...d }
    const totals = computeSaleReceiptTotals(
      { totalProductsPrice: 100000, netTotal: 100000, discountAmount: 0, valueDelivery: Number(d.posCharge), tip: 0, deliveryTerms },
      [{ shoppingCartId: 'l1', cantProducts: 1, priceProduct: 100000, products: { ProPrice: 100000, dataExtra: [], dataOptional: [], discount: 0 } }],
      null
    )

    return { totals, text: printTotals(totals) }
  }

  it('pago directo: TOTAL $100.000, bloque de domicilio externo y costo total $105.000', () => {
    const { totals, text } = ticket('THIRD_PARTY_DIRECT')

    expect(totals.valid).toBe(true)
    expect(totals).toMatchObject({ grandTotalAfterGlobalDiscount: 100000, delivery: 0, externalDelivery: 5000, customerTotal: 105000 })
    expect(text).toMatch(/TOTAL\s+\$\s?100\.000/)
    expect(text).toMatch(/Domicilio externo\s+\$\s?5\.000/)
    expect(text).toMatch(/directamente al\s+proveedor/)
    expect(text).toMatch(/Costo total para el cliente\s+\$\s?105\.000/)
    expect(text.indexOf('TOTAL')).toBeLessThan(text.indexOf('Domicilio externo'))
    const wa = whatsapp(totals)

    expect(wa).toMatch(/\*Total: .*100\.000\*/)
    expect(wa).toMatch(/Domicilio externo.*5\.000/)
    expect(wa).toMatch(/Costo total para el cliente: .*105\.000/)
  })

  it('domicilio propio: se cobra en el POS y no hay bloque externo', () => {
    const { totals, text } = ticket('MERCHANT')

    expect(totals).toMatchObject({ grandTotalAfterGlobalDiscount: 105000, delivery: 5000, externalDelivery: 0, customerTotal: null })
    expect(text).toMatch(/Domicilio\s+\$\s?5\.000/)
    expect(text).not.toContain('Domicilio externo')
  })

  it('recaudado para un tercero: se cobra en el POS y no hay bloque externo', () => {
    const { totals, text } = ticket('THIRD_PARTY_COLLECTED')

    expect(totals).toMatchObject({ grandTotalAfterGlobalDiscount: 105000, delivery: 5000, externalDelivery: 0, customerTotal: null })
    expect(text).not.toContain('Domicilio externo')
  })

  it('domicilio asumido por el comercio: el ticket dice cortesía y no imprime el costo del comercio', () => {
    const { totals, text } = ticket('MERCHANT_SUBSIDIZED_EXTERNAL', '0.00', '6000.00')

    expect(totals).toMatchObject({ grandTotalAfterGlobalDiscount: 100000, delivery: 0, externalDelivery: 0, deliveryCourtesy: true })
    expect(text).toMatch(/Domicilio\s+Cortesía del comercio/)
    expect(text).not.toContain('6.000')
    expect(text).not.toContain('Domicilio externo')
    expect(whatsapp(totals)).toContain('Domicilio: Cortesía del comercio')
  })

  it.each([['MERCHANT_EXTERNAL', '5000.00', '4000.00', 105000, false], ['MERCHANT_SUBSIDIZED', '0.00', '6000.00', 100000, true], ['NONE', '0.00', null, 100000, false]] as const)(
    '%s: total, cortesía y sin bloque externo',
    (mode, fee, cost, total, courtesy) => {
      const { totals, text } = ticket(mode, fee, cost)

      expect(totals).toMatchObject({ grandTotalAfterGlobalDiscount: total, externalDelivery: 0, deliveryCourtesy: courtesy })
      expect(text).not.toContain('Domicilio externo')
      expect(text.includes('Cortesía del comercio')).toBe(courtesy)
    }
  )

  it('venta sin snapshot de domicilio: no imprime bloque externo', () => {
    const totals = computeSaleReceiptTotals(
      { totalProductsPrice: 100000, netTotal: 100000, discountAmount: 0, valueDelivery: 0, tip: 0 },
      [{ shoppingCartId: 'l1', cantProducts: 1, priceProduct: 100000, products: { ProPrice: 100000, dataExtra: [], dataOptional: [], discount: 0 } }],
      null
    )

    expect(totals).toMatchObject({ externalDelivery: 0, customerTotal: null })
  })
})
