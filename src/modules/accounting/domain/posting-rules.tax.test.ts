/** @jest-environment node */
import type { SaleSettlement } from 'exact-cart-totals'

import type { SaleRecordsReader } from '../../status_order/domain/ports/sale-records.port'
import { fingerprint } from '../application/ledger'
import { loadRefundTaxFacts, loadSaleTaxFacts } from '../application/record-operations'

/** Fake sale reader: each method consumes the next queued query result, in the order the engine asks. */
const sqlSaleRecords = {
  taxHeader: async (tx: { query: (sql: string) => Promise<unknown[]> }) => (await tx.query('taxHeader'))[0] ?? null,
  taxBreakdown: async (tx: { query: (sql: string) => Promise<unknown[]> }) => tx.query('taxBreakdown'),
  courtesyPerUnitTaxes: async (tx: { query: (sql: string) => Promise<unknown[]> }) => tx.query('courtesyPerUnitTaxes')
} as unknown as SaleRecordsReader

import {
 CONCEPTS, DEFAULT_ACCOUNTS, DEFAULT_MAPPINGS
} from './chart'
import {
 credit, debit, type EntryDraft,normalizeDraft
} from './journal'
import {
 type PaymentFacts, refundEntry, saleCollectionEntry, type TaxFacts
} from './posting-rules'

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))

const payment = (over: Partial<PaymentFacts> = {}): PaymentFacts => ({
  id: 'pay-1', saleId: 'sale-1', sessionId: 'ses-1', paymentKind: 'CASH', direction: 'COLLECTION',
  amountAppliedMinor: '1190000', settlementAmountMinor: '1190000', roundingDeltaMinor: '0',
  actorId: 'u1', confirmedAt: '2026-11-29T15:00:00.000Z', ...over
})
const settlement = (net: string, over: Partial<SaleSettlement> = {}): SaleSettlement => ({
  classification: 'UNKNOWN', mode: null, currency: 'COP', policyVersion: null,
  merchandiseNet: net, tip: '0.00', posCharge: '0.00', checkoutTotal: net,
  customerFee: null, customerTotal: null, externalCharge: null, deliveryRevenue: null,
  merchantRevenue: null, thirdPartyPayable: null, merchantCost: null, ...over
})
const v1 = (...lines: Array<[string, bigint]>): TaxFacts => ({ engineVersion: 1, lines: lines.map(([taxCode, taxMinor]) => ({ taxCode, taxMinor })) })
/** Saldo por concepto (débito − crédito) tras normalizar: el asiento que de verdad se persiste. */
const book = (draft: EntryDraft) => Object.fromEntries(normalizeDraft(draft).lines.map(l => [l.concept, l.debitMinor - l.creditMinor]))

describe('chart: conceptos de impuestos por pagar (TAX-2.4)', () => {
  it('IVA → 2408 "IVA por pagar"; INC → 2495, ambos pasivos y mapeables por tenant', () => {
    expect(CONCEPTS).toEqual(expect.arrayContaining(['TAX_PAYABLE_VAT', 'TAX_PAYABLE_INC']))
    const account = (key: string) => DEFAULT_ACCOUNTS.find(a => a.key === key)

    expect(account(DEFAULT_MAPPINGS.TAX_PAYABLE_VAT)).toMatchObject({ code: '2408', name: 'IVA por pagar', type: 'LIABILITY' })
    expect(account(DEFAULT_MAPPINGS.TAX_PAYABLE_INC)).toMatchObject({ code: '2495', type: 'LIABILITY' })
    expect(new Set(DEFAULT_ACCOUNTS.map(a => a.code)).size).toBe(DEFAULT_ACCOUNTS.length)
  })
})

describe('saleCollectionEntry con impuestos (TAX-2.4)', () => {
  it('IVA_19 incluido 11.900 → Dr caja 11.900 / Cr 4135 10.000 + Cr 2408 1.900', () => {
    expect(book(saleCollectionEntry(payment(), settlement('11900.00'), v1(['IVA_19', 190000n])))).toEqual({
      COLLECTION_CASH: 1190000n, SALES_REVENUE: -1000000n, TAX_PAYABLE_VAT: -190000n
    })
  })

  it('INC_8 incluido 10.800 → Cr 2495 800', () => {
    const draft = saleCollectionEntry(payment({ amountAppliedMinor: '1080000', settlementAmountMinor: '1080000' }),
      settlement('10800.00'), v1(['INC_8', 80000n]))

    expect(book(draft)).toEqual({ COLLECTION_CASH: 1080000n, SALES_REVENUE: -1000000n, TAX_PAYABLE_INC: -80000n })
  })

  it('mezcla INC_8 + IVA_19 + excluido/exento: un crédito por familia, sin línea para impuesto 0', () => {
    // 10.800 (INC) + 11.900 (IVA) + 4.680 (excluido) = 27.380
    const draft = saleCollectionEntry(payment({ amountAppliedMinor: '2738000', settlementAmountMinor: '2738000' }),
      settlement('27380.00'), v1(['INC_8', 80000n], ['IVA_19', 190000n], ['IVA_EXCLUIDO', 0n], ['IVA_EXENTO', 0n], ['NO_GRAVADO', 0n]))

    expect(book(draft)).toEqual({
      COLLECTION_CASH: 2738000n, SALES_REVENUE: -2468000n, TAX_PAYABLE_VAT: -190000n, TAX_PAYABLE_INC: -80000n
    })
  })

  it('IVA excluido: cobro 11.900 (el impuesto ya está en lo cobrado), ingreso 10.000, IVA 1.900', () => {
    // merchandiseNet del motor incluye el impuesto excluido: el débito no cambia.
    expect(book(saleCollectionEntry(payment(), settlement('11900.00'), v1(['IVA_19', 190000n])))).toEqual({
      COLLECTION_CASH: 1190000n, SALES_REVENUE: -1000000n, TAX_PAYABLE_VAT: -190000n
    })
  })

  it('propina y redondeo no se tocan; débitos = créditos', () => {
    const draft = saleCollectionEntry(
      payment({ amountAppliedMinor: '1290000', settlementAmountMinor: '1280000', roundingDeltaMinor: '-10000' }),
      settlement('11900.00', { tip: '1000.00', checkoutTotal: '12900.00' }), v1(['IVA_19', 190000n]))

    expect(book(draft)).toEqual({
      COLLECTION_CASH: 1280000n, CASH_ROUNDING: 10000n, SALES_REVENUE: -1000000n, TAX_PAYABLE_VAT: -190000n, TIPS_PAYABLE: -100000n
    })
  })

  it('venta con versión y sin impuesto (sin categoría o cortesía) → mismo asiento que una venta antigua', () => {
    const old = saleCollectionEntry(payment(), settlement('11900.00'))

    expect(normalizeDraft(saleCollectionEntry(payment(), settlement('11900.00'), v1()))).toEqual(normalizeDraft(old))
    expect(normalizeDraft(saleCollectionEntry(payment(), settlement('11900.00'), v1(['IVA_19', 0n])))).toEqual(normalizeDraft(old))
  })

  it('guard de versión: sin versión (o versión 0) el snapshot se ignora y el asiento es el anterior', () => {
    const facts = { lines: [{ taxCode: 'IVA_19', taxMinor: 190000n }] }

    for (const engineVersion of [null, 0]) {
      expect(book(saleCollectionEntry(payment(), settlement('11900.00'), { engineVersion, ...facts })))
        .toEqual({ COLLECTION_CASH: 1190000n, SALES_REVENUE: -1190000n })
    }
  })

  it('replay de una venta antigua: mismo contenido y mismo hash que la regla anterior (sin conflicto)', () => {
    const dims = { paymentId: 'pay-1', saleId: 'sale-1', sessionId: 'ses-1' }
    // Asiento exacto que producía la regla previa a TAX-2.4 (mismo orden de líneas).
    const before: EntryDraft = {
      sourceType: 'SALE_PAYMENT', sourceId: 'pay-1', accountingDate: '2026-11-29', description: 'Venta cobrada', createdBy: 'u1',
      lines: [debit('COLLECTION_CASH', 1190000n, dims), debit('CASH_ROUNDING', 0n, dims), credit('SALES_REVENUE', 1190000n, dims),
        credit('TIPS_PAYABLE', 0n, dims), credit('DELIVERY_REVENUE', 0n, dims), credit('THIRD_PARTY_PAYABLE', 0n, dims),
        credit('UNCLASSIFIED_CHARGES', 0n, dims)]
    }
    const expected = fingerprint(normalizeDraft(before))

    // Hash pinned from the pre-TAX-2.4 rule: an existing entry replays without ACCOUNTING_IDEMPOTENCY_CONFLICT.
    expect(expected).toBe('3b660acd5a0c941f03817683d0e9afb5d214315cd5534ccd21c5d8ebec8a4457')
    for (const facts of [undefined, null, { engineVersion: null, lines: [] }]) {
      expect(fingerprint(normalizeDraft(saleCollectionEntry(payment(), settlement('11900.00'), facts)))).toBe(expected)
    }
    expect(fingerprint(normalizeDraft(saleCollectionEntry(payment(), settlement('11900.00'), v1(['IVA_19', 190000n]))))).not.toBe(expected)
  })

  it('PAY-3: pago mixto → un asiento, un débito por pago, impuesto acreditado una vez; [pago] = pago (mismo hash)', () => {
    const cash = payment({ amountAppliedMinor: '5000000', settlementAmountMinor: '4999950', roundingDeltaMinor: '-50' })
    const card = payment({ id: 'pay-2', paymentKind: 'CARD', amountAppliedMinor: '6900050', settlementAmountMinor: '6900050' })
    const draft = saleCollectionEntry([cash, card], settlement('119000.50'), v1(['IVA_19', 1900008n]))

    expect(draft.sourceId).toBe('pay-1')
    expect(book(draft)).toEqual({
      COLLECTION_CASH: 4999950n, CASH_ROUNDING: 50n, COLLECTION_CARD: 6900050n, SALES_REVENUE: -10000042n, TAX_PAYABLE_VAT: -1900008n
    })
    // Cada débito lleva la dimensión de su propio pago.
    expect(draft.lines.filter(l => l.debitMinor > 0n).map(l => [l.concept, l.paymentId])).toEqual([
      ['COLLECTION_CASH', 'pay-1'], ['CASH_ROUNDING', 'pay-1'], ['COLLECTION_CARD', 'pay-2']])
    const single = payment()

    expect(fingerprint(normalizeDraft(saleCollectionEntry([single], settlement('11900.00'), null))))
      .toBe(fingerprint(normalizeDraft(saleCollectionEntry(single, settlement('11900.00'), null))))
    expect(() => saleCollectionEntry([cash, { ...card, amountAppliedMinor: '6800050' }], settlement('119000.50'), v1(['IVA_19', 1900008n])))
      .toThrow(expect.objectContaining({ code: 'ACCOUNTING_SETTLEMENT_MISMATCH' }))
    expect(() => saleCollectionEntry([cash, { ...card, saleId: 'sale-2' }], settlement('119000.50'), null))
      .toThrow(expect.objectContaining({ code: 'ACCOUNTING_SPLIT_SALE' }))
    expect(() => saleCollectionEntry([], settlement('0.00'), null)).toThrow(expect.objectContaining({ code: 'ACCOUNTING_NO_PAYMENT' }))
  })

  it('guard de familia: impuesto > 0 con código sin familia IVA/INC o desconocido nunca se pierde', () => {
    for (const code of ['NO_GRAVADO', 'OTRO']) {
      expect(() => saleCollectionEntry(payment(), settlement('11900.00'), v1([code, 190000n])))
        .toThrow(expect.objectContaining({ code: 'ACCOUNTING_TAX_FAMILY' }))
    }
  })

  it('guard de suma: impuesto > neto o asiento descuadrado se rechazan antes de persistir', () => {
    expect(() => saleCollectionEntry(payment(), settlement('11900.00'), v1(['IVA_19', 1190001n])))
      .toThrow(expect.objectContaining({ code: 'ACCOUNTING_TAX_EXCEEDS_NET' }))
    // checkout = applied, pero merchandiseNet + cargos no suman lo cobrado: H16 informa la causa real (antes TAX_UNBALANCED).
    expect(() => saleCollectionEntry(payment(), settlement('11800.00', { checkoutTotal: '11900.00' }), v1(['IVA_19', 190000n])))
      .toThrow(expect.objectContaining({ code: 'ACCOUNTING_SETTLEMENT_INCONSISTENT' }))
  })
})

describe('refundEntry con impuestos (TAX-2.5)', () => {
  const refund = (applied: string, settled = applied) => payment({ id: 'rp-1', direction: 'REFUND', amountAppliedMinor: applied,
    settlementAmountMinor: settled, roundingDeltaMinor: (BigInt(settled) - BigInt(applied)).toString() })

  it('Dr 4175 base + Dr 2408/2495 impuesto / Cr cobro', () => {
    expect(book(refundEntry(refund('2270000'), v1(['IVA_19', 190000n], ['INC_8', 80000n])))).toEqual({
      SALES_RETURNS: 2000000n, TAX_PAYABLE_VAT: 190000n, TAX_PAYABLE_INC: 80000n, COLLECTION_CASH: -2270000n
    })
  })

  it('devolución redondeada: el impuesto se revierte completo y el redondeo sigue en 5395', () => {
    expect(book(refundEntry(refund('1190000', '1180000'), v1(['IVA_19', 190000n])))).toEqual({
      SALES_RETURNS: 1000000n, TAX_PAYABLE_VAT: 190000n, COLLECTION_CASH: -1180000n, CASH_ROUNDING: -10000n
    })
  })

  it('devolución de venta antigua (sin versión) = regla actual', () => {
    const legacy = book(refundEntry(refund('1190000')))

    expect(legacy).toEqual({ SALES_RETURNS: 1190000n, COLLECTION_CASH: -1190000n })
    expect(book(refundEntry(refund('1190000'), { engineVersion: null, lines: [{ taxCode: 'IVA_19', taxMinor: 190000n }] }))).toEqual(legacy)
  })

  it('guards: familia sin cuenta e impuesto mayor que lo devuelto', () => {
    expect(() => refundEntry(refund('1190000'), v1(['NO_GRAVADO', 1n]))).toThrow(expect.objectContaining({ code: 'ACCOUNTING_TAX_FAMILY' }))
    expect(() => refundEntry(refund('1190000'), v1(['IVA_19', 1190001n]))).toThrow(expect.objectContaining({ code: 'ACCOUNTING_TAX_EXCEEDS_NET' }))
  })
})

describe('lectura determinista del snapshot fiscal persistido', () => {
  const fakeTx = (results: unknown[][]) => {
    const query = jest.fn(async () => results.shift() ?? [])

    return { tx: { query, table: (t: string) => `"t"."${t}"`, sales: sqlSaleRecords } as never, query }
  }

  it('venta sin versión: no consulta sale_tax_lines', async () => {
    const { tx, query } = fakeTx([[{ taxEngineVersion: null }]])

    expect(await loadSaleTaxFacts(tx, 'store', 'sale-1')).toBeNull()
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('venta con versión: desglose ordenado y decimales exactos', async () => {
    const { tx, query } = fakeTx([[{ taxEngineVersion: 1 }], [{ taxCode: 'INC_8', tax: '720.00' }, { taxCode: 'IVA_19', tax: 1900 }]])

    expect(await loadSaleTaxFacts(tx, 'store', 'sale-1')).toEqual(v1(['INC_8', 72000n], ['IVA_19', 190000n]))
    expect(String((query.mock.calls[1] as unknown[])[0])).toBe('taxBreakdown') // the order (code, kind, rate) is the adapter's contract: sale-records.sql.ts
  })

  it('devolución con versión: impuesto de sus líneas; líneas sin impuesto se omiten', async () => {
    const { tx } = fakeTx([[{ taxEngineVersion: 1 }], [{ taxCode: 'IVA_19', taxAmountMinor: '63333' }, { taxCode: null, taxAmountMinor: null }]])

    expect(await loadRefundTaxFacts(tx, 'store', 'r1')).toEqual(v1(['IVA_19', 63333n]))
  })
})

describe('H5: domicilio propio gravado', () => {
  // Mercancía INC_8 incluido 10.800 (INC 800) + domicilio propio 5.000 con INC_8 incluido (base 4.629,63, INC 370,37).
  const own = settlement('10800.00', { classification: 'CLASSIFIED', posCharge: '5000.00', checkoutTotal: '15800.00', deliveryRevenue: '5000.00', thirdPartyPayable: '0.00' })
  const facts = (delivery: TaxFacts['delivery']): TaxFacts => ({ ...v1(['INC_8', 117037n]), delivery })
  const pay = payment({ amountAppliedMinor: '1580000', settlementAmountMinor: '1580000' })

  it('Cr DELIVERY_REVENUE 4.629,63 + Cr 2495 (mercancía 800 + domicilio 370,37); SALES_REVENUE no cambia', () => {
    const b = book(saleCollectionEntry(pay, own, facts({ taxCode: 'INC_8', taxMinor: 37037n })))

    expect(b).toMatchObject({ SALES_REVENUE: -1000000n, TAX_PAYABLE_INC: -117037n, DELIVERY_REVENUE: -462963n })
    expect(Object.values(b).reduce((s, v) => s + v, 0n)).toBe(0n)
  })

  it('domicilio de terceros: sin impuesto, todo a THIRD_PARTY_PAYABLE', () => {
    const third = settlement('10800.00', { classification: 'CLASSIFIED', posCharge: '5000.00', checkoutTotal: '15800.00', deliveryRevenue: '0.00', thirdPartyPayable: '5000.00' })
    const b = book(saleCollectionEntry(pay, third, v1(['INC_8', 80000n])))

    expect(b).toMatchObject({ SALES_REVENUE: -1000000n, TAX_PAYABLE_INC: -80000n, THIRD_PARTY_PAYABLE: -500000n })
    expect(b).not.toHaveProperty('DELIVERY_REVENUE')
  })

  it('guard: impuesto del domicilio mayor que el domicilio propio o que su familia en el desglose → error', () => {
    const third = settlement('10800.00', { classification: 'CLASSIFIED', posCharge: '5000.00', checkoutTotal: '15800.00', deliveryRevenue: '0.00', thirdPartyPayable: '5000.00' })

    expect(() => saleCollectionEntry(pay, third, facts({ taxCode: 'INC_8', taxMinor: 37037n }))).toThrow(/domicilio/)
    expect(() => saleCollectionEntry(pay, own, facts({ taxCode: 'IVA_19', taxMinor: 37037n }))).toThrow(/domicilio/)
  })

  it('loadSaleTaxFacts lee taxDeliveryTotal/taxDeliveryCode de la cabecera', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce([{ taxEngineVersion: 1, taxDeliveryTotal: '370.37', taxDeliveryCode: 'INC_8' }])
      .mockResolvedValueOnce([{ taxCode: 'INC_8', tax: '1170.37' }])
      .mockResolvedValueOnce([])
    const tx = { query, exec: jest.fn(), table: (n: string) => n, sales: sqlSaleRecords } as never

    expect(await loadSaleTaxFacts(tx, 'store', 'sale-1')).toEqual({ ...v1(['INC_8', 117037n]), delivery: { taxCode: 'INC_8', taxMinor: 37037n } })
  })
})

describe('D-14 (RT-03-02): INC de la bolsa en cortesía a cargo del comercio', () => {
  const bags = (inc: bigint, courtesy: bigint, ...more: Array<[string, bigint]>): TaxFacts =>
    ({ ...v1(['INC_BOLSA', inc], ...more), courtesy: [{ taxCode: 'INC_BOLSA', taxMinor: courtesy }] })

  it('cortesía de 2 bolsas: cliente 0, Dr gasto 146 / Cr 2495 146, cuadrado', () => {
    const b = book(saleCollectionEntry(payment({ amountAppliedMinor: '0', settlementAmountMinor: '0' }), settlement('0.00'), bags(14600n, 14600n)))

    expect(b).toEqual({ OPERATING_EXPENSES: 14600n, TAX_PAYABLE_INC: -14600n })
    expect(DEFAULT_ACCOUNTS.find(a => a.key === DEFAULT_MAPPINGS.TAX_PAYABLE_INC)?.code).toBe('2495')
  })

  it('IVA 11.900 incluido + bolsa regalada: ingreso 10.000, IVA 1.900, INC 73 a gasto; lo cobrado no cambia', () => {
    const pay = payment({ amountAppliedMinor: '1190000', settlementAmountMinor: '1190000' })
    const b = book(saleCollectionEntry(pay, settlement('11900.00'), bags(7300n, 7300n, ['IVA_19', 190000n])))

    expect(b).toMatchObject({ SALES_REVENUE: -1000000n, TAX_PAYABLE_VAT: -190000n, TAX_PAYABLE_INC: -7300n, OPERATING_EXPENSES: 7300n })
    expect(Object.values(b).reduce((s, v) => s + v, 0n)).toBe(0n)
  })

  it('sin cortesía gravada: mismas líneas y mismo hash que antes (sin línea de gasto)', () => {
    const pay = payment({ amountAppliedMinor: '1190000', settlementAmountMinor: '1190000' })
    const before = normalizeDraft(saleCollectionEntry(pay, settlement('11900.00'), v1(['IVA_19', 190000n])))
    const withEmpty = normalizeDraft(saleCollectionEntry(pay, settlement('11900.00'), { ...v1(['IVA_19', 190000n]), courtesy: [] }))

    expect(fingerprint(withEmpty)).toBe(fingerprint(before))
    expect(before.lines.map(l => l.concept)).not.toContain('OPERATING_EXPENSES')
  })

  it('guard: impuesto de cortesía mayor que su familia en el desglose → error', () => {
    const pay = payment({ amountAppliedMinor: '0', settlementAmountMinor: '0' })

    expect(() => saleCollectionEntry(pay, settlement('0.00'), bags(7300n, 14600n))).toThrow(expect.objectContaining({ code: 'ACCOUNTING_COURTESY_TAX' }))
  })

  it('loadSaleTaxFacts lee la cortesía PER_UNIT de product_models_sold', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce([{ taxEngineVersion: 1, taxDeliveryTotal: null, taxDeliveryCode: null }])
      .mockResolvedValueOnce([{ taxCode: 'INC_BOLSA', tax: '146.00' }])
      .mockResolvedValueOnce([{ taxCode: 'INC_BOLSA', taxAmount: '146.00' }])
    const tx = { query, exec: jest.fn(), table: (n: string) => n, sales: sqlSaleRecords } as never

    expect(await loadSaleTaxFacts(tx, 'store', 'sale-1')).toEqual({ ...v1(['INC_BOLSA', 14600n]), courtesy: [{ taxCode: 'INC_BOLSA', taxMinor: 14600n }] })
    expect(String(query.mock.calls[2][0])).toBe('courtesyPerUnitTaxes') // filter (free, PER_UNIT, non-zero) lives in sale-records.sql.ts
  })
})
