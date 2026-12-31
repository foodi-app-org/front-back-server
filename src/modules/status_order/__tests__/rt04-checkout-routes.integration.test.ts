/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * RT-04 (red team, agente 04): rutas de cobro reales con el MISMO payload que arma pkg-hook useSales
 * (buildPaymentAttempt + paymentVariables, importados del código fuente del hook) sobre un tenant SQLite
 * configurado como la base dev real (tenant f672…): taxEnabled=true, régimen NO_RESPONSABLE_IVA,
 * actividad RESTAURANT_INC, default IVA_EXCLUIDO, pricesIncludeTax sin fijar, domicilio no gravado,
 * caja con política por defecto (unidad 50 COP, regla REJECT) y medios de sesión [Efectivo, Transferencia].
 * Oráculo: importes escritos a mano.
 */
const STORE = 'store-rt04-routes'
const cashier = { id: 'cashier-rt04', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)
const DEV_PROFILE = { taxEnabled: true, activity: 'RESTAURANT_INC', activitySource: 'CONFIGURED', primaryActivity: null,
  regime: 'NO_RESPONSABLE_IVA', isFranchise: false, defaultTaxCode: 'IVA_EXCLUIDO', pricesIncludeTax: null, deliveryTaxable: false }
const profile: Record<string, unknown> = { ...DEV_PROFILE }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))
jest.setTimeout(180_000)

const hook = require('../../../../../pkg-hook/src/hooks/useSales/helpers/cash-sale-attempt') as {
  buildPaymentAttempt: (input: Record<string, unknown>) => Record<string, unknown>
  paymentVariables: (a: Record<string, unknown>) => { cashSessionId: string; paymentInput: Record<string, unknown> }
}
const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  orders: require('../interfaces/graphql/resolvers/order.resolver').orderResolvers
})
const context = { restaurant: STORE, User: { id: cashier.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } }

type Kind = 'CASH' | 'BANK_TRANSFER' | 'CARD'
describe('RT-04 rutas de cobro con payload del hook (perfil dev)', () => {
  // ADR-P10: sales are read through the light-history projections (same column names as before).
  const v = () => (require('../infrastructure/persistence/sale-history.views') as typeof import('../infrastructure/persistence/sale-history.views')).saleViewsForTenant(t())
  let sessionId: string
  const pay: Record<Kind, string> = {} as never
  const prod: Record<string, string> = {}
  const results: string[] = []

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '150000.00', minimumFloat: '0.00',
      closingTolerance: '1000.00', blindCountRequired: false, active: true })
    const methods = await cash.financialMethodReader.findAll(STORE) as Array<{ financialKind: Kind; payId: string }>

    for (const k of ['CASH', 'BANK_TRANSFER', 'CARD'] as Kind[]) pay[k] = methods.find(m => m.financialKind === k)!.payId
    sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 4 }],
      source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-rt04', selectedPaymentMethodIds: [pay.CASH, pay.BANK_TRANSFER] })).id
    const P = sandbox.db.models.Product.schema(sandbox.db.tenant)
    const mk = async (key: string, price: number, extra: Record<string, unknown> = {}) => {
      prod[key] = String((await P.create({ pName: key, pCode: `P-${key}`, ProPrice: price, pState: 1, idStore: STORE, manageStock: false, stock: 0, ...extra })).get('pId'))
    }

    await mk('combo899', 899); await mk('combo1000', 1000); await mk('p2000', 2000); await mk('p500_5', 500.5)
    await mk('p1', 1); await mk('p30', 30); await mk('p49', 49); await mk('p73', 73); await mk('p1049', 1049); await mk('p1051', 1051)
    await mk('p19999', 19999); await mk('pBig', 12345678.99); await mk('free0', 0)
    await mk('inc8', 10800, { taxCode: 'INC_8' })
  })
  afterAll(async () => {
    // eslint-disable-next-line no-console
    console.log(`RT04 RESULTADOS\n${results.join('\n')}`)
    await sandbox.teardown()
  })

  const t = () => sandbox.db.tenant
  const q = async (sql: string, r: Record<string, unknown> = {}) => sandbox.db.connect().query(sql, { replacements: r, type: 'SELECT' as never }) as Promise<Array<Record<string, unknown>>>
  const count = async (table: string) => Number((await q(`SELECT COUNT(*) AS n FROM "${t()}.${table}"`))[0].n)
  /** Réplica del payload de useSales.handleSubmit (ruta cashControl.enabled). */
  const hookSale = async (ref: string, o: { lines: Array<[string, number]>; kind: Kind; net: number; tip?: number; delivery?: number
    received?: number; change?: number; payable?: number; authorizationReference?: string; discount?: { type: string; value: number }
    pCodeRef?: string; extra?: Record<string, unknown> }) => {
    const total = Math.round((o.net + (o.tip ?? 0) + (o.delivery ?? 0)) * 100) / 100
    let marker: Record<string, unknown>

    try {
      marker = hook.buildPaymentAttempt({ reference: o.pCodeRef ?? ref, storeId: STORE, actorId: cashier.id, sessionId, payId: pay[o.kind], kind: o.kind,
        total, received: o.kind === 'CASH' ? (o.received ?? total) : null, change: o.change ?? 0, authorizationReference: o.authorizationReference ?? '',
        pendingOrderId: null, ...(o.payable != null ? { payable: o.payable } : {}) })
    } catch (e) {
      return { success: false, client: true, message: (e as Error).message }
    }
    const cart = `REF-${ref}`
    const vars = {
      input: o.lines.map(([k, n], i) => ({ pId: prod[k], cantProducts: n, comments: '', dataExtra: [], dataOptional: [], refCodePid: `R-${ref}-${i}`, shoppingCartRefCode: cart })),
      id: undefined, pCodeRef: o.pCodeRef ?? ref, tableId: null, change: o.change ?? 0, valueDelivery: o.delivery ?? 0, tip: o.tip ?? 0,
      payId: pay[o.kind], pickUp: 1, shoppingCartRefCode: cart, discount: o.discount ?? { type: 'PERCENT', value: 0 }, totalProductsPrice: o.net,
      ...hook.paymentVariables(marker), ...(o.extra ?? {})
    }
    const r = await lazy().orders.Mutation.registerSalesStore(null, vars, context)

    return { success: r?.success, message: r?.message, code: r?.errors?.[0]?.type ?? r?.code, vars }
  }
  const log = (name: string, r: { success?: boolean; message?: string; code?: string; client?: boolean }) =>
    results.push(`${name}: ${r.success ? 'OK' : `FALLA ${r.client ? '[cliente] ' : ''}${r.code ?? ''} ${r.message ?? ''}`}`)
  const payment = async (ref: string) => (await q(`SELECT p.* FROM "${t()}.sale_payments" p JOIN ${(await v()).orders} o ON o."stPId"=p."saleId" WHERE o."pCodeRef"=:ref`, { ref }))

  it('P0: rutas de cobro del POS con el perfil fiscal dev', async () => {
    const cases: Array<[string, Parameters<typeof hookSale>[1], boolean]> = [
      // [nombre, payload, se espera éxito (oráculo de negocio)]
      ['efectivo exacto 2000', { lines: [['p2000', 1]], kind: 'CASH', net: 2000 }, true],
      ['efectivo 1899 + redondeo aceptado (1850)', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'CASH', net: 1899, payable: 1850, received: 1850 }, true],
      ['efectivo 1899 sin redondeo (REJECT)', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'CASH', net: 1899, received: 1900, change: 1 }, false],
      ['efectivo 1899 redondeo recibe 2000 cambio 150', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'CASH', net: 1899, payable: 1850, received: 2000, change: 150 }, true],
      ['transferencia 1899 con referencia', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'BANK_TRANSFER', net: 1899, authorizationReference: 'TRX-1' }, true],
      ['transferencia 1899 sin referencia (opcional, PAY-5)', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'BANK_TRANSFER', net: 1899 }, true],
      ['tarjeta 2000 con referencia (no habilitada en sesión)', { lines: [['p2000', 1]], kind: 'CARD', net: 2000, authorizationReference: 'AUT-1' }, false],
      ['descuento 10% 1899→1709.10 redondeo 1700', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'CASH', net: 1709.1, payable: 1700, received: 1700, discount: { type: 'PERCENT', value: 10 } }, true],
      ['descuento AMOUNT 99 → 1800', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'CASH', net: 1800, received: 1800, discount: { type: 'AMOUNT', value: 99 } }, true],
      ['propina 1000 efectivo', { lines: [['p2000', 1]], kind: 'CASH', net: 2000, tip: 1000, received: 3000 }, true],
      ['propina 1000 transferencia', { lines: [['p2000', 1]], kind: 'BANK_TRANSFER', net: 2000, tip: 1000, authorizationReference: 'TRX-T' }, true],
      ['propina decimal 0.5 + redondeo', { lines: [['p2000', 1]], kind: 'CASH', net: 2000, tip: 0.5, payable: 2000, received: 2000 }, true],
      ['domicilio 3000 efectivo (legacy valueDelivery)', { lines: [['p2000', 1]], kind: 'CASH', net: 2000, delivery: 3000, received: 5000 }, false],
      ['producto 500.50 redondeo 500', { lines: [['p500_5', 1]], kind: 'CASH', net: 500.5, payable: 500, received: 500 }, true],
      ['producto INC_8 (taxCode distinto)', { lines: [['inc8', 1]], kind: 'CASH', net: 10800, received: 10800 }, true],
      ['producto 0 transferencia', { lines: [['free0', 1]], kind: 'BANK_TRANSFER', net: 0 }, true],
      ['producto 0 efectivo', { lines: [['free0', 1]], kind: 'CASH', net: 0, received: 0 }, true],
      ['$30 efectivo (menor que moneda mínima)', { lines: [['p30', 1]], kind: 'CASH', net: 30, payable: 0, received: 0 }, false],
      ['$30 transferencia', { lines: [['p30', 1]], kind: 'BANK_TRANSFER', net: 30, authorizationReference: 'TRX-30' }, true],
      ['monto alto 12.345.678,99 transferencia', { lines: [['pBig', 1]], kind: 'BANK_TRANSFER', net: 12345678.99, authorizationReference: 'TRX-BIG' }, true]
    ]
    const failures: string[] = []

    for (const [i, [name, payload, ok]] of cases.entries()) {
      const r = await hookSale(`T-P0-${i}`, payload)

      log(`P0 ${name}`, r)
      if (Boolean(r.success) !== ok) failures.push(`${name}: esperado ${ok ? 'OK' : 'rechazo'}, obtenido ${JSON.stringify({ success: r.success, code: (r as { code?: string }).code, message: r.message })}`)
    }
    expect(failures).toEqual([])
  })

  it('P0: checkout de domicilios activo (front-admin) → delivery NONE + expectedCheckoutTotal, como envía el hook', async () => {
    const none = (await q(`SELECT "id","revision" FROM "${t()}.delivery_methods" WHERE "code"='NONE'`))[0]

    results.push(`delivery NONE presente: ${Boolean(none)}`)
    expect(none).toBeTruthy()
    const delivery = { methodId: String(none.id), expectedRevision: Number(none.revision) }
    const cases: Array<[string, Parameters<typeof hookSale>[1], string]> = [
      ['NONE efectivo 2000', { lines: [['p2000', 1]], kind: 'CASH', net: 2000 }, '2000.00'],
      ['NONE efectivo 1899 redondeo 1850', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'CASH', net: 1899, payable: 1850, received: 1850 }, '1899.00'],
      ['NONE transferencia 1899', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'BANK_TRANSFER', net: 1899, authorizationReference: 'X' }, '1899.00'],
      ['NONE propina 1000 efectivo', { lines: [['p2000', 1]], kind: 'CASH', net: 2000, tip: 1000, received: 3000 }, '3000.00'],
      ['NONE propina 190 + redondeo (2190→2150)', { lines: [['p2000', 1]], kind: 'CASH', net: 2000, tip: 190, payable: 2150, received: 2150 }, '2190.00'],
      ['NONE descuento 10% 1709.10 redondeo 1700', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'CASH', net: 1709.1, payable: 1700, received: 1700, discount: { type: 'PERCENT', value: 10 } }, '1709.10'],
      ['NONE producto 0', { lines: [['free0', 1]], kind: 'CASH', net: 0, received: 0 }, '0.00']
    ]
    const failures: string[] = []

    for (const [i, [name, payload, expected]] of cases.entries()) {
      const r = await hookSale(`T-DLV-${i}`, { ...payload, extra: { delivery, expectedCheckoutTotal: expected } })

      log(`P0 ${name}`, r)
      if (!r.success) failures.push(`${name}: ${r.code ?? ''} ${r.message}`)
    }
    expect(failures).toEqual([])
  })

  it('P0: taxEnabled=false y régimen RESPONSABLE_IVA', async () => {
    Object.assign(profile, { taxEnabled: false })
    const off = await hookSale('T-OFF', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'CASH', net: 1899, payable: 1850, received: 1850 })

    log('taxEnabled=false efectivo 1899', off)
    Object.assign(profile, DEV_PROFILE, { regime: 'RESPONSABLE_IVA', defaultTaxCode: 'IVA_19', pricesIncludeTax: false })
    // IVA excluido: el hook envía net + IVA (withTaxAdded). 2000 + 380 = 2380.
    const excl = await hookSale('T-EXCL', { lines: [['p2000', 1]], kind: 'CASH', net: 2380, received: 2400, change: 20 })

    log('IVA_19 excluido 2000+380 efectivo (2380 no representable sin redondeo)', excl)
    const exclR = await hookSale('T-EXCL2', { lines: [['p2000', 1]], kind: 'CASH', net: 2380, payable: 2350, received: 2350 })

    log('IVA_19 excluido 2380 con redondeo 2350', exclR)
    Object.assign(profile, DEV_PROFILE)
    expect(off.success).toBe(true)
    expect(exclR.success).toBe(true)
  })

  it('Idempotencia: doble envío, mismo pCodeRef con datos distintos', async () => {
    const before = { o: await count('sale_index'), p: await count('sale_payments'), j: await count('journal_entries') }
    const a = await hookSale('T-IDEM', { lines: [['p2000', 1]], kind: 'CASH', net: 2000 })
    const b = await hookSale('T-IDEM', { lines: [['p2000', 1]], kind: 'CASH', net: 2000 })
    const c = await hookSale('T-IDEM-X', { lines: [['p2000', 2]], kind: 'CASH', net: 4000, pCodeRef: 'T-IDEM' })
    const d = await hookSale('T-IDEM-Y', { lines: [['p2000', 1]], kind: 'BANK_TRANSFER', net: 2000, pCodeRef: 'T-IDEM', authorizationReference: 'R' })

    log('idem 1er envío', a); log('idem reenvío idéntico', b); log('idem mismo pCodeRef 2 uds', c); log('idem mismo pCodeRef otro medio', d)
    const after = { o: await count('sale_index'), p: await count('sale_payments'), j: await count('journal_entries') }

    results.push(`idem deltas: ventas ${after.o - before.o}, pagos ${after.p - before.p}, asientos ${after.j - before.j}`)
    expect(a.success).toBe(true)
    expect(after.o - before.o).toBe(1)
    expect(after.p - before.p).toBe(1)
    expect(c.success).not.toBe(true)
    expect(d.success).not.toBe(true)
  })

  it('Pago mixto con flag apagado: paymentInputs con 2 medios → PAYMENT_SPLIT_NOT_ENABLED', async () => {
    const gate = jest.replaceProperty(require('../../status_order/application/sale-payment-registration'), 'SPLIT_PAYMENTS', { enabled: false })
    const r = await hookSale('T-SPLIT', { lines: [['p2000', 1]], kind: 'CASH', net: 2000, extra: { paymentInputs: [
      { methodId: pay.CASH, amountApplied: '1000.00', cashTendered: '1000.00', expectedChange: '0.00', idempotencyKey: 'payment:T-SPLIT', confirmed: true },
      { methodId: pay.BANK_TRANSFER, amountApplied: '1000.00', idempotencyKey: 'payment:T-SPLIT-2', confirmed: true, authorizationReference: 'R2' }] } })

    log('split flag off', r)
    gate.restore()
    expect(r.code).toBe('PAYMENT_SPLIT_NOT_ENABLED')
    expect((await payment('T-SPLIT')).length).toBe(0)
  })

  it('RT-04-03: redondeo DOWN sin consentimiento del cajero (sin cashRoundDown) → CASH_NOT_REPRESENTABLE, sin venta', async () => {
    // Efectivo coherente con DOWN (1.850 recibido, vuelto 0) pero sin el flag de consentimiento: debe rechazarse.
    const r = await hookSale('T-NOCONSENT', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'CASH', net: 1899, received: 1900, change: 1,
      extra: { change: 0, paymentInput: { methodId: pay.CASH, amountApplied: '1899.00', cashTendered: '1850.00', expectedChange: '0.00', idempotencyKey: 'payment:T-NOCONSENT', confirmed: true } } })

    log('DOWN sin consentimiento', r)
    expect(r.code).toBe('CASH_NOT_REPRESENTABLE')
    expect((await payment('T-NOCONSENT')).length).toBe(0)
    // Con consentimiento explícito el mismo cobro se liquida en 1.850 (diferencia −49).
    const ok = await hookSale('T-CONSENT', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'CASH', net: 1899, payable: 1850, received: 1850 })

    expect(ok.success).toBe(true)
    const p = (await payment('T-CONSENT'))[0]

    expect([String(p.amountAppliedMinor), String(p.settlementAmountMinor), String(p.roundingDeltaMinor)]).toEqual(['189900', '185000', '-4900'])
  })

  it('redondeo UP con consentimiento del cajero: cobra el múltiplo superior y la venta no cambia', async () => {
    // $1.899 → $1.900 (a favor del comercio): recibido 2.000, vuelto 100 medido contra lo redondeado.
    const ok = await hookSale('T-ROUNDUP', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'CASH', net: 1899, payable: 1900, received: 2000, change: 100 })

    log('UP con consentimiento', ok)
    expect(ok.success).toBe(true)
    expect((ok.vars as { paymentInput: Record<string, unknown> }).paymentInput).toMatchObject({ cashRounding: 'UP' })
    const p = (await payment('T-ROUNDUP'))[0]

    expect([String(p.amountAppliedMinor), String(p.settlementAmountMinor), String(p.roundingDeltaMinor), String(p.cashChangeMinor)]).toEqual(['189900', '190000', '100', '10000'])
    expect(JSON.parse(String(p.policySnapshot)).rule).toBe('UP')
    // Un sentido desconocido se rechaza sin registrar la venta.
    const bad = await hookSale('T-ROUNDBAD', { lines: [['combo899', 1], ['combo1000', 1]], kind: 'CASH', net: 1899, payable: 1900, received: 2000, change: 100,
      extra: { paymentInput: { methodId: pay.CASH, amountApplied: '1899.00', cashTendered: '2000.00', expectedChange: '100.00', idempotencyKey: 'payment:T-ROUNDBAD', confirmed: true, cashRounding: 'NEAREST' } } })

    expect(bad.code).toBe('INVALID_CASH_ROUNDING')
    expect((await payment('T-ROUNDBAD')).length).toBe(0)
  })

  it('Redondeo de efectivo: tabla de montos', async () => {
    const rows: string[] = []
    const cases: Array<[string, number]> = [['p1', 1], ['p30', 30], ['p49', 49], ['p73', 73], ['p1049', 1049], ['p1051', 1051], ['p19999', 19999], ['p500_5', 500.5]]

    for (const [key, price] of cases) {
      const payable = Math.floor(price / 50) * 50
      const r = await hookSale(`T-RND-${key}`, { lines: [[key, 1]], kind: 'CASH', net: price, ...(payable !== price ? { payable } : {}), received: payable })
      const p = (await payment(`T-RND-${key}`))[0]

      rows.push(`${price}: ${r.success ? 'OK' : `FALLA ${r.code ?? ''} ${r.message}`} applied=${p?.amountAppliedMinor ?? '-'} settled=${p?.settlementAmountMinor ?? '-'} delta=${p?.roundingDeltaMinor ?? '-'}`)
      if (r.success) {
        expect(String(p.amountAppliedMinor)).toBe(String(Math.round(price * 100)))
        expect(String(p.settlementAmountMinor)).toBe(String(payable * 100))
        expect(BigInt(String(p.settlementAmountMinor))).toBeGreaterThan(0n)
      } else {
        expect(payable).toBe(0)
      }
    }
    results.push(...rows.map(r => `rnd ${r}`))
  })

  it('Caja: efectivo esperado = apertura + efectivo liquidado (tarjeta/transferencia no suman, cambio no duplicado)', async () => {
    const s = (await q(`SELECT "expectedBalanceMinor","openingMinor" FROM "${t()}.cash_sessions" WHERE "id"=:id`, { id: sessionId }))[0]
    const cashIn = (await q(`SELECT COALESCE(SUM(CAST("settlementAmountMinor" AS INTEGER)),0) AS s FROM "${t()}.sale_payments" WHERE "sessionId"=:id AND "paymentKind"='CASH' AND "direction"='COLLECTION' AND "status"='CONFIRMED'`, { id: sessionId }))[0].s
    const mov = (await q(`SELECT COALESCE(SUM(CASE WHEN "direction"='IN' THEN CAST("amountMinor" AS INTEGER) ELSE -CAST("amountMinor" AS INTEGER) END),0) AS s FROM "${t()}.cash_movements" WHERE "sessionId"=:id AND "type"<>'OPENING'`, { id: sessionId }))[0].s

    results.push(`caja: opening=${s.openingMinor} expected=${s.expectedBalanceMinor} cashSettled=${cashIn} movNet=${mov}`)
    expect(BigInt(String(s.expectedBalanceMinor))).toBe(BigInt(String(s.openingMinor)) + BigInt(String(cashIn)))
  })
})
