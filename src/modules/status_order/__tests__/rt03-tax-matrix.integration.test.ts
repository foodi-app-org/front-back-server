/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * RED TEAM 03 (Tributación) — matriz tributaria por el camino REAL de venta (registerSalesStore → sale_tax_lines,
 * product_models_sold, devolución, reporte fiscal) sobre un tenant SQLite con migraciones reales.
 * Oráculo: valores escritos a mano (pesos con centavos). `it.failing` = hallazgo REPRODUCIDO (la aserción
 * describe el comportamiento esperado y hoy falla). No modifica código productivo.
 */
const STORE = 'store-rt03-matrix'
const cashier = { id: 'cashier-rt03', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)
let mockProfile: Record<string, unknown> = {}

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...mockProfile })) }))
jest.setTimeout(180_000)
jest.useFakeTimers({
  now: new Date('2026-12-01T10:00:00-05:00'),
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']
})

const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  refunds: require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(cashier).refunds,
  orders: require('../interfaces/graphql/resolvers/order.resolver').orderResolvers,
  build: require('@modules/taxes/domain/tax-profile').buildTaxProfile as typeof import('@modules/taxes/domain/tax-profile').buildTaxProfile,
  catalog: require('@modules/taxes/domain/tax-catalog').TAX_CATALOG as typeof import('@modules/taxes/domain/tax-catalog').TAX_CATALOG
})
const supervisor = () => require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory({ id: 'supervisor-rt03', storeId: STORE }).refunds
// D-12: las cortesías y descuentos de la matriz los aplica un rol con orders.approve.
const context = { restaurant: STORE, User: { id: cashier.id, restaurant: { idStore: STORE } }, access: { idStore: STORE, isOwner: false, permissions: { orders: ['create', 'approve'] } }, pubsub: { publish: jest.fn(async () => undefined) } }
/** Perfil desde la función real buildTaxProfile (settings + régimen + CIIU principal + franquicia). */
const useProfile = (settings: Record<string, unknown>, regime: string | null = 'RESPONSABLE_IVA', ciiu: string | null = null, franchise = false) => {
  mockProfile = lazy().build({ taxEnabled: true, pricesIncludeTax: true, ...settings }, regime, ciiu ? { code: ciiu, name: ciiu } : null, franchise) as never
}

type P = { price: number, taxCode: string | null, inc?: boolean | null, cat?: 'SUPER' | 'REST' | 'EMPTY' }
const PRODUCTS = {
  IVA19_119K: { price: 119000, taxCode: 'IVA_19' },
  IVA5_105K: { price: 105000, taxCode: 'IVA_5' },
  INC_108K: { price: 108000, taxCode: 'INC_8' },
  NONE_108K: { price: 108000, taxCode: null },
  NONE_119K: { price: 119000, taxCode: null },
  NONE_100K: { price: 100000, taxCode: null },
  INC: { price: 10800, taxCode: 'INC_8' },
  IVA19: { price: 11900, taxCode: 'IVA_19' },
  IVA5: { price: 10500, taxCode: 'IVA_5' },
  EXCL: { price: 10000, taxCode: 'IVA_EXCLUIDO' },
  EXEN: { price: 10000, taxCode: 'IVA_EXENTO' },
  IVA19_1K: { price: 1000, taxCode: 'IVA_19' },
  IVA19_EXC: { price: 10000, taxCode: 'IVA_19', inc: false },
  BEV_SUPER: { price: 11900, taxCode: null, cat: 'SUPER' },
  BEV_REST: { price: 11900, taxCode: null, cat: 'REST' },
  BEV_EMPTY: { price: 11900, taxCode: null, cat: 'EMPTY' },
  BAG: { price: 100, taxCode: 'INC_BOLSA' },
  BAG_EXC: { price: 0, taxCode: 'INC_BOLSA', inc: false },
  UNKNOWN: { price: 10000, taxCode: 'IVA_19' }, // se corrompe a 'IVA_16' por SQL en beforeAll
  WITH_BAG_EXTRA: { price: 11900, taxCode: 'IVA_19' }
} satisfies Record<string, P>

type Key = keyof typeof PRODUCTS

describe('RT-03 matriz tributaria — camino real de venta (SQLite)', () => {
  // ADR-P10: sales are read through the light-history projections (same column names as before).
  const v = () => (require('../infrastructure/persistence/sale-history.views') as typeof import('../infrastructure/persistence/sale-history.views')).saleViewsForTenant(t())
  let sessionId: string
  let cashMethodId: string
  let cardMethodId: string
  let bagExtraId: string
  const ids = {} as Record<Key, string>
  const t = () => sandbox.db.tenant
  const db = () => sandbox.db.connect()

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '50000.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    cardMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CARD').payId
    sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 4 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-rt03', selectedPaymentMethodIds: [cashMethodId, cardMethodId] })).id
    const EA = sandbox.db.models.EconomicActivity.schema('public')
    const ea = async (code: string) => String(((await EA.findOne({ where: { eaCode: code } })) ?? await EA.create({ eaCode: code, eaSection: 'X', eaName: `CIIU ${code}` })).get('eaId'))
    const Cat = sandbox.db.models.CategoryProduct.schema(t())
    const cats = {
      SUPER: String((await Cat.create({ idStore: STORE, pName: 'Supermercado', eaId: await ea('4711') })).get('carProId')),
      REST: String((await Cat.create({ idStore: STORE, pName: 'Restaurante', eaId: await ea('5611') })).get('carProId')),
      EMPTY: String((await Cat.create({ idStore: STORE, pName: 'Sin clasificar' })).get('carProId'))
    }

    for (const [key, p] of Object.entries(PRODUCTS) as Array<[Key, P]>) {
      const row = await sandbox.db.models.Product.schema(t()).create({
        pName: `Producto ${key}`, pCode: `P-${key}`, ProPrice: p.price, pState: 1, idStore: STORE, manageStock: false, stock: 0,
        taxCode: p.taxCode, priceIncludesTax: p.inc === undefined ? true : p.inc, ...(p.cat ? { carProId: cats[p.cat] } : {})
      })

      ids[key] = String(row.get('pId'))
    }
    await db().query(`UPDATE "${t()}.product_models" SET "taxCode"='IVA_16' WHERE "pId"=:id`, { replacements: { id: ids.UNKNOWN } })
    const extra = await sandbox.db.models.ProductExtra.schema(t()).create({ pId: ids.WITH_BAG_EXTRA, idStore: STORE, exState: 1, extraName: 'Bolsa plástica', extraPrice: 100, manageStock: false, stock: 0, previousStock: 0 })

    bagExtraId = String(extra.get('exPid'))
  })
  afterAll(async () => { jest.useRealTimers(); await sandbox.teardown() })

  const bagExtra = () => [{ exPid: bagExtraId, pId: ids.WITH_BAG_EXTRA, exState: 1, extraName: 'Bolsa plástica', extraPrice: 100, quantity: 1 }]

  type Line = { key: Key, quantity?: number, free?: boolean, extras?: Array<Record<string, unknown>> }
  const sell = (ref: string, lines: Line[], total: number, extra: Record<string, unknown> = {}) =>
    lazy().orders.Mutation.registerSalesStore(null, {
      input: lines.map((l, i) => ({ pId: ids[l.key], shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}-${i}`, cantProducts: l.quantity ?? 1, comments: '',
        dataExtra: l.extras ?? [], dataOptional: [], ...(l.free ? { free: true } : {}) })),
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cardMethodId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: total,
      paymentInput: { methodId: cardMethodId, amountApplied: total.toFixed(2), idempotencyKey: `pay-${ref}`, confirmed: true, authorizationReference: `AUT-${ref}` },
      ...extra
    }, context)
  const header = async (ref: string) => ((await sandbox.db.connect().query(`SELECT * FROM ${(await v()).orders} o WHERE "pCodeRef" = :ref`, { type: 'SELECT' as never, replacements: { ref } }) as unknown[])[0] ?? null) as Record<string, unknown> | null
  /** sale_tax_lines como [código, base, impuesto] (pesos). */
  const lines = async (ref: string) => {
    const h = await header(ref)

    if (!h) return null

    return (await db().query(`SELECT "taxCode","base","tax","family","dianCode" FROM ${(await v()).taxLines} WHERE "saleId"=:id ORDER BY "taxCode","rate"`,
      { replacements: { id: h.stPId }, type: 'SELECT' as never }) as Array<Record<string, unknown>>).map(r => [r.taxCode, Number(r.base), Number(r.tax)])
  }
  const sold = async (ref: string) => (await db().query(`SELECT "taxCode","taxKind","taxRate","taxBase","taxAmount","taxFamily","taxDianCode","eaId","taxSource" FROM ${(await v()).sold} WHERE "pCodeRef"=:ref ORDER BY "taxCode"`,
    { replacements: { ref }, type: 'SELECT' as never }) as Array<Record<string, unknown>>)
  const ok = async (ref: string, ls: Line[], total: number, extra: Record<string, unknown> = {}) => {
    const r = await sell(ref, ls, total, extra)

    if (!r?.success) throw new Error(`${ref}: ${JSON.stringify(r?.errors ?? r?.message)}`)

    return r
  }
  const refundOne = async (ref: string, key: Key, idem: string) => {
    const preview = await lazy().refunds.preview(ref)
    const line = preview.lines.find((l: { productName: string }) => l.productName === `Producto ${key}`)
    const refund = await lazy().refunds.request({ saleReference: ref, scope: 'SELECTED', cashSessionId: sessionId, items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'NO_STOCK' }], reason: 'RT03', idempotencyKey: idem })

    if (refund.status !== 'PENDING_EXTERNAL') return refund

    return supervisor().confirmExternal({ refundId: refund.id, idempotencyKey: `${idem}-ok`, externalReference: `EXT-${idem}`, externallyVerified: true })
  }
  const refundTax = async (refundId: string) => (await db().query(`SELECT "taxCode","taxRate","taxBaseMinor","taxAmountMinor" FROM "${t()}.sale_refund_items" WHERE "refundId"=:refundId`,
    { replacements: { refundId }, type: 'SELECT' as never }) as Array<Record<string, unknown>>).map(r => [r.taxCode, Number(r.taxRate), String(r.taxBaseMinor), String(r.taxAmountMinor)])

  describe('§24 casos 1-7 y 13', () => {
    it('caso 1: IVA 19 % incluido 119.000 → base 100.000, IVA 19.000; familia/tributo congelados IVA/01', async () => {
      useProfile({}, 'RESPONSABLE_IVA', '4711')
      await ok('C1', [{ key: 'IVA19_119K' }], 119000)
      expect(await lines('C1')).toEqual([['IVA_19', 100000, 19000]])
      expect(await sold('C1')).toEqual([expect.objectContaining({ taxCode: 'IVA_19', taxFamily: 'IVA', taxDianCode: '01' })])
    })
    it('caso 2: IVA 5 % incluido 105.000 → base 100.000, IVA 5.000', async () => {
      await ok('C2', [{ key: 'IVA5_105K' }], 105000)
      expect(await lines('C2')).toEqual([['IVA_5', 100000, 5000]])
    })
    it('caso 3: restaurante INC 108.000 (explícito y por default de actividad) → base 100.000, INC 8.000', async () => {
      useProfile({}, 'RESPONSABLE_IVA', '5611')
      await ok('C3', [{ key: 'INC_108K' }, { key: 'NONE_108K' }], 216000)
      expect(await lines('C3')).toEqual([['INC_8', 200000, 16000]])
    })
    it('caso 4: restaurante franquicia → IVA 19 % (119.000 → 100.000 + 19.000), INC 0', async () => {
      useProfile({}, 'RESPONSABLE_IVA', '5611', true)
      await ok('C4', [{ key: 'NONE_119K' }], 119000)
      expect(await lines('C4')).toEqual([['IVA_19', 100000, 19000]])
    })
    it('caso 4b (D-7): franquicia + NO_RESPONSABLE_IVA → NO_GRAVADO 119.000 / 0 (decisión pendiente de contador)', async () => {
      useProfile({}, 'NO_RESPONSABLE_IVA', '5611', true)
      await ok('C4B', [{ key: 'NONE_119K' }], 119000)
      expect(await lines('C4B')).toEqual([['NO_GRAVADO', 119000, 0]])
    })
    it('caso 4c: franquicia NO cambia un producto con INC_8 explícito → sigue cobrando INC (código de producto manda)', async () => {
      useProfile({}, 'RESPONSABLE_IVA', '5611', true)
      await ok('C4C', [{ key: 'INC_108K' }], 108000)
      expect(await lines('C4C')).toEqual([['INC_8', 100000, 8000]])
    })
    it('caso 5: restaurante no responsable de INC (taxDefaultCode NO_GRAVADO) → 100.000, impuesto 0, NO_GRAVADO (no exento)', async () => {
      useProfile({ taxDefaultCode: 'NO_GRAVADO' }, 'NO_RESPONSABLE_IVA', '5611')
      await ok('C5', [{ key: 'NONE_100K' }], 100000)
      expect(await lines('C5')).toEqual([['NO_GRAVADO', 100000, 0]])
    })
    it('RT-03-01 (D-11): caso 5 con categoría CIIU 56 → el NO_GRAVADO explícito de la tienda gana (INC 0)', async () => {
      useProfile({ taxDefaultCode: 'NO_GRAVADO' }, 'NO_RESPONSABLE_IVA', '5611')
      // Precio 11.900 incluido, no responsable de INC (sin declarar → derivado del NO_GRAVADO explícito). Antes: INC_8 11.018,52 / 881,48.
      expect(mockProfile.incResponsible).toBe(false)
      await ok('RT0301', [{ key: 'BEV_REST' }], 11900)
      expect(await lines('RT0301')).toEqual([['NO_GRAVADO', 11900, 0]])
      // D-13: NO_GRAVADO legal (default explícito de la tienda), distinto del sin clasificar.
      expect((await sold('RT0301'))[0].taxSource).toBe('STORE')
    })
    it('RT-03-01 (D-11): mismo escenario declarado responsable de INC en el perfil legal → INC_8 11.018,52 / 881,48', async () => {
      mockProfile = lazy().build({ taxEnabled: true, pricesIncludeTax: true, taxDefaultCode: 'NO_GRAVADO' }, 'NO_RESPONSABLE_IVA', { code: '5611', name: '5611' }, false, true) as never
      await ok('RT0301B', [{ key: 'BEV_REST' }], 11900)
      expect(await lines('RT0301B')).toEqual([['INC_8', 11018.52, 881.48]])
    })
    it('caso 6: carrito mixto 53.200 → INC 800, IVA19 1.900, IVA5 500, excluido y exento en filas propias (base 10.000 c/u)', async () => {
      useProfile({}, 'RESPONSABLE_IVA', '4711')
      await ok('C6', [{ key: 'INC' }, { key: 'IVA19' }, { key: 'IVA5' }, { key: 'EXCL' }, { key: 'EXEN' }], 53200)
      expect(await lines('C6')).toEqual([['INC_8', 10000, 800], ['IVA_19', 10000, 1900], ['IVA_5', 10000, 500], ['IVA_EXCLUIDO', 10000, 0], ['IVA_EXENTO', 10000, 0]])
      expect(Number((await header('C6'))!.taxIncludedTotal)).toBe(3200)
    })
    it('caso 7: caso 6 con descuento global 10 % → 47.880; bases 9.000; INC 720, IVA19 1.710, IVA5 450', async () => {
      await ok('C7', [{ key: 'INC' }, { key: 'IVA19' }, { key: 'IVA5' }, { key: 'EXCL' }, { key: 'EXEN' }], 47880, { discount: { type: 'PERCENT', value: 10 } })
      expect(await lines('C7')).toEqual([['INC_8', 9000, 720], ['IVA_19', 9000, 1710], ['IVA_5', 9000, 450], ['IVA_EXCLUIDO', 9000, 0], ['IVA_EXENTO', 9000, 0]])
      const h = (await header('C7'))!

      expect([Number(h.discountAmount), Number(h.netTotal), Number(h.taxIncludedTotal)]).toEqual([5320, 47880, 2880])
    })
    it('caso 8 (sobre C7 propio): devolver IVA19 → base 9.000, IVA 1.710, monto 10.710', async () => {
      const refund = await refundOne('C7', 'IVA19', 'rt03-c8')

      expect(refund.amountMinor).toBe('1071000')
      expect(await refundTax(refund.id)).toEqual([['IVA_19', 19, '900000', '171000']])
    })
    it('caso 13: misma bebida 11.900 sin taxCode — super (4711) IVA19, restaurante (5611) INC8, categoría vacía → default de tienda', async () => {
      useProfile({}, 'RESPONSABLE_IVA', '4711')
      await ok('C13-MIX', [{ key: 'BEV_SUPER' }, { key: 'BEV_REST' }, { key: 'BEV_EMPTY' }], 35700)
      // super 10.000/1.900; vacía (default tienda 4711 → IVA19) 10.000/1.900; restaurante 11.900/1,08 = 11.018,52 / 881,48
      expect(await lines('C13-MIX')).toEqual([['INC_8', 11018.52, 881.48], ['IVA_19', 20000, 3800]])
      const s = await sold('C13-MIX')

      expect(s.map(r => [r.taxCode, r.eaId == null ? null : 'ea'])).toEqual([['INC_8', 'ea'], ['IVA_19', 'ea'], ['IVA_19', null]])
      useProfile({}, 'RESPONSABLE_IVA', '5611')
      await ok('C13-REST', [{ key: 'BEV_EMPTY' }], 11900)
      expect(await lines('C13-REST')).toEqual([['INC_8', 11018.52, 881.48]])
    })
  })

  describe('incluido/excluido, cantidades, descuentos, extras', () => {
    beforeEach(() => useProfile({}, 'RESPONSABLE_IVA', '4711'))
    it('excluido 10.000 + incluido 11.900 del mismo código → una fila IVA_19 base 20.000 / 3.800; total 23.800; taxAdded 1.900', async () => {
      await ok('M1', [{ key: 'IVA19_EXC' }, { key: 'IVA19' }], 23800)
      expect(await lines('M1')).toEqual([['IVA_19', 20000, 3800]])
      expect(Number((await header('M1'))!.taxAddedTotal)).toBe(1900)
    })
    it('excluido con descuento global 10 % → neto 9.000 + IVA 1.710 = 10.710 (el IVA va sobre la base descontada)', async () => {
      await ok('M2', [{ key: 'IVA19_EXC' }], 10710, { discount: { type: 'PERCENT', value: 10 } })
      expect(await lines('M2')).toEqual([['IVA_19', 9000, 1710]])
    })
    it('cantidades: 7 × 1.000 IVA19 incluido → base 5.882,35 / 1.117,65 (por línea, no por unidad: 840,34×7 = 5.882,38)', async () => {
      await ok('M3', [{ key: 'IVA19_1K', quantity: 7 }], 7000)
      expect(await lines('M3')).toEqual([['IVA_19', 5882.35, 1117.65]])
    })
    it('descuento global por monto 1.000 sobre 11.900 IVA19 → neto 10.900 → base 9.159,66 / 1.740,34', async () => {
      await ok('M4', [{ key: 'IVA19' }], 10900, { discount: { type: 'AMOUNT', value: 1000 } })
      expect(await lines('M4')).toEqual([['IVA_19', 9159.66, 1740.34]])
    })
    it('cortesía (free) de IVA19 + IVA19 pagado → la cortesía no genera base ni impuesto', async () => {
      await ok('M5', [{ key: 'IVA19', free: true }, { key: 'IVA19_1K' }], 1000)
      expect(await lines('M5')).toEqual([['IVA_19', 840.34, 159.66]])
    })
  })

  describe('bolsa (INC_BOLSA 73/unidad 2026)', () => {
    beforeEach(() => useProfile({}, 'RESPONSABLE_IVA', '4711'))
    it('3 bolsas a 100 incluido → base 81, impuesto 219 (73×3), familia congelada INC + tributo 22', async () => {
      await ok('B1', [{ key: 'BAG', quantity: 3 }], 300)
      expect(await lines('B1')).toEqual([['INC_BOLSA', 81, 219]])
      expect(await sold('B1')).toEqual([expect.objectContaining({ taxKind: 'PER_UNIT', taxFamily: 'INC', taxDianCode: '22' })])
    })
    it('2 bolsas precio 0 excluido → total 146 (solo el impuesto)', async () => {
      await ok('B2', [{ key: 'BAG_EXC', quantity: 2 }], 146)
      expect(await lines('B2')).toEqual([['INC_BOLSA', 0, 146]])
    })
    it('IVA19 11.900 + bolsa 100, descuento 10 % → la bolsa conserva 73; el 10 % recae sobre lo descontable (11.927) → 10.807,30', async () => {
      await ok('B3', [{ key: 'IVA19' }, { key: 'BAG' }], 10807.3, { discount: { type: 'PERCENT', value: 10 } })
      // IVA19: 11.900 − 1.190 = 10.710 → 9.000/1.710. Bolsa: 100 − 2,70 = 97,30 → base 24,30 / 73.
      expect(await lines('B3')).toEqual([['INC_BOLSA', 24.3, 73], ['IVA_19', 9000, 1710]])
    })
    it('descuento 100 % con bolsa incluida → solo queda la bolsa 73 (impuesto fijo no descontable)', async () => {
      await ok('B4', [{ key: 'IVA19' }, { key: 'BAG' }], 73, { discount: { type: 'PERCENT', value: 100 } })
      expect(await lines('B4')).toEqual([['INC_BOLSA', 0, 73], ['IVA_19', 0, 0]])
    })
    it('descuento fijo 1.000 con IVA19 + bolsa → la bolsa conserva 73; total 11.000', async () => {
      await ok('B5', [{ key: 'IVA19' }, { key: 'BAG' }], 11000, { discount: { type: 'AMOUNT', value: 1000 } })
      const l = await lines('B5')

      expect(l!.find(r => r[0] === 'INC_BOLSA')![2]).toBe(73)
      expect(l!.reduce((s, r) => s + Math.round(Number(r[1]) * 100) + Math.round(Number(r[2]) * 100), 0)).toBe(1100000)
    })
    it('INC 10.800 + bolsa 100 (restaurante) → INC 800, bolsa 73; total 10.900', async () => {
      useProfile({}, 'RESPONSABLE_IVA', '5611')
      await ok('B6', [{ key: 'INC' }, { key: 'BAG' }], 10900)
      expect(await lines('B6')).toEqual([['INC_8', 10000, 800], ['INC_BOLSA', 27, 73]])
    })
    it('RT-03-02 (D-14): 2 bolsas en cortesía → cliente 0; INC_BOLSA 146 a cargo del comercio', async () => {
      const r = await sell('B7', [{ key: 'BAG', free: true, quantity: 2 }], 0)

      expect(r).toMatchObject({ success: true })
      expect(await lines('B7')).toEqual([['INC_BOLSA', 0, 146]])
      // Pendiente 4: venta de total 0 (solo cortesías) → ¿pago y asiento Dr gasto / Cr 2495?
      const h = await header('B7')
      const book = await db().query(`SELECT a."code", SUM(CAST(l."debitMinor" AS INTEGER) - CAST(l."creditMinor" AS INTEGER)) AS "net"
        FROM "${t()}.journal_entry_lines" l JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId"
        WHERE l."saleId"=:saleId GROUP BY a."code" ORDER BY a."code"`, { replacements: { saleId: h!.stPId }, type: 'SELECT' })

      expect(book.map((r: Record<string, unknown>) => [r.code, Number(r.net)]).filter(([, n]) => n !== 0)).toEqual([['2495', -14600], ['5195', 14600]])
    })
    it('D-14: IVA19 + bolsa en cortesía → cobra 1.000; sale_tax_lines INC_BOLSA 0/73 e IVA 840,34/159,66', async () => {
      await ok('B7B', [{ key: 'BAG', free: true }, { key: 'IVA19_1K' }], 1000)
      expect(await lines('B7B')).toEqual([['INC_BOLSA', 0, 73], ['IVA_19', 840.34, 159.66]])
    })
    it.failing('RT-03-03: bolsa como EXTRA de un producto IVA19 → hereda IVA19; no se causa INC_BOLSA', async () => {
      const r = await sell('B8', [{ key: 'WITH_BAG_EXTRA', extras: bagExtra() }], 12000)

      expect(r).toMatchObject({ success: true })
      expect((await lines('B8'))!.map(x => x[0])).toContain('INC_BOLSA')
    })
    it('RT-03-03 (evidencia): extra "Bolsa" 100 se grava como IVA19 sobre 12.000 → base 10.084,03 / 1.915,97', async () => {
      await ok('B8B', [{ key: 'WITH_BAG_EXTRA', extras: bagExtra() }], 12000)
      expect(await lines('B8B')).toEqual([['IVA_19', 10084.03, 1915.97]])
    })
    it('devolución de 1 bolsa vendida a precio 0 + impuesto excluido (B2) → monto 73, impuesto 73', async () => {
      const refund = await refundOne('B2', 'BAG_EXC', 'rt03-bag-exc').catch((e: Error) => ({ error: e.message }))

      expect(refund).toMatchObject({ amountMinor: '7300' })
      expect(await refundTax((refund as { id: string }).id)).toEqual([['INC_BOLSA', 0, '0', '7300']])
    })
    it('RT-03-07: 3 bolsas con descuento fijo de 1 peso; devolver 1 → el impuesto devuelto es 73 (fijo por unidad)', async () => {
      await ok('B9', [{ key: 'BAG', quantity: 3 }], 299, { discount: { type: 'AMOUNT', value: 1 } })
      expect(await lines('B9')).toEqual([['INC_BOLSA', 80, 219]])
      const refund = await refundOne('B9', 'BAG', 'rt03-b9')

      expect((await refundTax(refund.id))[0][3]).toBe('7300')
    })
    it('RT-03-07: la devolución de 1 de 3 bolsas con descuento → importe 99,66 = base 26,66 + INC 73,00', async () => {
      await ok('B10', [{ key: 'BAG', quantity: 3 }], 299, { discount: { type: 'AMOUNT', value: 1 } })
      const refund = await refundOne('B10', 'BAG', 'rt03-b10')

      expect(refund.amountMinor).toBe('9966')
      expect(await refundTax(refund.id)).toEqual([['INC_BOLSA', 0, '2666', '7300']])
    })
    it('devolución de 1 bolsa de B1 → base 27, impuesto 73', async () => {
      const refund = await refundOne('B1', 'BAG', 'rt03-bag')

      expect(refund.amountMinor).toBe('10000')
      expect(await refundTax(refund.id)).toEqual([['INC_BOLSA', 0, '2700', '7300']])
    })
  })

  describe('sin clasificación (R4.01/R5.09, D-9)', () => {
    it('tienda sin actividad ni default ni régimen → NO_GRAVADO; snapshot idéntico a un NO_GRAVADO legal', async () => {
      useProfile({}, null, null)
      await ok('U1', [{ key: 'NONE_119K' }], 119000)
      expect(await lines('U1')).toEqual([['NO_GRAVADO', 119000, 0]])
      const s = (await sold('U1'))[0]

      expect([s.taxCode, s.taxFamily, s.taxDianCode]).toEqual(['NO_GRAVADO', 'NONE', null])
    })
    it('RT-03-04 (D-13): la línea NO_GRAVADO por falta de clasificación queda marcada taxSource UNCLASSIFIED', async () => {
      const s = (await sold('U1'))[0] as Record<string, unknown>

      expect([s.taxCode, s.taxSource]).toEqual(['NO_GRAVADO', 'UNCLASSIFIED'])
    })
    it('categoría vacía y tienda sin default → NO_GRAVADO', async () => {
      useProfile({}, 'RESPONSABLE_IVA', null)
      await ok('U2', [{ key: 'BEV_EMPTY' }], 11900)
      expect(await lines('U2')).toEqual([['NO_GRAVADO', 11900, 0]])
    })
    it('RT-03-05: taxDefaultCode inválido en StoreSettings ("IVA_16") se ignora en silencio → NO_GRAVADO (fail-open)', async () => {
      useProfile({ taxDefaultCode: 'IVA_16' }, 'RESPONSABLE_IVA', null)
      expect(mockProfile.defaultTaxCode).toBeNull()
      await ok('U3', [{ key: 'NONE_119K' }], 119000)
      expect(await lines('U3')).toEqual([['NO_GRAVADO', 119000, 0]])
    })
    it('código de producto desconocido ("IVA_16") → la venta se rechaza y no persiste nada (fail-safe)', async () => {
      useProfile({}, 'RESPONSABLE_IVA', '4711')
      const r = await sell('U4', [{ key: 'UNKNOWN' }], 10000).catch((e: Error) => ({ success: false, thrown: e.message }))

      expect(r).toMatchObject({ success: false })
      expect(await header('U4')).toBeNull()
    })
    it('código vencido (IVA_5 sin tasa vigente hoy) → la venta se rechaza y no persiste nada', async () => {
      const { catalog } = lazy()
      const original = catalog.IVA_5.rates

      ;(catalog.IVA_5 as { rates: unknown }).rates = [{ rate: 5, validFrom: '2017-01-01', validTo: '2026-11-30' }]
      try {
        const r = await sell('U5', [{ key: 'IVA5' }], 10500).catch((e: Error) => ({ success: false, thrown: e.message }))

        expect(r).toMatchObject({ success: false })
        expect(await header('U5')).toBeNull()
      } finally { (catalog.IVA_5 as { rates: unknown }).rates = original }
    })
  })

  describe('cambio de perfil y devolución histórica', () => {
    it('responsable → no responsable: IVA19 explícito pasa a NO_GRAVADO; la devolución de la venta previa usa su snapshot', async () => {
      useProfile({}, 'RESPONSABLE_IVA', '4711')
      await ok('V1', [{ key: 'IVA19' }], 11900)
      useProfile({}, 'NO_RESPONSABLE_IVA', '4711')
      await ok('V2', [{ key: 'IVA19' }], 11900)
      expect(await lines('V1')).toEqual([['IVA_19', 10000, 1900]])
      expect(await lines('V2')).toEqual([['NO_GRAVADO', 11900, 0]])
      const refund = await refundOne('V1', 'IVA19', 'rt03-v1')

      expect(await refundTax(refund.id)).toEqual([['IVA_19', 19, '1000000', '190000']])
    })
  })

  describe('reporte fiscal sobre las ventas reales', () => {
    it('Σ report.netTax = Σ sale_tax_lines.tax (concluidas) − Σ devoluciones; byActivity cuadra con totals (N18)', async () => {
      const { queryTaxReport, queryTaxReportByActivity } = require('@modules/taxes/infrastructure/tax-report.query')
      const report = await queryTaxReport(db(), t(), STORE, '2026-12-01', '2026-12-01')
      const [st] = await db().query(`SELECT CAST(ROUND(SUM("tax")*100) AS INTEGER) AS "c" FROM ${(await v()).taxLines}`, { type: 'SELECT' as never }) as Array<{ c: number }>
      const [rf] = await db().query(`SELECT COALESCE(SUM("taxAmountMinor"),0) AS "c" FROM "${t()}.sale_refund_items" WHERE "taxCode" IS NOT NULL`, { type: 'SELECT' as never }) as Array<{ c: number }>

      expect(Math.round(report.totals.netTax * 100)).toBe(Number(st.c) - Number(rf.c))
      const bolsa = report.totals.byFamily.find((f: { family: string }) => f.family === 'BOLSA')

      expect(bolsa).toBeDefined()
      const byActivity = await queryTaxReportByActivity(db(), t(), STORE, '2026-12-01', '2026-12-01', async (eaIds: string[]) => new Map(eaIds.map(id => [id, { code: id, name: id }])))
      const sum = byActivity.reduce((s: number, r: { salesTax: number }) => s + Math.round(r.salesTax * 100), 0)

      expect(sum).toBe(Math.round(report.totals.netTax * 100))
      // N18: C13-MIX tiene IVA19 en dos líneas (super con eaId, vacía sin eaId): byActivity las separa desde product_models_sold.
      const iva = byActivity.filter((r: { concept: string, taxCode: string }) => r.concept === 'ACTIVITY' && r.taxCode === 'IVA_19')

      expect(iva.some((r: { eaId: string | null }) => r.eaId != null) && iva.some((r: { eaId: string | null }) => r.eaId == null)).toBe(true)
    })
    it('actividad y sin clasificar por trimestre cuadran con las proyecciones de todo el historial', async () => {
      const q = require('@modules/taxes/infrastructure/tax-report.query')
      const { saleViewsForTenant } = require('@modules/status_order/infrastructure/persistence/sale-history.views')
      // Oracle: the previous SQL over the projections of every quarter, same range and rules.
      const legacy = { ...q.TAX_REPORT_TABLES, views: await saleViewsForTenant(t()) }
      const replacements = { idStore: STORE, concluded: q.TAX_REPORT_CONCLUDED_STATE, ...q.taxReportRange('2026-12-01', '2026-12-01') }
      const norm = (rows: Array<Record<string, unknown>>) => rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) ? Number(v) : v])))
        .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)))
      const expectedActivity = norm(await db().query(q.taxReportActivitySql(t(), legacy), { type: 'SELECT' as never, replacements }) as never)
      const byActivity = await q.queryTaxReportByActivity(db(), t(), STORE, '2026-12-01', '2026-12-01', async (eaIds: string[]) => new Map(eaIds.map(id => [id, { code: id, name: id }])))

      expect(expectedActivity.length).toBeGreaterThan(0)
      const activityTax = expectedActivity.reduce((sum: number, r: Record<string, unknown>) => sum + Math.round(Number(r.tax) * 100), 0)
      const reportedTax = byActivity.filter((r: { concept: string }) => r.concept === 'ACTIVITY').reduce((sum: number, r: { salesTax: number }) => sum + Math.round(r.salesTax * 100), 0)

      expect(reportedTax).toBe(activityTax)
      // Row by row: same groups, bases, taxes and sale counts.
      const views = require('@modules/status_order/infrastructure/persistence/sale-history.views')
      const port = { query: async (sql: string, params?: Record<string, unknown>) => await db().query(sql, { type: 'SELECT' as never, replacements: params ?? {} }), table: (name: string) => `"${t()}.${name}"` }
      const fromMs = Date.parse('2026-12-01T05:00:00.000Z'), toMs = Date.parse('2026-12-02T05:00:00.000Z')
      const parts = await views.salePartitionTables(port, await views.salePartitionKeys(port, { fromMs, toMs }))

      expect(norm(await db().query(q.taxReportActivityPartitionedSql(t(), parts), { type: 'SELECT' as never, replacements: { ...replacements, fromMs, toMs } }) as never)).toEqual(expectedActivity)
      const [expectedUnclassified] = await db().query(q.taxReportUnclassifiedSql(t(), legacy), { type: 'SELECT' as never, replacements }) as Array<{ base: unknown, lineCount: unknown, saleCount: unknown }>
      const unclassified = await q.queryTaxReportUnclassified(db(), t(), STORE, '2026-12-01', '2026-12-01')

      expect(unclassified).toEqual(require('@modules/taxes/domain/tax-report').buildUnclassifiedSummary(expectedUnclassified))
    })
    it('conciliación real 2408/2495 (loadTaxReport) del día: diario vs reporte por concepto', async () => {
      const { loadTaxReport } = require('@modules/taxes/infrastructure/tax-report.query')
      const report = await loadTaxReport(STORE, new Date('2026-12-01T10:00:00-05:00'), new Date('2026-12-01T10:00:00-05:00'))
      const recon = report.reconciliation.lines.map((l: Record<string, unknown>) => [l.concept, l.accountCode, l.reportNetTax, l.ledgerNetTax, l.difference, l.unexplainedDifference])

      // Esperado a mano: IVA = Σ IVA ventas − devoluciones IVA; INC = INC + bolsa − devolución bolsa. Todas cobradas el mismo día → diferencia 0.
      expect(report.reconciliation.balanced).toBe(true)
      expect(recon.every((l: unknown[]) => l[4] === 0)).toBe(true)
    })
    it('formato de sale_refunds.confirmedAt en el camino real (el filtro del reporte compara texto contra ISO Z)', async () => {
      const rows = await db().query(`SELECT "confirmedAt" FROM "${t()}.sale_refunds" WHERE "status"='COMPLETED'`, { type: 'SELECT' as never }) as Array<{ confirmedAt: unknown }>

      expect(rows.length).toBeGreaterThan(0)
      for (const r of rows) expect(String(r.confirmedAt)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
    })
  })
})
