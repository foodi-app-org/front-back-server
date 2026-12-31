import { PurchaseError } from './purchase-order'
import {
 assertMixedLegs, assertSurplusResolved, quoteSettlement, resolutionOf, type SettlementFacts, shareAcrossLegs, splitAgainstDebt
} from './supplier-settlement'

const pesos = (value: number): bigint => BigInt(Math.round(value * 100))
const facts = (over: Partial<SettlementFacts> = {}): SettlementFacts => ({
  debtMinor: pesos(104760), amountMinor: pesos(104760), unitMinor: pesos(50), cashAvailableMinor: pesos(1_000_000), supplierActive: true, ...over
})
const kinds = (quote: ReturnType<typeof quoteSettlement>) => Object.fromEntries(quote.options.map(option => [option.kind, option]))
const code = (run: () => unknown): string | null => { try { run()

 return null } catch (error) { return error instanceof PurchaseError ? error.code : String(error) } }

describe('Motor de liquidación con proveedores', () => {
  it('104.760 con caja de 50: cada opción separa efectivo, transferencia, aplicado, pendiente y anticipo', () => {
    const quote = quoteSettlement(facts())

    expect(quote).toMatchObject({ representable: false, differenceMinor: pesos(10) })
    const by = kinds(quote)

    expect(by.MIXED).toMatchObject({ available: true, cashMinor: pesos(104750), bankMinor: pesos(10), appliedMinor: pesos(104760), pendingMinor: 0n, advanceMinor: 0n })
    expect(by.TRANSFER).toMatchObject({ available: true, cashMinor: 0n, bankMinor: pesos(104760), pendingMinor: 0n, advanceMinor: 0n })
    expect(by.ROUND_DOWN).toMatchObject({ available: true, cashMinor: pesos(104750), pendingMinor: pesos(10), advanceMinor: 0n })
    expect(by.ROUND_UP).toMatchObject({ available: true, cashMinor: pesos(104800), pendingMinor: 0n, advanceMinor: pesos(40) })
    expect(by.ADJUSTMENT).toMatchObject({ available: false, blockedReason: expect.stringContaining('contador') })
  })

  it('valor representable: solo pago exacto, sin diferencia', () => {
    expect(quoteSettlement(facts({ amountMinor: pesos(100000), debtMinor: pesos(100000) }))).toMatchObject({ representable: true, differenceMinor: 0n, options: [{ kind: 'EXACT', available: true, pendingMinor: 0n, advanceMinor: 0n }] })
  })

  it('subir un abono parcial no crea anticipo si la deuda lo absorbe', () => {
    expect(kinds(quoteSettlement(facts({ amountMinor: pesos(60010) }))).ROUND_UP).toMatchObject({ cashMinor: pesos(60050), advanceMinor: 0n, pendingMinor: pesos(44710) })
  })

  it('menos que la moneda mínima: no hay efectivo hacia abajo ni mixto', () => {
    const by = kinds(quoteSettlement(facts({ amountMinor: pesos(30), debtMinor: pesos(30) })))

    expect([by.MIXED.available, by.ROUND_DOWN.available, by.TRANSFER.available, by.ROUND_UP.available]).toEqual([false, false, true, true])
  })

  it('caja corta y proveedor archivado bloquean solo lo que les toca', () => {
    const short = kinds(quoteSettlement(facts({ cashAvailableMinor: pesos(104750) })))

    expect([short.MIXED.available, short.ROUND_DOWN.available, short.TRANSFER.available, short.ROUND_UP.available]).toEqual([true, true, true, false])
    const archived = kinds(quoteSettlement(facts({ supplierActive: false })))

    expect([archived.MIXED.available, archived.ROUND_DOWN.available, archived.ROUND_UP.available]).toEqual([true, true, false])
  })

  it('propiedad: en cualquier unidad y valor, ningún centavo se pierde ni se inventa', () => {
    let seed = 20261222
    const next = (max: number): bigint => { seed = (seed * 1103515245 + 12345) % 2147483648

 return BigInt(seed % max) }

    for (let i = 0; i < 4000; i++) {
      const unitMinor = [1n, 100n, 5000n, 10000n, 7n][Number(next(5))]
      const debtMinor = next(20_000_000)
      const amountMinor = next(20_000_000) + 1n
      const quote = quoteSettlement(facts({ unitMinor, debtMinor, amountMinor, cashAvailableMinor: next(20_000_000) }))

      for (const option of quote.options) {
        expect(option.cashMinor + option.bankMinor).toBe(option.deliveredMinor)
        expect(option.appliedMinor + option.advanceMinor).toBe(option.deliveredMinor)
        expect(option.appliedMinor + option.pendingMinor).toBe(debtMinor)
        expect(option.cashMinor % unitMinor).toBe(0n)
        expect([option.appliedMinor, option.pendingMinor, option.advanceMinor, option.bankMinor].every(value => value >= 0n)).toBe(true)
        if (option.kind === 'MIXED' && option.available) expect(option.advanceMinor).toBe(0n)
      }
    }
  })

  it('un excedente exige reconocimiento por el valor exacto; sin excedente no se acepta ninguno', () => {
    expect(code(() => assertSurplusResolved(pesos(104800), pesos(104760), null))).toBe('PURCHASE_PAYMENT_SURPLUS_UNRESOLVED')
    expect(code(() => assertSurplusResolved(pesos(104800), pesos(104760), { amountMinor: pesos(39), reason: 'x' }))).toBe('PURCHASE_ADVANCE_MISMATCH')
    expect(code(() => assertSurplusResolved(pesos(100), pesos(100), { amountMinor: pesos(1), reason: 'x' }))).toBe('PURCHASE_ADVANCE_MISMATCH')
    expect(code(() => assertSurplusResolved(pesos(100), pesos(101), null))).toBe('PURCHASE_PAYMENT_OVERAPPLIED')
    expect(code(() => assertSurplusResolved(pesos(104800), pesos(104760), { amountMinor: pesos(40), reason: 'x' }))).toBeNull()
  })

  it('mixto: el reparto conserva cada factura y no admite sobrantes ni un solo medio', () => {
    const items = [{ invoiceId: 'a', amountMinor: pesos(4760) }, { invoiceId: 'b', amountMinor: pesos(100000) }]

    expect(shareAcrossLegs(items, pesos(104750))).toEqual({ cash: [items[0], { invoiceId: 'b', amountMinor: pesos(99990) }], bank: [{ invoiceId: 'b', amountMinor: pesos(10) }] })
    expect(code(() => assertMixedLegs(pesos(104760), pesos(104760), items))).toBe('PURCHASE_MIXED_SPLIT_INVALID')
    expect(code(() => assertMixedLegs(pesos(104760), 0n, items))).toBe('PURCHASE_MIXED_SPLIT_INVALID')
    expect(code(() => assertMixedLegs(pesos(104800), pesos(104750), items))).toBe('PURCHASE_MIXED_ONLY_INVOICES')
  })

  it('la resolución sale de las cifras', () => {
    expect(resolutionOf(splitAgainstDebt(10n, 10n), false)).toBe('EXACT')
    expect(resolutionOf(splitAgainstDebt(9n, 10n), false)).toBe('PARTIAL')
    expect(resolutionOf(splitAgainstDebt(11n, 10n), false)).toBe('ADVANCE')
    expect(resolutionOf(splitAgainstDebt(10n, 10n), true)).toBe('MIXED')
  })
})
