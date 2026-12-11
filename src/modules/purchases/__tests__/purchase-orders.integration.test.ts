/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-po-it'
const actor = { id: 'owner-po', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

describe('Órdenes de compra y producto-proveedor — integración SQLite', () => {
  let supplierId: string
  let productId: string
  let otherProductId: string
  const stockOf = async (id: string) => Number((await sandbox.db.models.Product.schema(sandbox.db.tenant).findOne({ attributes: ['stock'], where: { pId: id }, raw: true }) as { stock: number }).stock)
  const journalCount = async () => Number((await sandbox.db.connect().query(
    `SELECT COUNT(*) AS "n" FROM sqlite_master WHERE type='table' AND name = :name`, { replacements: { name: `${sandbox.db.tenant}.journal_entries` }, type: 'SELECT' }) as Array<{ n: number }>)[0].n)

  beforeAll(async () => {
    await sandbox.setup()
    const created = await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina', isSupplier: true, isCustomer: false }
    }, context())
    supplierId = created.thirdParty.id
    const product = (name: string) => sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: name, pCode: name, ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 5 })
    productId = String((await product('Arroz')).get('pId'))
    otherProductId = String((await product('Aceite')).get('pId'))
  })
  afterAll(async () => { await sandbox.teardown() })

  it('crea una OC en borrador con totales estimados exactos; el reintento con la misma clave devuelve la misma OC', async () => {
    const input = { thirdPartyId: supplierId, expectedDate: '2026-12-20', lines: [
      { unitType: 'PRODUCT', unitId: productId, qty: 10, unitPrice: '6000', taxCode: 'IVA_19' },
      { unitType: 'PRODUCT', unitId: otherProductId, qty: 3, unitPrice: '33.33', taxCode: 'IVA_19' }
    ] }
    const first = await purchases().Mutation.createPurchaseOrder(null, { idempotencyKey: 'po-key-0001', input }, context())
    expect(first).toMatchObject({ success: true, order: { number: 1, status: 'DRAFT', subtotal: '60099.99', tax: '11419.00', total: '71518.99' } })
    expect(first.order.lines.map((line: { unitName: string }) => line.unitName)).toEqual(['Arroz', 'Aceite'])
    const retry = await purchases().Mutation.createPurchaseOrder(null, { idempotencyKey: 'po-key-0001', input }, context())
    expect(retry.order.id).toBe(first.order.id)
    const conflict = await purchases().Mutation.createPurchaseOrder(null, { idempotencyKey: 'po-key-0001', input: { ...input, notes: 'otra' } }, context())
    expect(conflict).toMatchObject({ success: false, code: 'PURCHASE_IDEMPOTENCY_CONFLICT' })
  })

  it('la OC aprobada no mueve stock ni contabilidad; no se edita ni se cierra sin recibir; se cancela con motivo', async () => {
    const { items: [order] } = await purchases().Query.purchaseOrders(null, {}, context())
    const stockBefore = await stockOf(productId)
    const journalBefore = await journalCount()
    expect(await purchases().Mutation.approvePurchaseOrder(null, { id: order.id }, context())).toMatchObject({ success: true, order: { status: 'APPROVED', approvedBy: actor.id } })
    expect(await stockOf(productId)).toBe(stockBefore)
    expect(await journalCount()).toBe(journalBefore)
    expect(await purchases().Mutation.updatePurchaseOrder(null, { id: order.id, input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: productId, qty: 1, unitPrice: '1' }] } }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_ORDER_INVALID_STATUS' })
    expect(await purchases().Mutation.closePurchaseOrder(null, { id: order.id, reason: 'x' }, context())).toMatchObject({ success: false, code: 'PURCHASE_ORDER_INVALID_STATUS' })
    expect(await purchases().Mutation.cancelPurchaseOrder(null, { id: order.id, reason: '' }, context())).toMatchObject({ success: false, code: 'PURCHASE_REASON_REQUIRED' })
    expect(await purchases().Mutation.cancelPurchaseOrder(null, { id: order.id, reason: 'Proveedor sin stock' }, context())).toMatchObject({ success: true, order: { status: 'CANCELLED', closeReason: 'Proveedor sin stock' } })
  })

  it('rechaza proveedor archivado, producto inexistente; el consecutivo sigue', async () => {
    const line = { unitType: 'PRODUCT', unitId: productId, qty: 1, unitPrice: '100' }
    expect(await purchases().Mutation.createPurchaseOrder(null, { idempotencyKey: 'po-key-0002', input: { thirdPartyId: supplierId, lines: [{ ...line, unitId: 'nope' }] } }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_UNIT_NOT_FOUND' })
    const ok = await purchases().Mutation.createPurchaseOrder(null, { idempotencyKey: 'po-key-0003', input: { thirdPartyId: supplierId, lines: [line] } }, context())
    expect(ok.order.number).toBe(2)
    await parties().Mutation.archiveThirdParty(null, { id: supplierId }, context())
    expect(await purchases().Mutation.approvePurchaseOrder(null, { id: ok.order.id }, context())).toMatchObject({ success: false, code: 'PURCHASE_SUPPLIER_INACTIVE' })
    await parties().Mutation.restoreThirdParty(null, { id: supplierId }, context())
  })

  it('producto-proveedor: factor entero, un preferido por unidad', async () => {
    const input = { thirdPartyId: supplierId, unitType: 'PRODUCT', unitId: productId, purchaseUnit: 'Bulto x 25', conversionFactor: 25, preferred: true }
    expect(await purchases().Mutation.upsertSupplierProduct(null, { input: { ...input, conversionFactor: 2.5 } }, context())).toMatchObject({ success: false, code: 'PURCHASE_CONVERSION_INVALID' })
    const saved = await purchases().Mutation.upsertSupplierProduct(null, { input }, context())
    expect(saved).toMatchObject({ success: true, supplierProduct: { unitName: 'Arroz', supplierName: 'Distribuidora Andina', conversionFactor: 25, preferred: true, lastCost: null } })
    const again = await purchases().Mutation.upsertSupplierProduct(null, { input: { ...input, supplierSku: 'AR-25' } }, context())
    expect(again.supplierProduct.id).toBe(saved.supplierProduct.id)
    const byUnit = await purchases().Query.supplierProducts(null, { unitType: 'PRODUCT', unitId: productId }, context())
    expect(byUnit.items).toHaveLength(1)
    expect(await purchases().Mutation.removeSupplierProduct(null, { id: saved.supplierProduct.id }, context())).toMatchObject({ success: true })
  })

  it('dos proveedores concurrentes no quedan preferidos para la misma unidad', async () => {
    const other = await parties().Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '900123456', name: 'Segundo proveedor', isSupplier: true, isCustomer: false }, profile: { vatResponsible: true } }, context())
    expect(other.success).toBe(true)
    const input = { unitType: 'PRODUCT', unitId: productId, preferred: true }
    const results = await Promise.all([supplierId, other.thirdParty.id].map(thirdPartyId => purchases().Mutation.upsertSupplierProduct(null, { input: { ...input, thirdPartyId } }, context())))
    expect(results.every(row => row.success)).toBe(true)
    const linked = await purchases().Query.supplierProducts(null, { unitType: 'PRODUCT', unitId: productId }, context())
    expect(linked.items.filter((row: { preferred: boolean }) => row.preferred)).toHaveLength(1)
  })
})
