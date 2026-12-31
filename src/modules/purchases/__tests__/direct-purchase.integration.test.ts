/** @jest-environment node */
import { stockNoticesOf } from '../../cash_management/__tests__/support/stock-notices'
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
const STORE = '11000000-0000-4000-8000-000000000001'
const actor = { id: '21000000-0000-4000-8000-000000000001', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120000)
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } } })
const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
let supplierId: string
let productId: string
const product = () => sandbox.db.models.Product.schema(sandbox.db.tenant)
const stock = async () => Number((await product().findByPk(productId)).get('stock'))
const input = () => ({ thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: 'DIR-1', issueDate: '2026-12-01', lines: [{ unitType: 'PRODUCT', unitId: productId, qty: 2, unitPrice: '100', taxCode: 'IVA_19', destination: 'TAXED' }] })

beforeAll(async () => {
  await sandbox.setup()
  const parties = require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers

  supplierId = (await parties.Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Proveedor directo', isSupplier: true, isCustomer: false }, profile: { vatResponsible: true, validFrom: '2026-01-01' } }, context())).thirdParty.id
  productId = String((await product().create({ pName: 'Producto directo', pCode: 'DIR', ProPrice: 1000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
})
afterAll(async () => await sandbox.teardown())
it('recibe, factura y reintenta sin duplicar existencias ni cuentas por pagar', async () => {
  const args = { idempotencyKey: 'direct-test-001', input: input() }
  const first = await purchases().Mutation.registerDirectPurchase(null, args, context())

  expect(first).toMatchObject({ success: true, invoice: { total: '238.00', balance: '238.00' } })
  expect(await stock()).toBe(2)
  const replay = await purchases().Mutation.registerDirectPurchase(null, args, context())

  expect(replay.invoice.id).toBe(first.invoice.id)
  expect(await stock()).toBe(2)
  expect((await purchases().Query.supplierPayables(null, {}, context())).items[0]).toMatchObject({ openInvoices: '238.00', reconciled: true })
})
it('revierte la recepción completa si la factura falla la validación fiscal', async () => {
  const bad = input()

 bad.docNumber = 'DIR-2'; bad.lines[0].taxCode = 'INEXISTENTE'
  expect(await purchases().Mutation.registerDirectPurchase(null, { idempotencyKey: 'direct-test-002', input: bad }, context())).toMatchObject({ success: false, code: 'PURCHASE_LINE_TAX_INVALID' })
  expect(await stock()).toBe(2)
  const good = input()

 good.docNumber = 'DIR-2'
  expect(await purchases().Mutation.registerDirectPurchase(null, { idempotencyKey: 'direct-test-002', input: good }, context())).toMatchObject({ success: true })
  expect(await stock()).toBe(4)
})
it('rechaza contenido diferente con la misma clave', async () => {
  const changed = input()

 changed.docNumber = 'DIFFERENT'
  expect(await purchases().Mutation.registerDirectPurchase(null, { idempotencyKey: 'direct-test-001', input: changed }, context())).toMatchObject({ success: false, code: 'PURCHASE_IDEMPOTENCY_CONFLICT' })
  expect(await stock()).toBe(4)
})

it('filtra compras por proveedor e incorpora IVA descontable separado en impuestos', async () => {
  const { ReportDataService } = require('@modules/reports/infrastructure/data/report-data.service')
  const service = new ReportDataService(sandbox.db.tenant)
  const from = '2026-01-01', to = '2026-12-31'
  const own = await service.build('purchases.list', from, to, 'America/Bogota', { thirdPartyId: [supplierId] })

  expect(own.rows).toHaveLength(2)
  const other = await service.build('purchases.list', from, to, 'America/Bogota', { thirdPartyId: ['other-supplier'] })

  expect(other.rows).toEqual([])
  const taxes = await service.build('financial.taxes', from, to, 'America/Bogota')

  expect(taxes.summary).toContainEqual({ label: 'IVA descontable de compras y gastos (neto de notas crédito y anulaciones)', value: 76 })
})

it('serie diaria exacta y filtro de proveedor en la gráfica', async () => {
  const result = await purchases().Query.purchaseTrend(null, { from: '2026-01-01', to: '2026-12-31', thirdPartyId: supplierId }, context())

  expect(result).toMatchObject({ success: true, total: '476.00' })
  expect(result.items).toHaveLength(365)
  expect(await purchases().Query.purchaseTrend(null, { from: '2026-01-01', to: '2026-12-31', thirdPartyId: 'other' }, context())).toMatchObject({ success: true, total: '0.00' })
  expect(await purchases().Query.purchaseTrend(null, { from: '2025-01-01', to: '2026-12-31' }, context())).toMatchObject({ success: false, code: 'PURCHASE_REPORT_RANGE_INVALID' })
})

it('avisa las existencias al instante al registrar y al devolver al proveedor; un rechazo no avisa', async () => {
  const before = await stock()
  const buy = async (idempotencyKey: string, docNumber: string, taxCode: string) => {
    const line = { ...input(), docNumber }

 line.lines[0].taxCode = taxCode

    return await stockNoticesOf(STORE, async () => await purchases().Mutation.registerDirectPurchase(null, { idempotencyKey, input: line }, context()))
  }
  const registered = await buy('direct-test-rt1', 'DIR-RT', 'IVA_19')

  expect(registered.result.success).toBe(true)
  expect(registered.notices).toEqual([{ unitId: productId, onHand: before + 2, available: before + 2 }])
  const rejected = await buy('direct-test-rt2', 'DIR-RT2', 'INEXISTENTE')

  expect(rejected.result.success).toBe(false)
  expect(rejected.notices).toEqual([])

  // Anular solo libera la factura; la mercancía sale con la devolución al proveedor.
  const { invoice } = registered.result
  const voided = await stockNoticesOf(STORE, async () => await purchases().Mutation.voidSupplierInvoice(null, { id: invoice.id, reason: 'Prueba' }, context()))

  expect(voided.result.success).toBe(true)
  expect(await stock()).toBe(before + 2)
  const returned = await stockNoticesOf(STORE, async () => await purchases().Mutation.returnGoodsToSupplier(null, { idempotencyKey: 'direct-test-rt3', receiptLineId: invoice.lines[0].receiptLineId, qty: 2, reason: 'Prueba' }, context()))

  expect(returned.result).toMatchObject({ code: null, message: null, success: true })
  expect(returned.notices).toEqual([{ unitId: productId, onHand: before, available: before }])
  expect(await stock()).toBe(before)
})
