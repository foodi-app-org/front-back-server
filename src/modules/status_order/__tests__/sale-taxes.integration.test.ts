/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * TAX-2.3 — venta con impuestos sobre un tenant real en SQLite (migraciones reales): snapshot por
 * línea, cabecera versionada, sale_tax_lines, cobro en caja y verificación persistida.
 */
const STORE = 'store-taxes-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)
const profile = { taxEnabled: false, activity: null, activitySource: null, primaryActivity: null, regime: null, defaultTaxCode: null, pricesIncludeTax: true, deliveryTaxable: true }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))

jest.setTimeout(120_000)

const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  orders: require('../interfaces/graphql/resolvers/order.resolver').orderResolvers
})
const context = {
  restaurant: STORE,
  User: { id: cashier.id, restaurant: { idStore: STORE } },
  // D-12: la cortesía la aplica un rol con orders.approve.
  access: { idStore: STORE, isOwner: false, permissions: { orders: ['create', 'approve'] } },
  pubsub: { publish: jest.fn(async () => undefined) }
}

type Key = 'IVA_INC' | 'IVA_EXC' | 'INC' | 'EXCL' | 'PLAIN' | 'INC_108'
const PRODUCTS: Record<Key, { price: number; taxCode: string | null; priceIncludesTax: boolean | null }> = {
  IVA_INC: { price: 11900, taxCode: 'IVA_19', priceIncludesTax: true },
  IVA_EXC: { price: 10000, taxCode: 'IVA_19', priceIncludesTax: false },
  INC: { price: 10800, taxCode: 'INC_8', priceIncludesTax: null },
  EXCL: { price: 5200, taxCode: 'IVA_EXCLUIDO', priceIncludesTax: null },
  PLAIN: { price: 4000, taxCode: null, priceIncludesTax: null },
  INC_108: { price: 108000, taxCode: 'INC_8', priceIncludesTax: null }
}

describe('Venta con impuestos (TAX-2.3) — integración SQLite', () => {
  let sessionId: string
  let cashMethodId: string
  let cardMethodId: string
  const ids = {} as Record<Key, string>

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({
      code: 'CAJA-1', name: 'Caja principal', defaultFloat: '100000.00', minimumFloat: '50000.00',
      closingTolerance: '0.00', blindCountRequired: false, active: true
    })
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    cardMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CARD').payId
    sessionId = (await cash.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }],
      source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashMethodId, cardMethodId]
    })).id
    for (const [key, p] of Object.entries(PRODUCTS) as Array<[Key, typeof PRODUCTS[Key]]>) {
      const row = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
        pName: `Producto ${key}`, pCode: `P-${key}`, ProPrice: p.price, pState: 1, idStore: STORE,
        manageStock: false, stock: 0, taxCode: p.taxCode, priceIncludesTax: p.priceIncludesTax
      })

      ids[key] = String(row.get('pId'))
    }
  })
  afterAll(() => sandbox.teardown())

  const t = () => sandbox.db.tenant
  const balance = async () => BigInt((await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor)
  // ADR-P10: sales are read through the light-history projections (same column names as before).
  const v = () => (require('../infrastructure/persistence/sale-history.views') as typeof import('../infrastructure/persistence/sale-history.views')).saleViewsForTenant(t())
  const rows = async (sql: string, replacements: Record<string, unknown>) => await sandbox.db.connect().query(sql, { type: 'SELECT' as never, replacements }) as Array<Record<string, unknown>>
  const header = async (ref: string) => (await rows(`SELECT * FROM ${(await v()).orders} o WHERE "pCodeRef" = :ref`, { ref }))[0]
  const soldRows = async (ref: string) => await rows(`SELECT * FROM ${(await v()).sold} p WHERE "pCodeRef" = :ref ORDER BY "ProPrice" DESC`, { ref })
  const taxLines = async (saleId: string) => await rows(`SELECT * FROM ${(await v()).taxLines} x WHERE "saleId" = :saleId ORDER BY "taxCode"`, { saleId })
  const sell = (ref: string, lines: Array<{ key: Key; free?: boolean }>, total: number, extra: Record<string, unknown> = {}) =>
    lazy().orders.Mutation.registerSalesStore(null, {
      input: lines.map((l, i) => ({ pId: ids[l.key], shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}-${i}`,
        cantProducts: 1, comments: '', dataExtra: [], dataOptional: [], ...(l.free ? { free: true } : {}) })),
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: total,
      paymentInput: { methodId: cashMethodId, amountApplied: total.toFixed(2), cashTendered: total.toFixed(2), expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true },
      ...extra
    }, context)
  const verify = async (ref: string) => (await lazy().orders.Query.getOneSalesStore(null, { pCodeRef: ref }, context)).data
  const withTaxes = (enabled: boolean) => { profile.taxEnabled = enabled }

  it('taxEnabled=false: venta idéntica a hoy (sin campos fiscales ni sale_tax_lines) y verificación sin issues', async () => {
    withTaxes(false)
    const result = await sell('OFF-1', [{ key: 'IVA_INC' }], 11900)

    expect(result.success).toBe(true)
    const h = await header('OFF-1')

    expect(h).toMatchObject({ taxEngineVersion: null, taxIncludedTotal: null, taxAddedTotal: null })
    expect(Number(h.totalProductsPrice)).toBe(11900)
    expect(Number(h.netTotal)).toBe(11900)
    const [line] = await soldRows('OFF-1')

    expect(line).toMatchObject({ taxCode: null, taxKind: null, taxRate: null, taxIncluded: null, taxBase: null, taxAmount: null, taxAmountPerUnit: null })
    expect(await taxLines(String(h.stPId))).toHaveLength(0)
    const sale = await verify('OFF-1')

    expect(sale.financials).toMatchObject({ valid: true, issues: [], netTotal: 11900, payableTotal: 11900, tax: null })
    expect(sale).toMatchObject({ taxEngineVersion: null, taxSummary: null })
    expect(sale.shoppingCarts[0].tax).toBeNull()
  })

  it('IVA_19 incluido 11.900 → base 10.000 / impuesto 1.900, netTotal 11.900, 1 fila en sale_tax_lines', async () => {
    withTaxes(true)
    const before = await balance()
    const result = await sell('INC-1', [{ key: 'IVA_INC' }], 11900)

    expect(result.success).toBe(true)
    const h = await header('INC-1')

    expect(h.taxEngineVersion).toBe(1)
    expect([Number(h.totalProductsPrice), Number(h.netTotal), Number(h.taxIncludedTotal), Number(h.taxAddedTotal)]).toEqual([11900, 11900, 1900, 0])
    const [line] = await soldRows('INC-1')

    expect(line).toMatchObject({ taxCode: 'IVA_19', taxKind: 'PERCENT', taxAmountPerUnit: null })
    expect([Number(line.taxRate), Boolean(line.taxIncluded), Number(line.taxBase), Number(line.taxAmount)]).toEqual([19, true, 10000, 1900])
    const rows = await taxLines(String(h.stPId))

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ taxCode: 'IVA_19', taxKind: 'PERCENT', lineCount: 1, idStore: STORE, pCodeRef: 'INC-1' })
    expect([Number(rows[0].rate), Number(rows[0].base), Number(rows[0].tax)]).toEqual([19, 10000, 1900])
    expect(await balance()).toBe(before + 1190000n)
    const sale = await verify('INC-1')

    expect(sale.financials).toMatchObject({ valid: true, issues: [], netTotal: 11900, payableTotal: 11900 })
    expect(sale.financials.tax).toMatchObject({ engineVersion: 1, includedTotal: 1900, addedTotal: 0 })
    expect(sale).toMatchObject({ taxEngineVersion: 1, taxIncludedTotal: 1900, taxAddedTotal: 0, taxSummary: [{ taxCode: 'IVA_19', rate: 19, base: 10000, tax: 1900, lineCount: 1 }] })
    expect(sale.shoppingCarts[0].tax).toEqual({ code: 'IVA_19', kind: 'PERCENT', rate: 19, base: 10000, amount: 1900, included: true })
    expect(sale.financials.calculated.lines[0].tax).toMatchObject({ code: 'IVA_19', base: 10000, amount: 1900 })
  })

  it('IVA_19 excluido 10.000 → netTotal 11.900 y la caja cobra 11.900', async () => {
    withTaxes(true)
    const before = await balance()

    // El cliente ya no cuadra si envía solo la mercancía: el impuesto excluido se cobra encima.
    expect((await sell('EXC-0', [{ key: 'IVA_EXC' }], 10000)).success).toBe(false)
    const result = await sell('EXC-1', [{ key: 'IVA_EXC' }], 11900)

    expect(result.success).toBe(true)
    const h = await header('EXC-1')

    expect([Number(h.totalProductsPrice), Number(h.discountAmount), Number(h.netTotal), Number(h.taxIncludedTotal), Number(h.taxAddedTotal)])
      .toEqual([10000, 0, 11900, 0, 1900])
    const [line] = await soldRows('EXC-1')

    expect([Boolean(line.taxIncluded), Number(line.taxBase), Number(line.taxAmount)]).toEqual([false, 10000, 1900])
    expect(await balance()).toBe(before + 1190000n)
    const sale = await verify('EXC-1')

    expect(sale.financials).toMatchObject({ valid: true, issues: [], gross: 10000, netTotal: 11900, payableTotal: 11900 })
    expect(sale.financials.summary).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'totalVat', value: 1900, effect: 'ADD' })]))
  })

  it('INC_8 + IVA_EXCLUIDO con descuento global 10%', async () => {
    withTaxes(true)
    // 16.000 − 10% = 14.400; INC_8 neto 9.720 → base 9.000 / 720; excluido neto 4.680 → 0.
    const result = await sell('MIX-1', [{ key: 'INC' }, { key: 'EXCL' }], 14400, { discount: { type: 'PERCENT', value: 10 } })

    expect(result.success).toBe(true)
    const h = await header('MIX-1')

    expect([Number(h.totalProductsPrice), Number(h.discountAmount), Number(h.netTotal), Number(h.taxIncludedTotal), Number(h.taxAddedTotal)])
      .toEqual([16000, 1600, 14400, 720, 0])
    const rows = await taxLines(String(h.stPId))

    expect(rows.map(r => [r.taxCode, Number(r.rate), Number(r.base), Number(r.tax), r.lineCount])).toEqual([
      ['INC_8', 8, 9000, 720, 1], ['IVA_EXCLUIDO', 0, 4680, 0, 1]
    ])
    expect((await verify('MIX-1')).financials).toMatchObject({ valid: true, issues: [], netTotal: 14400 })
  })

  it('cortesía: impuesto 0 en la línea regalada; producto sin categoría → NO_GRAVADO (R5.09)', async () => {
    withTaxes(true)
    const result = await sell('FREE-1', [{ key: 'IVA_INC', free: true }, { key: 'PLAIN' }], 4000)

    expect(result.success).toBe(true)
    const h = await header('FREE-1')

    expect([Number(h.netTotal), Number(h.taxIncludedTotal), Number(h.taxAddedTotal)]).toEqual([4000, 0, 0])
    const [gift, plain] = await soldRows('FREE-1')

    expect([gift.taxCode, Number(gift.taxAmount)]).toEqual(['IVA_19', 0])
    expect([plain.taxCode, plain.taxKind, Number(plain.taxRate), Number(plain.taxBase), Number(plain.taxAmount)]).toEqual(['NO_GRAVADO', 'PERCENT', 0, 4000, 0])
    expect(await taxLines(String(h.stPId))).toEqual([expect.objectContaining({ taxCode: 'IVA_19' }), expect.objectContaining({ taxCode: 'NO_GRAVADO' })])
    expect((await verify('FREE-1')).financials).toMatchObject({ valid: true, netTotal: 4000 })
  })

  it('reintento con la misma referencia no duplica sale_tax_lines ni cobra dos veces', async () => {
    withTaxes(true)
    expect((await sell('RETRY-1', [{ key: 'IVA_INC' }], 11900)).success).toBe(true)
    const before = await balance()

    expect(await sell('RETRY-1', [{ key: 'IVA_INC' }], 11900)).toMatchObject({ success: true, message: 'Sale already registered' })
    const h = await header('RETRY-1')

    expect(await taxLines(String(h.stPId))).toHaveLength(1)
    expect(await rows(`SELECT 1 FROM ${(await v()).taxLines} x WHERE "pCodeRef" = 'RETRY-1'`, {})).toHaveLength(1)
    expect(await balance()).toBe(before)
  })

  it('la venta antigua (sin versión) se sigue verificando igual aunque luego se activen impuestos', async () => {
    withTaxes(true)
    const sale = await verify('OFF-1')

    expect(sale.financials).toMatchObject({ valid: true, issues: [], netTotal: 11900 })
    expect(sale.taxEngineVersion).toBeNull()
  })
  it('caso 9 (R2.03): INC 108.000 + propina 10.000 → base 100.000, INC 8.000, recaudo 118.000; Cr 4135/2495/28150501', async () => {
    withTaxes(true)
    const before = await balance()
    const pay = (ref: string, amount: string) => ({ paymentInput: { methodId: cashMethodId, amountApplied: amount, cashTendered: amount, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true } })

    // El pago exigido incluye la propina: cobrar solo la mercancía no cuadra.
    expect((await sell('TIP-0', [{ key: 'INC_108' }], 108000, { tip: 10000, ...pay('TIP-0', '108000.00') })).success).toBe(false)
    // Validación del argumento: decimales de más, negativo y por encima del neto de mercancía.
    expect(await sell('TIP-X1', [{ key: 'INC_108' }], 108000, { tip: 10.005, ...pay('TIP-X1', '118000.00') })).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'tip.invalid' })] })
    expect(await sell('TIP-X2', [{ key: 'INC_108' }], 108000, { tip: -1, ...pay('TIP-X2', '118000.00') })).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'tip.invalid' })] })
    expect(await sell('TIP-X3', [{ key: 'INC_108' }], 108000, { tip: 108000.01, ...pay('TIP-X3', '216000.01') })).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'tip.exceeds_net' })] })
    expect(await balance()).toBe(before)

    const result = await sell('TIP-1', [{ key: 'INC_108' }], 108000, { tip: 10000, ...pay('TIP-1', '118000.00') })

    expect(result.success).toBe(true)
    const h = await header('TIP-1')

    expect([Number(h.totalProductsPrice), Number(h.netTotal), Number(h.tip), Number(h.taxIncludedTotal), Number(h.taxAddedTotal)])
      .toEqual([108000, 108000, 10000, 8000, 0])
    const rows = await taxLines(String(h.stPId))

    expect(rows.map(r => [r.taxCode, Number(r.base), Number(r.tax)])).toEqual([['INC_8', 100000, 8000]])
    expect(await balance()).toBe(before + 11800000n)
    const sale = await verify('TIP-1')

    expect(sale.financials).toMatchObject({ valid: true, issues: [], netTotal: 108000, payableTotal: 118000 })
    const lines = await sandbox.db.connect().query(
      `SELECT a."code" AS "code", l."debitMinor" AS "d", l."creditMinor" AS "c" FROM "${t()}.journal_entry_lines" l
       JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId" WHERE l."saleId"=:saleId ORDER BY l."lineNo"`,
      { replacements: { saleId: String(h.stPId) }, type: 'SELECT' as never }) as Array<{ code: string, d: unknown, c: unknown }>

    expect(Object.fromEntries(lines.map(r => [r.code, BigInt(String(r.d)) - BigInt(String(r.c))])))
      .toEqual({ 1105: 11800000n, 4135: -10000000n, 2495: -800000n, 28150501: -1000000n })
  })

  it('R2.04 (MON-8): propina con centavos 5.000,50 persiste exacta (sin truncar); tarjeta por 16.900,50', async () => {
    withTaxes(true)
    // En efectivo no se cobran centavos (denominaciones): tarjeta, que no mueve la caja física.
    const result = await sell('TIP-C1', [{ key: 'IVA_INC' }], 11900, {
      payId: cardMethodId, tip: 5000.5, paymentInput: { methodId: cardMethodId, amountApplied: '16900.50', idempotencyKey: 'pay-TIP-C1', confirmed: true, authorizationReference: 'AUT-TIP-C1' }
    })

    expect(result).toMatchObject({ success: true })
    expect(Number((await header('TIP-C1')).tip)).toBe(5000.5)
    expect((await verify('TIP-C1')).financials).toMatchObject({ valid: true, issues: [], netTotal: 11900, payableTotal: 16900.5 })
  })

  it('TAX-2.4 contabilidad real: Cr 4135 por la base y Cr 2408/2495 por el impuesto; venta sin versión = regla anterior', async () => {
    const entry = async (ref: string) => {
      const saleId = String((await header(ref)).stPId)
      const rows = await sandbox.db.connect().query(
        `SELECT a."code" AS "code", l."debitMinor" AS "d", l."creditMinor" AS "c" FROM "${t()}.journal_entry_lines" l
         JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId" WHERE l."saleId"=:saleId ORDER BY l."lineNo"`,
        { replacements: { saleId }, type: 'SELECT' as never }) as Array<{ code: string, d: unknown, c: unknown }>

      return Object.fromEntries(rows.map(r => [r.code, BigInt(String(r.d)) - BigInt(String(r.c))]))
    }

    expect(await entry('INC-1')).toEqual({ 1105: 1190000n, 4135: -1000000n, 2408: -190000n })
    expect(await entry('EXC-1')).toEqual({ 1105: 1190000n, 4135: -1000000n, 2408: -190000n })
    // INC_8 neto 9.720 (base 9.000 / 720) + excluido 4.680 sin línea de impuesto.
    expect(await entry('MIX-1')).toEqual({ 1105: 1440000n, 4135: -1368000n, 2495: -72000n })
    expect(await entry('OFF-1')).toEqual({ 1105: 1190000n, 4135: -1190000n })
  })
})
