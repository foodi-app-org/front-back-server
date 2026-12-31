/** @jest-environment node */
/**
 * Red team 01 (matemática financiera): diferencial motor ↔ scalar Money ↔ receipt-totals ↔ tax-report,
 * con oráculo BigInt propio. `test.failing` = hallazgo REPRODUCIDO (pasa mientras el defecto exista).
 * Correr: npx jest --runInBand src/shared/infrastructure/graphql/scalars/money.redteam.test.ts
 */
import { computeCartTotals, minor } from 'exact-cart-totals'
import { buildReceiptTotals, taxAddedRows } from '@modules/pos_print_core/domain/services/receipt-totals'
import { buildTaxReport } from '@modules/taxes/domain/tax-report'

import { moneyScalar } from './money.scalar'

const SEEDS = Number(process.env.RT_SEEDS ?? 5000)

function rng (seed: number) {
  let a = (seed ^ 0x85ebca6b) >>> 0
  const next = (): number => { a = (a + 0x6D2B79F5) >>> 0; let t = a

 t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61)

 return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const int = (lo: number, hi: number): number => lo + Math.floor(next() * (hi - lo + 1))

  return { int, pick: <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)], chance: (p: number) => next() < p }
}
const fmt = (c: bigint): string => { const s = c.toString().padStart(3, '0')

 return `${s.slice(0, -2)}.${s.slice(-2)}` }
const ser = (v: unknown): string => moneyScalar.serialize(v) as string
const TAXES = [
  { code: 'IVA_19', kind: 'PERCENT', rate: 19, included: true },
  { code: 'IVA_19', kind: 'PERCENT', rate: 19, included: false },
  { code: 'IVA_5', kind: 'PERCENT', rate: 5, included: false },
  { code: 'INC_8', kind: 'PERCENT', rate: 8, included: false },
  { code: 'INC_8', kind: 'PERCENT', rate: 8, included: true },
  { code: 'INC_BOLSA', kind: 'PER_UNIT', rate: 0, amountPerUnit: 73, included: false }
] as const

describe('RT-01 diferencial motor ↔ Money ↔ recibo', () => {
  test(`${SEEDS} carritos: cada número público del motor serializa exacto a su string y el recibo cuadra`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const r = rng(seed)
      const cart = Array.from({ length: r.int(1, 6) }, (_, i) => ({
        shoppingCartId: `L${i}`,
        priceProduct: fmt(BigInt(r.pick([r.int(1, 99), r.int(100, 9_999_999), r.int(10_000_000, 9_999_999_999)]))),
        cantProducts: r.int(1, 9),
        ...(r.chance(0.8) ? { tax: r.pick(TAXES) } : {})
      }))
      const globalDiscount = r.chance(0.5) ? { type: 'PERCENT' as const, value: r.int(0, 100) } : { type: 'AMOUNT' as const, value: fmt(BigInt(r.int(0, 10_000_000))) }
      const tip = fmt(BigInt(r.int(0, 100_000)))
      const res = computeCartTotals(cart, { pricingMode: 'pos', globalDiscount, tip })

      // number público → Money string: idéntico al exact del motor (sin tolerancia).
      for (const [k, v] of Object.entries(res.exact)) {
        const n = (res as unknown as Record<string, unknown>)[k]

        if (typeof n === 'number') expect(`${k}=${ser(n)}`).toBe(`${k}=${v}`)
        expect(moneyScalar.parseValue(v)).toBe(v)
      }
      // Recibo con lo persistido (vista sintetizada desde el motor): suma por familia = totalVat exacto.
      const added = res.exact.taxAdded === undefined ? 0 : res.taxAdded!
      const included = res.exact.taxIncluded === undefined ? 0 : res.taxIncluded!
      const rows = (res.taxSummary ?? []).map(s => ({ taxCode: s.code, taxKind: s.kind, rate: s.rate, base: s.base, tax: s.tax }))
      const receipt = buildReceiptTotals({ gross: res.subtotal, discountAmount: res.globalDiscountValue, delivery: res.delivery, tip: res.tip, payableTotal: res.payableTotal, breakdownVerified: true, calculated: null, tax: res.taxSummary ? { includedTotal: included, addedTotal: added } : null }, rows)

      expect(minor(receipt.grandTotalAfterGlobalDiscount)).toBe(minor(res.exact.payableTotal))
      const sumRows = receipt.taxAddedRows.reduce((a, x) => a + minor(x.amount), BigInt(0))

      expect(sumRows).toBe(minor(receipt.totalVat))
      if (included === 0 && added > 0) {
        // Todo excluido: el rótulo por familia debe sumar exacto (BigInt) el totalVat.
        expect(receipt.taxAddedRows.every(x => x.label === 'IVA:' || x.label === 'INC:')).toBe(true)
      }
    }
  })

  test('scalar Money: round trip string ↔ centavos ↔ number para 100.000 valores ≤ 15 dígitos', () => {
    const r = rng(5)

    for (let i = 0; i < 100_000; i++) {
      const c = BigInt(r.int(0, 2 ** 31)) * BigInt(r.pick([1, 1000, 100_000])) + BigInt(r.int(0, 99))

      if (c >= BigInt(10) ** BigInt(15)) continue
      const s = fmt(c)

      expect(ser(Number(s))).toBe(s)
      expect(moneyScalar.parseValue(s)).toBe(s)
      expect(minor(Number(s))).toBe(c)
    }
  })

  test('scalar Money: entradas inválidas se rechazan', () => {
    for (const v of [NaN, Infinity, -Infinity, '', ' ', '1,000', '1.005', '0x10', 'abc', true, null, undefined, {}, 1.005, 0.001]) {
      expect(() => moneyScalar.parseValue(v)).toThrow()
      if (typeof v === 'number') expect(() => ser(v)).toThrow()
    }
    expect(ser(0.1 + 0.2)).toBe('0.30') // error de representación binaria, no fracción real
  })

  test('taxAddedRows: el desglose por familia suma exacto en centavos', () => {
    const out = taxAddedRows(0.3, 0, [{ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 1, tax: 0.1 }, { taxCode: 'INC_8', taxKind: 'PERCENT', rate: 8, base: 1, tax: 0.2 }])

    expect(out).toEqual([{ label: 'IVA:', amount: 0.1 }, { label: 'INC:', amount: 0.2 }])
  })

  // ---------- Hallazgos reproducidos ----------
  test('RT-01-06: buildReceiptTotals rechaza un monto inválido en vez de imprimir 0', () => {
    const ok = { gross: 1000, discountAmount: 0, delivery: 0, tip: 0, payableTotal: 1000, breakdownVerified: true, calculated: null, tax: null }

    expect(buildReceiptTotals(ok, null)).toMatchObject({ subtotal: 1000, grandTotalAfterGlobalDiscount: 1000, totalVat: 0, taxIncluded: 0 })
    for (const bad of [Number.NaN, Infinity, null, undefined, '', 'abc', '1,000']) {
      expect(() => buildReceiptTotals({ ...ok, payableTotal: bad as number }, null)).toThrow(/monto inválido/)
      expect(() => buildReceiptTotals({ ...ok, gross: bad as number }, null)).toThrow(/monto inválido/)
      expect(() => buildReceiptTotals({ ...ok, tax: { includedTotal: 0, addedTotal: bad as number } }, [])).toThrow(/monto inválido/)
      expect(() => buildReceiptTotals({ ...ok, tax: { includedTotal: 0, addedTotal: 0 } }, [{ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 1, tax: bad as number }])).toThrow(/monto inválido/)
    }
  })
  test('RT-01-07: buildTaxReport rechaza base/impuesto agregados no numéricos ("1,000", "abc")', () => {
    expect(() => buildTaxReport({ sales: [{ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: '1,000', tax: 'abc', saleCount: 1 }] } as never)).toThrow(/TAX_REPORT_INVALID_AMOUNT/)
  })
  test.failing('RT-01-08: Money.serialize redondea una fracción real de centavo en montos ≥ ~5,6·10^12', () => {
    // 10000000000000.004 es representable (ulp 0,002): es fracción real de centavo → esperado rechazo; obtenido "10000000000000.00"
    expect(() => ser(10000000000000.004)).toThrow()
  })
})
