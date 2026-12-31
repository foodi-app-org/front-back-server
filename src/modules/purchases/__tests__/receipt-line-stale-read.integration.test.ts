/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * FV-03 (formal/models/purchases/receipt-line-concurrency.tla.ts, invariantes `neverBeyondReceived` y
 * `lineCountersMatchDocuments`): factura y devolución leían la línea de recepción ANTES de bloquear la recepción y
 * validaban y escribían con esa lectura. En PostgreSQL (READ COMMITTED) otra transacción puede confirmar entre la
 * lectura y el bloqueo. SQLite pone en cola las escrituras, así que aquí se reproduce el instante exacto: justo cuando
 * la operación pide el bloqueo de la recepción, la línea cambia como si otra transacción acabara de confirmar.
 */
const STORE = 'store-receipt-stale-read-it'
const actor = { id: 'owner-stale', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const receiptModels = () => require('../infrastructure/db/sequelize/models/sequelize-goods-receipt.models') as typeof import('../infrastructure/db/sequelize/models/sequelize-goods-receipt.models')
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

describe('FV-03: lectura obsoleta de la línea de recepción — integración SQLite', () => {
  let supplierId: string
  const product = () => sandbox.db.models.Product.schema(sandbox.db.tenant)
  const lineModel = () => receiptModels().SequelizeGoodsReceiptLineModel.schema(sandbox.db.tenant)
  const lineOf = async (id: string) => await lineModel().findOne({ attributes: ['qty', 'qtyInvoiced', 'qtyReturned'], where: { id }, raw: true }) as unknown as { qty: number, qtyInvoiced: number, qtyReturned: number }
  const receive = async (code: string) => {
    const unitId = String((await product().create({ pName: code, pCode: code, ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    const receipt = await purchases().Mutation.receiveGoods(null, { idempotencyKey: `rec-${code}-0001`, input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId, qty: 4, unitCost: '100' }] } }, context())

    expect(receipt).toMatchObject({ success: true })

    return String(receipt.receipt.lines[0].id)
  }
  /** Otra transacción confirma un cambio de la línea justo antes de que la operación obtenga el bloqueo de la recepción. */
  const commitBeforeLock = (receiptLineId: string, change: { qtyInvoiced?: number, qtyReturned?: number }) => {
    const { SequelizeGoodsReceiptModel } = receiptModels()
    const original = SequelizeGoodsReceiptModel.findOne
    let fired = false

    return jest.spyOn(SequelizeGoodsReceiptModel, 'findOne').mockImplementation(async function (this: typeof SequelizeGoodsReceiptModel, options?: Record<string, unknown>) {
      if (!fired && options?.lock && options.transaction) {
        fired = true
        await lineModel().update(change, { where: { id: receiptLineId }, transaction: options.transaction as never })
      }

      return await original.call(this, options as never)
    } as never)
  }

  beforeAll(async () => {
    await sandbox.setup()
    supplierId = (await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina', isSupplier: true, isCustomer: false },
      profile: { vatResponsible: true, validFrom: '2026-01-01' }
    }, context())).thirdParty.id
  })
  afterAll(async () => { await sandbox.teardown() })

  it('devolución: valida lo pendiente con la línea leída tras el bloqueo', async () => {
    const receiptLineId = await receive('STALE-RET')
    const spy = commitBeforeLock(receiptLineId, { qtyInvoiced: 3 })
    let result: { success: boolean, code?: string }

    try { result = await purchases().Mutation.returnGoodsToSupplier(null, { idempotencyKey: 'ret-stale-0001', receiptLineId, qty: 2, reason: 'Dañada' }, context()) } finally { spy.mockRestore() }
    expect(spy).toBeDefined()
    expect(result).toMatchObject({ success: false, code: 'PURCHASE_RETURN_EXCEEDS_PENDING' })
    const line = await lineOf(receiptLineId)

    expect(Number(line.qtyInvoiced) + Number(line.qtyReturned)).toBeLessThanOrEqual(Number(line.qty))
  })

  it('factura: valida lo pendiente con las líneas leídas tras el bloqueo', async () => {
    const receiptLineId = await receive('STALE-INV')
    const spy = commitBeforeLock(receiptLineId, { qtyReturned: 3 })
    let result: { success: boolean, code?: string }

    try {
      result = await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'inv-stale-0001', input: {
        thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: 'F-STALE', issueDate: '2026-12-01', lines: [{ receiptLineId, qty: 2, unitPrice: '100', taxCode: 'IVA_19', destination: 'TAXED' }]
      } }, context())
    } finally { spy.mockRestore() }
    expect(result).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_EXCEEDS_RECEIPT' })
    const line = await lineOf(receiptLineId)

    expect(Number(line.qtyInvoiced) + Number(line.qtyReturned)).toBeLessThanOrEqual(Number(line.qty))
  })
})
