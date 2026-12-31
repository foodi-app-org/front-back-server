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
 type Concept,DEFAULT_ACCOUNTS, DEFAULT_MAPPINGS
} from './chart'
import { type EntryDraft,normalizeDraft } from './journal'
import {
  cashMovementEntry, closingVarianceEntry, type MovementFacts, openingEntry, type PaymentFacts, refundEntry, saleCollectionEntry, type TaxFacts,
unclassifiedChargesReclassEntry
} from './posting-rules'

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))

/**
 * RT-02: matriz de reglas de asiento con oráculo escrito a mano, en CÓDIGOS DE CUENTA por defecto
 * (no en conceptos), para verificar la clasificación económica y no solo el cuadre.
 */
const code = (concept: Concept) => DEFAULT_ACCOUNTS.find(a => a.key === DEFAULT_MAPPINGS[concept])!.code
/** Saldo (débito − crédito) por código de cuenta, del asiento normalizado que se persistiría. */
const byCode = (draft: EntryDraft) => {
  const out: Record<string, bigint> = {}

  for (const l of normalizeDraft(draft).lines) out[code(l.concept)] = (out[code(l.concept)] ?? 0n) + l.debitMinor - l.creditMinor

  return out
}
const balanced = (draft: EntryDraft) => {
  const lines = normalizeDraft(draft).lines

  return lines.reduce((s, l) => s + l.debitMinor, 0n) === lines.reduce((s, l) => s + l.creditMinor, 0n)
}
const INCOME_CODES = DEFAULT_ACCOUNTS.filter(a => a.type === 'INCOME').map(a => a.code)
const incomeOf = (draft: EntryDraft) => Object.entries(byCode(draft)).filter(([c]) => INCOME_CODES.includes(c)).reduce((s, [, v]) => s - v, 0n)
const pay = (over: Partial<PaymentFacts> = {}): PaymentFacts => ({
  id: 'pay-1', saleId: 'sale-1', sessionId: 'ses-1', paymentKind: 'CASH', direction: 'COLLECTION',
  amountAppliedMinor: '11900000', settlementAmountMinor: '11900000', roundingDeltaMinor: '0',
  actorId: 'u1', confirmedAt: '2026-11-30T15:00:00.000Z', ...over
})
const st = (net: string, over: Partial<SaleSettlement> = {}): SaleSettlement => ({
  classification: 'UNKNOWN', mode: null, currency: 'COP', policyVersion: null,
  merchandiseNet: net, tip: '0.00', posCharge: '0.00', checkoutTotal: net,
  customerFee: null, customerTotal: null, externalCharge: null, deliveryRevenue: null,
  merchantRevenue: null, thirdPartyPayable: null, merchantCost: null, ...over
})
const v1 = (...lines: Array<[string, bigint]>): TaxFacts => ({ engineVersion: 1, lines: lines.map(([taxCode, taxMinor]) => ({ taxCode, taxMinor })) })
const mv = (over: Partial<MovementFacts>): MovementFacts => ({
  id: 'mv-1', sessionId: 'ses-1', registerId: 'reg-1', type: 'EXPENSE', direction: 'OUT', amountMinor: '2000000',
  actorId: 'u1', createdAt: '2026-11-30T16:00:00.000Z', reason: 'r', ...over
})
const fakeTx = (results: unknown[][]) => {
  const query = jest.fn(async () => results.shift() ?? [])

  return { tx: { table: (n: string) => n, query, exec: jest.fn(), sales: sqlSaleRecords } as never, query }
}

describe('RT-02 matriz: venta', () => {
  it('IVA19 incluido 119.000 en efectivo: Dr 1105 / Cr 4135 100.000 + Cr 2408 19.000; metadatos y fecha Bogotá', () => {
    const d = saleCollectionEntry(pay(), st('119000.00'), v1(['IVA_19', 1900000n]))

    expect(byCode(d)).toEqual({ 1105: 11900000n, 4135: -10000000n, 2408: -1900000n })
    expect([d.sourceType, d.sourceId, d.accountingDate, d.createdBy]).toEqual(['SALE_PAYMENT', 'pay-1', '2026-11-30', 'u1'])
    expect(normalizeDraft(d).lines.every(l => l.saleId === 'sale-1' && l.sessionId === 'ses-1')).toBe(true)
    expect(incomeOf(d)).toBe(10000000n)
  })

  it('INC8 108.000 + INC_BOLSA 73 con tarjeta: Dr 138095; INC y bolsa a 2495, nunca ingreso', () => {
    const d = saleCollectionEntry(pay({ paymentKind: 'CARD', amountAppliedMinor: '10807300', settlementAmountMinor: '10807300' }),
      st('108073.00'), v1(['INC_8', 800000n], ['INC_BOLSA', 7300n]))

    expect(byCode(d)).toEqual({ 138095: 10807300n, 4135: -10000000n, 2495: -807300n })
    expect(incomeOf(d)).toBe(10000000n)
  })

  it('excluida 50.000 + propina 10.000: propina a 28150501 (no ingreso); el cambio no existe en el asiento', () => {
    const d = saleCollectionEntry(pay({ amountAppliedMinor: '6000000', settlementAmountMinor: '6000000' }),
      st('50000.00', { tip: '10000.00', checkoutTotal: '60000.00' }), v1(['IVA_EXCLUIDO', 0n]))

    expect(byCode(d)).toEqual({ 1105: 6000000n, 4135: -5000000n, 28150501: -1000000n })
    expect(incomeOf(d)).toBe(5000000n)
  })

  it('redondeo de efectivo a la baja: Dr 1105 settled + Dr 5395 diferencia', () => {
    const d = saleCollectionEntry(pay({ amountAppliedMinor: '1002000', settlementAmountMinor: '1000000', roundingDeltaMinor: '-2000' }), st('10020.00'), null)

    expect(byCode(d)).toEqual({ 1105: 1000000n, 5395: 2000n, 4135: -1002000n })
  })

  it('cargo legacy sin clasificar → 2895, no ingreso', () => {
    const d = saleCollectionEntry(pay({ amountAppliedMinor: '1500000', settlementAmountMinor: '1500000' }), st('10000.00', { posCharge: '5000.00', checkoutTotal: '15000.00' }), null)

    expect(byCode(d)).toEqual({ 1105: 1500000n, 4135: -1000000n, 2895: -500000n })
  })

  it('domicilio clasificado: propio a 41359501 neto de su IVA; terceros a 28150502', () => {
    const d = saleCollectionEntry(pay({ amountAppliedMinor: '13000000', settlementAmountMinor: '13000000' }),
      st('119000.00', { classification: 'CLASSIFIED', posCharge: '11000.00', deliveryRevenue: '5950.00', thirdPartyPayable: '5050.00', checkoutTotal: '130000.00' }),
      { engineVersion: 1, lines: [{ taxCode: 'IVA_19', taxMinor: 1995000n }], delivery: { taxCode: 'IVA_19', taxMinor: 95000n } })

    expect(byCode(d)).toEqual({ 1105: 13000000n, 4135: -10000000n, 2408: -1995000n, 41359501: -500000n, 28150502: -505000n })
  })

  it('cobro mixto (flag interno): UN asiento, un débito por pago, impuestos una sola vez', () => {
    const cash = pay({ id: 'p-cash', amountAppliedMinor: '5000000', settlementAmountMinor: '5000000' })
    const card = pay({ id: 'p-card', paymentKind: 'CARD', amountAppliedMinor: '6900000', settlementAmountMinor: '6900000' })
    const d = saleCollectionEntry([cash, card], st('119000.00'), v1(['IVA_19', 1900000n]))

    expect(byCode(d)).toEqual({ 1105: 5000000n, 138095: 6900000n, 4135: -10000000n, 2408: -1900000n })
    // RT-02-02: débitos en orden de id de pago (determinista).
    expect(normalizeDraft(d).lines.filter(l => l.debitMinor > 0n).map(l => l.paymentId)).toEqual(['p-card', 'p-cash'])
    expect(() => saleCollectionEntry([cash, cash], st('119000.00'), null)).toThrow()
  })

  it('RT-02-02: el asiento mixto NO depende del orden de los pagos (clave = menor id; mismo hash)', () => {
    const a = pay({ id: 'p-a', amountAppliedMinor: '5000000', settlementAmountMinor: '5000000' })
    const b = pay({ id: 'p-b', paymentKind: 'CARD', amountAppliedMinor: '6900000', settlementAmountMinor: '6900000' })
    const ab = saleCollectionEntry([a, b], st('119000.00'), null)
    const ba = saleCollectionEntry([b, a], st('119000.00'), null)

    // La misma venta con los mismos pagos debe tener la misma clave de idempotencia.
    expect(ba.sourceId).toBe(ab.sourceId)
    expect(ab.sourceId).toBe('p-a')
    expect(fingerprint(normalizeDraft(ba))).toBe(fingerprint(normalizeDraft(ab)))
    // Un solo pago: la clave sigue siendo su id.
    expect(saleCollectionEntry(b, st('69000.00'), null).sourceId).toBe('p-b')
  })

  it('nada inválido se vuelve 0: impuesto negativo, familia desconocida, impuesto > neto', () => {
    expect(() => saleCollectionEntry(pay(), st('119000.00'), v1(['IVA_19', -1n]))).toThrow(expect.objectContaining({ code: 'ACCOUNTING_TAX_NEGATIVE' }))
    expect(() => saleCollectionEntry(pay(), st('119000.00'), v1(['XYZ', 1n]))).toThrow(expect.objectContaining({ code: 'ACCOUNTING_TAX_FAMILY' }))
    expect(() => saleCollectionEntry(pay(), st('119000.00'), v1(['IVA_19', 11900001n]))).toThrow(expect.objectContaining({ code: 'ACCOUNTING_TAX_EXCEEDS_NET' }))
    expect(() => saleCollectionEntry(pay(), st('119000.01'), null)).toThrow(expect.objectContaining({ code: 'ACCOUNTING_SETTLEMENT_MISMATCH' }))
  })
})

describe('H16 (RT-05-06): desglose de venta que no suma el total cobrado', () => {
  it('mercancía ≠ total cobrado: error de desglose, no "asiento con impuestos descuadrado" (con y sin versión fiscal)', () => {
    for (const taxes of [v1(['IVA_19', 1900000n]), null]) {
      expect(() => saleCollectionEntry(pay(), st('100000.00', { checkoutTotal: '119000.00' }), taxes))
        .toThrow(expect.objectContaining({ code: 'ACCOUNTING_SETTLEMENT_INCONSISTENT' }))
    }
    // Con propina y cargo POS el desglose sí suma: 100.000 + 10.000 + 9.000 = 119.000.
    expect(byCode(saleCollectionEntry(pay(), st('100000.00', { tip: '10000.00', posCharge: '9000.00', checkoutTotal: '119000.00' }), null)))
      .toEqual({ 1105: 11900000n, 4135: -10000000n, 28150501: -1000000n, 2895: -900000n })
  })
})

describe('RT-02 matriz: devolución', () => {
  const refund = (applied: string, over: Partial<PaymentFacts> = {}) => pay({ id: 'rf-1', direction: 'REFUND', amountAppliedMinor: applied, settlementAmountMinor: applied, confirmedAt: '2026-12-01T04:30:00.000Z', ...over })

  it('devolución total IVA19: Dr 4175 100.000 + Dr 2408 19.000 / Cr 1105; fecha Bogotá del 30-nov a las 23:30', () => {
    const d = refundEntry(refund('11900000'), v1(['IVA_19', 1900000n]))

    expect(byCode(d)).toEqual({ 4175: 10000000n, 2408: 1900000n, 1105: -11900000n })
    expect([d.sourceType, d.sourceId, d.accountingDate]).toEqual(['REFUND_PAYMENT', 'rf-1', '2026-11-30'])
    expect(balanced(d)).toBe(true)
  })
  it('devolución de cobro redondeado: la diferencia vuelve a 5395', () => {
    expect(byCode(refundEntry(refund('1002000', { settlementAmountMinor: '1000000', roundingDeltaMinor: '-2000' }), null)))
      .toEqual({ 4175: 1002000n, 1105: -1000000n, 5395: -2000n })
    expect(() => refundEntry(refund('1002000', { settlementAmountMinor: '1000000', roundingDeltaMinor: '0' }), null)).toThrow(expect.objectContaining({ code: 'ACCOUNTING_REFUND_ARITHMETIC' }))
  })
  it('una COLLECTION no es devolución y viceversa', () => {
    expect(() => refundEntry(pay(), null)).toThrow(expect.objectContaining({ code: 'ACCOUNTING_WRONG_DIRECTION' }))
    expect(() => saleCollectionEntry(refund('11900000'), st('119000.00'), null)).toThrow(expect.objectContaining({ code: 'ACCOUNTING_WRONG_DIRECTION' }))
  })
})

describe('RT-02 matriz: movimientos de caja, apertura, cierre, reclasificación', () => {
  it.each([
    ['EXPENSE', 'OUT', null, { 5195: 2000000n, 1105: -2000000n }],
    ['SUPPLIER_PAYMENT', 'OUT', 'OPERATING_EXPENSES', { 5195: 2000000n, 1105: -2000000n }],
    ['SUPPLIER_PAYMENT', 'OUT', 'SUPPLIER_ADVANCES', { 1330: 2000000n, 1105: -2000000n }],
    ['TIP_PAYOUT', 'OUT', null, { 28150501: 2000000n, 1105: -2000000n }],
    ['DELIVERY_PAYOUT', 'OUT', null, { 28150502: 2000000n, 1105: -2000000n }],
    ['CASH_DROP', 'OUT', null, { 11050502: 2000000n, 1105: -2000000n }],
    ['CLOSING_TRANSFER', 'OUT', null, { 11050502: 2000000n, 1105: -2000000n }],
    ['MANUAL_IN', 'IN', null, { 1105: 2000000n, 11050503: -2000000n }],
    ['MANUAL_OUT', 'OUT', null, { 11050503: 2000000n, 1105: -2000000n }]
  ] as const)('%s %s %s → cuenta económica exacta, ningún ingreso', (type, direction, concept, expected) => {
    const d = cashMovementEntry(mv({ type, direction, accountingConcept: concept }))!

    expect(byCode(d)).toEqual(expected)
    expect([d.sourceType, d.sourceId, d.accountingDate]).toEqual(['CASH_MOVEMENT', 'mv-1', '2026-11-30'])
    expect(incomeOf(d)).toBe(0n)
  })
  it('SUPPLIER_PAYMENT sin clasificar o a 2205 se rechaza; SALE_CASH/REFUND_CASH/REVERSAL no generan asiento propio', () => {
    expect(() => cashMovementEntry(mv({ type: 'SUPPLIER_PAYMENT' }))).toThrow(expect.objectContaining({ code: 'ACCOUNTING_SUPPLIER_PAYMENT_UNCLASSIFIED' }))
    expect(() => cashMovementEntry(mv({ type: 'SUPPLIER_PAYMENT', accountingConcept: 'ACCOUNTS_PAYABLE' }))).toThrow()
    expect(cashMovementEntry(mv({ type: 'SALE_CASH', direction: 'IN', paymentId: 'p' }))).toBeNull()
    expect(cashMovementEntry(mv({ type: 'REVERSAL' }))).toBeNull()
    // R6: la reversión invierte la dirección del original y queda exenta de MOVEMENT_DIRECTION (la contabiliza reverseEntry).
    expect(cashMovementEntry(mv({ type: 'REVERSAL', direction: 'IN' }))).toBeNull()
    expect(cashMovementEntry(mv({ type: 'REFUND_CASH', direction: 'OUT', paymentId: 'p' }))).toBeNull()
    expect(() => cashMovementEntry(mv({ type: 'SALE_CASH', direction: 'IN' }))).toThrow(expect.objectContaining({ code: 'ACCOUNTING_UNMAPPED_MOVEMENT' }))
  })
  it('RT-02-04: importes ≤ 0 y direcciones incoherentes con el tipo se rechazan (mismo contrato que cash-operations)', () => {
    for (const amountMinor of ['-2000000', '0']) {
      expect(() => cashMovementEntry(mv({ amountMinor }))).toThrow(expect.objectContaining({ code: 'ACCOUNTING_MOVEMENT_AMOUNT' }))
    }
    for (const [type, direction] of [['EXPENSE', 'IN'], ['MANUAL_IN', 'OUT'], ['MANUAL_OUT', 'IN'], ['TIP_PAYOUT', 'IN'], ['SUPPLIER_PAYMENT', 'IN']] as const) {
      expect(() => cashMovementEntry(mv({ type, direction, accountingConcept: 'OPERATING_EXPENSES' })))
        .toThrow(expect.objectContaining({ code: 'ACCOUNTING_MOVEMENT_DIRECTION' }))
    }
  })
  it('apertura: tesorería → 11050502, otro → 11050503, sesión previa solo diferencia → 5315; nunca ingreso', () => {
    const base = { sessionId: 's', registerId: 'r', openingVarianceMinor: null, actorId: 'u', openedAt: '2026-11-30T13:00:00Z' }

    expect(byCode(openingEntry({ ...base, source: 'TREASURY', openingMinor: '20000000' })!)).toEqual({ 1105: 20000000n, 11050502: -20000000n })
    expect(byCode(openingEntry({ ...base, source: 'OTHER_DOCUMENTED', openingMinor: '20000000' })!)).toEqual({ 1105: 20000000n, 11050503: -20000000n })
    expect(openingEntry({ ...base, source: 'PREVIOUS_SESSION', openingMinor: '20000000', openingVarianceMinor: '0' })).toBeNull()
    expect(byCode(openingEntry({ ...base, source: 'PREVIOUS_SESSION', openingMinor: '20000000', openingVarianceMinor: '-5000' })!)).toEqual({ 1105: -5000n, 5315: 5000n })
  })
  it('cierre: faltante Dr 5315 / Cr 1105; sobrante al revés', () => {
    const c = { sessionId: 's', registerId: 'r', actorId: 'u', closedAt: '2026-11-30T23:00:00Z' }

    expect(byCode(closingVarianceEntry({ ...c, varianceMinor: '-10000' })!)).toEqual({ 1105: -10000n, 5315: 10000n })
    expect(byCode(closingVarianceEntry({ ...c, varianceMinor: '10000' })!)).toEqual({ 1105: 10000n, 5315: -10000n })
  })
  it('reclasificación 2895: Dr 2895 / Cr destino; destino inválido o importe ≤ 0 se rechaza', () => {
    const f = { id: 'reclass:k', target: 'THIRD_PARTY_PAYABLE', amountMinor: 500n, reason: 'r', actorId: 'u', createdAt: '2026-11-30T12:00:00Z' }

    expect(byCode(unclassifiedChargesReclassEntry(f))).toEqual({ 2895: 500n, 28150502: -500n })
    expect(() => unclassifiedChargesReclassEntry({ ...f, target: 'SALES_REVENUE' })).toThrow()
    expect(() => unclassifiedChargesReclassEntry({ ...f, amountMinor: 0n })).toThrow()
  })
})

describe('RT-02: lectura del snapshot fiscal (nada inválido se vuelve 0)', () => {
  it('RT-02-03: una línea de devolución con impuesto pero sin taxCode no se descarta en silencio', async () => {
    const { tx } = fakeTx([[{ taxEngineVersion: 1 }], [{ taxCode: null, taxAmountMinor: '1900000' }]])

    await expect(loadRefundTaxFacts(tx, 's', 'rf')).rejects.toMatchObject({ code: 'ACCOUNTING_TAX_SNAPSHOT_INCOMPLETE' })
  })
  it('RT-02-03b: una línea de devolución con taxCode pero importe NULL no se vuelve 0', async () => {
    const { tx } = fakeTx([[{ taxEngineVersion: 1 }], [{ taxCode: 'IVA_19', taxAmountMinor: null }]])

    await expect(loadRefundTaxFacts(tx, 's', 'rf')).rejects.toMatchObject({ code: 'ACCOUNTING_TAX_SNAPSHOT_INCOMPLETE' })
  })
  it('RT-02-03c: sale_tax_lines con tax NULL no se vuelve 0', async () => {
    const { tx } = fakeTx([[{ taxEngineVersion: 1, taxDeliveryTotal: null, taxDeliveryCode: null }], [{ taxCode: 'IVA_19', tax: null }]])

    await expect(loadSaleTaxFacts(tx, 's', 'sale')).rejects.toMatchObject({ code: 'ACCOUNTING_TAX_SNAPSHOT_INCOMPLETE' })
  })
})

describe('H11: snapshot fiscal válido sigue funcionando', () => {
  it('devolución: línea sin snapshot (código e importe NULL) = sin impuesto; línea completa se lee exacta', async () => {
    const { tx } = fakeTx([[{ taxEngineVersion: 1 }], [{ taxCode: null, taxAmountMinor: null }, { taxCode: 'IVA_19', taxAmountMinor: '1900000' }]])

    expect(await loadRefundTaxFacts(tx, 's', 'rf')).toEqual({ engineVersion: 1, lines: [{ taxCode: 'IVA_19', taxMinor: 1900000n }] })
  })
  it('venta: impuesto 0 explícito no es NULL y se acepta', async () => {
    const { tx } = fakeTx([[{ taxEngineVersion: 1, taxDeliveryTotal: null, taxDeliveryCode: null }], [{ taxCode: 'IVA_EXCLUIDO', tax: '0.00' }, { taxCode: 'IVA_19', tax: '19000.00' }]])

    expect(await loadSaleTaxFacts(tx, 's', 'sale')).toEqual({ engineVersion: 1, lines: [{ taxCode: 'IVA_EXCLUIDO', taxMinor: 0n }, { taxCode: 'IVA_19', taxMinor: 1900000n }] })
  })
})

describe('RT-02: hash de idempotencia', () => {
  it('el hash ignora dimensiones (saleId/paymentId): otra venta con mismos importes sería un "replay" válido del mismo sourceId', () => {
    const a = normalizeDraft(saleCollectionEntry(pay(), st('119000.00'), null))
    const b = normalizeDraft(saleCollectionEntry(pay({ saleId: 'otra-venta', sessionId: 'otra-sesion' }), st('119000.00'), null))

    // Documentado (P3): el sourceId es el id del pago, así que la colisión exige reutilizar ese id.
    expect(fingerprint(a)).toBe(fingerprint(b))
  })
})
