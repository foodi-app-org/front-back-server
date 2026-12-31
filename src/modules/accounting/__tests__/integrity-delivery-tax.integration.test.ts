/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import { auditReconcile,EMPTY_AUDIT } from './support/audit-reconciler'

/**
 * Control 5 (ingreso + impuesto = neto de la venta) con impuestos que no salen de la mercancía: el del domicilio propio
 * gravado y el fijo por unidad de una bolsa en cortesía. Mercancía 11.920 y domicilio 5.950 (IVA 950), en pesos.
 */
const STORE = 'store-integrity-dom-it'
const actor = { id: 'owner-integrity-dom', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)
const profile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: true }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))

jest.setTimeout(180_000)

const context = {
  restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) },
  access: { idStore: STORE, isOwner: true, permissions: {} }
}

describe('integridad contable: impuestos fuera de la mercancía — integración SQLite', () => {
  const T = (name: string) => `"${sandbox.db.tenant}.${name}"`
  // SQL plano: el diario no tiene modelo Sequelize y es la única forma de sembrar un descuadre.
  const q = async (sql: string, replacements: Record<string, unknown> = {}) =>
    (await sandbox.db.connect().query(sql, { replacements, type: 'SELECT' as never })) as Array<Record<string, unknown>>
  const audit = async () => await auditReconcile(q, sandbox.db.tenant, STORE)
  let products: Record<'bread' | 'bag', string>
  let transferId: string
  let sessionId: string
  const sell = async (ref: string, lines: Array<{ id: string, free?: boolean }>, total: number, due: number, extra: Record<string, unknown> = {}) => {
    const orders = require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers

    expect(await orders.Mutation.registerSalesStore(null, {
      input: lines.map((line, i) => ({ pId: line.id, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}-${i}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [], ...(line.free ? { free: true } : {}) })),
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: transferId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: total,
      paymentInput: { methodId: transferId, amountApplied: due.toFixed(2), idempotencyKey: `pay-dom-${ref}`, confirmed: true, authorizationReference: `T-${ref}` }, ...extra
    }, context)).toMatchObject({ success: true })

    return String((await q(`SELECT "saleId" AS id FROM ${T('sale_index')} WHERE "pCodeRef" = :ref`, { ref }))[0].id)
  }
  const credited = async (code: string, sale: string) => Number((await q(
    `SELECT SUM(l."creditMinor" - l."debitMinor") AS net FROM ${T('journal_entry_lines')} l JOIN ${T('accounting_accounts')} a ON a."id" = l."accountId" WHERE a."systemKey" = :code AND l."saleId" = :sale`, { code, sale }))[0].net ?? 0) / 100
  /** Mueve `cents` del ingreso de la venta a otra cuenta, comprueba y deshace. */
  const withMisposted = async (sale: string, cents: number, check: () => Promise<void>) => {
    const db = sandbox.db.connect()
    const guards = await q('SELECT "name","sql" FROM sqlite_master WHERE "type"=\'trigger\' AND "sql" LIKE \'%JOURNAL_IMMUTABLE%\'')
    const shift = async (delta: number) => await db.query(`UPDATE ${T('journal_entry_lines')} SET "creditMinor" = "creditMinor" + :delta WHERE "saleId" = :sale AND "creditMinor" > 0
      AND "accountId" = (SELECT m."accountId" FROM ${T('accounting_mappings')} m WHERE m."concept" = 'SALES_REVENUE')`, { replacements: { delta, sale } })

    for (const guard of guards) await db.query(`DROP TRIGGER "${String(guard.name)}"`)
    try { await shift(-cents); await check() } finally { await shift(cents); for (const guard of guards) await db.query(String(guard.sql)) }
  }

  beforeAll(async () => {
    await sandbox.setup()
    const cash = require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actor)
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

    transferId = (await cash.financialMethodReader.findAll(STORE)).find((x: { financialKind: string }) => x.financialKind === 'BANK_TRANSFER').payId
    sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 0 }], source: 'TREASURY', reference: 'Cero', idempotencyKey: 'dom-open-0001', selectedPaymentMethodIds: [transferId] })).id
    const create = async (pName: string, ProPrice: number, taxCode: string) => String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName, pCode: pName, ProPrice, pState: 1, idStore: STORE, manageStock: false, stock: 0, taxCode })).get('pId'))

    products = { bread: await create('Pan', 11920, 'IVA_19'), bag: await create('Bolsa', 100, 'INC_BOLSA') }
  })
  afterAll(async () => { await sandbox.teardown() })

  it('domicilio propio gravado: sin aviso; un descuadre real de la misma venta, aun igual a su IVA, sí avisa', async () => {
    const delivery = require('../../delivery/main/factories/delivery-services.factory').DeliveryServicesTenantFactory(STORE)
    const own = await delivery.createMethod.execute({ code: 'PROPIO', name: 'Propio', mode: 'MERCHANT', defaultFeeMinor: null, allowFeeOverride: true, active: true }, actor.id)
    const sale = await sell('DOM-1', [{ id: products.bread }], 11920, 17870, {
      valueDelivery: 5950, delivery: { methodId: own.id, customerFee: '5950.00', expectedRevision: Number(own.revision) }, expectedCheckoutTotal: '17870.00'
    })

    // Mercancía 11.920 = 10.016,81 + 1.903,19; domicilio 5.950 = 5.000 + 950.
    expect([await credited('SALES_REVENUE', sale), await credited('TAXES_PAYABLE', sale), await credited('DELIVERY_REVENUE', sale)]).toEqual([10016.81, 2853.19, 5000])
    expect(await audit()).toEqual(EMPTY_AUDIT)
    for (const cents of [1, 95000]) {
      await withMisposted(sale, cents, async () => { expect((await audit()).revenueMismatch).toEqual([sale]) })
    }
    expect(await audit()).toEqual(EMPTY_AUDIT)
  })

  it('bolsa en cortesía: su impuesto lo asume el comercio y no es un descuadre', async () => {
    const sale = await sell('BAG-1', [{ id: products.bag, free: true }, { id: products.bread }], 11920, 11920)

    expect((await audit()).revenueMismatch).toEqual([])
    await withMisposted(sale, 1, async () => { expect((await audit()).revenueMismatch).toEqual([sale]) })
  })
})
