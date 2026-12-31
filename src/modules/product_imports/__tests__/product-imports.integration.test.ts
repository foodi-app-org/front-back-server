/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-pimp-it'
const OTHER = 'store-pimp-other'
const actor = { id: 'owner-pimp', storeId: STORE }
const OTHER_OWNER = 'owner-pimp-other'
const sandbox = createTenantSandbox(STORE, actor)
// Perfil fiscal fijo (mismo recurso que las pruebas de ventas): IVA 19% por defecto, precios con impuesto incluido.
const mockProfile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: false }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...mockProfile })) }))

jest.setTimeout(300_000)

const imports = () => require('../interfaces/graphql/resolvers/product-imports.resolver').productImportsResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const context = (store: string = STORE, fiscal = false) => ({
  restaurant: store, User: { id: store === STORE ? actor.id : OTHER_OWNER, restaurant: { idStore: store } }, pubsub: { publish: jest.fn(async () => undefined) },
  ...(fiscal ? { access: { idStore: store, isOwner: true, permissions: { settings: ['update'] } } } : {})
})

interface RowView { id: string, rowNumber: number, kind: string, state: string, action: string, stockMode: string, issues: Array<{ level: string, code: string, field: string | null }>, [key: string]: unknown }

describe('Importación masiva de productos (parte 1: borrador) — integración SQLite', () => {
  const tenantOf = (store: string): string => require('@shared/utils/tenant.utils').getTenantName(store)
  const model = (name: string, store: string = STORE) => sandbox.db.models[name].schema(tenantOf(store))
  const mutate = (name: string, args: Record<string, unknown>, ctx = context()) => imports().Mutation[name](null, args, ctx)
  const query = (name: string, args: Record<string, unknown>, ctx = context()) => imports().Query[name](null, args, ctx)
  const rowsOf = async (jobId: string, filter?: Record<string, unknown>, ctx = context()): Promise<RowView[]> => (await query('productImportRows', { jobId, filter, limit: 200 }, ctx)).items
  const rowAt = async (jobId: string, rowNumber: number): Promise<RowView> => (await rowsOf(jobId)).find(row => row.rowNumber === rowNumber) as RowView
  const codes = (row: RowView) => row.issues.map(issue => `${issue.level}:${issue.code}`)
  /** Todo lo que una importación en borrador NO puede tocar. */
  const footprint = async () => {
    const products = await model('Product').findAll({ attributes: ['pId', 'pName', 'pCode', 'ProBarCode', 'ProPrice', 'stock', 'carProId', 'taxCode', 'pState'], order: [['pId', 'ASC']], raw: true })

    return {
      products,
      kardex: await model('StockHistory').count(),
      movements: await model('StockMovement').count(),
      layers: await model('InventoryCostLayer').findAll({ attributes: ['unitId', 'qtyOnHand', 'valueMinor'], order: [['unitId', 'ASC']], raw: true }),
      categories: await model('CategoryProduct').count(),
      supplierLinks: await model('SupplierProduct').count(),
      receipts: await model('GoodsReceipt').count(),
      invoices: await model('SupplierInvoice').count()
    }
  }
  let supplierId: string
  let riceId: string
  let jobId: string
  let before: Awaited<ReturnType<typeof footprint>>
  const FILE = [
    { rowNumber: 2, name: 'Lentejas 500g', barcode: '0001234', category: 'Granos', salePrice: '5.950', unitCost: '3000', quantity: 20 },
    { rowNumber: 3, name: 'Arroz Diana', barcode: '0770100', unitCost: '7000', quantity: 10 },
    { rowNumber: 4, name: 'Aceite premium', sku: 'ace-000002', salePrice: '1.250,50' },
    { rowNumber: 5, name: 'Lentejas repetida', barcode: '0001234', salePrice: '100' },
    { rowNumber: 6, name: 'cafe aguila', salePrice: '16000' },
    { rowNumber: 7, name: 'Leche entera', barcode: '1234', category: 'Lácteos', salePrice: '4760', quantity: 5 },
    { rowNumber: 8, name: 'Sal', salePrice: '1190', taxCode: 'IVA 5%' },
    { rowNumber: 9, name: '', salePrice: 'abc' }
  ]

  beforeAll(async () => {
    await sandbox.setup()
    const created = await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina', isSupplier: true, isCustomer: false }
    }, context())

    supplierId = created.thirdParty.id
    const categories = model('CategoryProduct')
    const grains = String((await categories.create({ pName: 'Granos', idStore: STORE, id: actor.id, pState: 1 })).get('carProId'))

    await categories.create({ pName: '=CMD()', idStore: STORE, id: actor.id, pState: 1 })
    const product = (values: Record<string, unknown>) => model('Product').create({ pState: 1, idStore: STORE, manageStock: true, stock: 0, ...values })

    riceId = String((await product({ pName: 'Arroz Diana', pCode: 'ARR-000001', ProBarCode: '0770100', ProPrice: 11900, stock: 10, carProId: grains })).get('pId'))
    await product({ pName: 'Aceite Girasol', pCode: 'ACE-000002', ProBarCode: '0770200', ProPrice: 20000, stock: 4 })
    await product({ pName: 'Café Águila', pCode: 'CAF-000003', ProPrice: 15000, stock: 2 })
    await product({ pName: 'Panela', pCode: 'PAN-000005', ProBarCode: '0770500', ProPrice: 3000, pState: -1 })
    await model('InventoryCostLayer').create({ idStore: STORE, unitType: 'PRODUCT', unitId: riceId, qtyOnHand: 10, valueMinor: 6_000_000, costSource: 'VALUED', version: 1, updatedAt: new Date() })
    // Segundo comercio, con su propio esquema, para probar el aislamiento.
    await sandbox.db.models.User.schema('public').create({ id: OTHER_OWNER, email: `${OTHER_OWNER}@test.local`, name: OTHER_OWNER })
    await sandbox.db.models.Store.schema('public').create({ idStore: OTHER, id: OTHER_OWNER, storeName: 'Otra tienda', deliveryTimeMinutes: 30, emailStore: 'otra@test.local', storePhone: '3000000001' })
    await (await sandbox.db.umzug.createUmzugMigrator(tenantOf(OTHER))).up()
    before = await footprint()
  })
  afterAll(async () => { await sandbox.teardown() })

  it('createProductImport es idempotente por clave y valida la entrada', async () => {
    const first = await mutate('createProductImport', { idempotencyKey: 'import-key-0001', fileName: ' productos.xlsx ' })

    expect(first).toMatchObject({ success: true, code: null, job: { status: 'PENDING', fileName: 'productos.xlsx', totalRows: 0, processedRows: 0, failedRows: 0, createdBy: actor.id, summary: null, documents: [], report: null } })
    jobId = first.job.id
    const [retry, parallel] = await Promise.all([
      mutate('createProductImport', { idempotencyKey: 'import-key-0001', fileName: 'otro-nombre.xlsx' }),
      mutate('createProductImport', { idempotencyKey: 'import-key-0001', fileName: 'productos.xlsx' })
    ])

    expect([retry.job.id, parallel.job.id]).toEqual([jobId, jobId])
    expect(retry.job.fileName).toBe('productos.xlsx')
    expect(await model('ProductImportJob').count()).toBe(1)
    expect(await mutate('createProductImport', { idempotencyKey: 'corta', fileName: 'a.csv' })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_INPUT_INVALID', job: null })
    expect(await mutate('createProductImport', { idempotencyKey: 'import-key-0002', fileName: '   ' })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_INPUT_INVALID' })
  })

  it('appendProductImportRows: reemplaza por rowNumber y respeta los límites', async () => {
    const appended = await mutate('appendProductImportRows', { jobId, rows: [...FILE.slice(0, 7), { rowNumber: 9, name: 'Se reemplaza', salePrice: '1' }] })

    expect(appended).toMatchObject({ success: true, job: { totalRows: 8, status: 'PENDING', summary: null } })
    expect(await mutate('appendProductImportRows', { jobId, rows: [FILE[7]] })).toMatchObject({ success: true, job: { totalRows: 8 } })
    expect(await rowAt(jobId, 9)).toMatchObject({ name: null, salePrice: null, state: 'NEEDS_DECISION', action: 'SKIP' })
    // Antes de validar los códigos ya quedan como texto, con sus ceros.
    expect(await rowAt(jobId, 2)).toMatchObject({ barcode: '0001234', kind: 'NEW', issues: [], matches: [] })

    const many = Array.from({ length: 501 }, (_, index) => ({ rowNumber: 100 + index, name: `P${index}` }))

    expect(await mutate('appendProductImportRows', { jobId, rows: many })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_TOO_MANY_ROWS' })
    expect(await mutate('appendProductImportRows', { jobId, rows: [] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_ROWS_EMPTY' })
    expect(await mutate('appendProductImportRows', { jobId, rows: [{ rowNumber: 50, name: 'a' }, { rowNumber: 50, name: 'b' }] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_ROW_INVALID' })
    expect(await mutate('appendProductImportRows', { jobId, rows: [{ rowNumber: 0, name: 'a' }] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_ROW_INVALID' })
    expect(await mutate('appendProductImportRows', { jobId: 'nope', rows: [FILE[0]] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_FOUND' })

    // Máximo de filas por trabajo: se baja el tope para no subir 20.000 filas; el lote que lo supera no deja nada.
    const limits = require('../domain/product-import')
    const restore = jest.replaceProperty(limits, 'MAX_ROWS_PER_JOB', 9)

    try {
      expect(await mutate('appendProductImportRows', { jobId, rows: [{ rowNumber: 10, name: 'cabe' }] })).toMatchObject({ success: true, job: { totalRows: 9 } })
      expect(await mutate('appendProductImportRows', { jobId, rows: [{ rowNumber: 11, name: 'no cabe' }, { rowNumber: 12, name: 'tampoco' }] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_TOO_MANY_ROWS' })
    } finally { restore.restore() }
    expect(await model('ProductImportRow').count({ where: { jobId } })).toBe(9)
    // La fila sobrante se reemplaza por una vacía que luego se omite: el archivo de la prueba queda en 8 + 1.
    expect((await query('productImport', { id: jobId })).job.totalRows).toBe(9)
  })

  it('validateProductImport clasifica, decide por defecto y resume con valores exactos, sin escribir en el catálogo', async () => {
    const skip = await rowAt(jobId, 10)

    expect(await mutate('updateProductImportRows', { jobId, patches: [{ id: skip.id, action: 'SKIP' }] })).toMatchObject({ success: true })
    let validated = await mutate('validateProductImport', { jobId })

    expect(validated).toMatchObject({ success: true, job: { status: 'PENDING', totalRows: 9 } })

    const rows = await rowsOf(jobId)

    expect(rows.map(row => [row.rowNumber, row.kind, row.state, row.action, row.stockMode])).toEqual([
      [2, 'NEW', 'READY', 'CREATE', 'OPENING'],
      [3, 'EXISTING', 'NEEDS_DECISION', 'UPDATE', 'NONE'],
      [4, 'EXISTING', 'NEEDS_DECISION', 'UPDATE', 'NONE'],
      [5, 'DUPLICATE_IN_FILE', 'BLOCKED', 'CREATE', 'NONE'],
      [6, 'AMBIGUOUS', 'NEEDS_DECISION', 'SKIP', 'NONE'],
      [7, 'NEW', 'NEEDS_DECISION', 'CREATE', 'NONE'],
      [8, 'NEW', 'BLOCKED', 'CREATE', 'NONE'],
      [9, 'NEW', 'BLOCKED', 'CREATE', 'NONE'],
      [10, 'NEW', 'SKIPPED', 'SKIP', 'NONE']
    ])
    // Reimportar no suma existencias ni descarta precios sin preguntar; cada pregunta se responde para todas sus filas.
    const pendingOf = async (existingDecision: string) => (await rowsOf(jobId, { existingDecision })).map(row => row.rowNumber)

    expect([await pendingOf('ANY'), await pendingOf('STOCK'), await pendingOf('PRICE')]).toEqual([[3, 4], [3], [4]])
    expect(await mutate('confirmProductImport', { jobId })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_HAS_PENDING' })
    await mutate('bulkUpdateProductImportRows', { jobId, patch: { filter: { existingDecision: 'STOCK' }, quantityMode: 'ADD' } })
    expect([await pendingOf('ANY'), await pendingOf('STOCK')]).toEqual([[4], []])
    validated = await mutate('bulkUpdateProductImportRows', { jobId, patch: { filter: { existingDecision: 'PRICE' }, updateFields: [] } })
    expect(await pendingOf('ANY')).toEqual([])
    const view = Object.fromEntries((await rowsOf(jobId)).map(row => [row.rowNumber, row]))

    // «5.950» es cinco mil novecientos cincuenta: el archivo usa coma decimal («1.250,50»).
    expect(view[2]).toMatchObject({
      barcode: '0001234', salePrice: '5950.00', unitCost: '3000.00', quantity: 20, quantityMode: 'ADD', updateFields: [], matchProductId: null, matches: [],
      categoryId: expect.any(String), createCategory: false, currentStock: null, resultingStock: 20, issues: [],
      profit: {
        status: 'OK', taxCode: 'IVA_19', taxLabel: 'IVA 19%', taxRate: '19', priceIncludesTax: true, salePrice: '5950.00', saleBase: '5000.00', taxAmount: '950.00', unitCost: '3000.00',
        valuedUnitCost: '3000.00', grossProfitUnit: '2000.00', marginPercent: '40.00', investment: '60000.00', potentialSale: '119000.00', potentialProfit: '40000.00'
      }
    })
    // Existente: no cambia nada del producto; la entrada promedia con la capa valorada (10 × 6000 + 10 × 7000) / 20.
    expect(view[3]).toMatchObject({
      matchProductId: riceId, updateFields: [], currentStock: 10, resultingStock: 20, issues: [],
      matches: [{ productId: riceId, name: 'Arroz Diana', sku: 'ARR-000001', barcode: '0770100', reason: 'BARCODE', exact: true, stock: 10, salePrice: '11900.00' }],
      profit: expect.objectContaining({ status: 'OK', salePrice: '11900.00', saleBase: '10000.00', taxAmount: '1900.00', valuedUnitCost: '6500.00', grossProfitUnit: '3000.00', marginPercent: '30.00', investment: '70000.00', potentialSale: '119000.00', potentialProfit: '30000.00' })
    })
    expect(view[4]).toMatchObject({ sku: 'ACE-000002', matches: [expect.objectContaining({ reason: 'SKU', exact: true })], profit: expect.objectContaining({ status: 'UNKNOWN', salePrice: '20000.00', unitCost: null, marginPercent: null }) })
    expect(codes(view[4])).toEqual(['WARNING:NO_CHANGES'])
    expect(codes(view[5])).toEqual(['ERROR:DUPLICATE_IN_FILE'])
    expect(view[6].matches).toEqual([expect.objectContaining({ name: 'Café Águila', reason: 'NAME', exact: false })])
    expect(codes(view[6])).toEqual(['WARNING:AMBIGUOUS_MATCH'])
    // «1234» no es «0001234»: los ceros iniciales cuentan.
    expect(view[7]).toMatchObject({ barcode: '1234', kind: 'NEW', categoryId: null })
    expect(codes(view[7])).toEqual(['WARNING:CATEGORY_UNRESOLVED', 'WARNING:COST_REQUIRED'])
    expect(view[8].issues).toEqual([expect.objectContaining({ level: 'ERROR', code: 'TAX_PERMISSION', field: 'taxCode' })])
    expect(codes(view[9]).sort()).toEqual(['ERROR:MONEY_INVALID', 'ERROR:NAME_REQUIRED'])

    expect(validated.job.summary).toEqual({
      totalRows: 9, newRows: 5, existingRows: 2, duplicateRows: 1, ambiguousRows: 1, errorRows: 3, warningRows: 3, decisionRows: 2, skippedRows: 1,
      toCreate: 2, toUpdate: 2, unitsIn: 30, purchases: 0,
      unresolvedCategories: [{ name: 'Lácteos', rows: 1 }], unresolvedSuppliers: [],
      investment: '130000.00', potentialSale: '238000.00', potentialProfit: '70000.00',
      // (2000 × 20 + 3000 × 10) / (5000 × 20 + 10000 × 10) = 70000 / 200000
      weightedMarginPercent: '35.00', lossRows: 0, unknownProfitRows: 3,
      taxDistribution: [{ taxCode: 'IVA_19', label: 'IVA 19%', rows: 4, saleBase: '200000.00', taxAmount: '38000.00' }],
      targetMarginPercent: null,
      fileCategories: [{ name: 'Granos', rows: 1 }, { name: 'Lácteos', rows: 1 }], fileSuppliers: [], categoriesToCreate: 0, supplierLinks: 0
    })
    // Importes de la fila por su cantidad, aunque la entrada espere el costo; por unidad, el impuesto y la base.
    expect(view[7].profit).toMatchObject({ status: 'UNKNOWN', saleBase: '4000.00', taxAmount: '760.00', potentialSale: '23800.00', investment: null, potentialProfit: null })
    expect(await footprint()).toEqual(before)
  })

  it('productImportRows filtra y pagina en el servidor', async () => {
    const page = await query('productImportRows', { jobId, limit: 3, offset: 3 })

    expect(page).toMatchObject({ success: true, total: 9 })
    expect(page.items.map((row: RowView) => row.rowNumber)).toEqual([5, 6, 7])
    const numbers = async (filter: Record<string, unknown>) => (await rowsOf(jobId, filter)).map(row => row.rowNumber)

    expect(await numbers({ kind: 'EXISTING' })).toEqual([3, 4])
    expect(await numbers({ state: 'NEEDS_DECISION' })).toEqual([6, 7])
    expect(await numbers({ issueLevel: 'ERROR' })).toEqual([5, 8, 9])
    expect(await numbers({ issueLevel: 'WARNING' })).toEqual([4, 6, 7])
    expect(await numbers({ profitStatus: 'UNKNOWN' })).toEqual([4, 5, 7, 8, 9])
    expect(await numbers({ category: ' LACTEOS ' })).toEqual([7])
    expect(await numbers({ search: 'LENTEJ' })).toEqual([2, 5])
    expect(await numbers({ search: '0001234' })).toEqual([2, 5])
    expect(await numbers({ search: 'ace-0000' })).toEqual([4])
    // Los comodines del usuario se buscan como texto.
    expect(await numbers({ search: '%' })).toEqual([])
    expect(await numbers({ kind: 'EXISTING', state: 'BLOCKED' })).toEqual([])
    expect(await numbers({ stockMode: 'OPENING' })).toEqual([2, 3])
    expect(await numbers({ stockMode: 'NONE', kind: 'EXISTING' })).toEqual([4])
  })

  it('updateProductImportRows aplica decisiones, revalida las filas y refresca el resumen', async () => {
    const [duplicate, coffee, milk] = await Promise.all([5, 6, 7].map(async number => await rowAt(jobId, number)))
    const patched = await mutate('updateProductImportRows', { jobId, patches: [
      { id: duplicate.id, action: 'SKIP' },
      { id: coffee.id, action: 'CREATE' },
      { id: milk.id, createCategory: true, unitCost: '2.500' }
    ] })

    expect(patched.success).toBe(true)
    expect(await rowAt(jobId, 5)).toMatchObject({ state: 'SKIPPED', action: 'SKIP', kind: 'DUPLICATE_IN_FILE', issues: [] })
    // «Es un producto nuevo» reclasifica la fila ambigua.
    expect(await rowAt(jobId, 6)).toMatchObject({ kind: 'NEW', state: 'READY', action: 'CREATE', matchProductId: null, profit: expect.objectContaining({ status: 'UNKNOWN', saleBase: '13445.38', taxAmount: '2554.62' }) })
    expect(await rowAt(jobId, 7)).toMatchObject({
      state: 'READY', createCategory: true, categoryId: null, unitCost: '2500.00', stockMode: 'OPENING', resultingStock: 5, issues: [],
      profit: expect.objectContaining({ status: 'OK', saleBase: '4000.00', grossProfitUnit: '1500.00', marginPercent: '37.50', investment: '12500.00', potentialSale: '23800.00', potentialProfit: '7500.00' })
    })
    expect(patched.job.summary).toMatchObject({
      newRows: 6, ambiguousRows: 0, duplicateRows: 1, errorRows: 2, decisionRows: 0, skippedRows: 2, toCreate: 3, toUpdate: 2, unitsIn: 35, unresolvedCategories: [],
      investment: '142500.00', potentialSale: '261800.00', potentialProfit: '77500.00',
      // 77500 / (200000 + 4000 × 5) = 35.2272… %
      weightedMarginPercent: '35.23', unknownProfitRows: 2, categoriesToCreate: 1, supplierLinks: 0
    })

    // Elegir un producto del catálogo en vez de «es nuevo».
    const rice = await rowAt(jobId, 3)

    await mutate('updateProductImportRows', { jobId, patches: [{ id: coffee.id, matchProductId: rice.matchProductId }] })
    expect(await rowAt(jobId, 6)).toMatchObject({ kind: 'EXISTING', action: 'UPDATE', matchProductId: riceId, currentStock: 10 })
    await mutate('updateProductImportRows', { jobId, patches: [{ id: coffee.id, action: 'CREATE' }] })
    expect(await rowAt(jobId, 6)).toMatchObject({ kind: 'NEW', action: 'CREATE', matchProductId: null })
    // No se puede crear un duplicado de código.
    await mutate('updateProductImportRows', { jobId, patches: [{ id: rice.id, action: 'CREATE' }] })
    expect(await rowAt(jobId, 3)).toMatchObject({ kind: 'EXISTING', state: 'BLOCKED', issues: [expect.objectContaining({ level: 'ERROR', code: 'CODE_TAKEN' })] })
    await mutate('updateProductImportRows', { jobId, patches: [{ id: rice.id, action: 'UPDATE' }] })
    expect(await rowAt(jobId, 3)).toMatchObject({ state: 'READY', action: 'UPDATE', stockMode: 'OPENING' })

    // Cambiar un código recalcula los repetidos de todo el archivo.
    const lentils = await rowAt(jobId, 2)

    await mutate('updateProductImportRows', { jobId, patches: [{ id: duplicate.id, action: 'CREATE' }, { id: lentils.id, barcode: '0009999' }] })
    expect(await rowAt(jobId, 5)).toMatchObject({ kind: 'NEW', state: 'READY', action: 'CREATE' })
    await mutate('updateProductImportRows', { jobId, patches: [{ id: lentils.id, barcode: '0001234' }, { id: duplicate.id, action: 'SKIP' }] })
    expect(await rowAt(jobId, 5)).toMatchObject({ kind: 'DUPLICATE_IN_FILE', state: 'SKIPPED' })

    expect(await mutate('updateProductImportRows', { jobId, patches: [{ id: 'nope', action: 'SKIP' }] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_ROW_NOT_FOUND' })
    expect(await mutate('updateProductImportRows', { jobId, patches: [] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_PATCH_INVALID' })
    expect(await mutate('updateProductImportRows', { jobId, patches: [{ id: rice.id, clearFields: ['kind'] }] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_PATCH_INVALID' })
    expect(await mutate('updateProductImportRows', { jobId, patches: [{ id: rice.id, adjustReason: 'x'.repeat(501) }] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_PATCH_INVALID' })
  })

  it('cantidad SET: igual no mueve, menor fija ADJUST y espera el motivo, mayor entra por la diferencia; clearFields vacía datos', async () => {
    const rice = await rowAt(jobId, 3)
    const set = async (patch: Record<string, unknown>) => {
      const result = await mutate('updateProductImportRows', { jobId, patches: [{ id: rice.id, ...patch }] })

      expect(result.success).toBe(true)

      return { row: await rowAt(jobId, 3), summary: result.job.summary }
    }

    expect((await set({ quantityMode: 'SET' })).row).toMatchObject({ quantityMode: 'SET', stockMode: 'NONE', resultingStock: 10, state: 'READY' })
    const lower = await set({ quantity: 4 })

    expect(lower.row).toMatchObject({ stockMode: 'ADJUST', state: 'NEEDS_DECISION', resultingStock: 4, adjustReason: null })
    expect(codes(lower.row)).toEqual(['WARNING:ADJUST_REASON_REQUIRED'])
    expect(lower.summary).toMatchObject({ decisionRows: 1, unitsIn: 25 })
    expect((await set({ adjustReason: ' Conteo físico ' })).row).toMatchObject({ stockMode: 'ADJUST', state: 'READY', adjustReason: 'Conteo físico', resultingStock: 4, issues: [] })
    const higher = await set({ quantity: 13 })

    expect(higher.row).toMatchObject({ stockMode: 'OPENING', state: 'READY', resultingStock: 13, adjustReason: null, profit: expect.objectContaining({ investment: '21000.00', valuedUnitCost: '6230.77' }) })
    // Un texto vacío o clearFields dejan el dato en null: sin costo, la entrada espera decisión.
    expect((await set({ unitCost: '' })).row).toMatchObject({ unitCost: null, stockMode: 'NONE', state: 'NEEDS_DECISION' })
    expect((await set({ clearFields: ['quantity', 'adjustReason'] })).row).toMatchObject({ quantity: null, stockMode: 'NONE', state: 'READY', resultingStock: 10 })
    const restored = await set({ quantity: 10, unitCost: '7000', quantityMode: 'ADD' })

    expect(restored.row).toMatchObject({ stockMode: 'OPENING', resultingStock: 20, state: 'READY' })
    expect(restored.summary).toMatchObject({ unitsIn: 35, investment: '142500.00', weightedMarginPercent: '35.23' })
  })

  it('bulkUpdateProductImportRows decide sobre todas las filas del filtro y recalcula', async () => {
    const none = await mutate('bulkUpdateProductImportRows', { jobId, patch: { filter: { kind: 'EXISTING' }, stockMode: 'NONE' } })

    expect(none.success).toBe(true)
    expect((await rowsOf(jobId, { kind: 'EXISTING' })).map(row => [row.rowNumber, row.stockMode, row.resultingStock])).toEqual([[3, 'NONE', 10], [4, 'NONE', 4]])
    expect(none.job.summary).toMatchObject({ unitsIn: 25, investment: '72500.00', potentialSale: '142800.00', potentialProfit: '47500.00', weightedMarginPercent: '39.58' })
    expect((await rowAt(jobId, 2)).stockMode).toBe('OPENING')
    const back = await mutate('bulkUpdateProductImportRows', { jobId, patch: { filter: { kind: 'EXISTING' }, stockMode: 'OPENING' } })

    // La fila 4 no trae cantidad: pedirle una entrada es un error solo de esa fila.
    expect(codes(await rowAt(jobId, 4))).toEqual(['ERROR:QUANTITY_REQUIRED'])
    expect(back.job.summary).toMatchObject({ unitsIn: 35, errorRows: 3, toUpdate: 1 })
    const one = await rowAt(jobId, 4)

    await mutate('updateProductImportRows', { jobId, patches: [{ id: one.id, stockMode: 'NONE' }] })
    expect(await mutate('bulkUpdateProductImportRows', { jobId, patch: { filter: {}, adjustReason: 'x'.repeat(501) } })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_PATCH_INVALID' })
    expect((await query('productImport', { id: jobId })).job.summary).toMatchObject({ unitsIn: 35, errorRows: 2, toUpdate: 2, investment: '142500.00' })

    // Una clave de factura puesta en bloque sobre filas que no son compra se ignora (no es error).
    const keyed = await mutate('bulkUpdateProductImportRows', { jobId, patch: { filter: {}, documentKey: 'NO-EXISTE' } })

    expect(keyed.job.summary).toMatchObject({ errorRows: 2, purchases: 0, unitsIn: 35 })
    expect((await rowsOf(jobId)).map(row => row.documentKey)).toEqual(Array.from({ length: 9 }, () => null))
    // Categoría y proveedor en bloque, con el mismo clearFields del patch por fila.
    const moved = await mutate('bulkUpdateProductImportRows', { jobId, patch: { filter: { category: 'lacteos' }, category: 'Granos' } })

    expect(await rowAt(jobId, 7)).toMatchObject({ category: 'Granos', categoryId: expect.any(String), createCategory: false, state: 'READY' })
    expect(moved.job.summary).toMatchObject({ categoriesToCreate: 0, fileCategories: [{ name: 'Granos', rows: 2 }] })
    await mutate('bulkUpdateProductImportRows', { jobId, patch: { filter: { search: 'leche' }, category: 'Lácteos' } })
    expect(await rowAt(jobId, 7)).toMatchObject({ category: 'Lácteos', categoryId: null, createCategory: true, state: 'READY' })
    const supplied = await mutate('bulkUpdateProductImportRows', { jobId, patch: { filter: { kind: 'NEW' }, supplier: 'Distribuidora Andina' } })

    expect(supplied.job.summary).toMatchObject({ supplierLinks: 3, fileSuppliers: [{ name: 'Distribuidora Andina', rows: 6 }], unresolvedSuppliers: [] })
    const unknown = await mutate('bulkUpdateProductImportRows', { jobId, patch: { filter: { kind: 'NEW' }, supplier: 'Nadie SAS', linkSupplier: true } })

    // Proveedor sin resolver y necesario: las filas esperan decisión, no quedan bloqueadas.
    expect(unknown.job.summary).toMatchObject({ errorRows: 2, decisionRows: 3, supplierLinks: 0, unresolvedSuppliers: [{ name: 'Nadie SAS', rows: 5 }] })
    expect(await rowAt(jobId, 2)).toMatchObject({ state: 'NEEDS_DECISION', issues: [expect.objectContaining({ level: 'WARNING', code: 'SUPPLIER_UNRESOLVED' })] })
    const cleared = await mutate('bulkUpdateProductImportRows', { jobId, patch: { filter: {}, linkSupplier: false, clearFields: ['supplier', 'documentKey'] } })

    expect(cleared.job.summary).toMatchObject({ supplierLinks: 0, fileSuppliers: [], unresolvedSuppliers: [], decisionRows: 0, unitsIn: 35, investment: '142500.00', categoriesToCreate: 1 })
    expect(await mutate('bulkUpdateProductImportRows', { jobId, patch: { filter: {}, clearFields: ['state'] } })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_PATCH_INVALID' })
  })

  it('permiso fiscal: quien puede fijar impuestos valida la fila con impuesto; sin permiso solo se bloquea esa fila', async () => {
    const allowed = await mutate('validateProductImport', { jobId }, context(STORE, true))

    expect(allowed.success).toBe(true)
    expect(await rowAt(jobId, 8)).toMatchObject({ state: 'READY', taxCode: 'IVA_5', issues: [], profit: expect.objectContaining({ taxCode: 'IVA_5', saleBase: '1133.33', taxAmount: '56.67' }) })
    expect(allowed.job.summary.taxDistribution.map((bucket: { taxCode: string, rows: number }) => [bucket.taxCode, bucket.rows])).toEqual([['IVA_19', 5], ['IVA_5', 1]])
    const denied = await mutate('validateProductImport', { jobId })

    expect(await rowAt(jobId, 8)).toMatchObject({ state: 'BLOCKED', issues: [expect.objectContaining({ code: 'TAX_PERMISSION' })] })
    expect(denied.job.summary).toMatchObject({ errorRows: 2, toCreate: 3, unitsIn: 35 })
  })

  it('margen objetivo por comercio: se guarda en la configuración, sin valor por defecto', async () => {
    expect(await mutate('setProductImportTargetMargin', { percent: '101' })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_MARGIN_INVALID' })
    expect(await mutate('setProductImportTargetMargin', { percent: '38,5' })).toMatchObject({ success: true, job: null })
    const withTarget = await mutate('validateProductImport', { jobId })

    expect(withTarget.job.summary).toMatchObject({ targetMarginPercent: '38.50' })
    // Lentejas 40 % OK; arroz 30 % y leche 37,5 % quedan por debajo del objetivo.
    expect((await rowsOf(jobId, { profitStatus: 'BELOW_TARGET' })).map(row => row.rowNumber)).toEqual([3, 7])
    expect((await rowsOf(jobId, { profitStatus: 'OK' })).map(row => row.rowNumber)).toEqual([2])
    expect(await mutate('setProductImportTargetMargin', { percent: null })).toMatchObject({ success: true })
    expect((await mutate('validateProductImport', { jobId })).job.summary).toMatchObject({ targetMarginPercent: null })
    expect((await rowsOf(jobId, { profitStatus: 'BELOW_TARGET' }))).toEqual([])
  })

  it('setProductImportDocuments: la compra exige proveedor, costo y la factura de ese proveedor', async () => {
    const lentils = await rowAt(jobId, 2)

    await mutate('updateProductImportRows', { jobId, patches: [{ id: lentils.id, stockMode: 'PURCHASE', documentKey: 'F-1', purchaseTaxCode: 'IVA 19%' }] })
    expect(codes(await rowAt(jobId, 2)).sort()).toEqual(['WARNING:PURCHASE_DOCUMENT_UNKNOWN', 'WARNING:SUPPLIER_UNRESOLVED'])
    const document = { key: 'F-1', supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: '1001', issueDate: '2026-12-01', dueDate: '2026-12-31' }

    for (const bad of [{ ...document, issueDate: '2026-02-30' }, { ...document, dueDate: '2026-11-30' }, { ...document, docKind: 'RECIBO' }, { ...document, supplierId: 'nope' }, { ...document, docNumber: '' }, { ...document, key: 'k'.repeat(121) }]) {
      expect(await mutate('setProductImportDocuments', { jobId, documents: [bad] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_DOCUMENT_INVALID' })
    }
    expect(await mutate('setProductImportDocuments', { jobId, documents: [document, document] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_DOCUMENT_INVALID' })
    const saved = await mutate('setProductImportDocuments', { jobId, documents: [document] })

    expect(saved).toMatchObject({ success: true, job: { documents: [{ ...document, supplierName: 'Distribuidora Andina' }] } })
    // Guardar la factura revalida las filas de compra: falta el proveedor y el de la factura no puede cobrar IVA.
    expect(await rowAt(jobId, 2)).toMatchObject({ state: 'NEEDS_DECISION', stockMode: 'PURCHASE' })
    expect(codes(await rowAt(jobId, 2)).sort()).toEqual(['WARNING:PURCHASE_TAX_INVALID', 'WARNING:SUPPLIER_UNRESOLVED'])
    const longKey = { ...document, key: `${supplierId}:FE1001`.padEnd(120, '0') }

    expect(await mutate('setProductImportDocuments', { jobId, documents: [document, longKey] })).toMatchObject({ success: true })
    expect(await mutate('setProductImportDocuments', { jobId, documents: [document] })).toMatchObject({ success: true })
    // La decisión en bloque anterior dejó «no vincular»; aquí se pide vincular de forma explícita.
    let linked = await mutate('updateProductImportRows', { jobId, patches: [{ id: lentils.id, supplierId, linkSupplier: true }] })

    // El proveedor no es responsable de IVA: se avisa aquí, donde se corrige, y no solo al confirmar.
    expect(await rowAt(jobId, 2)).toMatchObject({ state: 'NEEDS_DECISION', issues: [{ level: 'WARNING', code: 'PURCHASE_TAX_INVALID', field: 'purchaseTaxCode', message: expect.stringContaining('no es responsable de IVA') }] })
    linked = await mutate('updateProductImportRows', { jobId, patches: [{ id: lentils.id, purchaseTaxCode: 'Excluido de IVA' }] })
    expect(await rowAt(jobId, 2)).toMatchObject({ state: 'READY', stockMode: 'PURCHASE', documentKey: 'F-1', supplierId, linkSupplier: true, issues: [] })
    expect(linked.job.summary).toMatchObject({ purchases: 1, unitsIn: 35, supplierLinks: 1 })
    expect(await footprint()).toEqual(before)
  })

  it('aislamiento: el trabajo de un comercio no existe para otro', async () => {
    const other = context(OTHER)
    const row = await rowAt(jobId, 2)

    expect(await query('productImport', { id: jobId }, other)).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_FOUND', job: null })
    expect(await query('productImportRows', { jobId }, other)).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_FOUND', items: [], total: 0 })
    expect(await query('productImports', {}, other)).toMatchObject({ success: true, items: [], total: 0 })
    for (const [name, args] of [
      ['appendProductImportRows', { jobId, rows: [FILE[0]] }], ['validateProductImport', { jobId }], ['discardProductImport', { jobId }],
      ['updateProductImportRows', { jobId, patches: [{ id: row.id, action: 'SKIP' }] }], ['bulkUpdateProductImportRows', { jobId, patch: { filter: {}, action: 'SKIP' } }],
      ['setProductImportDocuments', { jobId, documents: [] }]
    ] as Array<[string, Record<string, unknown>]>) {
      expect(await mutate(name, args, other)).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_FOUND' })
    }
    // La misma clave en otro comercio crea SU trabajo, no devuelve el ajeno.
    const theirs = await mutate('createProductImport', { idempotencyKey: 'import-key-0001', fileName: 'suyo.csv' }, other)

    expect(theirs.job.id).not.toBe(jobId)
    expect(await query('productImport', { id: theirs.job.id })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_FOUND' })
    expect((await rowAt(jobId, 2)).state).toBe('READY')
  })

  it('un trabajo validándose no admite cambios; una validación abandonada se retoma', async () => {
    const jobs = model('ProductImportJob')

    await jobs.update({ status: 'VALIDATING', updatedAt: new Date() }, { where: { id: jobId } })
    const row = await rowAt(jobId, 2)

    expect(await mutate('validateProductImport', { jobId })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_BUSY' })
    expect(await mutate('appendProductImportRows', { jobId, rows: [FILE[0]] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_BUSY' })
    expect(await mutate('updateProductImportRows', { jobId, patches: [{ id: row.id, action: 'SKIP' }] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_BUSY' })
    expect(await mutate('discardProductImport', { jobId })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_BUSY' })
    // Diez minutos después sin avance, la validación se considera abandonada.
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60_000)

    try {
      expect(await mutate('validateProductImport', { jobId })).toMatchObject({ success: true, job: { status: 'PENDING' } })
    } finally { clock.mockRestore() }
  })

  it('historial y descarte; cancelar o reintentar un borrador no aplica', async () => {
    const draft = await mutate('createProductImport', { idempotencyKey: 'import-key-0003', fileName: 'borrador.csv' })

    await mutate('appendProductImportRows', { jobId: draft.job.id, rows: FILE.slice(0, 3) })
    const history = await query('productImports', { limit: 1 })

    expect(history).toMatchObject({ success: true, total: 2 })
    expect(history.items).toHaveLength(1)
    expect(history.items[0]).toMatchObject({ id: draft.job.id, fileName: 'borrador.csv', totalRows: 3 })

    const discarded = await mutate('discardProductImport', { jobId: draft.job.id })

    expect(discarded).toMatchObject({ success: true, job: { status: 'CANCELLED', finishedAt: expect.any(String) } })
    expect(await model('ProductImportRow').count({ where: { jobId: draft.job.id } })).toBe(0)
    expect(await mutate('appendProductImportRows', { jobId: draft.job.id, rows: [FILE[0]] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_EDITABLE' })
    expect(await mutate('validateProductImport', { jobId: draft.job.id })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_EDITABLE' })
    expect(await mutate('discardProductImport', { jobId: draft.job.id })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_EDITABLE' })
    // La misma clave devuelve el trabajo con su estado real: el cliente crea otro con otra clave.
    expect(await mutate('createProductImport', { idempotencyKey: 'import-key-0003', fileName: 'borrador.csv' })).toMatchObject({ success: true, job: { id: draft.job.id, status: 'CANCELLED' } })

    // Operaciones de la parte 2 sobre un trabajo que no admite la operación: error de negocio, nada cambia.
    expect(await mutate('cancelProductImport', { jobId })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_CANCELLABLE', job: null })
    expect(await mutate('retryProductImport', { jobId })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_RETRYABLE', job: null })
    expect(await mutate('confirmProductImport', { jobId: draft.job.id })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_EDITABLE', job: null })
    expect(() => imports().Subscription.productImportProgress.subscribe()).toThrow('conexión en tiempo real')
    expect(await footprint()).toEqual(before)
  })

  it('plantilla: XLSX con las opciones vigentes del comercio, código de barras como texto y sin fórmulas inyectadas; CSV con BOM', async () => {
    const XLSX = await import('xlsx')
    const file = await query('productImportTemplate', { format: 'XLSX' })

    expect(file).toMatchObject({ success: true, fileName: 'plantilla-productos.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const book = XLSX.read(Buffer.from(file.contentBase64, 'base64'), { type: 'buffer', cellNF: true, cellFormula: true })

    expect(book.SheetNames).toEqual(['Productos', 'Opciones', 'Instrucciones'])
    // Listas desplegables de categoría, proveedor e impuesto: validaciones de lista que admiten valores nuevos, en la
    // posición que exige el esquema de la hoja (después de los datos y antes de `ignoredErrors`).
    const zip = XLSX.CFB.read(Buffer.from(file.contentBase64, 'base64'), { type: 'buffer' })
    const sheetXml = Buffer.from(XLSX.CFB.find(zip, '/xl/worksheets/sheet1.xml')?.content as Uint8Array).toString('utf8')
    const listed = [...sheetXml.matchAll(/<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="0" sqref="([A-Z]+2:[A-Z]+\d+)"><formula1>([^<]+)<\/formula1>/g)].map(match => [match[1], match[2]])
    const lastCategory = 1 + await model('CategoryProduct').count()

    expect(listed.slice(0, 2)).toEqual([['D2:D2001', ['Opciones!', 'A', '2:', 'A', String(lastCategory)].join('$')], ['H2:H2001', ['Opciones!', 'B', '2:', 'B', '2'].join('$')]])
    expect(listed[2][0]).toBe('J2:J2001')
    expect(listed[2][1].startsWith(['Opciones!', 'C', '2:', 'C', ''].join('$'))).toBe(true)
    // D-01: la columna «IVA de compra» (K) usa la misma lista de impuestos.
    expect(listed[3]).toEqual(['K2:K2001', listed[2][1]])
    expect(listed).toHaveLength(4)
    expect(sheetXml.indexOf('</sheetData>')).toBeLessThan(sheetXml.indexOf('<dataValidations count="4">'))
    expect(sheetXml.indexOf('<dataValidations count="4">')).toBeLessThan(sheetXml.includes('<ignoredErrors') ? sheetXml.indexOf('<ignoredErrors') : sheetXml.indexOf('</worksheet>'))
    const grid =(name: string) => XLSX.utils.sheet_to_json<string[]>(book.Sheets[name], { header: 1, defval: '', blankrows: false })
    const [headers, ...sampleRows] = grid('Productos')

    expect(headers).toEqual(['Nombre *', 'Código de barras', 'Código interno (SKU)', 'Categoría', 'Precio de venta', 'Costo', 'Cantidad', 'Proveedor', 'Referencia del proveedor', 'Impuesto', 'IVA de compra', 'Costo incluye IVA', 'Preparado o comprado'])
    // La hoja que se importa no trae ejemplo (entraría como producto); está en «Instrucciones».
    expect(sampleRows.flat().filter(Boolean)).toEqual([])
    expect(grid('Instrucciones').map(row => row[2]).filter(Boolean)).toEqual(['Ejemplo', 'Gaseosa cola 400 ml', '7701234567890', '\'=CMD()', '3500', '2100', '24', 'Distribuidora Andina', 'Comprado'])
    // La columna de código de barras va como texto en las filas por llenar.
    for (const address of ['B2', 'B3', 'B500', 'B2001']) expect(book.Sheets.Productos[address]).toMatchObject({ t: 's', z: '@' })
    const options = grid('Opciones')

    expect(options[0]).toEqual(['Categorías', 'Proveedores', 'Impuestos'])
    // Categorías del comercio (las sembradas y las de la prueba); la que parece fórmula sale neutralizada.
    const categoryNames = options.slice(1).map(row => row[0]).filter(Boolean)

    expect(categoryNames).toEqual(expect.arrayContaining(['\'=CMD()', 'Granos']))
    expect(categoryNames).not.toContain('=CMD()')
    expect(categoryNames).toHaveLength(await model('CategoryProduct').count())
    expect(options.slice(1).map(row => row[1]).filter(Boolean)).toEqual(['Distribuidora Andina'])
    expect(options.slice(1).map(row => row[2]).filter(Boolean)).toEqual(expect.arrayContaining(['IVA 19%', 'IVA 5%', 'Impuesto al consumo 8%', 'No gravado']))
    // Ningún valor del comercio queda como fórmula ni empieza por un carácter que la hoja ejecute.
    const cells = book.SheetNames.flatMap(name => Object.entries(book.Sheets[name]).filter(([address]) => !address.startsWith('!')).map(([, cell]) => cell as { v?: unknown, f?: string }))

    expect(cells.some(cell => cell.f !== undefined)).toBe(false)
    expect(cells.filter(cell => typeof cell.v === 'string' && /^[=+\-@]/.test(cell.v))).toEqual([])
    // Sin identificadores ni cuentas contables.
    const everything = JSON.stringify(book.SheetNames.map(grid))

    expect(everything).not.toContain(supplierId)
    expect(everything).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)
    expect(grid('Instrucciones').flat().join(' ')).toContain('Nada cambia en tu catálogo hasta que confirmes')

    const csv = await query('productImportTemplate', { format: 'CSV' })

    expect(csv).toMatchObject({ success: true, fileName: 'plantilla-productos.csv', mimeType: 'text/csv; charset=utf-8' })
    const bytes = Buffer.from(csv.contentBase64, 'base64')

    expect([...bytes.subarray(0, 3)]).toEqual([0xEF, 0xBB, 0xBF])
    const lines = bytes.toString('utf8').replace(/^﻿/, '').trim().split('\r\n')

    expect(lines[0]).toBe('Nombre *;Código de barras;Código interno (SKU);Categoría;Precio de venta;Costo;Cantidad;Proveedor;Referencia del proveedor;Impuesto;IVA de compra;Costo incluye IVA;Preparado o comprado')
    expect(lines).toHaveLength(1)
  })

  it('cantidad no entera, nombres repetidos y categorías nuevas: se avisan en su fila y se resuelven en bloque', async () => {
    const { job } = await mutate('createProductImport', { idempotencyKey: 'import-key-issues', fileName: 'avisos.csv' })
    const id = job.id

    await mutate('appendProductImportRows', { jobId: id, rows: [
      { rowNumber: 2, name: 'Velas', category: 'Hogar nuevo', salePrice: '1000', unitCost: '500', quantity: null, quantityText: '2,5' },
      { rowNumber: 3, name: 'VELAS', category: 'Aseo nuevo', salePrice: '1000' },
      { rowNumber: 4, name: 'Fósforos', salePrice: '300' }
    ] })
    await mutate('validateProductImport', { jobId: id })
    expect(await rowAt(id, 2)).toMatchObject({ state: 'BLOCKED', quantity: null, issues: expect.arrayContaining([expect.objectContaining({ code: 'QUANTITY_INVALID', field: 'quantity', message: expect.stringContaining('«2,5»') })]) })
    expect(codes(await rowAt(id, 3))).toEqual(expect.arrayContaining(['WARNING:DUPLICATE_NAME_IN_FILE', 'WARNING:CATEGORY_UNRESOLVED']))
    // Corregir la cantidad quita el error; renombrar recalcula los repetidos de todo el archivo.
    const first = await rowAt(id, 2)

    await mutate('updateProductImportRows', { jobId: id, patches: [{ id: first.id, quantity: 2, name: 'Velas grandes' }] })
    expect(codes(await rowAt(id, 2))).toEqual(['WARNING:CATEGORY_UNRESOLVED'])
    expect(codes(await rowAt(id, 3))).toEqual(['WARNING:CATEGORY_UNRESOLVED'])
    // Crear todas: solo toca las filas con categoría sin resolver; la que no trae categoría no queda con error.
    const all = await mutate('bulkUpdateProductImportRows', { jobId: id, patch: { filter: { unresolvedCategory: true }, createCategory: true } })

    expect(all.job.summary).toMatchObject({ unresolvedCategories: [], categoriesToCreate: 2, errorRows: 0, decisionRows: 0 })
    expect(await mutate('discardProductImport', { jobId: id })).toMatchObject({ success: true })
  })

  it('un comercio que creó las tablas con una versión anterior recibe las columnas que le faltan', async () => {
    const { ensureProductImportColumns } = require('../infrastructure/db/sequelize/product-imports-schema')
    const qi = sandbox.db.connect().getQueryInterface()
    const tenant = tenantOf(OTHER)
    const columnsOf = async (table: string) => Object.keys(await qi.describeTable({ schema: tenant, tableName: table }))

    // SQL plano: se reproduce un esquema viejo quitando columnas (DDL, sin equivalente en el modelo).
    for (const [table, column] of [['product_import_rows', 'adjustReason'], ['product_import_rows', 'result'], ['product_import_jobs', 'context']]) {
      await sandbox.db.connect().query(`ALTER TABLE \`${tenant}.${table}\` DROP COLUMN "${column}"`)
    }
    expect(await columnsOf('product_import_rows')).not.toContain('adjustReason')
    await ensureProductImportColumns(qi, tenant)
    await ensureProductImportColumns(qi, tenant)
    expect(await columnsOf('product_import_rows')).toEqual(expect.arrayContaining(['adjustReason', 'result']))
    expect(await columnsOf('product_import_jobs')).toEqual(expect.arrayContaining(['context', 'startedAt']))
    // Con el esquema completo, subir filas en ese comercio funciona.
    const other = context(OTHER)
    const { job } = await mutate('createProductImport', { idempotencyKey: 'import-key-heal', fileName: 'viejo.csv' }, other)

    expect(await mutate('appendProductImportRows', { jobId: job.id, rows: [FILE[0]] }, other)).toMatchObject({ success: true, job: { totalRows: 1 } })
  })

  it('el esquema GraphQL del módulo se puede analizar y sus operaciones tienen política', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { parse, Kind } = await import('graphql')
    const document = parse(readFileSync(join(__dirname, '../interfaces/graphql/product-imports.gql'), 'utf8'))
    const fields = (type: string): string[] => document.definitions.flatMap(definition =>
      definition.kind === Kind.OBJECT_TYPE_DEFINITION && definition.name.value === type ? (definition.fields ?? []).map(field => field.name.value) : [])
    const { QUERY_POLICIES, MUTATION_POLICIES } = await import('@shared/infrastructure/authorization/operation-policies')

    expect(fields('Query').filter(name => !(name in QUERY_POLICIES) || !(name in imports().Query))).toEqual([])
    expect(fields('Mutation').filter(name => !(name in MUTATION_POLICIES) || !(name in imports().Mutation))).toEqual([])
    expect(fields('Subscription')).toEqual(Object.keys(imports().Subscription))
    expect(MUTATION_POLICIES.createProductImport).toEqual({ kind: 'permission', anyOf: [['products', 'create'], ['products', 'update']] })
    expect(MUTATION_POLICIES.updateProductImportRows).toEqual(MUTATION_POLICIES.createProductImport)
    // Las filas traen costos y márgenes: leer el catálogo (p. ej. caja) no basta.
    expect(QUERY_POLICIES.productImportRows).toEqual({ kind: 'permission', anyOf: [['products', 'create'], ['products', 'update'], ['inventory', 'read'], ['purchases', 'read'], ['finance', 'read']] })
    expect(MUTATION_POLICIES.setProductImportTargetMargin).toEqual({ kind: 'permission', anyOf: [['settings', 'update']] })
  })

  it('dos personas en el mismo borrador: quedan los cambios de las dos', async () => {
    const { job } = await mutate('createProductImport', { idempotencyKey: 'import-key-dos-personas', fileName: 'dos.csv' })

    await mutate('appendProductImportRows', { jobId: job.id, rows: [{ rowNumber: 1, name: 'Té verde', salePrice: '1000', unitCost: '500', quantity: 3 }] })
    await mutate('validateProductImport', { jobId: job.id })
    const row = await rowAt(job.id, 1)
    const answers = await Promise.all([
      mutate('updateProductImportRows', { jobId: job.id, patches: [{ id: row.id, salePrice: '2000' }] }),
      mutate('updateProductImportRows', { jobId: job.id, patches: [{ id: row.id, unitCost: '700' }] })
    ])

    expect(answers.map(answer => answer.success)).toEqual([true, true])
    expect(await rowAt(job.id, 1)).toMatchObject({ salePrice: '2000.00', unitCost: '700.00' })
  })

  it('rendimiento: validar 1.000 y 5.000 filas hace consultas por lotes, no por fila', async () => {
    // Catálogo de 5.000 productos; el 40 % de las filas coincide por código de barras y el 10 % solo por nombre.
    const catalog = Array.from({ length: 5000 }, (_, index) => ({ pName: `Producto catálogo ${index}`, pCode: `CAT-${String(index).padStart(6, '0')}`, ProBarCode: `77${String(index).padStart(8, '0')}`, ProPrice: 10000 + index, pState: 1, idStore: STORE, manageStock: true, stock: index % 7 }))

    for (let start = 0; start < catalog.length; start += 500) await model('Product').bulkCreate(catalog.slice(start, start + 500))
    const fileRow = (index: number) => ({
      rowNumber: index + 2,
      name: index % 10 === 9 ? `producto catalogo ${index}` : `Producto importado ${index}`,
      barcode: index % 10 < 4 ? `77${String(index).padStart(8, '0')}` : `99${String(index).padStart(8, '0')}`,
      category: index % 3 === 0 ? 'Granos' : 'Abarrotes', salePrice: String(5000 + index), unitCost: String(3000 + index), quantity: (index % 5) + 1, supplier: 'Distribuidora Andina'
    })
    const sequelize = sandbox.db.connect()
    const measure = async (size: number) => {
      const job = (await mutate('createProductImport', { idempotencyKey: `bench-key-${size}`, fileName: `bench-${size}.csv` })).job

      for (let start = 0; start < size; start += 500) {
        expect(await mutate('appendProductImportRows', { jobId: job.id, rows: Array.from({ length: Math.min(500, size - start) }, (_, offset) => fileRow(start + offset)) })).toMatchObject({ success: true })
      }
      let statements = 0
      const logging = sequelize.options.logging

      sequelize.options.logging = (sql: string) => { if (!/^Executing \([^)]*\): (BEGIN|COMMIT|ROLLBACK)/.test(sql)) statements += 1 }
      const started = process.hrtime.bigint()
      let validated

      try { validated = await mutate('validateProductImport', { jobId: job.id }) } finally { sequelize.options.logging = logging }
      const milliseconds = Number((process.hrtime.bigint() - started) / 1_000_000n)

      expect(validated).toMatchObject({ success: true, job: { totalRows: size, summary: { totalRows: size, errorRows: 0 } } })

      return { size, milliseconds, statements, summary: validated.job.summary, jobId: job.id }
    }
    const small = await measure(1000)
    const large = await measure(5000)

    process.stdout.write(`\n[bench product-import validate] ${[small, large].map(run => `${run.size} filas: ${run.milliseconds} ms, ${run.statements} consultas`).join(' | ')}\n`)
    // Sin N+1: referencias una vez + un puñado de consultas por lote de 500 filas.
    expect(small.statements).toBeLessThanOrEqual(20 + 2 * 8)
    expect(large.statements).toBeLessThanOrEqual(20 + 10 * 8)
    expect(small.summary).toMatchObject({ existingRows: 400, ambiguousRows: 100, newRows: 500 })
    expect(large.summary).toMatchObject({ totalRows: 5000, existingRows: 2000, ambiguousRows: 500, newRows: 2500, duplicateRows: 0 })
    expect(large.milliseconds).toBeLessThan(60_000)
    // El tope de página se aplica en el servidor.
    const page = await query('productImportRows', { jobId: large.jobId, limit: 1000 })

    expect(page.items).toHaveLength(200)
    expect(page.total).toBe(5000)
  })
})
