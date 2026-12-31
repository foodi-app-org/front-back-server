/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Importación masiva de productos y métricas financieras (solo lectura del flujo existente de product_imports):
 * importar catálogo, inventario inicial o una compra NO crea ventas, ingreso, costo de ventas ni utilidad; una compra
 * importada aparece en compras y mercancía recibida; al vender después una unidad importada, el costo de ventas toma el
 * costo importado y la utilidad bruta cuadra con valores exactos.
 */
const STORE = 'store-fin-import-it'
const actor = { id: 'owner-fin-import', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)
const mockProfile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: false }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...mockProfile })) }))

jest.setTimeout(300_000)

const FULL = { products: ['read', 'create', 'update'], categories: ['create', 'update'], purchases: ['read', 'update', 'approve'], suppliers: ['update'], finance: ['approve'], inventory: ['update', 'approve'], settings: ['update'] }
const imports = () => require('../../product_imports/interfaces/graphql/resolvers/product-imports.resolver').productImportsResolvers
const runner = () => require('../../product_imports/infrastructure/processing/product-import-runner') as typeof import('../../product_imports/infrastructure/processing/product-import-runner')
const context = () => ({
  restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) },
  access: { idStore: STORE, isOwner: true, permissions: FULL }
})
const PERIOD = { preset: 'custom', timezone: 'America/Bogota', startAt: '2026-11-01T05:00:00.000Z', endAt: '2027-01-01T05:00:00.000Z' }
const SALES_METRICS = ['gross_sales', 'net_sales', 'revenue_ex_tax', 'orders', 'units_sold', 'tax_collected', 'refunds', 'cogs', 'net_cogs', 'gross_profit']

describe('Importación masiva y métricas financieras — integración SQLite', () => {
  const tenant = () => sandbox.db.tenant
  const mutate = (name: string, args: Record<string, unknown>) => imports().Mutation[name](null, args, context())
  const query = (name: string, args: Record<string, unknown>) => imports().Query[name](null, args, context())
  const repo = () => new (require('../infrastructure/repositories/sequelize.dashboard.repository').SequelizeDashboardCommercialRepository)(tenant())
  const trend = async (metrics: string[]) => await repo().getSalesTrend(PERIOD as never, metrics)
  const totals = (result: Awaited<ReturnType<typeof trend>>) => Object.fromEntries((result.metrics ?? []).map(metric => [metric.id, metric.value]))
  let supplierId = ''
  let sequence = 0
  const importRows = async (rows: Array<Record<string, unknown>>, decide?: (byRow: Record<number, { id: string }>) => Array<Record<string, unknown>>, documents?: Array<Record<string, unknown>>): Promise<string> => {
    sequence += 1
    const { job } = await mutate('createProductImport', { idempotencyKey: `fin-import-key-${String(sequence).padStart(3, '0')}`, fileName: `lote-${sequence}.csv` })

    expect(await mutate('appendProductImportRows', { jobId: job.id, rows })).toMatchObject({ success: true })
    if (documents) expect(await mutate('setProductImportDocuments', { jobId: job.id, documents })).toMatchObject({ success: true })
    expect(await mutate('validateProductImport', { jobId: job.id })).toMatchObject({ success: true })
    if (decide) {
      const byRow = Object.fromEntries(((await query('productImportRows', { jobId: job.id, limit: 200 })).items as Array<{ id: string, rowNumber: number }>).map(row => [row.rowNumber, row]))

      expect(await mutate('updateProductImportRows', { jobId: job.id, patches: decide(byRow) })).toMatchObject({ success: true })
    }
    expect(await mutate('confirmProductImport', { jobId: job.id })).toMatchObject({ success: true })
    expect(await runner().createProductImportProcessor(STORE, {}).run(job.id)).toMatchObject({ status: 'COMPLETED', failedRows: 0 })

    return job.id
  }
  const product = async (name: string) => await sandbox.db.models.Product.schema(tenant()).findOne({ attributes: ['pId', 'stock'], where: { pName: name }, raw: true }) as unknown as { pId: string, stock: number }

  beforeAll(async () => {
    await sandbox.setup()
    await sandbox.db.connect().query(`UPDATE "${tenant()}.partition_policy" SET "activeFromUtc"='2025-01-01T00:00:00.000Z'`)
    const parties = require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers

    supplierId = (await parties.Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina', isSupplier: true, isCustomer: false }, profile: { vatResponsible: true, validFrom: '2026-01-01' }
    }, context())).thirdParty.id
  })
  afterAll(async () => { await sandbox.teardown() })

  it('importar catálogo, inventario inicial y una compra no produce ventas, ingreso, costo de ventas ni utilidad; la compra aparece en compras y mercancía recibida', async () => {
    await importRows([
      { rowNumber: 2, name: 'Lentejas 500g', barcode: '0001234', salePrice: '5950' },
      { rowNumber: 3, name: 'Panela 1kg', barcode: '0005555', salePrice: '5950', unitCost: '3000', quantity: 20 },
      { rowNumber: 4, name: 'Azúcar 1kg', barcode: '0007777', salePrice: '4760', unitCost: '3000', quantity: 10, supplier: 'Distribuidora Andina', purchaseTaxCode: 'Excluido de IVA' }
    ], byRow => [{ id: byRow[4].id, stockMode: 'PURCHASE', documentKey: 'F-1' }],
    [{ key: 'F-1', supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: '1001', issueDate: '2026-12-01', dueDate: '2026-12-31' }])
    expect((await product('Panela 1kg')).stock).toBe(20)
    const result = await trend([...SALES_METRICS, 'gross_margin', 'markup', 'purchases_gross', 'goods_received', 'purchases_net', 'inventory_write_offs'])
    const t = totals(result)

    // Ventas, ingreso, costo de ventas y utilidad: nada (0; los porcentajes sin ingreso no existen).
    for (const id of SALES_METRICS) expect([id, t[id]]).toEqual([id, 0])
    expect(t.gross_margin).toBeNull()
    expect(t.markup).toBeNull()
    expect(t.inventory_write_offs).toBe(0)
    // La compra: 10 × 3.000 = 30.000 facturados y recibidos (el inventario inicial NO es compra).
    expect(t.purchases_gross).toBe(30000)
    expect(t.purchases_net).toBe(30000)
    expect(t.goods_received).toBe(30000)
    expect(result.coverage).toEqual({ unitsPct: null, amountPct: null, soldUnits: 0, unknownCostUnits: 0 })
    // Los intervalos futuros no tienen cifra (null); los demás, 0.
    expect(result.points.every(point => [0, null].includes(point.metrics!.find(metric => metric.id === 'gross_sales')!.value))).toBe(true)
  })

  it('al vender una unidad importada con inventario inicial, el costo de ventas es el costo importado y la utilidad bruta cuadra', async () => {
    const panela = await product('Panela 1kg')
    const doneStatus = ((await sandbox.db.connect().query(`SELECT "idStatus" FROM "${tenant()}.order_status_types" WHERE "state" = 4 LIMIT 1`, { type: 'SELECT' as never })) as Array<{ idStatus: string }>)[0].idStatus
    const saleAt = new Date('2026-12-05T15:00:00.000Z')
    // Venta de 1 Panela a 5.950 con IVA incluido 950: ingreso sin impuestos 5.000.
    const sale = await require('../../status_order/__tests__/support/seed-sale').seedSale(STORE, {
      pCodeRef: 'IMP-SALE-1', idStatus: doneStatus, createdAt: saleAt, totalProductsPrice: 5950, netTotal: 5950, taxIncludedTotal: 950,
      lines: [{ productId: panela.pId, name: 'Panela 1kg', unitPrice: 5950, quantity: 1 }]
    })
    const cash = new (require('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)

    await cash.transaction(async (tx: unknown, transaction: unknown) => {
      await sandbox.db.models.Product.schema(tenant()).update({ stock: panela.stock - 1 }, { where: { pId: panela.pId }, transaction })
      const costing = new (require('../../inventory_valuation/application/sale-costing').SaleCosting)(STORE, transaction, { now: () => saleAt })

      await costing.issue({ unitType: 'PRODUCT', unitId: panela.pId }, 1, 'IMP-SALE-1')
      await costing.post(tx, { saleRef: 'IMP-SALE-1', saleId: sale.saleId, actorId: actor.id, accountingDate: '2026-12-05' })
    })
    const result = await trend([...SALES_METRICS, 'gross_margin', 'markup', 'avg_profit_per_sale', 'cost_coverage_units', 'purchases_gross'])
    const t = totals(result)

    // 20 unidades importadas a 3.000: el costo de la unidad vendida es 3.000 (el costo congelado, no el precio de venta).
    expect(t).toMatchObject({ gross_sales: 5950, net_sales: 5950, tax_collected: 950, revenue_ex_tax: 5000, orders: 1, units_sold: 1, cogs: 3000, net_cogs: 3000, gross_profit: 2000, gross_margin: 40, markup: 66.67, avg_profit_per_sale: 2000, cost_coverage_units: 100 })
    // La compra importada sigue en compras y no se mezcla con ventas ni utilidad.
    expect(t.purchases_gross).toBe(30000)
    expect(result.coverage).toEqual({ unitsPct: 100, amountPct: null, soldUnits: 1, unknownCostUnits: 0 })
    const byProduct = await repo().getProfitability(PERIOD as never, { dimension: 'PRODUCT', order: 'PROFIT_DESC', limit: 10, offset: 0 })

    expect(byProduct.rows).toEqual([expect.objectContaining({ id: panela.pId, name: 'Panela 1kg', units: 1, cost: 3000, belowCost: false })])
  })

  it('importar de nuevo (idempotente) no altera ventas ni utilidad', async () => {
    const before = totals(await trend(['gross_sales', 'gross_profit', 'cogs']))

    await importRows([{ rowNumber: 2, name: 'Sal marina' }])
    expect(totals(await trend(['gross_sales', 'gross_profit', 'cogs']))).toEqual(before)
  })
})
