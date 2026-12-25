/** @jest-environment node */
import { refundDocument, saleDocument } from '../domain/build-document'
import {
 big, finalConsumer, type FiscalDocument, money
} from '../domain/fiscal-document'
import { adjustmentViolations, fiscalViolations } from '../domain/invariants'
import {
 ISSUER, type Item, sale
} from './support'

const build = (items: Item[], options?: Parameters<typeof sale>[1]): FiscalDocument =>
  saleDocument(sale(items, options), { type: 'POS', issuer: ISSUER, counterparty: finalConsumer(), dueDate: '2026-12-24' })
const VAT19: Partial<Item> = { code: 'IVA_19', rate: 19 }

describe('snapshot fiscal', () => {
  it('caso de aceptación: descuento del 10 % sobre 19 %, 5 % y excluido', () => {
    const doc = build([
      { price: '119000', quantity: 1, code: 'IVA_19', rate: 19 }, { price: '105000', quantity: 1, code: 'IVA_5', rate: 5 },
      { price: '50000', quantity: 1, code: 'IVA_EXCLUIDO', rate: 0, scheme: null }
    ], { percent: 10 })

    expect(doc.lines.map(line => money(line.net))).toEqual(['90000.00', '90000.00', '45000.00'])
    expect(doc.lines.map(line => line.tax && money(line.tax.amount))).toEqual(['17100.00', '4500.00', null])
    expect(money(doc.totals.payable)).toBe('246600.00')
    expect(money(doc.totals.taxable)).toBe('180000.00')
    expect(fiscalViolations(doc)).toEqual([])
  })

  it('exento se informa con tarifa 0; INC, bolsa, extras, propina y cortesía conservan el total', () => {
    const doc = build([
      { price: '10000', quantity: 2, code: 'IVA_EXENTO', rate: 0 }, { price: '21600', quantity: 1, code: 'INC_8', rate: 8, scheme: '04', extras: [{ price: '3000', quantity: 2 }] },
      { price: '100', quantity: 3, code: 'INC_BOLSA', scheme: '22', perUnit: '73', included: true }, { price: '5000', quantity: 1, ...VAT19, code: 'IVA_19', free: true }
    ], { tip: '2000' })

    expect(fiscalViolations(doc)).toEqual([])
    expect(doc.taxes.map(tax => [tax.scheme, tax.rate, tax.units])).toEqual(expect.arrayContaining([['01', '0', 2], ['04', '8', 1], ['22', '0', 3]]))
    expect(doc.charges).toEqual([expect.objectContaining({ code: '03', amount: '200000' })])
    expect(doc.sourceTotal).toBe(doc.totals.payable)
  })

  it('propiedad: miles de ventas al azar cuadran con el motor y con un cálculo independiente', () => {
    let seed = 20261224
    const next = (max: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648

 return seed % max }
    const taxes: Array<Partial<Item> & { code: string | null }> = [
      { code: 'IVA_19', rate: 19 }, { code: 'IVA_5', rate: 5 }, { code: 'IVA_EXENTO', rate: 0 }, { code: 'IVA_EXCLUIDO', rate: 0, scheme: null }, { code: 'INC_8', rate: 8, scheme: '04' }
    ]

    for (let round = 0; round < 3000; round++) {
      const doc = build(Array.from({ length: 1 + next(6) }, () => ({
        ...taxes[next(taxes.length)], price: `${1 + next(300000)}.${String(next(100)).padStart(2, '0')}`, quantity: 1 + next(12), included: next(4) > 0,
        ...(next(3) ? {} : { extras: [{ price: String(next(9000)), quantity: 1 + next(3) }] })
      })), { percent: next(3) ? 0 : 1 + next(99), tip: String(next(500)) })

      expect(fiscalViolations(doc)).toEqual([])
      // Oráculo: suma directa con enteros, sin usar las funciones del módulo.
      const total = doc.lines.reduce((sum, line) => sum + BigInt(line.gross) - BigInt(line.discount) + BigInt(line.tax?.amount ?? 0), 0n) + doc.charges.reduce((sum, charge) => sum + BigInt(charge.amount), 0n)

      expect(total).toBe(BigInt(doc.sourceTotal))
    }
  })

  it('bloquea cualquier alteración de un centavo', () => {
    const doc = build([{ price: '119000', quantity: 1, ...VAT19, code: 'IVA_19' }])
    const plus = (value: string): string => String(big(value) + 1n)

    for (const altered of [
      { ...doc, sourceTotal: plus(doc.sourceTotal) }, { ...doc, totals: { ...doc.totals, taxes: plus(doc.totals.taxes) } },
      { ...doc, totals: { ...doc.totals, payable: plus(doc.totals.payable) } }, { ...doc, lines: [{ ...doc.lines[0], net: plus(doc.lines[0].net) }] },
      { ...doc, taxes: [] }, { ...doc, lines: [...doc.lines, doc.lines[0]] }, { ...doc, issuer: { ...ISSUER, address: null } }
    ]) expect(fiscalViolations(altered as FiscalDocument)).not.toEqual([])
  })
})

describe('nota por devolución', () => {
  const original = build([{ price: '11900', quantity: 3, ...VAT19, code: 'IVA_19' }, { price: '5000', quantity: 1, code: null, scheme: null }])
  const reference = { documentId: 'd1', number: 'SETP1', code: 'a'.repeat(96), issueDate: '2026-12-24', typeCode: '20' }
  const refund = (quantity: number, base: string, tax: string) => refundDocument(original, {
    refundId: 'r1', reference: 'V-1', amountMinor: String(BigInt(base) + BigInt(tax)), reason: 'Defecto', full: false,
    items: [{ lineId: 'l0', quantity, amountMinor: String(BigInt(base) + BigInt(tax)), taxBaseMinor: base, taxAmountMinor: tax }]
  }, reference, '2026-12-24')

  it('conserva tarifa y descripción originales y toma los importes de la devolución', () => {
    const note = refund(1, '1000000', '190000')

    expect(note).toMatchObject({ type: 'POS_ADJUSTMENT', correction: { code: '1' }, totals: { payable: '1190000' } })
    expect(fiscalViolations(note)).toEqual([])
    expect(adjustmentViolations(original, [], note)).toEqual([])
  })
  it('impide devolver más de lo facturado entre varias notas', () => {
    const note = refund(2, '2000000', '380000')

    expect(adjustmentViolations(original, [note], note).map(row => row.code)).toContain('ADJUSTMENT_EXCEEDS')
  })
  it('exige el reparto de impuesto cuando la línea original lo tiene', () => {
    expect(() => refundDocument(original, { refundId: 'r', reference: 'V-1', amountMinor: '1190000', reason: '', full: false, items: [{ lineId: 'l0', quantity: 1, amountMinor: '1190000', taxBaseMinor: null, taxAmountMinor: null }] }, reference, '2026-12-24')).toThrow('reparto')
  })

  it('comercio sin impuestos con descuento: reparte el neto por línea y cuadra con lo cobrado', () => {
    const base = sale([{ price: '10000', quantity: 1, code: null }, { price: '3333', quantity: 1, code: null }])
    const discounted = { ...base, taxEngineVersion: null, discountAmount: '1333.30', netTotal: '11999.70', lines: base.lines.map(line => ({ ...line, taxBase: null, taxAmount: null, taxKind: null, taxDianCode: null, taxCode: null })) }
    const document = saleDocument(discounted, { type: 'POS', issuer: ISSUER, counterparty: finalConsumer(), dueDate: '2026-12-01' })

    expect(fiscalViolations(document)).toEqual([])
    expect(document.totals.payable).toBe('1199970')
  })
})
