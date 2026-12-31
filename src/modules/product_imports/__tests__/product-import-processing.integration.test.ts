/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-pimp-proc'
const OTHER = 'store-pimp-proc-b'
const actor = { id: 'owner-pimp-proc', storeId: STORE }
const OTHER_OWNER = 'owner-pimp-proc-b'
const sandbox = createTenantSandbox(STORE, actor)
// Perfil fiscal fijo: IVA 19% por defecto, precios con impuesto incluido.
const mockProfile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: false }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...mockProfile })) }))

jest.setTimeout(300_000)

const FULL = { products: ['read', 'create', 'update'], categories: ['create', 'update'], purchases: ['read', 'update', 'approve'], suppliers: ['update'], finance: ['approve'], inventory: ['update', 'approve'], settings: ['update'] }
const imports = () => require('../interfaces/graphql/resolvers/product-imports.resolver').productImportsResolvers
const runner = () => require('../infrastructure/processing/product-import-runner') as typeof import('../infrastructure/processing/product-import-runner')
const context = (permissions: Record<string, string[]> = FULL, store: string = STORE) => ({
  restaurant: store, User: { id: store === STORE ? actor.id : OTHER_OWNER, restaurant: { idStore: store } }, pubsub: { publish: jest.fn(async () => undefined) },
  access: { idStore: store, isOwner: true, permissions }
})

type Row = Record<string, unknown> & { id: string, rowNumber: number, state: string, error: string | null, productId: string | null }
type Cells = Record<string, unknown> & { rowNumber: number }

describe('Importación masiva de productos (parte 2: confirmar y procesar) — integración SQLite', () => {
  const tenantOf = (store: string): string => require('@shared/utils/tenant.utils').getTenantName(store)
  const model = (name: string, store: string = STORE) => sandbox.db.models[name].schema(tenantOf(store))
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  const sql = async <T>(text: string, replacements: Record<string, unknown> = {}) => await sandbox.db.connect().query(text, { replacements, type: 'SELECT' }) as T[]
  const mutate = (name: string, args: Record<string, unknown>, ctx = context()) => imports().Mutation[name](null, args, ctx)
  const query = (name: string, args: Record<string, unknown>, ctx = context()) => imports().Query[name](null, args, ctx)
  const rowsOf = async (jobId: string): Promise<Record<number, Row>> =>
    Object.fromEntries(((await query('productImportRows', { jobId, limit: 200 })).items as Row[]).map(row => [row.rowNumber, row]))
  const states = async (jobId: string) => Object.fromEntries(Object.values(await rowsOf(jobId)).map(row => [row.rowNumber, row.state]))
  const jobOf = async (jobId: string) => (await query('productImport', { id: jobId })).job
  const processor = (options: Record<string, unknown> = {}) => runner().createProductImportProcessor(STORE, options)
  const product = async (name: string) => await model('Product').findOne({ attributes: ['pId', 'pName', 'stock', 'ProPrice', 'pCode', 'ProBarCode', 'carProId', 'taxCode'], where: { pName: name }, raw: true }) as unknown as Record<string, unknown> | null
  const kardex = async (name: string) => (await model('StockHistory').findAll({
    attributes: ['delta', 'type', 'unitCostMinor', 'valueDeltaMinor', 'sourceDocType'], where: { pId: String((await product(name))?.pId) }, order: [['createdAt', 'ASC']], raw: true
  }) as unknown as Array<Record<string, unknown>>).map(row => [Number(row.delta), row.type, row.unitCostMinor === null ? null : Number(row.unitCostMinor), row.valueDeltaMinor === null ? null : Number(row.valueDeltaMinor), row.sourceDocType])
  const layer = async (name: string) => {
    const row = await model('InventoryCostLayer').findOne({ attributes: ['qtyOnHand', 'valueMinor', 'costSource'], where: { unitId: String((await product(name))?.pId) }, raw: true }) as unknown as Record<string, unknown> | null

    return row ? [Number(row.qtyOnHand), row.valueMinor === null ? null : Number(row.valueMinor), row.costSource] : null
  }
  // SQL plano: los asientos contables no tienen modelo Sequelize registrado.
  const entries = async (sourceType: string) => (await sql<Record<string, unknown>>(
    `SELECT e."sourceId" AS "sourceId", a."code" AS "account", l."debitMinor" AS "debit", l."creditMinor" AS "credit"
     FROM ${t('journal_entry_lines')} l JOIN ${t('journal_entries')} e ON e."id"=l."entryId" JOIN ${t('accounting_accounts')} a ON a."id"=l."accountId"
     WHERE e."sourceType"=:sourceType ORDER BY e."number", l."lineNo"`, { sourceType })).map(line => [String(line.account), Number(line.debit), Number(line.credit)])
  /** Todo lo que un trabajo puede tocar: sirve para afirmar que una segunda pasada no cambia nada. */
  const ledger = async () => ({
    products: await model('Product').count(),
    stock: Object.fromEntries((await model('Product').findAll({ attributes: ['pName', 'stock'], order: [['pName', 'ASC']], raw: true }) as unknown as Array<{ pName: string, stock: number }>).map(row => [row.pName, Number(row.stock)])),
    kardex: await model('StockHistory').count(),
    layers: (await model('InventoryCostLayer').findAll({ attributes: ['unitId', 'qtyOnHand', 'valueMinor'], order: [['unitId', 'ASC']], raw: true }) as unknown as Array<Record<string, unknown>>).map(row => [row.unitId, Number(row.qtyOnHand), row.valueMinor === null ? null : Number(row.valueMinor)]),
    openings: await model('InventoryOpening').count(),
    receipts: await model('GoodsReceipt').count(),
    invoices: await model('SupplierInvoice').count(),
    links: await model('SupplierProduct').count(),
    categories: await model('CategoryProduct').count(),
    journal: Number((await sql<{ n: number }>(`SELECT COUNT("id") AS "n" FROM ${t('journal_entries')}`))[0].n)
  })
  let supplierId: string
  let sequence = 0
  /** Borrador validado, con sus decisiones aplicadas. */
  const draft = async (rows: Cells[], decide?: (rows: Record<number, Row>) => Array<Record<string, unknown>>, documents?: Array<Record<string, unknown>>): Promise<string> => {
    sequence += 1
    const { job } = await mutate('createProductImport', { idempotencyKey: `proc-key-${String(sequence).padStart(4, '0')}`, fileName: `lote-${sequence}.csv` })

    expect(await mutate('appendProductImportRows', { jobId: job.id, rows })).toMatchObject({ success: true })
    if (documents) expect(await mutate('setProductImportDocuments', { jobId: job.id, documents })).toMatchObject({ success: true })
    expect(await mutate('validateProductImport', { jobId: job.id })).toMatchObject({ success: true })
    if (decide) expect(await mutate('updateProductImportRows', { jobId: job.id, patches: decide(await rowsOf(job.id)) })).toMatchObject({ success: true })

    return job.id
  }
  const invoice = (key: string, docNumber: string) => ({ key, supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber, issueDate: '2026-12-01', dueDate: '2026-12-31' })

  beforeAll(async () => {
    await sandbox.setup()
    const parties = require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers

    supplierId = (await parties.Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina', isSupplier: true, isCustomer: false }, profile: { vatResponsible: true, validFrom: '2026-01-01' }
    }, context())).thirdParty.id
    const grains = String((await model('CategoryProduct').create({ pName: 'Granos', idStore: STORE, id: actor.id, pState: 1 })).get('carProId'))
    const seed = async (values: Record<string, unknown>, value?: number) => {
      const id = String((await model('Product').create({ pState: 1, idStore: STORE, manageStock: true, stock: 0, ...values })).get('pId'))

      if (value !== undefined) await model('InventoryCostLayer').create({ idStore: STORE, unitType: 'PRODUCT', unitId: id, qtyOnHand: values.stock, valueMinor: value, costSource: 'VALUED', version: 1, updatedAt: new Date() })
    }

    await seed({ pName: 'Arroz Diana', pCode: 'ARR-000001', ProBarCode: '0770100', ProPrice: 11900, stock: 10, carProId: grains }, 6_000_000)
    await seed({ pName: 'Aceite Girasol', pCode: 'ACE-000002', ProBarCode: '0770200', ProPrice: 20000, stock: 4 })
    await seed({ pName: 'Café Águila', pCode: 'CAF-000003', ProBarCode: '0770300', ProPrice: 15000, stock: 8 }, 4_000_000)
    await seed({ pName: 'Harina', pCode: 'HAR-000004', ProBarCode: '0770400', ProPrice: 3570, stock: 0 })
    await sandbox.db.models.User.schema('public').create({ id: OTHER_OWNER, email: `${OTHER_OWNER}@test.local`, name: OTHER_OWNER })
    await sandbox.db.models.Store.schema('public').create({ idStore: OTHER, id: OTHER_OWNER, storeName: 'Otra tienda', deliveryTimeMinutes: 30, emailStore: 'otra-proc@test.local', storePhone: '3000000002' })
    await (await sandbox.db.umzug.createUmzugMigrator(tenantOf(OTHER))).up()
  })
  afterAll(async () => { await sandbox.teardown() })

  let fullJob: string

  it('flujo completo: catálogo, inventario inicial, actualización, baja y UNA compra por factura, con cifras exactas', async () => {
    const before = await ledger()

    fullJob = await draft([
      { rowNumber: 2, name: 'Lentejas 500g', barcode: '0001234', category: 'Granos', salePrice: '5950' },
      { rowNumber: 3, name: 'Frijol rojo', sku: 'fri-1', salePrice: '4760' },
      { rowNumber: 4, name: 'Sal marina' },
      { rowNumber: 5, name: 'Panela 1kg', barcode: '0005555', salePrice: '5950', unitCost: '3000', quantity: 20 },
      { rowNumber: 6, name: 'Avena', category: 'Cereales', salePrice: '2380', unitCost: '1500,50', quantity: 3 },
      { rowNumber: 7, name: 'Arroz Diana', barcode: '0770100', salePrice: '12500' },
      { rowNumber: 8, name: 'Aceite', sku: 'ACE-000002' },
      { rowNumber: 9, name: 'Café', barcode: '0770300', quantity: 5 },
      { rowNumber: 10, name: 'Azúcar 1kg', barcode: '0007777', salePrice: '4760', unitCost: '3000', quantity: 10, supplier: 'Distribuidora Andina' },
      { rowNumber: 11, name: 'Harina', barcode: '0770400', unitCost: '2000', quantity: 6, supplier: 'Distribuidora Andina' }
    ], rows => [
      { id: rows[6].id, createCategory: true },
      { id: rows[7].id, updateFields: ['SALE_PRICE'] },
      { id: rows[9].id, quantityMode: 'SET', adjustReason: 'Conteo físico' },
      { id: rows[10].id, stockMode: 'PURCHASE', documentKey: 'F-1', purchaseTaxCode: 'Excluido de IVA' },
      { id: rows[11].id, stockMode: 'PURCHASE', documentKey: 'F-1', purchaseTaxCode: 'Excluido de IVA' }
    ], [invoice('F-1', '1001')])
    expect(new Set(Object.values(await states(fullJob)))).toEqual(new Set(['READY']))
    // El borrador no tocó nada.
    expect(await ledger()).toEqual(before)

    const confirmed = await mutate('confirmProductImport', { jobId: fullJob })

    expect(confirmed).toMatchObject({ success: true, job: { status: 'QUEUED', confirmedAt: expect.any(String), processedRows: 0, failedRows: 0, report: null } })
    // Confirmar dos veces no encola dos veces ni cambia el trabajo; un borrador confirmado ya no se edita.
    const again = await mutate('confirmProductImport', { jobId: fullJob })

    expect(again).toMatchObject({ success: true, job: { status: 'QUEUED', confirmedAt: confirmed.job.confirmedAt } })
    expect(await mutate('updateProductImportRows', { jobId: fullJob, patches: [{ id: (await rowsOf(fullJob))[2].id, action: 'SKIP' }] })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_EDITABLE' })
    expect(await ledger()).toEqual(before)

    const finished = await processor().run(fullJob)

    expect(finished).toMatchObject({ status: 'COMPLETED', processedRows: 10, failedRows: 0 })
    expect(new Set(Object.values(await states(fullJob)))).toEqual(new Set(['DONE']))

    // Catálogo: productos nuevos sin existencias ni kardex; el SKU vacío se genera.
    expect(await product('Lentejas 500g')).toMatchObject({ stock: 0, ProPrice: 5950, ProBarCode: '0001234' })
    expect(await product('Frijol rojo')).toMatchObject({ stock: 0, pCode: 'FRI-1' })
    expect(await product('Sal marina')).toMatchObject({ stock: 0 })
    for (const name of ['Lentejas 500g', 'Frijol rojo', 'Sal marina']) expect([await kardex(name), await layer(name)]).toEqual([[], null])
    // Inventario inicial: existencias, UN movimiento de kardex con costo, capa valorada y asiento Dr inventario / Cr apertura.
    expect(await product('Panela 1kg')).toMatchObject({ stock: 20 })
    expect(await kardex('Panela 1kg')).toEqual([[20, 'RESTOCK', 300_000, 6_000_000, 'INVENTORY_VALUATION']])
    expect(await layer('Panela 1kg')).toEqual([20, 6_000_000, 'VALUED'])
    expect(await product('Avena')).toMatchObject({ stock: 3, carProId: expect.any(String) })
    expect(await kardex('Avena')).toEqual([[3, 'RESTOCK', 150_050, 450_150, 'INVENTORY_VALUATION']])
    expect(await layer('Avena')).toEqual([3, 450_150, 'VALUED'])
    // Existentes: solo el precio marcado cambia; sin cambios, nada; la baja ajusta existencias con su costo promedio.
    expect(await product('Arroz Diana')).toMatchObject({ stock: 10, ProPrice: 12500, pCode: 'ARR-000001' })
    expect(await kardex('Arroz Diana')).toEqual([])
    expect(await product('Aceite Girasol')).toMatchObject({ stock: 4, ProPrice: 20000 })
    expect(await product('Café Águila')).toMatchObject({ stock: 5 })
    expect((await kardex('Café Águila')).map(row => row.slice(0, 2))).toEqual([[-3, 'ADJUST']])
    expect(await layer('Café Águila')).toEqual([5, 2_500_000, 'VALUED'])
    // Asientos de valoración: las dos aperturas (Dr 1435 / Cr 360510) y la merma de la baja al costo promedio (3 × 5000: Dr 519530 / Cr 1435).
    expect(await entries('INVENTORY_VALUATION')).toEqual([
      ['1435', 6_000_000, 0], ['360510', 0, 6_000_000], ['1435', 450_150, 0], ['360510', 0, 450_150], ['519530', 1_500_000, 0], ['1435', 0, 1_500_000]
    ])
    // Compra: UNA recepción y UNA factura con las dos líneas; cuenta por pagar por el total.
    expect(await product('Azúcar 1kg')).toMatchObject({ stock: 10 })
    expect(await kardex('Azúcar 1kg')).toEqual([[10, 'RESTOCK', 300_000, 3_000_000, 'GOODS_RECEIPT']])
    expect(await product('Harina')).toMatchObject({ stock: 6, ProPrice: 3570 })
    expect(await kardex('Harina')).toEqual([[6, 'RESTOCK', 200_000, 1_200_000, 'GOODS_RECEIPT']])
    const purchases = require('@modules/purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
    const invoices = await purchases.Query.supplierInvoices(null, {}, context())

    expect(invoices.items).toEqual([expect.objectContaining({ thirdPartyId: supplierId, docPrefix: 'FE', docNumber: '1001', subtotal: '42000.00', tax: '0.00', total: '42000.00', balance: '42000.00', status: 'POSTED' })])
    expect((await purchases.Query.supplierPayables(null, {}, context())).items[0]).toMatchObject({ openInvoices: '42000.00', reconciled: true })

    const after = await ledger()

    expect({
      products: after.products - before.products, kardex: after.kardex - before.kardex, openings: after.openings - before.openings, receipts: after.receipts - before.receipts,
      invoices: after.invoices - before.invoices, links: after.links - before.links, categories: after.categories - before.categories, journal: after.journal - before.journal
    }).toEqual({ products: 6, kardex: 5, openings: 2, receipts: 1, invoices: 1, links: 1, categories: 1, journal: 5 })

    expect((await jobOf(fullJob)).report).toEqual({
      created: 6, updated: 4, skipped: 0, failed: 0, categoriesCreated: 1, supplierLinks: 1, unitsIn: 39,
      // 60000 + 4501.50 + 30000 + 12000
      inventoryValue: '106501.50',
      // 5950×20 + 2380×3 + 4760×10 + 3570×6
      potentialSale: '195160.00',
      // 2000×20 + 499.50×3 + 1000×10 + 1000×6 ; margen 57498.50 / 164000
      potentialProfit: '57498.50', weightedMarginPercent: '35.06', lossRows: 0, stockMovements: 5, purchasesRegistered: 1, journalEntries: 5,
      durationMs: expect.any(Number),
      taxDistribution: [{ taxCode: 'IVA_19', label: 'IVA 19%', rows: 9, saleBase: '164000.00', taxAmount: '31160.00' }]
    })
  })

  it('idempotencia: reconfirmar o volver a procesar un trabajo terminado no cambia existencias, kardex, capas, compras ni asientos', async () => {
    const before = await ledger()

    expect(await mutate('confirmProductImport', { jobId: fullJob })).toMatchObject({ success: true, job: { status: 'COMPLETED' } })
    expect(await processor({ leaseMs: 0 }).run(fullJob)).toBeNull()
    expect(await ledger()).toEqual(before)

    // Peor caso: el proceso murió después de escribir y antes de marcar las filas. Se fuerza el trabajo a «en proceso»
    // con sus filas pendientes otra vez: la reanudación repite por clave (producto, apertura, compra) sin duplicar.
    const rows = await rowsOf(fullJob)

    await model('ProductImportRow').update({ state: 'READY' }, { where: { id: [2, 3, 4, 5, 6, 7, 8, 10, 11].map(number => rows[number].id) } })
    await model('ProductImportJob').update({ status: 'PROCESSING' }, { where: { id: fullJob } })
    expect(await processor().run(fullJob)).toBeNull() // latido reciente: otro procesador podría seguir vivo
    const resumed = await processor({ leaseMs: 0 }).run(fullJob)

    expect(resumed).toMatchObject({ status: 'COMPLETED', processedRows: 10, failedRows: 0 })
    expect(await ledger()).toEqual(before)
    expect((await jobOf(fullJob)).report).toMatchObject({ created: 6, updated: 4, unitsIn: 39, inventoryValue: '106501.50', stockMovements: 5, journalEntries: 5, purchasesRegistered: 1, supplierLinks: 1, categoriesCreated: 1 })
  })

  it('interrupción: una caída a mitad (antes y durante la compra) se retoma y termina igual que una corrida limpia', async () => {
    const before = await ledger()
    const jobId = await draft([
      { rowNumber: 2, name: 'Caída A', salePrice: '1190' },
      { rowNumber: 3, name: 'Caída B', salePrice: '2380', unitCost: '1000', quantity: 2 },
      { rowNumber: 4, name: 'Caída C', salePrice: '1190', unitCost: '500', quantity: 4 },
      { rowNumber: 5, name: 'Caída D', salePrice: '238', unitCost: '100', quantity: 5, supplier: 'Distribuidora Andina' },
      { rowNumber: 6, name: 'Caída E', salePrice: '476', unitCost: '200', quantity: 1, supplier: 'Distribuidora Andina' },
      { rowNumber: 7, name: 'Caída F', salePrice: '1190' }
    ], rows => [5, 6].map(number => ({ id: rows[number].id, stockMode: 'PURCHASE', documentKey: 'C-1', purchaseTaxCode: 'Excluido de IVA' })), [invoice('C-1', '2001')])

    expect(await mutate('confirmProductImport', { jobId })).toMatchObject({ success: true, job: { status: 'QUEUED' } })

    // Cae tras 3 unidades de negocio.
    expect(await processor({ crashBefore: (units: number) => units >= 3 }).run(jobId)).toMatchObject({ status: 'PROCESSING' })
    expect(await states(jobId)).toEqual({ 2: 'DONE', 3: 'DONE', 4: 'DONE', 5: 'READY', 6: 'READY', 7: 'READY' })
    expect((await ledger()).products - before.products).toBe(3)
    // Un procesador nuevo retoma, crea los productos de la compra y cae justo antes de registrarla.
    expect(await processor({ leaseMs: 0, crashBefore: (units: number) => units >= 3 }).run(jobId)).toMatchObject({ status: 'PROCESSING' })
    expect(await states(jobId)).toEqual({ 2: 'DONE', 3: 'DONE', 4: 'DONE', 5: 'PROCESSING', 6: 'PROCESSING', 7: 'DONE' })
    expect([(await product('Caída D'))?.stock, (await ledger()).invoices - before.invoices]).toEqual([0, 0])
    // El tercero termina.
    expect(await processor({ leaseMs: 0 }).run(jobId)).toMatchObject({ status: 'COMPLETED', processedRows: 6, failedRows: 0 })

    const after = await ledger()

    expect({ products: after.products - before.products, kardex: after.kardex - before.kardex, openings: after.openings - before.openings, receipts: after.receipts - before.receipts, invoices: after.invoices - before.invoices, journal: after.journal - before.journal })
      .toEqual({ products: 6, kardex: 4, openings: 2, receipts: 1, invoices: 1, journal: 4 })
    expect(['Caída A', 'Caída B', 'Caída C', 'Caída D', 'Caída E', 'Caída F'].map(name => after.stock[name])).toEqual([0, 2, 4, 5, 1, 0])
    expect((await jobOf(jobId)).report).toMatchObject({ created: 6, updated: 0, failed: 0, unitsIn: 12, inventoryValue: '4700.00', stockMovements: 4, journalEntries: 4, purchasesRegistered: 1, supplierLinks: 2 })
  })

  it('parcial: una fila que falla no deja nada a medias; el trabajo queda con errores, el CSV de fallidas sale neutralizado y el reintento la completa', async () => {
    const jobId = await draft([
      { rowNumber: 2, name: '=Galletas()', barcode: '0008888', salePrice: '2380', unitCost: '1000', quantity: 5 },
      { rowNumber: 3, name: 'Mermelada', salePrice: '5950', unitCost: '2500', quantity: 2 },
      { rowNumber: 4, name: 'Mostaza', salePrice: '3570' }
    ])

    expect(await mutate('confirmProductImport', { jobId })).toMatchObject({ success: true, job: { status: 'QUEUED' } })
    // Entre confirmar y procesar: otro producto toma el código de barras, y falta la configuración contable de la apertura.
    const intruder = await model('Product').create({ pName: 'Intruso', pCode: 'INT-1', ProBarCode: '0008888', pState: 1, idStore: STORE, manageStock: true, stock: 0 })
    const accounting = require('@modules/accounting/application/ledger')
    const { AccountingError } = require('@modules/accounting/domain/journal')
    const unmapped = jest.spyOn(accounting, 'postEntry').mockRejectedValue(new AccountingError('ACCOUNTING_CONCEPT_UNMAPPED', 'El concepto «Apertura de inventario» no tiene cuenta contable'))
    const before = await ledger()
    let finished

    try { finished = await processor().run(jobId) } finally { unmapped.mockRestore() }
    expect(finished).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', processedRows: 3, failedRows: 2 })
    const failed = await rowsOf(jobId)

    expect([failed[2].state, failed[3].state, failed[4].state]).toEqual(['FAILED', 'FAILED', 'DONE'])
    expect(failed[2].error).toContain('código de barras')
    expect(failed[3].error).toBe('Pendiente de configuración contable: El concepto «Apertura de inventario» no tiene cuenta contable. No se movió el inventario de esta fila.')
    // Nada a medias: sin producto para la fila 2; el de la fila 3 quedó creado SIN existencias, sin kardex ni capa ni asiento.
    expect(await product('=Galletas()')).toBeNull()
    expect([(await product('Mermelada'))?.stock, await kardex('Mermelada'), await layer('Mermelada')]).toEqual([0, [], null])
    const partial = await ledger()

    expect({ products: partial.products - before.products, kardex: partial.kardex - before.kardex, openings: partial.openings - before.openings, journal: partial.journal - before.journal })
      .toEqual({ products: 2, kardex: 0, openings: 0, journal: 0 })
    expect((await jobOf(jobId)).report).toMatchObject({ created: 1, failed: 2, unitsIn: 0, inventoryValue: '0.00', stockMovements: 0, journalEntries: 0 })

    // CSV de fallidas: columnas de la plantilla + motivo, solo las fallidas, con la celda que empieza por «=» neutralizada.
    const file = await query('productImportFailedRows', { jobId })

    expect(file).toMatchObject({ success: true, fileName: 'importacion-filas-fallidas.csv', mimeType: 'text/csv; charset=utf-8' })
    const bytes = Buffer.from(file.contentBase64, 'base64')

    expect([...bytes.subarray(0, 3)]).toEqual([0xEF, 0xBB, 0xBF])
    const lines = bytes.toString('utf8').replace(/^﻿/, '').trim().split('\r\n')

    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe('Nombre *;Código de barras;Código interno (SKU);Categoría;Precio de venta;Costo;Cantidad;Proveedor;Referencia del proveedor;Impuesto;IVA de compra;Costo incluye IVA;Preparado o comprado;Motivo')
    expect(lines[1].startsWith('\'=Galletas();0008888;;;2380;1000;5;;;;')).toBe(true)
    expect(lines[2].startsWith('Mermelada;;;;5950;2500;2;;;;;;;Pendiente de configuración contable')).toBe(true)
    const report = Buffer.from((await query('productImportReportFile', { jobId })).contentBase64, 'base64').toString('utf8')

    expect(report).toContain('Estado;Completada con errores')
    expect(report).toContain('Filas fallidas;2')
    expect(report).toContain('2;\'=Galletas();0008888;;Crear;Fallida;0;')
    expect(report).toContain('4;Mostaza;;;Crear;Procesada;0;')

    // Reintento sin corregir: la fila 3 se completa (su producto ya existe); la 2 sigue fallida porque el código es de otro.
    expect(await mutate('retryProductImport', { jobId })).toMatchObject({ success: true, job: { status: 'QUEUED' } })
    expect(await states(jobId)).toEqual({ 2: 'FAILED', 3: 'READY', 4: 'DONE' })
    expect((await rowsOf(jobId))[2].error).toContain('Intruso')
    expect(await processor().run(jobId)).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', processedRows: 3, failedRows: 1 })
    expect([(await product('Mermelada'))?.stock, await kardex('Mermelada'), await layer('Mermelada')]).toEqual([2, [[2, 'RESTOCK', 250_000, 500_000, 'INVENTORY_VALUATION']], [2, 500_000, 'VALUED']])
    expect((await ledger()).products).toBe(partial.products)
    // Corregida la causa (el intruso libera el código), el reintento crea la fila 2 con sus existencias; las DONE no se tocan.
    await intruder.update({ ProBarCode: '0008889' })
    // Dos personas reintentan a la vez: solo una lo pone en cola.
    const retries = await Promise.all([mutate('retryProductImport', { jobId }), mutate('retryProductImport', { jobId })])

    expect(retries.map(retry => retry.success).sort()).toEqual([false, true])
    expect(retries.find(retry => !retry.success)).toMatchObject({ code: 'PRODUCT_IMPORT_NOT_RETRYABLE' })
    expect(await processor().run(jobId)).toMatchObject({ status: 'COMPLETED', processedRows: 3, failedRows: 0 })
    expect([(await product('=Galletas()'))?.stock, await kardex('=Galletas()')]).toEqual([5, [[5, 'RESTOCK', 100_000, 500_000, 'INVENTORY_VALUATION']]])
    const done = await ledger()

    expect({ products: done.products - partial.products, kardex: done.kardex - partial.kardex, openings: done.openings - partial.openings, journal: done.journal - partial.journal })
      .toEqual({ products: 1, kardex: 2, openings: 2, journal: 2 })
    expect((await jobOf(jobId)).report).toMatchObject({ created: 3, failed: 0, unitsIn: 7, inventoryValue: '10000.00', stockMovements: 2, journalEntries: 2 })
    expect(await mutate('retryProductImport', { jobId })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_RETRYABLE' })
    expect((await query('productImportFailedRows', { jobId })).contentBase64).toBe(Buffer.from('﻿Nombre *;Código de barras;Código interno (SKU);Categoría;Precio de venta;Costo;Cantidad;Proveedor;Referencia del proveedor;Impuesto;IVA de compra;Costo incluye IVA;Preparado o comprado;Motivo\r\n', 'utf8').toString('base64'))
  })

  it('concurrencia: dos procesadores sobre el mismo trabajo no duplican; un cambio de precio o existencias entre validar y confirmar se refleja', async () => {
    const jobId = await draft([
      { rowNumber: 2, name: 'Paralelo A', salePrice: '1190', unitCost: '600', quantity: 3 },
      { rowNumber: 3, name: 'Paralelo B', salePrice: '1190', unitCost: '700', quantity: 2 },
      { rowNumber: 4, name: 'Aceite', barcode: '0770200', unitCost: '9000', quantity: 12 }
    ], rows => [{ id: rows[4].id, quantityMode: 'SET' }])

    expect((await rowsOf(jobId))[4]).toMatchObject({ currentStock: 4, resultingStock: 12, profit: expect.objectContaining({ salePrice: '20000.00', investment: '72000.00' }) })
    // El aceite no tiene costo registrado: primero se valora lo que hay (operación existente); además cambian precio y existencias.
    const oil = String((await product('Aceite Girasol'))?.pId)

    await model('Product').update({ stock: 9, ProPrice: 23800 }, { where: { pId: oil } })
    await model('InventoryCostLayer').create({ idStore: STORE, unitType: 'PRODUCT', unitId: oil, qtyOnHand: 9, valueMinor: 7_200_000, costSource: 'VALUED', version: 1, updatedAt: new Date() })
    const confirmed = await mutate('confirmProductImport', { jobId })

    expect(confirmed).toMatchObject({ success: true, job: { status: 'QUEUED', summary: { unitsIn: 8, investment: '30200.00' } } })
    // Revalidado contra el estado actual: entran 3 (12 − 9), con el precio nuevo y el promedio (9×8000 + 3×9000) / 12.
    expect((await rowsOf(jobId))[4]).toMatchObject({ currentStock: 9, resultingStock: 12, profit: expect.objectContaining({ salePrice: '23800.00', saleBase: '20000.00', investment: '27000.00', valuedUnitCost: '8250.00' }) })

    const before = await ledger()
    const results = await Promise.all([processor().run(jobId), processor().run(jobId), processor().run(jobId)])

    expect(results.filter(result => result !== null)).toHaveLength(1)
    expect(results.find(result => result !== null)).toMatchObject({ status: 'COMPLETED', processedRows: 3, failedRows: 0 })
    const after = await ledger()

    expect({ products: after.products - before.products, kardex: after.kardex - before.kardex, openings: after.openings - before.openings, journal: after.journal - before.journal })
      .toEqual({ products: 2, kardex: 3, openings: 3, journal: 3 })
    expect([after.stock['Paralelo A'], after.stock['Paralelo B'], after.stock['Aceite Girasol']]).toEqual([3, 2, 12])
    expect(await layer('Aceite Girasol')).toEqual([12, 9_900_000, 'VALUED'])
    expect((await jobOf(jobId)).report).toMatchObject({ created: 2, updated: 1, unitsIn: 8, inventoryValue: '30200.00', stockMovements: 3, journalEntries: 3 })
  })

  it('permisos, filas pendientes y aislamiento: nada se encola si falta un permiso o quedan filas sin resolver', async () => {
    const jobId = await draft([
      { rowNumber: 2, name: 'Permiso A', salePrice: '1190', unitCost: '600', quantity: 3, supplier: 'Distribuidora Andina' },
      { rowNumber: 3, name: 'Permiso B', salePrice: 'abc' },
      { rowNumber: 4, name: 'Permiso C', salePrice: '1190', quantity: 2 }
    ], rows => [{ id: rows[2].id, stockMode: 'PURCHASE', documentKey: 'P-1', purchaseTaxCode: 'Excluido de IVA' }], [invoice('P-1', '3001')])
    const before = await ledger()

    // Quedan una fila con error y otra por decidir.
    expect(await mutate('confirmProductImport', { jobId })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_HAS_PENDING', message: expect.stringContaining('1 filas con errores y 1 por decidir'), job: null })
    expect(await jobOf(jobId)).toMatchObject({ status: 'PENDING', confirmedAt: null })
    // Sin permiso de compras, el trabajo con filas de compra no se confirma.
    const noPurchases = context({ ...FULL, purchases: ['read'] })

    expect(await mutate('confirmProductImport', { jobId, onlyValid: true }, noPurchases)).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_FORBIDDEN', message: expect.stringContaining('registrar compras a proveedores') })
    expect(await mutate('confirmProductImport', { jobId, onlyValid: true }, context({ products: ['read'], purchases: ['approve'], suppliers: ['update'] })))
      .toMatchObject({ success: false, code: 'PRODUCT_IMPORT_FORBIDDEN', message: expect.stringContaining('crear productos') })
    expect(await jobOf(jobId)).toMatchObject({ status: 'PENDING', confirmedAt: null })
    expect(await states(jobId)).toEqual({ 2: 'READY', 3: 'BLOCKED', 4: 'NEEDS_DECISION' })
    // Otro comercio no ve el trabajo.
    const other = context(FULL, OTHER)

    for (const name of ['confirmProductImport', 'cancelProductImport', 'retryProductImport']) expect(await mutate(name, { jobId }, other)).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_FOUND' })
    for (const name of ['productImportFailedRows', 'productImportReportFile']) expect(await query(name, { jobId }, other)).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_FOUND' })
    expect(await runner().createProductImportProcessor(OTHER).run(jobId)).toBeNull()
    expect(await ledger()).toEqual(before)

    // Solo las válidas: las demás quedan omitidas con su motivo; se guarda quién confirmó.
    const confirmed = await mutate('confirmProductImport', { jobId, onlyValid: true })

    expect(confirmed).toMatchObject({ success: true, job: { status: 'QUEUED', createdByName: actor.id, summary: { skippedRows: 2, errorRows: 0, decisionRows: 0, toCreate: 1 } } })
    const rows = await rowsOf(jobId)

    expect([rows[3].state, rows[3].error, rows[4].state, rows[4].error]).toEqual(['SKIPPED', 'Omitida al confirmar: tenía errores sin corregir.', 'SKIPPED', 'Omitida al confirmar: faltaba una decisión.'])
    expect(await processor().run(jobId)).toMatchObject({ status: 'COMPLETED', processedRows: 1, failedRows: 0 })
    expect((await jobOf(jobId)).report).toMatchObject({ created: 1, skipped: 2, failed: 0, unitsIn: 3, inventoryValue: '1800.00', purchasesRegistered: 1, supplierLinks: 1 })
    expect((await product('Permiso A'))?.stock).toBe(3)
  })

  it('cancelación a mitad: el procesador se detiene entre unidades, lo hecho queda y el resto se omite', async () => {
    const jobId = await draft(Array.from({ length: 6 }, (_, index) => ({ rowNumber: index + 2, name: `Cancelable ${index + 1}`, salePrice: '1190', unitCost: '500', quantity: 1 })))

    expect(await mutate('confirmProductImport', { jobId })).toMatchObject({ success: true })
    const before = await ledger()
    let units = 0
    const cancelling = processor({
      pause: async () => {
        units += 1
        if (units === 2) expect(await mutate('cancelProductImport', { jobId })).toMatchObject({ success: true, job: { status: 'CANCELLED' } })
      }
    })

    expect(await cancelling.run(jobId)).toMatchObject({ status: 'CANCELLED', processedRows: 2, failedRows: 0 })
    const rows = await rowsOf(jobId)

    expect(Object.values(rows).map(row => row.state)).toEqual(['DONE', 'DONE', 'SKIPPED', 'SKIPPED', 'SKIPPED', 'SKIPPED'])
    expect(rows[4].error).toBe('No se procesó: la importación se canceló.')
    const after = await ledger()

    expect({ products: after.products - before.products, kardex: after.kardex - before.kardex, journal: after.journal - before.journal }).toEqual({ products: 2, kardex: 2, journal: 2 })
    expect(await jobOf(jobId)).toMatchObject({ status: 'CANCELLED', finishedAt: expect.any(String), report: expect.objectContaining({ created: 2, skipped: 4, failed: 0, unitsIn: 2, inventoryValue: '1000.00' }) })
    // Cancelado no se procesa ni se reintenta; cancelar un trabajo en cola sin procesador también cierra con reporte.
    expect(await processor({ leaseMs: 0 }).run(jobId)).toBeNull()
    expect(await mutate('retryProductImport', { jobId })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_RETRYABLE' })
    expect(await mutate('cancelProductImport', { jobId })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOT_CANCELLABLE' })
    const queued = await draft([{ rowNumber: 2, name: 'Nunca procesado', salePrice: '1190' }])

    await mutate('confirmProductImport', { jobId: queued })
    expect(await mutate('cancelProductImport', { jobId: queued })).toMatchObject({ success: true, job: { status: 'CANCELLED', report: expect.objectContaining({ created: 0, skipped: 1 }) } })
    expect(await product('Nunca procesado')).toBeNull()
  })

  it('guardas: nada que procesar, factura con un producto repetido o demasiado larga, existencias que cambiaron y reintento sin filas recuperables', async () => {
    const empty = await draft([{ rowNumber: 2, name: 'Solo errores', salePrice: 'abc' }])

    expect(await mutate('confirmProductImport', { jobId: empty, onlyValid: true })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOTHING_TO_PROCESS' })
    expect(await jobOf(empty)).toMatchObject({ status: 'PENDING', confirmedAt: null })

    const purchase = { unitCost: '100', quantity: 1, supplier: 'Distribuidora Andina' }
    const twice = await draft([{ rowNumber: 2, name: 'Arroz', barcode: '0770100', ...purchase }, { rowNumber: 3, name: 'Arroz', sku: 'ARR-000001', ...purchase }],
      rows => [2, 3].map(number => ({ id: rows[number].id, stockMode: 'PURCHASE', documentKey: 'G-1', purchaseTaxCode: 'Excluido de IVA' })), [invoice('G-1', '4001')])

    expect(await states(twice)).toEqual({ 2: 'READY', 3: 'READY' })
    expect(await mutate('confirmProductImport', { jobId: twice })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_DOCUMENT_INVALID', message: expect.stringContaining('dos filas del mismo producto') })

    // Una factura se registra completa (máximo 200 líneas, el de una recepción): no se parte.
    const long = await draft(Array.from({ length: 201 }, (_, index) => ({ rowNumber: index + 2, name: `Línea larga ${index + 1}`, ...purchase })), undefined, [invoice('G-2', '4002')])

    expect(await mutate('bulkUpdateProductImportRows', { jobId: long, patch: { filter: {}, stockMode: 'PURCHASE', documentKey: 'G-2', purchaseTaxCode: 'Excluido de IVA' } })).toMatchObject({ success: true, job: { summary: { errorRows: 0, decisionRows: 0, purchases: 1 } } })
    const before = await ledger()

    expect(await mutate('confirmProductImport', { jobId: long })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_DOCUMENT_TOO_LARGE' })
    expect([(await jobOf(long)).status, await ledger()]).toEqual(['PENDING', before])

    // La cantidad es el total que debe quedar (SET): si las existencias cambian después de confirmar, la fila falla sin mover nada.
    const moved = await draft([{ rowNumber: 2, name: 'Arroz', barcode: '0770100', unitCost: '6000', quantity: 12 }], rows => [{ id: rows[2].id, quantityMode: 'SET' }])

    expect(await mutate('confirmProductImport', { jobId: moved })).toMatchObject({ success: true, job: { summary: { unitsIn: 2 } } })
    const rice = String((await product('Arroz Diana'))?.pId)

    await model('Product').update({ stock: 12 }, { where: { pId: rice } })
    await model('InventoryCostLayer').update({ qtyOnHand: 12, valueMinor: 7_200_000 }, { where: { unitId: rice } })
    const untouched = await ledger()

    expect(await processor().run(moved)).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', failedRows: 1 })
    expect((await rowsOf(moved))[2]).toMatchObject({ state: 'FAILED', error: expect.stringContaining('Las existencias cambiaron') })
    expect(await ledger()).toEqual(untouched)
    // El reintento revalida contra el estado actual: ya hay 12, no entra nada y la fila termina sin movimiento.
    expect(await mutate('retryProductImport', { jobId: moved })).toMatchObject({ success: true, job: { status: 'QUEUED' } })
    expect((await rowsOf(moved))[2]).toMatchObject({ state: 'READY', stockMode: 'NONE', currentStock: 12, resultingStock: 12 })
    expect(await processor().run(moved)).toMatchObject({ status: 'COMPLETED', failedRows: 0 })
    expect(await ledger()).toEqual(untouched)

    // Reintento sin nada recuperable: el trabajo conserva su estado.
    const stuck = await draft([{ rowNumber: 2, name: 'Atascado', barcode: '0009999', salePrice: '1190' }])

    await mutate('confirmProductImport', { jobId: stuck })
    await model('Product').create({ pName: 'Dueño del código', pCode: 'OWN-1', ProBarCode: '0009999', pState: 1, idStore: STORE, manageStock: true, stock: 0 })
    expect(await processor().run(stuck)).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', failedRows: 1 })
    // Sin permiso para lo que la fila iba a hacer, el reintento no toca nada.
    expect(await mutate('retryProductImport', { jobId: stuck }, context({ products: ['read'] }))).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_FORBIDDEN' })
    expect([(await jobOf(stuck)).status, (await rowsOf(stuck))[2].state]).toEqual(['COMPLETED_WITH_ERRORS', 'FAILED'])
    expect(await mutate('retryProductImport', { jobId: stuck })).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_NOTHING_TO_RETRY' })
    expect(await jobOf(stuck)).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', failedRows: 1 })
    expect((await rowsOf(stuck))[2]).toMatchObject({ state: 'FAILED', error: expect.stringContaining('Dueño del código') })
    expect(await product('Atascado')).toBeNull()

    // Referencia (SKU): la base no tiene índice único; la unicidad la dan la validación (una referencia existente es
    // un producto EXISTING) y el alta serializada del procesador, que rechaza la que se tomó después de confirmar.
    const referenced = await draft([{ rowNumber: 2, name: 'Con referencia', sku: 'ref-77', salePrice: '1190' }])

    await mutate('confirmProductImport', { jobId: referenced })
    await model('Product').create({ pName: 'Dueño de la referencia', pCode: 'REF-77', pState: 1, idStore: STORE, manageStock: true, stock: 0 })
    expect(await processor().run(referenced)).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', failedRows: 1 })
    expect((await rowsOf(referenced))[2]).toMatchObject({ state: 'FAILED', error: expect.stringContaining('SKU') })
    expect(await model('Product').count({ where: { pCode: 'REF-77' } })).toBe(1)
    const existing = await draft([{ rowNumber: 2, name: 'Otra con la misma referencia', sku: 'REF-77', salePrice: '1190' }])

    expect((await rowsOf(existing))[2]).toMatchObject({ kind: 'EXISTING', action: 'UPDATE' })
  })

  it('progreso: publica tras cada lote y al terminar; la suscripción exige permiso para importar o ver costos', async () => {
    const jobId = await draft(Array.from({ length: 5 }, (_, index) => ({ rowNumber: index + 2, name: `Progreso ${index + 1}`, salePrice: '1190' })))

    await mutate('confirmProductImport', { jobId })
    const seen: Array<[string, number]> = []

    expect(await processor({ batch: 2, onProgress: (job: { status: string, processedRows: number }) => { seen.push([job.status, job.processedRows]) } }).run(jobId)).toMatchObject({ status: 'COMPLETED' })
    expect(seen).toEqual([['PROCESSING', 2], ['PROCESSING', 4], ['PROCESSING', 5], ['COMPLETED', 5]])
    expect(runner().progressOf(STORE, { id: jobId, status: 'COMPLETED', totalRows: 5, processedRows: 5, failedRows: 0 } as never)).toEqual({ storeId: STORE, jobId, status: 'COMPLETED', totalRows: 5, processedRows: 5, failedRows: 0 })
    const { QUERY_POLICIES } = await import('@shared/infrastructure/authorization/operation-policies')

    expect(QUERY_POLICIES.productImportProgress).toEqual({ kind: 'permission', anyOf: [['products', 'create'], ['products', 'update'], ['inventory', 'read'], ['purchases', 'read'], ['finance', 'read']] })
    // Sin procesador iniciado (pruebas), encolar no dispara nada en segundo plano.
    runner().enqueueProductImport(STORE, jobId)
    expect((await jobOf(jobId)).status).toBe('COMPLETED')
  })

  it('repetir un cambio del borrador (fila, bloque, facturas o margen) deja exactamente lo mismo', async () => {
    const jobId = await draft([
      { rowNumber: 2, name: 'Repetido A', salePrice: '1190', unitCost: '500', quantity: 2, supplier: 'Distribuidora Andina' },
      { rowNumber: 3, name: 'Repetido B', salePrice: '2380' }
    ])
    const rows = await rowsOf(jobId)
    const snapshot = async () => { const { updatedAt: _at, ...job } = await jobOf(jobId)

 return { job, rows: await rowsOf(jobId) } }
    const steps: Array<[string, Record<string, unknown>, (seen: Awaited<ReturnType<typeof snapshot>>) => unknown, unknown]> = [
      ['updateProductImportRows', { jobId, patches: [{ id: rows[2].id, salePrice: '1500' }] }, seen => seen.rows[2].salePrice, '1500.00'],
      ['bulkUpdateProductImportRows', { jobId, patch: { filter: {}, category: 'Granos' } }, seen => [seen.rows[2].category, seen.rows[3].category], ['Granos', 'Granos']],
      ['setProductImportDocuments', { jobId, documents: [invoice('R-1', '9001')] }, seen => (seen.job.documents as Array<{ docNumber: string }>).map(item => item.docNumber), ['9001']]
    ]

    for (const [name, args, read, value] of steps) {
      expect(await mutate(name, args)).toMatchObject({ success: true })
      const first = await snapshot()

      expect(read(first)).toEqual(value)
      expect(await mutate(name, args)).toMatchObject({ success: true })
      expect(await snapshot()).toEqual(first)
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await mutate('setProductImportTargetMargin', { percent: '30' })).toMatchObject({ success: true })
      expect((await mutate('validateProductImport', { jobId })).job.summary).toMatchObject({ targetMarginPercent: '30.00' })
    }
    await mutate('setProductImportTargetMargin', { percent: null })
    expect([await product('Repetido A'), await product('Repetido B')]).toEqual([null, null])
  })

  it('una persona corrige una fila mientras otra cambia todas: quedan los dos cambios', async () => {
    const jobId = await draft([{ rowNumber: 2, name: 'Cruzado A', salePrice: '1190' }, { rowNumber: 3, name: 'Cruzado B', salePrice: '2380' }])
    const rows = await rowsOf(jobId)
    const answers = await Promise.all([
      mutate('bulkUpdateProductImportRows', { jobId, patch: { filter: {}, category: 'Granos' } }),
      mutate('updateProductImportRows', { jobId, patches: [{ id: rows[2].id, salePrice: '1500' }] })
    ])

    expect(answers.map(answer => answer.success)).toEqual([true, true])
    const after = await rowsOf(jobId)

    expect([after[2], after[3]].map(row => [row.category, row.salePrice])).toEqual([['Granos', '1500.00'], ['Granos', '2380.00']])
  })
})
