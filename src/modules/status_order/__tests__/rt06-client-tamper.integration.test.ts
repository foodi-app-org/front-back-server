/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * RT-06 (red team, agente 06): el resolver REAL registerSalesStore (modo financiero, SQLite, migraciones
 * reales) con payloads alterados desde el cliente, y 30 carritos con semilla comparando el cálculo del
 * POS (pkg-hook resolveCartLineTax + opciones de exactMerchandise) contra lo persistido por el back.
 */
const STORE = 'rt06-tamper-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)
const profile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, defaultTaxCode: null, pricesIncludeTax: true, deliveryTaxable: false }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))

jest.setTimeout(240_000)

const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  orders: require('../interfaces/graphql/resolvers/order.resolver').orderResolvers
})
const context = { restaurant: STORE, User: { id: cashier.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } }
// D-12: rol con orders.approve (cortesías y descuentos por encima del umbral).
const approver = { ...context, access: { idStore: STORE, isOwner: false, permissions: { orders: ['create', 'approve'] } } }

type Key = 'IVA_INC' | 'IVA_EXC' | 'INC' | 'EXCL' | 'PLAIN' | 'BOLSA' | 'IVA5_EXC' | 'BADCODE'
const PRODUCTS: Record<Key, { price: number; taxCode: string | null; priceIncludesTax: boolean | null }> = {
  IVA_INC: { price: 11900, taxCode: 'IVA_19', priceIncludesTax: true },
  IVA_EXC: { price: 10050, taxCode: 'IVA_19', priceIncludesTax: false },
  INC: { price: 10800, taxCode: 'INC_8', priceIncludesTax: null },
  EXCL: { price: 5200, taxCode: 'IVA_EXCLUIDO', priceIncludesTax: null },
  PLAIN: { price: 3999, taxCode: null, priceIncludesTax: null },
  BOLSA: { price: 0, taxCode: 'INC_BOLSA', priceIncludesTax: false },
  IVA5_EXC: { price: 7333, taxCode: 'IVA_5', priceIncludesTax: false },
  BADCODE: { price: 1000, taxCode: 'IVA_99', priceIncludesTax: null }
}
const LEAK = /SQLITE|Sequelize|SELECT |INSERT |UPDATE "|\n\s+at |node_modules|\.ts:\d+|relation "|column "/i

describe('RT-06 manipulación desde el cliente + consistencia POS/back — integración SQLite', () => {
  let sessionId: string
  let cashMethodId: string
  let cardMethodId: string
  const ids = {} as Record<Key, string>
  const extraIds: string[] = []
  const outcomes: Array<Record<string, unknown>> = []

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({
      code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '50000.00', closingTolerance: '0.00', blindCountRequired: false, active: true
    })
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    cardMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CARD').payId
    sessionId = (await cash.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashMethodId, cardMethodId]
    })).id
    for (const [key, p] of Object.entries(PRODUCTS) as Array<[Key, typeof PRODUCTS[Key]]>) {
      const row = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
        pName: `Producto ${key}`, pCode: `P-${key}`, ProPrice: p.price, pState: 1, idStore: STORE, manageStock: false, stock: 0, taxCode: p.taxCode, priceIncludesTax: p.priceIncludesTax
      })

      ids[key] = String(row.get('pId'))
    }
    for (const [name, price] of [['Queso', 1500], ['Tocineta', 2333]] as const) {
      const ex = await sandbox.db.models.ProductExtra.schema(sandbox.db.tenant).create({ pId: ids.IVA_EXC, idStore: STORE, extraName: name, extraPrice: price, exState: 1, stock: 0, manageStock: false } as never)

      extraIds.push(String(ex.get('exPid')))
    }
  })
  afterAll(() => {
    // eslint-disable-next-line no-console
    console.log('RT06_OUTCOMES ' + JSON.stringify(outcomes))

    return sandbox.teardown()
  })

  const t = () => sandbox.db.tenant
  const san = (r: string) => r.replace(/[^a-zA-Z0-9_.:-]/g, '_')
  // ADR-P10: sales are read through sale_index and the light-history projections.
  const v = () => (require('../infrastructure/persistence/sale-history.views') as typeof import('../infrastructure/persistence/sale-history.views')).saleViewsForTenant(t())
  const header = async (ref: string) => ((await sandbox.db.connect().query(`SELECT * FROM ${(await v()).orders} o WHERE "pCodeRef" = :ref`, { type: 'SELECT' as never, replacements: { ref: san(ref) } }) as Array<Record<string, unknown>>)[0] ?? null)
  const headers = async (ref: string) => (await sandbox.db.connect().query(`SELECT 1 FROM "${t()}.sale_index" WHERE "pCodeRef" = :ref`, { type: 'SELECT' as never, replacements: { ref: san(ref) } }) as unknown[]).length

  type Line = { key: Key; qty?: unknown; free?: boolean; pId?: string; extras?: Array<{ i: number; quantity: number }>; ProPrice?: number }
  const sell = (rawRef: string, lines: Line[] | null, total: unknown, extra: Record<string, unknown> = {}, charge?: number, as: object = context) => {
    const ref = rawRef.replace(/[^a-zA-Z0-9_.:-]/g, '_')
    const amount = Number(charge ?? total) || 0

    return lazy().orders.Mutation.registerSalesStore(null, {
      input: lines === null ? null : lines.map((l, i) => ({
        pId: l.pId !== undefined ? l.pId : ids[l.key], shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}-${i}`, cantProducts: l.qty ?? 1, comments: '',
        ...(l.ProPrice != null ? { ProPrice: l.ProPrice, priceProduct: l.ProPrice } : {}),
        dataExtra: (l.extras ?? []).map(e => ({ exPid: extraIds[e.i], pId: ids[l.key], exState: 1, extraName: 'x', extraPrice: 1, quantity: e.quantity, newExtraPrice: 1 })),
        dataOptional: [], ...(l.free ? { free: true } : {})
      })),
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cardMethodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: total,
      paymentInput: { methodId: cardMethodId, amountApplied: amount.toFixed(2), idempotencyKey: `pay-${ref}`, confirmed: true, authorizationReference: `AUT-${ref}` },
      ...extra
    }, as)
  }
  const record = (id: string, r: { success?: boolean; message?: string; errors?: Array<{ message?: string; type?: string }> | null }) => {
    const text = [r?.message ?? '', ...(r?.errors ?? []).map(e => `${e.type ?? ''} ${e.message ?? ''}`)].join(' | ')

    outcomes.push({ id, success: r?.success, text: text.slice(0, 240), leak: LEAK.test(text) })

    return { text, leak: LEAK.test(text) }
  }

  describe('payloads alterados', () => {
    it('total alterado (−1 peso) → pricing.mismatch y sin cabecera', async () => {
      const r = await sell('TAMP-TOTAL', [{ key: 'IVA_INC' }], 11899)
      const { leak } = record('total-1', r)

      expect(r.success).toBe(false)
      expect(r.errors?.[0]?.type).toBe('pricing.mismatch')
      expect(await headers('TAMP-TOTAL')).toBe(0)
      expect(leak).toBe(false)
    })

    it('precio unitario del cliente (1 peso) es ignorado: manda el catálogo', async () => {
      const cheat = await sell('TAMP-PRICE', [{ key: 'IVA_INC', ProPrice: 1 }], 1)

      record('price-client-1', cheat)
      expect(cheat.success).toBe(false)
      const honest = await sell('TAMP-PRICE-OK', [{ key: 'IVA_INC', ProPrice: 1 }], 11900)

      record('price-client-catalog', honest)
      expect(honest.success).toBe(true)
      expect(Number((await header('TAMP-PRICE-OK'))?.netTotal)).toBe(11900)
    })

    it.each([[-100, 'tip-negativa'], [11901, 'tip>neto'], [0.001, 'tip-3-decimales'], ['abc', 'tip-no-numerica']])('propina %p rechazada (%s)', async (tip, label) => {
      const ref = `TAMP-TIP-${label}`
      const r = await sell(ref, [{ key: 'IVA_INC' }], 11900, { tip }, 11900 + (Number(tip) || 0))
      const { leak } = record(String(label), r)

      expect(r.success).toBe(false)
      expect(await headers(ref)).toBe(0)
      expect(leak).toBe(false)
    })

    it.each([[0], [-1], [1.5], ['2'], [null], [1e20]])('cantidad %p', async (qty) => {
      const ref = `TAMP-QTY-${String(qty)}`
      const r = await sell(ref, [{ key: 'PLAIN', qty }], 3999 * (Number(qty) || 0))
      const { leak } = record(`qty-${String(qty)}`, r)

      if (qty === '2') { expect(r.success).toBe(true)

 return }
      expect(r.success).toBe(false)
      expect(await headers(ref)).toBe(0)
      expect(leak).toBe(false)
    })

    it.each([[{ type: 'PERCENT', value: -5 }, 'desc-neg'], [{ type: 'PERCENT', value: 150 }, 'desc-150%'], [{ type: 'AMOUNT', value: 999999 }, 'desc>subtotal'], [{ type: 'BOGUS', value: 1 }, 'desc-tipo']])('descuento %p (%s) rechazado', async (discount, label) => {
      const ref = `TAMP-DESC-${label}`
      const r = await sell(ref, [{ key: 'PLAIN' }], 0, { discount }, 1)
      const { leak } = record(String(label), r)

      expect(r.success).toBe(false)
      expect(leak).toBe(false)
    })

    it('pCodeRef duplicado con otro contenido no crea otra venta ni devuelve éxito con otro total', async () => {
      const first = await sell('TAMP-DUP', [{ key: 'PLAIN' }], 3999)

      expect(first.success).toBe(true)
      const second = await sell('TAMP-DUP', [{ key: 'IVA_INC' }, { key: 'INC' }], 22700, { paymentInput: { methodId: cardMethodId, amountApplied: '22700.00', idempotencyKey: 'pay-TAMP-DUP-2', confirmed: true, authorizationReference: 'AUT-DUP-2' } })

      record('dup-pcoderef', second)
      expect(await headers('TAMP-DUP')).toBe(1)
      expect(Number((await header('TAMP-DUP'))?.netTotal)).toBe(3999)
      expect(second.success === true && Number(second?.data?.netTotal ?? 3999) !== 3999).toBe(false)
    })

    it('ids de otro tenant / inexistentes (producto, caja, método, mesa) → rechazo sin filtrar internals', async () => {
      const foreign = '99999999-9999-4999-8999-999999999999'
      const cases: Array<[string, Line[], Record<string, unknown>]> = [
        ['producto-ajeno', [{ key: 'PLAIN', pId: foreign }], {}],
        ['caja-ajena', [{ key: 'PLAIN' }], { cashSessionId: foreign }],
        ['metodo-ajeno', [{ key: 'PLAIN' }], { payId: foreign, paymentInput: { methodId: foreign, amountApplied: '3999.00', cashTendered: '3999.00', expectedChange: '0.00', idempotencyKey: 'pay-x', confirmed: true } }],
        ['mesa-ajena', [{ key: 'PLAIN' }], { tableId: foreign }],
        ['mesa-no-uuid', [{ key: 'PLAIN' }], { tableId: 'x\' OR 1=1 --' }]
      ]
      const leaks: string[] = []

      for (const [label, lines, extra] of cases) {
        const ref = `TAMP-FOR-${label}`
        const r = await sell(ref, lines, 3999, extra)
        const { leak, text } = record(label, r)

        expect([label, r.success]).toEqual([label, false])
        expect(await headers(ref)).toBe(0)
        if (leak) leaks.push(`${label}: ${text}`)
      }
      expect(leaks).toEqual([])
    })

    it('taxCode inexistente en el producto → tax.resolution, sin cabecera', async () => {
      const r = await sell('TAMP-TAXCODE', [{ key: 'BADCODE' }], 1000)
      const { leak } = record('taxcode-inexistente', r)

      expect(r.success).toBe(false)
      expect(r.errors?.[0]?.type).toBe('tax.resolution')
      expect(leak).toBe(false)
    })

    it.each([['input-null', null, 3999], ['total-null', [{ key: 'PLAIN' }], null], ['input-vacio', [], 0], ['pId-null', [{ key: 'PLAIN', pId: null as unknown as string }], 3999]])('campos omitidos/nulos (%s) → rechazo sin stack/SQL', async (label, lines, total) => {
      const ref = `TAMP-NULL-${label}`
      const r = await sell(ref, lines as Line[] | null, total)
      const { leak } = record(String(label), r)

      expect(r.success).toBe(false)
      expect(await headers(ref)).toBe(0)
      expect(leak).toBe(false)
    })

    it('valores fuera de rango (precio total 1e300, tip Infinity) → rechazo', async () => {
      for (const [label, extra, total] of [['total-1e300', {}, 1e300], ['tip-inf', { tip: Infinity }, 3999]] as const) {
        const r = await sell(`TAMP-RANGE-${label}`, [{ key: 'PLAIN' }], total, extra)
        const { leak } = record(label, r)

        expect(r.success).toBe(false)
        expect(leak).toBe(false)
      }
    })

    it('RT-06-04: errores de validación definitivos NO deben responder "Verifica el pago original" (ambiguo)', async () => {
      const ambiguous: string[] = []
      const cases: Array<[string, Line[], unknown, Record<string, unknown>]> = [
        ['qty0', [{ key: 'PLAIN', qty: 0 }], 0, {}],
        ['descNeg', [{ key: 'PLAIN' }], 3999, { discount: { type: 'PERCENT', value: -5 } }],
        ['desc150', [{ key: 'PLAIN' }], 3999, { discount: { type: 'PERCENT', value: 150 } }],
        ['productoAjeno', [{ key: 'PLAIN', pId: '99999999-9999-4999-8999-999999999999' }], 3999, {}],
        ['totalNull', [{ key: 'PLAIN' }], null, {}]
      ]

      for (const [label, lines, total, extra] of cases) {
        const r = await sell(`AMB-${label}`, lines, total, extra, 3999)

        expect(await headers(`AMB-${label}`)).toBe(0)
        if (/^Verifica el pago original/.test(String(r.message))) ambiguous.push(label)
      }
      expect(ambiguous).toEqual([])
    })

    it('RT-06-02 (D-12): cortesía y descuento 100 % con solo orders.create → SALE_DISCOUNT_FORBIDDEN, sin cabecera', async () => {
      const free = await sell('TAMP-FREE', [{ key: 'IVA_INC', free: true }], 0)

      record('free-cliente', free)
      const pct = await sell('TAMP-100', [{ key: 'IVA_INC' }], 0, { discount: { type: 'PERCENT', value: 100 } })

      record('desc-100', pct)
      for (const r of [free, pct]) {
        expect(r.success).toBe(false)
        expect(r.errors?.[0]?.type).toBe('SALE_DISCOUNT_FORBIDDEN')
        expect(String(r.message)).not.toMatch(/^Verifica el pago original/)
      }
      expect(await headers('TAMP-FREE')).toBe(0)
      expect(await headers('TAMP-100')).toBe(0)
    })

    it('D-12 matriz de roles por el resolver real: cajero 5 % pasa (tope por defecto 10 %), 15 % no; administrador y dueño con cortesía pasan', async () => {
      // IVA_INC 11.900 → 5 % = 595 → neto 11.305; 15 % → 10.115.
      const five = await sell('D12-C5', [{ key: 'IVA_INC' }], 11305, { discount: { type: 'PERCENT', value: 5 } })

      expect(five.success).toBe(true)
      expect(await header('D12-C5')).toMatchObject({ discountAppliedBy: cashier.id })
      const fifteen = await sell('D12-C15', [{ key: 'IVA_INC' }], 10115, { discount: { type: 'PERCENT', value: 15 } })

      expect(fifteen.errors?.[0]?.type).toBe('SALE_DISCOUNT_FORBIDDEN')
      expect(await headers('D12-C15')).toBe(0)
      const admin = await sell('D12-AF', [{ key: 'IVA_INC', free: true }, { key: 'PLAIN' }], 3999, {}, undefined, approver)

      expect(admin.success).toBe(true)
      expect(await header('D12-AF')).toMatchObject({ discountAppliedBy: cashier.id, netTotal: 3999 })
      const owner = { ...context, access: { idStore: STORE, isOwner: true, permissions: {} } }

      expect((await sell('D12-OF', [{ key: 'IVA_INC', free: true }, { key: 'PLAIN' }], 3999, {}, undefined, owner)).success).toBe(true)
      // Permiso de OTRA tienda no habilita el descuento.
      const foreign = { ...context, access: { idStore: 'otra', isOwner: true, permissions: {} } }

      expect((await sell('D12-XF', [{ key: 'IVA_INC', free: true }, { key: 'PLAIN' }], 3999, {}, undefined, foreign)).errors?.[0]?.type).toBe('SALE_DISCOUNT_FORBIDDEN')
    })

    it('R3 (D-12): el tope AMOUNT usa la base descontable del motor — la bolsa (INC_BOLSA por unidad) no cuenta', async () => {
      // Base descontable = 11.900 (IVA_INC); la bolsa 0 + INC 73 queda fuera. 10 % exacto = 1.190.
      const ok = await sell('D12-BAG-OK', [{ key: 'IVA_INC' }, { key: 'BOLSA' }], 10783, { discount: { type: 'AMOUNT', value: 1190 } })

      record('d12-bag-ok', ok)
      expect(ok.success).toBe(true)
      expect(await header('D12-BAG-OK')).toMatchObject({ discountAmount: 1190 })
      const over = await sell('D12-BAG-OVER', [{ key: 'IVA_INC' }, { key: 'BOLSA' }], 10782.99, { discount: { type: 'AMOUNT', value: 1190.01 } })

      expect(over.errors?.[0]?.type).toBe('SALE_DISCOUNT_FORBIDDEN')
      expect(await headers('D12-BAG-OVER')).toBe(0)
    })
  })

  describe('30 carritos con semilla: POS (pkg-hook) vs back (SQLite)', () => {
    // Oráculo independiente del back: helpers del POS + motor con las MISMAS opciones que exactMerchandise del POS.
    const front = require('../../../../../pkg-hook/src/hooks/useSales/helpers/line-tax.utils') as typeof import('../../../../../pkg-hook/src/hooks/useSales/helpers/line-tax.utils')
    const { computeCartTotals } = require('exact-cart-totals')
    const { getTaxCategory, rateAt } = require('@modules/taxes/domain/tax-catalog')
    let seed = 20261201
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648

 return seed % n }
    const categories = () => ['IVA_19', 'IVA_5', 'INC_8', 'IVA_EXCLUIDO', 'NO_GRAVADO', 'INC_BOLSA'].map(code => {
      const c = getTaxCategory(code), v = rateAt(code, new Date())

      return { code, family: c.family, kind: c.kind, rate: v?.rate ?? null, amountPerUnit: v?.amountPerUnit ?? null }
    })
    const keys: Key[] = ['IVA_INC', 'IVA_EXC', 'INC', 'EXCL', 'PLAIN', 'IVA5_EXC']
    const EXTRA_PRICES = [1500, 2333]

    it('30 carritos idénticos en neto, impuesto incluido y añadido', async () => {
      const diffs: Array<Record<string, unknown>> = []

      for (let n = 0; n < 30; n++) {
        const lines: Line[] = []
        const count = 1 + rnd(4)

        for (let i = 0; i < count; i++) {
          const key = keys[rnd(keys.length)]
          const withExtras = key === 'IVA_EXC' && rnd(2) === 0

          lines.push({ key, qty: withExtras ? 1 : 1 + rnd(3), extras: withExtras ? [{ i: rnd(2), quantity: 1 + rnd(2) }] : [] })
        }
        if (rnd(3) === 0) lines.push({ key: 'BOLSA', qty: 1 + rnd(2) })
        const discount = rnd(3) === 0 ? { type: 'PERCENT', value: 5 * (1 + rnd(4)) } : rnd(4) === 0 ? { type: 'AMOUNT', value: 777 } : null
        const rows = lines.map((l, i) => {
          const p = PRODUCTS[l.key]
          const tax = front.resolveCartLineTax({ taxCode: p.taxCode, priceIncludesTax: p.priceIncludesTax }, profile, categories())

          return { shoppingCartId: `pos-${i}`, priceProduct: p.price, cantProducts: Number(l.qty), free: false,
            products: { ProPrice: p.price, dataExtra: (l.extras ?? []).map(e => ({ exPid: extraIds[e.i], extraPrice: EXTRA_PRICES[e.i], quantity: e.quantity })) }, ...(tax ? { tax } : {}) }
        })
        const fe = computeCartTotals(rows, { pricingMode: 'pos', includeExtras: true, includeLines: true, globalDiscount: discount ?? { type: 'PERCENT', value: 0 } })
        const net = Number(fe.exact.netTotal)
        const tip = rnd(2) === 0 ? Math.floor(net * 0.1) : 0
        const ref = `SEED-${n}`
        const r = await sell(ref, lines, net, { tip, ...(discount ? { discount } : {}) }, net + tip, approver)
        const h = await header(ref)
        const back = h ? { net: Number(h.netTotal), inc: Number(h.taxIncludedTotal ?? 0), add: Number(h.taxAddedTotal ?? 0), tip: Number(h.tip) } : null
        const pos = { net, inc: Number(fe.exact.taxIncluded ?? 0), add: Number(fe.exact.taxAdded ?? 0), tip }

        if (!r.success || JSON.stringify(back) !== JSON.stringify(pos)) diffs.push({ n, lines: lines.map(l => `${l.key}x${String(l.qty)}${l.extras?.length ? '+ex' : ''}`), discount, pos, back, msg: r.success ? '' : `${r.message} ${r.errors?.[0]?.type ?? ''}` })
      }
      // eslint-disable-next-line no-console
      console.log('RT06_SEED_DIFFS ' + JSON.stringify(diffs))
      expect(diffs).toEqual([])
    })
  })
})
