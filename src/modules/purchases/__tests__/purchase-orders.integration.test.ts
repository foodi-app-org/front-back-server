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
    const byUnits = await purchases().Query.supplierProducts(null, { unitType: 'PRODUCT', unitIds: [productId, otherProductId] }, context())
    expect(byUnits.items.map((row: { unitId: string }) => row.unitId)).toEqual([productId])
    const archived = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: 'Archivado', pCode: 'ARCH', ProPrice: 1000, pState: -1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    expect(await purchases().Mutation.upsertSupplierProduct(null, { input: { thirdPartyId: supplierId, unitType: 'PRODUCT', unitId: archived } }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_UNIT_NOT_FOUND' })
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

  it('busca candidatos activos del comercio por prefijo y código, sin repetir productos entre páginas', async () => {
    const products = sandbox.db.models.Product.schema(sandbox.db.tenant)
    const fixtures = Array.from({ length: 27 }, (_, index) => ({
      pName: index < 26 ? 'Harina blanca' : 'Harina integral',
      pCode: `HAR-${index}`, ProBarCode: `7000100${index}`, pState: 1, idStore: STORE, stock: 0
    }))
    await products.bulkCreate([
      ...fixtures,
      { ...fixtures[0], pName: 'Harina archivada', pCode: 'HAR-ARCHIVED', ProBarCode: '8001', pState: -1 },
      { ...fixtures[0], pName: 'Ñame', pCode: 'NAME', ProBarCode: '8002' },
      { ...fixtures[0], pName: 'ÁRBOL de tomate', pCode: 'ARB-1', ProBarCode: '8003' },
      { ...fixtures[0], pName: 'Árbol de navidad', pCode: 'ARB-2', ProBarCode: '8004' }
    ])
    const find = (args: { search: string, mode?: 'NAME' | 'CODE', after?: string }) =>
      purchases().Query.supplierProductCandidates(null, { thirdPartyId: supplierId, ...args }, context())
    const first = await find({ search: '  haRi  ' })
    expect(first).toMatchObject({ success: true, nextCursor: expect.any(String) })
    expect(first.items).toHaveLength(25)
    const second = await find({ search: 'hari', after: first.nextCursor })
    expect(second.items).toHaveLength(2)
    expect(second.nextCursor).toBeNull()
    const ids = [...first.items, ...second.items].map(item => item.id)
    expect(new Set(ids).size).toBe(27)
    expect((await find({ search: 'har%' })).items).toEqual([])
    expect((await find({ search: 'ña' })).items).toEqual([expect.objectContaining({ name: 'Ñame' })])
    expect((await find({ search: 'ÑA' })).items).toEqual([expect.objectContaining({ name: 'Ñame' })])
    // La ñ no equivale a la n; las tildes sí se ignoran en ambos sentidos.
    expect((await find({ search: 'na' })).items).toEqual([])
    for (const search of ['arbol', 'ÁRBOL', 'árbol de']) {
      expect((await find({ search })).items.map((item: { name: string }) => item.name).sort()).toEqual(['Árbol de navidad', 'ÁRBOL de tomate'].sort())
    }
    expect((await find({ search: ' har-26 ', mode: 'CODE' })).items)
      .toEqual([expect.objectContaining({ name: 'Harina integral', sku: 'HAR-26', linked: false })])
    expect((await find({ search: '700010026', mode: 'CODE' })).items)
      .toEqual([expect.objectContaining({ name: 'Harina integral' })])
    expect(await find({ search: 'hari', after: 'bad' })).toMatchObject({ success: false, items: [] })
    expect(await purchases().Query.supplierProductCandidates(null, { thirdPartyId: 'missing', search: 'hari' }, context()))
      .toMatchObject({ success: false, items: [] })
  })

  it('protege los vínculos existentes ante guardados y reintentos del selector', async () => {
    const input = { thirdPartyId: supplierId, unitType: 'PRODUCT', unitId: otherProductId, createOnly: true }
    const before = await stockOf(otherProductId)
    const [first, retry] = await Promise.all([
      purchases().Mutation.upsertSupplierProduct(null, { input: { ...input, supplierSku: 'ACE-6', conversionFactor: 6, preferred: true } }, context()),
      purchases().Mutation.upsertSupplierProduct(null, { input: { ...input, supplierSku: 'ACE-6', conversionFactor: 6, preferred: true } }, context())
    ])
    expect([first, retry].filter(result => result.success)).toHaveLength(1)
    expect([first, retry].filter(result => !result.success)).toEqual([expect.objectContaining({ code: 'SUPPLIER_PRODUCT_ALREADY_LINKED' })])
    expect(await purchases().Mutation.upsertSupplierProduct(null, { input: { ...input, conversionFactor: 1, preferred: false } }, context()))
      .toMatchObject({ success: false, code: 'SUPPLIER_PRODUCT_ALREADY_LINKED' })
    expect((await purchases().Query.supplierProducts(null, { thirdPartyId: supplierId, unitId: otherProductId }, context())).items)
      .toEqual([expect.objectContaining({ supplierSku: 'ACE-6', conversionFactor: 6, preferred: true })])
    expect((await purchases().Query.supplierProductCandidates(null, { thirdPartyId: supplierId, search: 'Aceite' }, context())).items)
      .toEqual([expect.objectContaining({ id: otherProductId, linked: true })])
    expect(await stockOf(otherProductId)).toBe(before)
  })

  it('el esquema GraphQL de compras se puede analizar', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { parse } = await import('graphql')
    expect(() => parse(readFileSync(join(__dirname, '../interfaces/graphql/purchases.gql'), 'utf8'))).not.toThrow()
  })

  it('pagina y filtra en servidor el catálogo del proveedor y permite corregir vínculos de productos inactivos', async () => {
    const products = sandbox.db.models.Product.schema(sandbox.db.tenant)
    const make = async (pName: string, pCode: string) => String((await products.create({ pName, pCode, ProPrice: 1000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    const base = (await purchases().Query.supplierProducts(null, { thirdPartyId: supplierId }, context())).total as number
    const ids = [await make('Panela redonda', 'PAN-R'), await make('Panela cuadrada', 'PAN-C'), await make('Pan_tajado', 'PAN-T')]
    for (const [index, unitId] of ids.entries()) {
      expect(await purchases().Mutation.upsertSupplierProduct(null, { input: { thirdPartyId: supplierId, unitType: 'PRODUCT', unitId, supplierSku: `PN-${index + 1}`, purchaseUnit: index === 0 ? 'Bulto' : 'Caja', createOnly: true } }, context()))
        .toMatchObject({ success: true })
    }
    const list = (args: Record<string, unknown>) => purchases().Query.supplierProducts(null, { thirdPartyId: supplierId, ...args }, context())
    const all = await list({})
    const total = base + 3
    expect(all).toMatchObject({ success: true, total })
    expect(all.items).toHaveLength(total)
    const first = await list({ limit: total - 1, offset: 0 })
    const second = await list({ limit: total - 1, offset: total - 1 })
    expect(first).toMatchObject({ success: true, total })
    expect(first.items).toHaveLength(total - 1)
    expect(second.items).toHaveLength(1)
    expect(new Set([...first.items, ...second.items].map((row: { id: string }) => row.id)).size).toBe(total)
    const names = async (search: string) => (await list({ search, limit: 25 })).items.map((row: { unitName: string }) => row.unitName).sort()
    expect(await names(' PANELA ')).toEqual(['Panela cuadrada', 'Panela redonda'])
    expect(await list({ search: 'panela', limit: 1 })).toMatchObject({ total: 2 })
    expect(await names('pn-2')).toEqual(['Panela cuadrada'])
    expect(await names('bulto')).toEqual(['Panela redonda'])
    // Los comodines del usuario se buscan como texto.
    expect(await names('pan_')).toEqual(['Pan_tajado'])
    expect(await names('%')).toEqual([])
    for (const args of [{ unitIds: ids }, { limit: 0 }, { limit: 501 }, { offset: -1 }, { unitType: 'PRODUCT', unitIds: Array.from({ length: 501 }, (_, index) => `id-${index}`) }, { search: 'x'.repeat(101) }]) {
      expect(await list(args)).toMatchObject({ success: false, code: 'SUPPLIER_PRODUCT_FILTER_INVALID', items: [], total: 0 })
    }

    await products.update({ pState: 0 }, { where: { pId: ids[0] } })
    expect(await purchases().Mutation.upsertSupplierProduct(null, { input: { thirdPartyId: supplierId, unitType: 'PRODUCT', unitId: ids[0], supplierSku: 'PN-1B', preferred: false } }, context()))
      .toMatchObject({ success: true, supplierProduct: { supplierSku: 'PN-1B', preferred: false } })
    const inactive = await make('Inactivo sin vínculo', 'INA-1')
    await products.update({ pState: 0 }, { where: { pId: inactive } })
    expect(await purchases().Mutation.upsertSupplierProduct(null, { input: { thirdPartyId: supplierId, unitType: 'PRODUCT', unitId: inactive } }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_UNIT_NOT_FOUND' })
  })

  it('rechaza caracteres de control en la búsqueda y en el cursor con un error de negocio', async () => {
    const cursorOf = (name: string, id: string) => Buffer.from(JSON.stringify([name, id])).toString('base64url')
    for (const search of ['ab\u0000cd', 'ab\u0007cd', 'ab\u007fcd']) {
      expect(await purchases().Query.supplierProducts(null, { thirdPartyId: supplierId, search }, context()))
        .toMatchObject({ success: false, code: 'SUPPLIER_PRODUCT_FILTER_INVALID', items: [], total: 0 })
    }
    const find = (args: { search: string, mode?: 'NAME' | 'CODE', after?: string }) =>
      purchases().Query.supplierProductCandidates(null, { thirdPartyId: supplierId, ...args }, context())
    for (const args of [{ search: 'ha\u0000ri' }, { search: 'ha\u001fri' }, { search: 'HAR\u0000-1', mode: 'CODE' as const }]) {
      expect(await find(args)).toMatchObject({ success: false, code: 'PURCHASE_PRODUCT_SEARCH_INVALID', items: [] })
    }
    for (const after of [cursorOf('Hari\u0000na', 'id-1'), cursorOf('Harina', 'id\u0000-1')]) {
      expect(await find({ search: 'hari', after })).toMatchObject({ success: false, code: 'PURCHASE_PRODUCT_CURSOR_INVALID', items: [] })
    }
    // Un cursor bien formado sigue siendo válido.
    expect(await find({ search: 'hari', after: cursorOf('Harina blanca', '') })).toMatchObject({ success: true })
  })

  it('el filtro del catálogo ignora tildes y mayúsculas acentuadas en nombre, referencia y presentación', async () => {
    const products = sandbox.db.models.Product.schema(sandbox.db.tenant)
    const link = async (pName: string, pCode: string, supplierSku: string, purchaseUnit: string) => {
      const unitId = String((await products.create({ pName, pCode, ProPrice: 1000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
      expect(await purchases().Mutation.upsertSupplierProduct(null, { input: { thirdPartyId: supplierId, unitType: 'PRODUCT', unitId, supplierSku, purchaseUnit, createOnly: true } }, context()))
        .toMatchObject({ success: true })
    }
    await link('JABÓN REY', 'JAB-1', 'CÓD-77', 'GALÓN')
    await link('Piña dulce', 'PIN-1', 'FR-1', 'Unidad')
    await link('Pina colada 100%', 'PIN-2', 'FR-2', 'Unidad')
    const names = async (search: string) => (await purchases().Query.supplierProducts(null, { thirdPartyId: supplierId, search, limit: 25 }, context()))
      .items.map((row: { unitName: string }) => row.unitName).sort()
    for (const search of ['jabon', 'jabón', 'JABÓN', 'JABON', 'bón re', 'cod-77', 'CÓD-77', 'galon', 'Galón']) {
      expect(await names(search)).toEqual(['JABÓN REY'])
    }
    // La ñ es una letra propia: no equivale a la n en ningún sentido.
    expect(await names('piña')).toEqual(['Piña dulce'])
    expect(await names('PIÑA')).toEqual(['Piña dulce'])
    expect(await names('pina')).toEqual(['Pina colada 100%'])
    // Los comodines siguen siendo texto tras el plegado.
    expect(await names('jab_n')).toEqual([])
    expect(await names('jab%')).toEqual([])
    expect(await names('100%')).toEqual(['Pina colada 100%'])
  })

  it('el catálogo no incluye vínculos de otro comercio guardados en el mismo esquema', async () => {
    const links = require('../infrastructure/db/sequelize/models/sequelize-purchase-order.models').SequelizeSupplierProductModel.schema(sandbox.db.tenant)
    const before = await purchases().Query.supplierProducts(null, { thirdPartyId: supplierId }, context())
    await links.create({ id: 'foreign-link', idStore: 'other-store', thirdPartyId: supplierId, unitType: 'PRODUCT', unitId: 'foreign-unit', supplierSku: 'FOREIGN-1', conversionFactor: 1, preferred: false })
    expect(await links.count({ where: { id: 'foreign-link' } })).toBe(1)
    for (const args of [{}, { search: 'foreign-1' }, { unitType: 'PRODUCT', unitId: 'foreign-unit' }, { unitType: 'PRODUCT', unitIds: ['foreign-unit'] }]) {
      const result = await purchases().Query.supplierProducts(null, { thirdPartyId: supplierId, ...args }, context())
      expect(result.success).toBe(true)
      expect(result.items.map((row: { id: string }) => row.id)).not.toContain('foreign-link')
      expect(result.total).toBe(result.items.length)
    }
    expect((await purchases().Query.supplierProducts(null, { thirdPartyId: supplierId }, context())).total).toBe(before.total)
    expect((await purchases().Query.supplierProducts(null, { search: 'foreign-1' }, context()))).toMatchObject({ success: true, items: [], total: 0 })
  })

  it('con preferido y fecha idénticos las páginas de una fila siguen el id ascendente sin repetir ni omitir', async () => {
    const links = require('../infrastructure/db/sequelize/models/sequelize-purchase-order.models').SequelizeSupplierProductModel.schema(sandbox.db.tenant)
    const products = sandbox.db.models.Product.schema(sandbox.db.tenant)
    const unitIds: string[] = []
    for (const index of [1, 2, 3]) unitIds.push(String((await products.create({ pName: `Empate ${index}`, pCode: `TIE-${index}`, ProPrice: 1000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId')))
    // El id crece en sentido contrario a la unidad y al orden de inserción: solo el desempate por id da a, b, c.
    const [high, middle, low] = [...unitIds].sort().reverse()
    const row = (id: string, unitId: string) => ({ id, idStore: STORE, thirdPartyId: supplierId, unitType: 'PRODUCT', unitId, conversionFactor: 1, preferred: false })
    for (const values of [row('tie-c', low), row('tie-a', high), row('tie-b', middle)]) await links.create(values)
    const same = new Date('2026-01-15T10:00:00.000Z')
    await links.update({ preferred: false, updatedAt: same }, { where: { id: ['tie-a', 'tie-b', 'tie-c'] }, silent: true })
    const seen: string[] = []
    for (const offset of [0, 1, 2]) {
      const page = await purchases().Query.supplierProducts(null, { thirdPartyId: supplierId, unitType: 'PRODUCT', unitIds, limit: 1, offset }, context())
      expect(page).toMatchObject({ success: true, total: 3 })
      expect(page.items).toHaveLength(1)
      expect(page.items[0]).toMatchObject({ preferred: false, updatedAt: same.toISOString() })
      seen.push(page.items[0].id)
    }
    expect(seen).toEqual(['tie-a', 'tie-b', 'tie-c'])
    expect((await purchases().Query.supplierProducts(null, { thirdPartyId: supplierId, unitType: 'PRODUCT', unitIds, limit: 1, offset: 3 }, context())).items).toEqual([])
  })
})
