/** @jest-environment node */
import { QueryTypes } from 'sequelize'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Comercio cuyo `sale_refund_items` aún no tiene el reparto fiscal (migración 20261130150000 sin correr): listar y
 * previsualizar devoluciones no fallan y el reparto sale null. Cuando la migración corre después, la devolución de
 * una venta con versión fiscal expone su reparto persistido sin reiniciar el proceso.
 */
const STORE = 'store-refund-tax-schema-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)
const profile = { taxEnabled: false, activity: null, activitySource: null, primaryActivity: null, regime: null, defaultTaxCode: null, pricesIncludeTax: true, deliveryTaxable: true }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))

jest.setTimeout(120_000)

const PRICE = 11900
const TAX = ['taxCode', 'taxRate', 'taxBaseMinor', 'taxAmountMinor']
const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  refunds: require('../main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(cashier).refunds,
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
  migration: require('../infrastructure/db/sequelize/migrations/ddl/20261130150000-refund-tax-split') as typeof import('../infrastructure/db/sequelize/migrations/ddl/20261130150000-refund-tax-split')
})
const context = {
  restaurant: STORE,
  User: { id: cashier.id, restaurant: { idStore: STORE } },
  pubsub: { publish: jest.fn(async () => undefined) }
}

describe('Reparto fiscal de la devolución según el esquema del comercio (SQLite)', () => {
  let sessionId: string
  let cashMethodId: string
  let productId: string
  const db = () => sandbox.db.connect()
  const table = (name: string) => db().getDialect() === 'postgres' ? `"${sandbox.db.tenant}"."${name}"` : `"${sandbox.db.tenant}.${name}"`
  const itemColumns = async () => Object.keys(await db().getQueryInterface().describeTable({ tableName: 'sale_refund_items', schema: sandbox.db.tenant }))
  const one = async (sql: string, replacements: Record<string, unknown>) =>
    (await db().query(sql, { replacements, type: QueryTypes.SELECT }) as Array<Record<string, unknown>>)[0]

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({
      code: 'CAJA-1', name: 'Caja principal', defaultFloat: '100000.00', minimumFloat: '50000.00',
      closingTolerance: '0.00', blindCountRequired: false, active: true
    })
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    sessionId = (await cash.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }],
      source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashMethodId]
    })).id
    const product = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Almuerzo', pCode: 'ALM-1', ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: false, stock: 0,
      taxCode: 'IVA_19', priceIncludesTax: true
    })

    productId = String(product.get('pId'))
    // Estado previo a la migración 20261130150000, antes de la primera lectura de devoluciones.
    for (const column of TAX) await db().query(`ALTER TABLE ${table('sale_refund_items')} DROP COLUMN "${column}"`)
  })
  afterAll(() => sandbox.teardown())

  const sell = async (ref: string, quantity: number) => {
    const total = (PRICE * quantity).toFixed(2)

    return await lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: quantity, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE * quantity,
      paymentInput: { methodId: cashMethodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)
  }
  const taxOf = (item: Record<string, unknown>) => TAX.map(column => item[column])

  it('sin las columnas: listar y previsualizar no fallan y el reparto fiscal sale null', async () => {
    expect(await itemColumns()).not.toEqual(expect.arrayContaining(TAX))
    profile.taxEnabled = false
    expect(await sell('T-1', 3)).toMatchObject({ success: true })
    const line = (await lazy().refunds.preview('T-1')).lines[0]
    // Devolución registrada antes de la migración (crearla hoy exige las columnas): se inserta tal como quedó entonces.
    const sale = await one(`SELECT "saleId" AS "stPId" FROM ${table('sale_index')} WHERE "pCodeRef"=:ref`, { ref: 'T-1' })
    const payment = await one(`SELECT "id" FROM ${table('sale_payments')} WHERE "saleId"=:saleId AND "direction"='COLLECTION'`, { saleId: sale.stPId })

    await db().query(`INSERT INTO ${table('sale_refunds')}
      ("id","idStore","saleId","originalPaymentId","saleReference","cashSessionId","status","scope","amountMinor","reason","requestedBy","requestedAt","idempotencyKey","requestHash")
      VALUES ('refund-old',:store,:saleId,:paymentId,'T-1',:sessionId,'CANCELLED','SELECTED',:amount,'Sobró',:actor,:at,'old-key','hash')`,
    { replacements: { store: STORE, saleId: sale.stPId, paymentId: payment.id, sessionId, amount: PRICE * 100, actor: cashier.id, at: new Date().toISOString() } })
    await db().query(`INSERT INTO ${table('sale_refund_items')} ("id","idStore","refundId","shoppingCartId","quantity","amountMinor","disposition")
      VALUES ('item-old',:store,'refund-old',:line,1,:amount,'NO_STOCK')`, { replacements: { store: STORE, line: line.shoppingCartId, amount: PRICE * 100 } })

    const listed = await lazy().refunds.list('T-1')

    expect(listed).toHaveLength(1)
    expect(listed[0].items).toHaveLength(1)
    expect(listed[0].items[0]).toMatchObject({ id: 'item-old', quantity: 1, amountMinor: String(PRICE * 100) })
    expect(taxOf(listed[0].items[0])).toEqual([null, null, null, null])
    // SQLite lee como literal un identificador entre comillas que no existe: la columna inexistente no falla, deja una
    // clave espuria. El ítem solo trae sus campos, así que la consulta no nombró las columnas que faltan.
    expect(Object.keys(listed[0].items[0]).sort()).toEqual(['amountMinor', 'disposition', 'id', 'idStore', 'quantity', 'refundId', 'shoppingCartId', ...TAX].sort())
    expect((await lazy().refunds.preview('T-1')).lines).toHaveLength(1)
  })

  it('la migración corre después: la venta con versión fiscal devuelve su reparto persistido, sin reiniciar', async () => {
    await lazy().migration.up(db().getQueryInterface(), sandbox.db.tenant)
    expect(await itemColumns()).toEqual(expect.arrayContaining(TAX))
    profile.taxEnabled = true
    expect(await sell('T-2', 2)).toMatchObject({ success: true })
    const line = (await lazy().refunds.preview('T-2')).lines[0]
    const refund = await lazy().refunds.request({ saleReference: 'T-2', scope: 'SELECTED', cashSessionId: sessionId,
      items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'NO_STOCK' }], reason: 'Sobró', idempotencyKey: 't2-a' })

    expect(refund.status).toBe('COMPLETED')

    const listed = await lazy().refunds.list('T-2')

    expect(listed).toHaveLength(1)
    const [item] = listed[0].items

    // IVA 19 % incluido en 11.900: base 10.000 + impuesto 1.900, en centavos.
    expect([item.taxCode, Number(item.taxRate), item.taxBaseMinor, item.taxAmountMinor, item.amountMinor]).toEqual(['IVA_19', 19, '1000000', '190000', '1190000'])
    expect(BigInt(item.taxBaseMinor) + BigInt(item.taxAmountMinor)).toBe(BigInt(item.amountMinor))
    // La devolución anterior a la migración sigue sin reparto.
    expect(taxOf((await lazy().refunds.list('T-1'))[0].items[0])).toEqual([null, null, null, null])
  })
})
