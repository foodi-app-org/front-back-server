/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * R2.11 — casos 8, 16 y 17 de AUDIT-BRIEF §24 de extremo a extremo (venta → devolución →
 * contabilidad) sobre un tenant SQLite con migraciones reales. Valores esperados escritos a mano
 * (no salen del motor). El caso 9 (propina) vive en sale-taxes.integration.test.ts.
 */
const STORE = 'store-brief-cases-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)
const profile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, defaultTaxCode: null, pricesIncludeTax: true, deliveryTaxable: true }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))

jest.setTimeout(120_000)

// Reloj de Bogotá controlado: solo se falsea Date (los temporizadores reales siguen).
const at = (iso: string) => jest.setSystemTime(new Date(iso))

jest.useFakeTimers({
  now: new Date('2026-11-30T08:00:00-05:00'),
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']
})

const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  refunds: require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(cashier).refunds,
  orders: require('../interfaces/graphql/resolvers/order.resolver').orderResolvers,
  catalog: require('@modules/taxes/domain/tax-catalog').TAX_CATALOG as typeof import('@modules/taxes/domain/tax-catalog').TAX_CATALOG
})
const supervisor = () => require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory({ id: 'supervisor-2', storeId: STORE }).refunds
const context = {
  restaurant: STORE,
  User: { id: cashier.id, restaurant: { idStore: STORE } },
  pubsub: { publish: jest.fn(async () => undefined) }
}

type Key = 'INC' | 'IVA19' | 'IVA5' | 'EXCL' | 'EXEN' | 'P16'
const PRODUCTS: Record<Key, { price: number; taxCode: string }> = {
  INC: { price: 10800, taxCode: 'INC_8' },
  IVA19: { price: 11900, taxCode: 'IVA_19' },
  IVA5: { price: 10500, taxCode: 'IVA_5' },
  EXCL: { price: 10000, taxCode: 'IVA_EXCLUIDO' },
  EXEN: { price: 10000, taxCode: 'IVA_EXENTO' },
  // 12.495 es exacto a 5 % (11.900 + 595) y a 19 % (10.500 + 1.995).
  P16: { price: 12495, taxCode: 'IVA_5' }
}

describe('Casos del brief §24 (8, 16, 17) — integración SQLite', () => {
  // ADR-P10: sales are read through the light-history projections (same column names as before).
  const v = () => (require('../infrastructure/persistence/sale-history.views') as typeof import('../infrastructure/persistence/sale-history.views')).saleViewsForTenant(t())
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
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 4 }],
      source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashMethodId, cardMethodId]
    })).id
    for (const [key, p] of Object.entries(PRODUCTS) as Array<[Key, typeof PRODUCTS[Key]]>) {
      const row = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
        pName: `Producto ${key}`, pCode: `P-${key}`, ProPrice: p.price, pState: 1, idStore: STORE,
        manageStock: false, stock: 0, taxCode: p.taxCode, priceIncludesTax: true
      })

      ids[key] = String(row.get('pId'))
    }
  })
  afterAll(async () => {
    jest.useRealTimers()
    await sandbox.teardown()
  })

  const t = () => sandbox.db.tenant
  const header = async (ref: string) => ((await sandbox.db.connect().query(`SELECT * FROM ${(await v()).orders} o WHERE "pCodeRef" = :ref`, { type: 'SELECT' as never, replacements: { ref } }) as unknown[])[0] ?? null) as Record<string, unknown>
  // Montos con fracción de 50 (47.880, 24.990…) no son representables en efectivo: se cobran con tarjeta.
  const sell = (ref: string, lines: Array<{ key: Key; quantity?: number }>, total: number, extra: Record<string, unknown> = {}, card = false) =>
    lazy().orders.Mutation.registerSalesStore(null, {
      input: lines.map((l, i) => ({ pId: ids[l.key], shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}-${i}`,
        cantProducts: l.quantity ?? 1, comments: '', dataExtra: [], dataOptional: [] })),
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: card ? cardMethodId : cashMethodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: total,
      paymentInput: card
        ? { methodId: cardMethodId, amountApplied: total.toFixed(2), idempotencyKey: `pay-${ref}`, confirmed: true, authorizationReference: `AUT-${ref}` }
        : { methodId: cashMethodId, amountApplied: total.toFixed(2), cashTendered: total.toFixed(2), expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true },
      ...extra
    }, context)
  const verify = async (ref: string) => (await lazy().orders.Query.getOneSalesStore(null, { pCodeRef: ref }, context)).data
  const refundOne = async (ref: string, key: Key, idempotencyKey: string) => {
    const preview = await lazy().refunds.preview(ref)
    const line = preview.lines.find((l: { productName: string }) => l.productName === `Producto ${key}`)
    const refund = await lazy().refunds.request({ saleReference: ref, scope: 'SELECTED', cashSessionId: sessionId,
      items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'NO_STOCK' }], reason: 'Devolución parcial', idempotencyKey })

    // Tarjeta: el reembolso se confirma con el comprobante del proveedor.
    if (refund.status !== 'PENDING_EXTERNAL') return refund

    return supervisor().confirmExternal({ refundId: refund.id, idempotencyKey: `${idempotencyKey}-ok`, externalReference: `EXT-${idempotencyKey}`, externallyVerified: true })
  }
  /** Desglose fiscal persistido en la línea de la devolución (la vista del refund no lo expone). */
  const refundTax = async (refundId: string) => (await sandbox.db.connect().query(
    `SELECT "taxCode","taxRate","taxBaseMinor","taxAmountMinor" FROM "${t()}.sale_refund_items" WHERE "refundId"=:refundId`,
    { replacements: { refundId }, type: 'SELECT' as never }) as Array<Record<string, unknown>>)
    .map(r => [r.taxCode, Number(r.taxRate), String(r.taxBaseMinor), String(r.taxAmountMinor)])
  /** Saldo (débito − crédito, en centavos) por cuenta de los asientos de una venta, opcionalmente por fecha contable. */
  const book = async (saleId: string, filter: { sourceType?: string; from?: string; to?: string } = {}) => {
    const rows = await sandbox.db.connect().query(
      `SELECT a."code" AS "code", l."debitMinor" AS "d", l."creditMinor" AS "c" FROM "${t()}.journal_entry_lines" l
       JOIN "${t()}.journal_entries" e ON e."id"=l."entryId"
       JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId"
       WHERE l."saleId"=:saleId AND (:from IS NULL OR e."accountingDate">=:from) AND (:to IS NULL OR e."accountingDate"<=:to)
         AND (:sourceType IS NULL OR e."sourceType"=:sourceType)`,
      { replacements: { saleId, from: filter.from ?? null, to: filter.to ?? null, sourceType: filter.sourceType ?? null }, type: 'SELECT' as never }) as Array<{ code: string, d: unknown, c: unknown }>
    const out: Record<string, bigint> = {}

    for (const r of rows) out[r.code] = (out[r.code] ?? 0n) + BigInt(String(r.d)) - BigInt(String(r.c))

    return out
  }

  it('caso 8: devolución parcial del IVA19 del caso 7 → base 9.000, IVA 1.710, devolución 10.710, neto restante 37.170', async () => {
    // Caso 7: carrito del caso 6 (53.200) con descuento global 10 % → 47.880.
    const sale = await sell('C7', [{ key: 'INC' }, { key: 'IVA19' }, { key: 'IVA5' }, { key: 'EXCL' }, { key: 'EXEN' }], 47880,
      { discount: { type: 'PERCENT', value: 10 } }, true)

    expect(sale).toMatchObject({ success: true })
    const h = await header('C7')

    expect([Number(h.totalProductsPrice), Number(h.discountAmount), Number(h.netTotal), Number(h.taxIncludedTotal)]).toEqual([53200, 5320, 47880, 2880])

    const refund = await refundOne('C7', 'IVA19', 'c8-refund')

    expect(refund.status).toBe('COMPLETED')
    expect(refund.amountMinor).toBe('1071000')
    expect(await refundTax(refund.id)).toEqual([['IVA_19', 19, '900000', '171000']])
    const preview = await lazy().refunds.preview('C7')

    expect(BigInt(preview.merchandiseNetMinor) - BigInt(refund.amountMinor)).toBe(3717000n)
    // Documento original intacto; el ajuste es un asiento aparte (Dr 4175 devoluciones 9.000, Dr 2408 1.710, Cr medio de pago 10.710).
    expect(Number((await header('C7')).netTotal)).toBe(47880)
    const adjustment = await book(String(h.stPId), { sourceType: 'REFUND_PAYMENT' })

    expect([adjustment[4175], adjustment[2408], adjustment[4135]]).toEqual([900000n, 171000n, undefined])
    expect(Object.values(adjustment).reduce((a, b) => a + b, 0n)).toBe(0n)
  })

  it('caso 16: cambio tributario histórico — cada venta conserva su tarifa; la devolución de la primera usa la original', async () => {
    const { catalog } = lazy()
    const original = catalog.IVA_5.rates

    try {
      expect(await sell('C16-A', [{ key: 'P16', quantity: 2 }], 24990, {}, true)).toMatchObject({ success: true })
      // Cambio programado: desde hoy la categoría pasa al 19 % (supuesto de prueba).
      catalog.IVA_5.rates = [{ rate: 5, validFrom: '2017-01-01', validTo: '2026-11-29' }, { rate: 19, validFrom: '2026-11-30', validTo: null }]
      expect(await sell('C16-B', [{ key: 'P16' }], 12495, {}, true)).toMatchObject({ success: true })

      const first = await verify('C16-A')
      const second = await verify('C16-B')

      expect(first.taxSummary).toEqual([expect.objectContaining({ taxCode: 'IVA_5', rate: 5, base: 23800, tax: 1190 })])
      expect(second.taxSummary).toEqual([expect.objectContaining({ taxCode: 'IVA_5', rate: 19, base: 10500, tax: 1995 })])
      expect(first.financials).toMatchObject({ valid: true, issues: [] })
      expect(second.financials).toMatchObject({ valid: true, issues: [] })

      const refund = await refundOne('C16-A', 'P16', 'c16-refund')

      expect(refund.amountMinor).toBe('1249500')
      expect(await refundTax(refund.id)).toEqual([['IVA_5', 5, '1190000', '59500']])
      // La consulta posterior de la primera venta sigue con su tarifa original.
      expect((await verify('C16-A')).taxSummary).toEqual([expect.objectContaining({ rate: 5, base: 23800, tax: 1190 })])
    } finally {
      catalog.IVA_5.rates = original
    }
  })

  it('caso 17: venta el 30-nov 23:30 (Bogotá) y devolución el 1-dic → cada una en su periodo; noviembre no se reescribe', async () => {
    at('2026-11-30T23:30:00-05:00')
    expect(await sell('C17', [{ key: 'IVA19', quantity: 2 }], 23800)).toMatchObject({ success: true })
    const saleId = String((await header('C17')).stPId)
    const november = { from: '2026-11-01', to: '2026-11-30' }
    const december = { from: '2026-12-01', to: '2026-12-31' }
    const novemberBefore = await book(saleId, november)

    expect(novemberBefore).toEqual({ 1105: 2380000n, 4135: -2000000n, 2408: -380000n })

    at('2026-12-01T08:00:00-05:00')
    const refund = await refundOne('C17', 'IVA19', 'c17-refund')

    expect(refund).toMatchObject({ status: 'COMPLETED', amountMinor: '1190000' })
    expect(await refundTax(refund.id)).toEqual([['IVA_19', 19, '1000000', '190000']])
    expect(await book(saleId, november)).toEqual(novemberBefore)
    expect(await book(saleId, december)).toEqual({ 1105: -1190000n, 4175: 1000000n, 2408: 190000n })
  })

  // R6.01 / R6.06 — caso 11 (pago mixto) y referencia de autorización de tarjeta.
  // H6: el pago mixto está deshabilitado por defecto; estos casos lo habilitan para ejercer la ruta interna.
  // N22: sin mutación global; solo la venta de `work` construye el registro con la opción interna, y el
  // espía se restaura aunque el test falle.
  const withSplitEnabled = async <T>(work: () => Promise<T>): Promise<T> => {
    const registration = require('../application/sale-payment-registration') as typeof import('../application/sale-payment-registration')
    const Actual = registration.SalePaymentRegistration
    const spy = jest.spyOn(registration, 'SalePaymentRegistration').mockImplementation(((...args: ConstructorParameters<typeof Actual>) =>
      new Actual(args[0], args[1], args[2], args[3], { splitPayments: true })) as never)

    try { return await work() } finally { spy.mockRestore() }
  }

  it('H6: con el pago mixto deshabilitado, paymentInputs con 2 medios → PAYMENT_SPLIT_NOT_ENABLED, sin venta', async () => {
    const gate = jest.replaceProperty(require('../../status_order/application/sale-payment-registration'), 'SPLIT_PAYMENTS', { enabled: false })
    const result = await sell('H6', [{ key: 'IVA19', quantity: 10 }], 119000, { paymentInput: undefined, paymentInputs: [
      { methodId: cashMethodId, amountApplied: '50000.00', cashTendered: '50000.00', expectedChange: '0.00', idempotencyKey: 'pay-H6', confirmed: true },
      { methodId: cardMethodId, amountApplied: '69000.00', idempotencyKey: 'pay-H6-2', confirmed: true, authorizationReference: 'AUT-H6' }] })

    expect(result).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'PAYMENT_SPLIT_NOT_ENABLED' })] })
    gate.restore()
    expect(await header('H6')).toBeNull()
  })
  const splitSale = (ref: string, payments: Array<Record<string, unknown>>) => withSplitEnabled(() => sell(ref, [{ key: 'IVA19', quantity: 10 }], 119000,
    { paymentInput: undefined, paymentInputs: payments }))
  const cash50 = (ref: string) => ({ methodId: cashMethodId, amountApplied: '50000.00', cashTendered: '50000.00', expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true })
  const card69 = (ref: string, extra: Record<string, unknown> = { authorizationReference: `AUT-${ref}` }) =>
    ({ methodId: cardMethodId, amountApplied: '69000.00', idempotencyKey: `pay-${ref}-2`, confirmed: true, ...extra })
  const taxLines = async (saleId: string) => (await sandbox.db.connect().query(
    `SELECT "taxCode","taxKind","rate","base","tax" FROM ${(await v()).taxLines} WHERE "saleId"=:saleId ORDER BY "taxCode","taxKind","rate"`,
    { replacements: { saleId }, type: 'SELECT' as never }) as Array<Record<string, unknown>>).map(r => [r.taxCode, r.taxKind, Number(r.rate), Number(r.base), Number(r.tax)])

  it('caso 11: pago mixto 119.000 = efectivo 50.000 + tarjeta 69.000 → IVA 19.000 una sola vez; 1105 50.000, 138095 69.000; asiento cuadrado', async () => {
    expect(await splitSale('C11', [cash50('C11'), card69('C11')])).toMatchObject({ success: true })
    const saleId = String((await header('C11')).stPId)
    const paid = await sandbox.db.connect().query(
      `SELECT "paymentKind","amountAppliedMinor","settlementAmountMinor","externalReference" FROM "${t()}.sale_payments" WHERE "saleId"=:saleId ORDER BY "paymentKind"`,
      { replacements: { saleId }, type: 'SELECT' as never }) as Array<Record<string, unknown>>

    expect(paid.map(p => [p.paymentKind, String(p.amountAppliedMinor), String(p.settlementAmountMinor), p.externalReference]))
      .toEqual([['CARD', '6900000', '6900000', 'AUT-C11'], ['CASH', '5000000', '5000000', null]])
    const entry = await book(saleId, { sourceType: 'SALE_PAYMENT' })

    expect(entry).toEqual({ 1105: 5000000n, 138095: 6900000n, 4135: -10000000n, 2408: -1900000n })
    expect(Object.values(entry).reduce((a, b) => a + b, 0n)).toBe(0n)
    const entries = await sandbox.db.connect().query(
      `SELECT COUNT(DISTINCT e."id") AS "n" FROM "${t()}.journal_entries" e JOIN "${t()}.journal_entry_lines" l ON l."entryId"=e."id" WHERE l."saleId"=:saleId`,
      { replacements: { saleId }, type: 'SELECT' as never }) as Array<{ n: unknown }>

    expect(Number(entries[0].n)).toBe(1)
    expect(await taxLines(saleId)).toEqual([['IVA_19', expect.any(String), 19, 100000, 19000]])

    // Propiedad: los pagos no alteran impuestos (mismo carrito con un solo pago → mismas sale_tax_lines).
    expect(await sell('C11-1', [{ key: 'IVA19', quantity: 10 }], 119000, {}, true)).toMatchObject({ success: true })
    expect(await taxLines(String((await header('C11-1')).stPId))).toEqual(await taxLines(saleId))
    // Reintento idéntico del pago mixto: misma venta, sin pagos nuevos.
    expect(await splitSale('C11', [cash50('C11'), card69('C11')])).toMatchObject({ success: true })
    expect(paid).toHaveLength(2)
    expect((await sandbox.db.connect().query(`SELECT COUNT(*) AS "n" FROM "${t()}.sale_payments" WHERE "saleId"=:saleId`,
      { replacements: { saleId }, type: 'SELECT' as never }) as Array<{ n: unknown }>)[0].n).toBe(2)
  })

  it('R6.08 UNIQUE parcial: dos cobros CONFIRMED del mismo medio en una venta → rechazado por la base; migración idempotente', async () => {
    const saleId = String((await header('C11')).stPId)
    const duplicate = () => sandbox.db.connect().query(
      `INSERT INTO "${t()}.sale_payments" SELECT 'dup-' || "id","idStore","saleId","sessionId","payId","paymentKind","methodNameSnapshot","direction","status",
        "confirmationSource","amountAppliedMinor","settlementAmountMinor","cashTenderedMinor","cashChangeMinor","roundingDeltaMinor","originalPaymentId",
        "externalReference",'dup-' || "idempotencyKey","requestHash","actorId","confirmedAt","createdAt","policySnapshot"
       FROM "${t()}.sale_payments" WHERE "saleId"=:saleId AND "paymentKind"='CARD'`, { replacements: { saleId } })

    await expect(duplicate()).rejects.toMatchObject({ name: 'SequelizeUniqueConstraintError', parent: { message: expect.stringMatching(/saleId.*payId/) } })
    const migration = require('../../cash_management/infrastructure/db/sequelize/migrations/ddl/20261201150000-sale-payment-one-collection-per-method')

    await migration.up(sandbox.db.connect().getQueryInterface(), t())
    await expect(duplicate()).rejects.toMatchObject({ name: 'SequelizeUniqueConstraintError', parent: { message: expect.stringMatching(/saleId.*payId/) } })

    // H8: con duplicados legacy la migración no crea el índice y lista los pares (saleId, payId).
    const db = sandbox.db.connect()
    const indexes = async () => (await db.query('SELECT name FROM sqlite_master WHERE type=\'index\' AND name=:n',
      { replacements: { n: `${t()}.sale_payments_one_collection_per_method` }, type: 'SELECT' as never }) as unknown[]).length

    await db.query(`DROP INDEX "${t()}.sale_payments_one_collection_per_method"`)
    await duplicate()
    const cardPayId = String((await db.query(`SELECT "payId" FROM "${t()}.sale_payments" WHERE "saleId"=:saleId AND "paymentKind"='CARD' LIMIT 1`,
      { replacements: { saleId }, type: 'SELECT' as never }) as Array<{ payId: string }>)[0].payId)
    // H1 (lote 5): la migración NO aborta el tenant: LogDanger con la lista y sin índice; repair lo rechaza con la lista.
    const logger = await import('@shared/utils/logger.utils')
    const danger = jest.spyOn(logger, 'LogDanger').mockImplementation(() => undefined)

    await expect(migration.up(db.getQueryInterface(), t())).resolves.toBeUndefined()
    expect(danger).toHaveBeenCalledWith(expect.stringContaining(`CASH_DUPLICATE_COLLECTIONS: ${t()}.sale_payments tiene 1 duplicado(s); índice sale_payments_one_collection_per_method NO creado`))
    expect(danger).toHaveBeenCalledWith(expect.stringContaining(`(${saleId}, ${cardPayId}) x2`))
    danger.mockRestore()
    expect(await indexes()).toBe(0)
    await db.query(`DELETE FROM "${t()}.sale_payments" WHERE "id" LIKE 'dup-%'`)
    await migration.up(db.getQueryInterface(), t())
    expect(await indexes()).toBe(1)
  })

  it('pago mixto cuya suma no es el total → rechazado sin venta', async () => {
    const result = await splitSale('C11-BAD', [cash50('C11-BAD'), { ...card69('C11-BAD'), amountApplied: '60000.00' }])

    expect(result).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'PAYMENT_AMOUNT_MISMATCH' })] })
    expect(await header('C11-BAD')).toBeNull()
  })

  it('R6.06: la referencia de autorización es opcional: tarjeta sin referencia confirma y guarda null', async () => {
    const refOf = async (ref: string) => (await sandbox.db.connect().query(
      `SELECT "paymentKind","externalReference" FROM "${t()}.sale_payments" WHERE "saleId"=:saleId ORDER BY "paymentKind"`,
      { replacements: { saleId: String((await header(ref)).stPId) }, type: 'SELECT' as never }) as Array<Record<string, unknown>>).map(p => [p.paymentKind, p.externalReference])
    const single = await sell('R606', [{ key: 'IVA19' }], 11900, { paymentInput: { methodId: cardMethodId, amountApplied: '11900.00', idempotencyKey: 'pay-R606', confirmed: true } }, true)

    expect(single).toMatchObject({ success: true })
    expect(await refOf('R606')).toEqual([['CARD', null]])
    const split = await splitSale('R606-S', [cash50('R606-S'), card69('R606-S', { authorizationReference: '   ' })])

    expect(split).toMatchObject({ success: true })
    expect(await refOf('R606-S')).toEqual([['CARD', null], ['CASH', null]])
  })

  it('H7: byPaymentMethod del periodo financiero sale de sale_payments (no del payId de la cabecera)', async () => {
    at('2026-12-05T10:00:00-05:00')
    expect(await sell('H7-A', [{ key: 'IVA19' }], 11900)).toMatchObject({ success: true })
    expect(await sell('H7-B', [{ key: 'IVA19', quantity: 2 }], 23800, {}, true)).toMatchObject({ success: true })
    const db = sandbox.db.connect()
    // Cabecera inconsistente a propósito: el reporte debe seguir al cobro confirmado.
    const header = await (require('./support/seed-sale') as typeof import('./support/seed-sale')).salePartitionOf(t(), 'H7-B')

    await db.query(`UPDATE "${header}" SET "payId"=:cash WHERE "pCodeRef"='H7-B'`, { replacements: { cash: cashMethodId } })
    const name = async (payId: string) => String((await db.query(`SELECT "name" FROM "${t()}.payment_methods" WHERE "payId"=:payId`,
      { replacements: { payId }, type: 'SELECT' as never }) as Array<{ name: string }>)[0].name)
    // La función compara createdAt como texto: en SQLite el rango usa el formato almacenado.
    const { financialPeriodActivity } = require('../../sales_cancellations/infrastructure/reports/financial-period')
    const report = await financialPeriodActivity({ db, tenant: t(), storeId: STORE, startAt: '2026-12-05 05:00:00.000 +00:00', endAt: '2026-12-06 05:00:00.000 +00:00', timezone: 'America/Bogota' })
    const expected = [
      { paymentMethod: await name(cashMethodId), sales: 1, originalMinor: '1190000', refundedMinor: '0', netMinor: '1190000' },
      { paymentMethod: await name(cardMethodId), sales: 1, originalMinor: '2380000', refundedMinor: '0', netMinor: '2380000' }
    ].sort((a, b) => a.paymentMethod.localeCompare(b.paymentMethod))

    expect(report.byPaymentMethod).toEqual(expected)
    expect(report.originalMerchandiseMinor).toBe('3570000')
    // H13: cobro duplicado legacy del MISMO medio (sin el UNIQUE parcial): no es un split, el reporte no
    // falla ni duplica dinero.
    const period = { db, tenant: t(), storeId: STORE, startAt: '2026-12-05 05:00:00.000 +00:00', endAt: '2026-12-06 05:00:00.000 +00:00', timezone: 'America/Bogota' }

    await db.query(`DROP INDEX "${t()}.sale_payments_one_collection_per_method"`)
    await db.query(`INSERT INTO "${t()}.sale_payments" SELECT 'h13-' || "id","idStore","saleId","sessionId","payId","paymentKind","methodNameSnapshot","direction","status",
        "confirmationSource","amountAppliedMinor","settlementAmountMinor","cashTenderedMinor","cashChangeMinor","roundingDeltaMinor","originalPaymentId",
        "externalReference",'h13-' || "idempotencyKey","requestHash","actorId","confirmedAt","createdAt","policySnapshot"
       FROM "${t()}.sale_payments" WHERE "idempotencyKey"='pay-H7-A'`)
    const duplicated = await financialPeriodActivity(period)

    expect(duplicated.byPaymentMethod).toEqual(expected)
    expect([duplicated.saleCount, duplicated.originalMerchandiseMinor]).toEqual([2, '3570000'])
    // Venta con dos cobros confirmados que no suman su total: el reporte falla en vez de adivinar el reparto.
    await db.query(`INSERT INTO "${t()}.sale_payments" SELECT 'h7-' || "id","idStore","saleId","sessionId",:card,"paymentKind","methodNameSnapshot","direction","status",
        "confirmationSource","amountAppliedMinor","settlementAmountMinor","cashTenderedMinor","cashChangeMinor","roundingDeltaMinor","originalPaymentId",
        "externalReference",'h7-' || "idempotencyKey","requestHash","actorId","confirmedAt","createdAt","policySnapshot"
       FROM "${t()}.sale_payments" WHERE "idempotencyKey"='pay-H7-A'`, { replacements: { card: cardMethodId } })
    await expect(financialPeriodActivity({ db, tenant: t(), storeId: STORE, startAt: '2026-12-05 05:00:00.000 +00:00', endAt: '2026-12-06 05:00:00.000 +00:00', timezone: 'America/Bogota' }))
      .rejects.toThrow('REPORT_SPLIT_PAYMENT_MISMATCH')
  })
})
