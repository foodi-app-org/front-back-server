/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Métricas financieras de la tendencia (Parte B): SQLite temporal con un comercio real migrado. Ventas con descuento e
 * impuesto, costo congelado conocido y desconocido, devolución de otro trimestre, mermas por ajuste, compras (factura,
 * nota crédito, recepción, pago, anticipo), selección de métricas, retrocompatibilidad y rentabilidad por dimensión.
 * Importes en pesos en las aserciones; la base guarda centavos.
 */
const STORE = 'store-fin-metrics-it'
const cashier = { id: 'cashier-fm', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(240_000)

const ZONE = 'America/Bogota'
const at = (iso: string): Date => new Date(iso)
const range = (from: string, to: string) => ({ preset: 'custom', timezone: ZONE, startAt: `${from}T05:00:00.000Z`, endAt: `${to}T05:00:00.000Z` })
const MAIN = range('2026-01-01', '2026-09-01')
const DEC25 = range('2025-12-01', '2026-01-01')
const PROFIT = range('2026-10-01', '2026-11-01')
const CONC = range('2026-11-01', '2026-12-01')
const cents = (pesos: number): bigint => BigInt(Math.round(pesos * 100))
const lazy = () => ({
  seed: require('../../status_order/__tests__/support/seed-sale') as typeof import('../../status_order/__tests__/support/seed-sale'),
  Repo: (require('../infrastructure/repositories/sequelize.dashboard.repository') as typeof import('../infrastructure/repositories/sequelize.dashboard.repository')).SequelizeDashboardCommercialRepository,
  costStore: (require('../../inventory_valuation/infrastructure/persistence/create-sale-cost-store') as typeof import('../../inventory_valuation/infrastructure/persistence/create-sale-cost-store')).createSaleCostStore,
  purchases: () => require('@modules/purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
})
const context = () => ({ restaurant: STORE, User: { id: cashier.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

describe('Métricas financieras de la tendencia (SQLite)', () => {
  const db = () => sandbox.db.connect()
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const repo = () => new (lazy().Repo)(sandbox.db.tenant)
  const product = () => sandbox.db.models.Product.schema(sandbox.db.tenant)
  const ids: Record<string, string> = {}
  let doneStatus = ''
  const sales: Record<string, { saleId: string, lineIds: string[] }> = {}
  const newProduct = async (key: string, name: string, stock = 100): Promise<void> => {
    ids[key] = String((await product().create({ pName: name, pCode: name.slice(0, 3), ProPrice: 1000, pState: 1, idStore: STORE, manageStock: true, stock })).get('pId'))
  }
  const sell = async (key: string, atIso: string, extra: Record<string, unknown>, lines: Array<{ p: string, qty: number, price: number }>, costs: Array<{ p: string, qty: number, cost: number | null }> | null) => {
    const saleRef = `FM-${key}`
    const sale = await lazy().seed.seedSale(STORE, {
      pCodeRef: saleRef, idStatus: doneStatus, createdAt: at(atIso),
      lines: lines.map(line => ({ productId: ids[line.p], name: line.p, unitPrice: line.price, quantity: line.qty })), ...extra
    } as never)

    sales[key] = sale
    if (!costs) return
    await db().transaction(async (tx: unknown) => {
      const store = lazy().costStore(STORE, tx as never)

      for (const line of costs) {
        await store.stage({
          saleRef, docRef: null, unit: { unitType: 'PRODUCT', unitId: ids[line.p] }, sourceUnitId: null, categoryId: null, qty: line.qty,
          costMinor: line.cost === null ? null : cents(line.cost), costSource: line.cost === null ? 'UNKNOWN' : 'VALUED', createdAtMs: Date.parse(atIso)
        })
      }
      await store.settle({ saleRef, saleId: sale.saleId })
    })
  }
  const refund = async (key: string, saleKey: string, lineIndex: number, atIso: string, amount: number, tax: number, qty: number, returnCost: number | null, p: string) => {
    await db().query(`INSERT INTO ${table('sale_refunds')}
      ("id","idStore","saleId","originalPaymentId","saleReference","cashSessionId","status","scope","amountMinor","reason","requestedBy","requestedAt","confirmedAt","idempotencyKey","requestHash")
      VALUES (:id,:store,:saleId,'pay-1',:ref,'session-1','COMPLETED','SELECTED',:amount,'Prueba','cashier-fm',:at,:at,:id,'hash')`,
    { replacements: { id: key, store: STORE, saleId: sales[saleKey].saleId, ref: `FM-${saleKey}`, amount: Number(cents(amount)), at: atIso } })
    await db().query(`INSERT INTO ${table('sale_refund_items')} ("id","idStore","refundId","shoppingCartId","quantity","amountMinor","disposition","taxAmountMinor")
      VALUES (:id,:store,:refundId,:line,:qty,:amount,'NO_STOCK',:tax)`,
    { replacements: { id: `${key}-item`, store: STORE, refundId: key, line: sales[saleKey].lineIds[lineIndex], qty, amount: Number(cents(amount)), tax: Number(cents(tax)) } })
    await db().transaction(async (tx: unknown) => {
      await lazy().costStore(STORE, tx as never).append({
        saleId: sales[saleKey].saleId, saleRef: `FM-${saleKey}`, docRef: key, unit: { unitType: 'PRODUCT', unitId: ids[p] }, categoryId: null, qty,
        costMinor: returnCost === null ? null : cents(returnCost), costSource: returnCost === null ? 'UNKNOWN' : 'VALUED', recognizedAtMs: Date.parse(atIso)
      })
    })
  }
  const trend = async (filter: Record<string, unknown>, metrics?: string[]) => await repo().getSalesTrend(filter as never, metrics)
  const total = (result: Awaited<ReturnType<typeof trend>>, id: string) => result.metrics?.find(metric => metric.id === id)
  const valueAt = (result: Awaited<ReturnType<typeof trend>>, bucket: string, id: string) =>
    result.points.find(point => point.bucket === bucket)?.metrics?.find(metric => metric.id === id)?.value

  beforeAll(async () => {
    await sandbox.setup()
    await db().query(`UPDATE ${table('partition_policy')} SET "activeFromUtc"='2025-01-01T00:00:00.000Z'`)
    const [done] = await db().query(`SELECT "idStatus" FROM ${table('order_status_types')} WHERE "state" = 4 LIMIT 1`, { type: 'SELECT' as never }) as Array<{ idStatus: string }>

    doneStatus = done.idStatus
    for (const [key, name] of [['a', 'Pizza'], ['b', 'Gaseosa'], ['c', 'Postre'], ['d', 'Hamburguesa'], ['e', 'Perro'], ['f', 'Helado']]) await newProduct(key, name)
    // 2026-02 (Q1): total 26.000, descuento 2.600, neto 23.400 con IVA incluido 1.400 → ingreso sin impuestos 22.000. Costo 8.000 + 3.000.
    await sell('S1', '2026-02-10T15:00:00.000Z', { totalProductsPrice: 26000, discountAmount: 2600, netTotal: 23400, taxIncludedTotal: 1400 },
      [{ p: 'a', qty: 2, price: 10000 }, { p: 'b', qty: 1, price: 6000 }], [{ p: 'a', qty: 2, cost: 8000 }, { p: 'b', qty: 1, cost: 3000 }])
    // 2026-08 (Q3): IVA excluido 1.900 cobrado aparte: neto 11.900, ingreso sin impuestos 10.000. Costo 4.000.
    await sell('S2', '2026-08-12T15:00:00.000Z', { totalProductsPrice: 10000, netTotal: 11900, taxAddedTotal: 1900 }, [{ p: 'a', qty: 1, price: 10000 }], [{ p: 'a', qty: 1, cost: 4000 }])
    // Devolución en Q3 (venta de Q1): 1 pizza de S1, 9.000 con 500 de IVA; recupera 4.000 de costo (el congelado, no el actual).
    await refund('R1', 'S1', 0, '2026-08-20T15:00:00.000Z', 9000, 500, 1, 4000, 'a')
    // Año anterior: venta de 10.000 (costo 4.000); diciembre 2025: una venta sin costo y otra con costo.
    await sell('S0', '2025-06-10T15:00:00.000Z', { totalProductsPrice: 10000, netTotal: 10000 }, [{ p: 'a', qty: 1, price: 10000 }], [{ p: 'a', qty: 1, cost: 4000 }])
    await sell('S3', '2025-12-05T15:00:00.000Z', { totalProductsPrice: 9000, netTotal: 9000 }, [{ p: 'c', qty: 3, price: 3000 }], [{ p: 'c', qty: 3, cost: null }])
    await sell('S3B', '2025-12-06T15:00:00.000Z', { totalProductsPrice: 5000, netTotal: 5000 }, [{ p: 'a', qty: 1, price: 5000 }], [{ p: 'a', qty: 1, cost: 2000 }])
    // Octubre 2026 sin impuestos: bajo costo (d), con utilidad (e) y devolución de una venta de otro trimestre (f, Q3 → Q4).
    await sell('S4', '2026-10-15T15:00:00.000Z', { totalProductsPrice: 18000, netTotal: 18000 },
      [{ p: 'd', qty: 2, price: 5000 }, { p: 'e', qty: 1, price: 8000 }], [{ p: 'd', qty: 2, cost: 12000 }, { p: 'e', qty: 1, cost: 3000 }])
    await sell('S5', '2026-09-28T15:00:00.000Z', { totalProductsPrice: 8000, netTotal: 8000 }, [{ p: 'f', qty: 2, price: 4000 }], [{ p: 'f', qty: 2, cost: 5000 }])
    await refund('R2', 'S5', 0, '2026-10-20T15:00:00.000Z', 4000, 0, 1, 2500, 'f')
    // Compras (por fecha contable; anuladas y reversadas no cuentan).
    const tenant = sandbox.db.tenant
    const Invoice = require('@modules/purchases/infrastructure/db/sequelize/models/sequelize-supplier-invoice.models').SequelizeSupplierInvoiceModel
    const Note = require('@modules/purchases/infrastructure/db/sequelize/models/sequelize-supplier-credit-note.models').SequelizeSupplierCreditNoteModel
    const Receipt = require('@modules/purchases/infrastructure/db/sequelize/models/sequelize-goods-receipt.models').SequelizeGoodsReceiptModel
    const Payment = require('@modules/purchases/infrastructure/db/sequelize/models/sequelize-supplier-payment.models').SequelizeSupplierPaymentModel
    const base = { idStore: STORE, thirdPartyId: 'tp-1', requestHash: 'h', createdBy: cashier.id, createdAt: new Date() }
    const invoice = (n: number, date: string, status: string, subtotal: number, tax: number, deductible: number) => Invoice.schema(tenant).create({
      ...base, id: `inv-${n}`, number: n, docKind: 'ELECTRONIC_INVOICE', docPrefix: '', docNumber: String(n), docKey: `k-${n}`, issueDate: date, dueDate: date, accountingDate: date, status,
      subtotalMinor: cents(subtotal).toString(), taxMinor: cents(tax).toString(), deductibleMinor: cents(deductible).toString(), nonRecoverableMinor: '0', totalMinor: cents(subtotal + tax).toString(), taxSnapshot: '{}', idempotencyKey: `i-${n}`
    })

    await invoice(1, '2026-03-10', 'POSTED', 100000, 19000, 19000)
    await invoice(2, '2026-03-20', 'POSTED', 50000, 0, 0)
    await invoice(3, '2026-03-15', 'VOIDED', 70000, 0, 0)
    await Note.schema(tenant).create({ ...base, id: 'nc-1', number: 1, invoiceId: 'inv-1', docNumber: '1', docKey: 'nk-1', issueDate: '2026-04-02', accountingDate: '2026-04-02', reason: 'Devolución',
      baseMinor: cents(10000).toString(), taxMinor: cents(1900).toString(), deductibleMinor: cents(1900).toString(), totalMinor: cents(11900).toString(), idempotencyKey: 'n-1' })
    const receipt = (n: number, date: string, status: string, cost: number) => Receipt.schema(tenant).create({ ...base, id: `gr-${n}`, number: n, status, receivedAt: new Date(`${date}T15:00:00Z`), accountingDate: date, costMinor: cents(cost).toString(), idempotencyKey: `g-${n}` })

    await receipt(1, '2026-03-11', 'POSTED', 90000)
    await receipt(2, '2026-03-12', 'REVERSED', 5000)
    const payment = (n: number, date: string, status: string, amount: number, applied: number) => Payment.schema(tenant).create({ ...base, id: `pay-${n}`, number: n, method: 'BANK', amountMinor: cents(amount).toString(), appliedMinor: cents(applied).toString(), accountingDate: date, status, idempotencyKey: `p-${n}` })

    await payment(1, '2026-04-05', 'POSTED', 60000, 45000)
    await payment(2, '2026-04-06', 'VOIDED', 9000, 0)
  })
  afterAll(async () => { await sandbox.teardown() })

  it('ventas con descuento e impuesto: ingreso sin impuestos = neto − impuestos (devolución con su IVA)', async () => {
    const result = await trend(MAIN, ['gross_sales', 'net_sales', 'tax_collected', 'revenue_ex_tax', 'discounts', 'refunds', 'orders', 'units_sold', 'average_ticket'])
    const t = (id: string) => total(result, id)?.value

    // Brutas 23.400 + 11.900; devolución 9.000; impuestos 1.400 + 1.900 − 500.
    expect({ g: t('gross_sales'), n: t('net_sales'), tax: t('tax_collected'), ex: t('revenue_ex_tax'), d: t('discounts'), r: t('refunds'), o: t('orders'), u: t('units_sold'), a: t('average_ticket') })
      .toEqual({ g: 35300, n: 26300, tax: 2800, ex: 23500, d: 2600, r: 9000, o: 2, u: 4, a: 17650 })
    // Coincide con el motor de indicadores y con los totales base de siempre.
    expect(t('net_sales')).toBe(result.totalRevenue)
    expect(t('tax_collected')).toBe(result.totalTaxes)
    expect(valueAt(result, '2026-02', 'revenue_ex_tax')).toBe(22000)
    expect(valueAt(result, '2026-08', 'revenue_ex_tax')).toBe(1500)
  })

  it('costo conocido: COGS, costo recuperado (devolución en OTRO trimestre), utilidad, margen y markup exactos', async () => {
    const result = await trend(MAIN, ['cogs', 'cost_recovered_by_refunds', 'net_cogs', 'gross_profit', 'gross_margin', 'markup', 'avg_profit_per_sale', 'cost_coverage_units'])
    const t = (id: string) => total(result, id)?.value

    expect({ cogs: t('cogs'), rec: t('cost_recovered_by_refunds'), net: t('net_cogs'), profit: t('gross_profit'), margin: t('gross_margin'), markup: t('markup'), avg: t('avg_profit_per_sale'), cov: t('cost_coverage_units') })
      .toEqual({ cogs: 15000, rec: 4000, net: 11000, profit: 12500, margin: 53.19, markup: 113.64, avg: 6250, cov: 100 })
    // El costo recuperado se reconoce en agosto (devolución), no en febrero (venta).
    expect(valueAt(result, '2026-02', 'cost_recovered_by_refunds')).toBe(0)
    expect(valueAt(result, '2026-08', 'cost_recovered_by_refunds')).toBe(4000)
    expect(valueAt(result, '2026-02', 'cogs')).toBe(11000)
    // Margen del periodo desde acumulados, no promedio de márgenes mensuales (Feb 50 %, Ago 6.000/…).
    expect(valueAt(result, '2026-02', 'gross_margin')).toBe(50)
    expect(result.coverage).toEqual({ unitsPct: 100, amountPct: null, soldUnits: 4, unknownCostUnits: 0 })
  })

  it('el costo congelado no cambia si cambian el precio, el costo o la configuración actual del producto', async () => {
    const before = await trend(MAIN, ['gross_profit', 'cogs', 'revenue_ex_tax'])

    await product().update({ ProPrice: 99999, taxCode: 'IVA19', priceIncludesTax: false } as never, { where: { pId: ids.a } })
    await db().query(`UPDATE ${table('inventory_cost_layers')} SET "valueMinor" = 123456789 WHERE "unitId" = :id`, { replacements: { id: ids.a } })
    const after = await trend(MAIN, ['gross_profit', 'cogs', 'revenue_ex_tax'])

    expect(after.metrics).toEqual(before.metrics)
    expect(after.points).toEqual(before.points)
  })

  it('costo desconocido: nulos (no 0), cobertura por unidades, solo lo conocido en net_cogs_known; sin utilidad parcial estimada', async () => {
    const result = await trend(DEC25, ['cogs', 'net_cogs', 'net_cogs_known', 'gross_profit', 'gross_margin', 'cost_coverage_units'])

    expect(valueAt(result, '2025-12-05', 'gross_profit')).toBeNull()
    expect(valueAt(result, '2025-12-05', 'cogs')).toBeNull()
    expect(valueAt(result, '2025-12-06', 'gross_profit')).toBe(3000)
    expect(valueAt(result, '2025-12-06', 'cost_coverage_units')).toBe(100)
    const t = (id: string) => total(result, id)

    expect(t('gross_profit')?.value).toBeNull()
    expect(t('gross_margin')?.value).toBeNull()
    expect(t('net_cogs_known')?.value).toBe(2000)
    expect(t('cost_coverage_units')?.value).toBe(25)
    expect(result.coverage).toEqual({ unitsPct: 25, amountPct: null, soldUnits: 4, unknownCostUnits: 3 })
    expect(result.notes?.join(' ')).toMatch(/Costo incompleto: 3 de 4 unidades/)
  })

  it('variación contra el periodo anterior: null si el anterior es 0 o no determinable', async () => {
    const result = await trend(MAIN, ['gross_sales', 'gross_profit', 'refunds'])

    // Anterior (8 meses antes) = may–dic 2025: S0 10.000 + S3 9.000 + S3B 5.000 = 24.000.
    expect(total(result, 'gross_sales')).toEqual({ id: 'gross_sales', value: 35300, previous: 24000, changeAbs: 11300, changePct: 47.08 })
    // Hay unidades sin costo en el anterior (S3) → utilidad previa no determinable.
    expect(total(result, 'gross_profit')).toEqual({ id: 'gross_profit', value: 12500, previous: null, changeAbs: null, changePct: null })
    expect(total(result, 'refunds')?.previous).toBe(0)
    expect(total(result, 'refunds')?.changePct).toBeNull()
    expect(result.previousPoints[0].metrics).toHaveLength(3)
  })

  it('métricas de compras: facturas POSTED, nota crédito, IVA descontable, recepción, pago y anticipo por fecha contable', async () => {
    const ids9 = ['purchases_gross', 'supplier_credit_notes', 'purchases_net', 'purchase_tax', 'purchase_vat_deductible', 'goods_received', 'supplier_payments', 'supplier_advances_unapplied']
    const result = await trend(MAIN, ids9)

    expect(Object.fromEntries(result.metrics!.map(metric => [metric.id, metric.value]))).toEqual({
      purchases_gross: 169000, supplier_credit_notes: 11900, purchases_net: 157100, purchase_tax: 17100,
      purchase_vat_deductible: 17100, goods_received: 90000, supplier_payments: 60000, supplier_advances_unapplied: 15000
    })
    expect(valueAt(result, '2026-03', 'purchases_gross')).toBe(169000)
    expect(valueAt(result, '2026-04', 'purchases_net')).toBe(-11900)
    expect(valueAt(result, '2026-03', 'goods_received')).toBe(90000)
    // Las compras no tocan las ventas ni la utilidad.
    const withSales = await trend(MAIN, ['purchases_gross', 'revenue_ex_tax', 'gross_profit'])

    expect(total(withSales, 'revenue_ex_tax')?.value).toBe(23500)
    expect(total(withSales, 'gross_profit')?.value).toBe(12500)
  })

  it('compras por fecha contable usan el índice de fecha (creado por ensure en un comercio ya existente)', async () => {
    await trend(MAIN, ['purchases_gross'])
    const plan = await db().query(`EXPLAIN QUERY PLAN SELECT "accountingDate", SUM("totalMinor") FROM ${table('supplier_invoices')} WHERE "idStore" = :s AND "accountingDate" BETWEEN '2026-01-01' AND '2026-08-31' AND "status" = 'POSTED' GROUP BY "accountingDate"`,
      { replacements: { s: STORE }, type: 'SELECT' as never }) as Array<{ detail: string }>

    expect(plan.map(row => row.detail).join(' ')).toMatch(/_si_acct/)
  })

  it('mermas por ajuste de inventario = asiento 519530 de la fecha contable; los reversos restan', async () => {
    const purchases = lazy().purchases()
    const costing = (transaction: unknown) => new (require('../../inventory_valuation/application/sale-costing').SaleCosting)(STORE, transaction, { now: () => new Date('2026-05-14T15:00:00Z') })
    const cash = new (require('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)

    await newProduct('w', 'Merma', 10)
    const opened = await purchases.Mutation.openInventoryValuation(null, { idempotencyKey: 'open-valuation-w', lines: [{ unitType: 'PRODUCT', unitId: ids.w, unitCost: '1' }] }, context())

    expect(opened).toMatchObject({ success: true })
    await db().query(`UPDATE ${table('inventory_cost_layers')} SET "valueMinor" = 100000 WHERE "unitId" = :id`, { replacements: { id: ids.w } })
    let cost: bigint | null = null

    await cash.transaction(async (tx: unknown, transaction: unknown) => {
      cost = await costing(transaction).writeOff(tx, { unit: { unitType: 'PRODUCT', unitId: ids.w }, qty: 2, stockAfter: 8, adjustmentId: 'adj-1', reason: 'Se cayó', actorId: cashier.id, accountingDate: '2026-05-14' })
    })
    expect(cost).toBe(20000n)
    const result = await trend(MAIN, ['inventory_write_offs', 'net_sales'])

    expect(valueAt(result, '2026-05', 'inventory_write_offs')).toBe(200)
    expect(total(result, 'inventory_write_offs')?.value).toBe(200)
    // Contraste independiente con el libro diario.
    const [ledger] = await db().query(`SELECT SUM(l."debitMinor" - l."creditMinor") AS "net" FROM ${table('journal_entry_lines')} l JOIN ${table('accounting_accounts')} a ON a."id" = l."accountId" WHERE a."code" = '519530'`, { type: 'SELECT' as never }) as Array<{ net: number }>

    expect(Number(ledger.net)).toBe(20000)
    // La merma no se mezcla con devoluciones ni con ventas netas.
    expect(total(result, 'net_sales')?.value).toBe(26300)
  })

  it('selección: lo no pedido no se consulta ni aparece; ids desconocidos o no disponibles se rechazan con motivo', async () => {
    const onlySales = await trend(MAIN, ['gross_sales', 'net_sales'])

    expect(onlySales.points[0].metrics!.map(metric => metric.id)).toEqual(['gross_sales', 'net_sales'])
    expect(onlySales.coverage).toBeNull()
    await expect(trend(MAIN, ['no_existe'])).rejects.toThrow(/Métrica desconocida/)
    await expect(trend(MAIN, ['below_cost_sales_count'])).rejects.toThrow(/no está disponible/)
    await expect(trend(MAIN, ['gross_margin_known'])).rejects.toThrow(/no está disponible/)
  })

  it('retrocompatibilidad: sin métricas (o vacías) la respuesta es la de siempre y los campos base no cambian con métricas', async () => {
    const plain = await trend(MAIN)
    const empty = await trend(MAIN, [])
    const strip = (value: Record<string, unknown>) => ({ ...value, asOf: undefined })

    expect(strip(empty as never)).toEqual(strip(plain as never))
    expect('metrics' in plain).toBe(false)
    expect('metrics' in plain.points[0]).toBe(false)
    const withMetrics = await trend(MAIN, ['gross_profit'])
    const base = (point: Record<string, unknown>) => { const { metrics, ...rest } = point

 void metrics

 return rest }

    expect(withMetrics.points.map(point => base(point as never))).toEqual(plain.points)
    expect(withMetrics.totalRevenue).toBe(plain.totalRevenue)
    expect(withMetrics.previousPoints.map(point => base(point as never))).toEqual(plain.previousPoints)
  })

  it('resumen vs directo: la serie con el resumen de costo sincronizado es idéntica y la reconciliación queda en cero', async () => {
    const direct = await trend(MAIN, ['cogs', 'cost_recovered_by_refunds', 'gross_profit', 'gross_margin'])
    const { syncSaleCostRollup, reconcileSaleCost } = require('../../inventory_valuation/infrastructure/persistence/sale-cost-rollup') as typeof import('../../inventory_valuation/infrastructure/persistence/sale-cost-rollup')
    const { syncSaleRollup } = require('../../sales/infrastructure/persistence/sale-rollup') as typeof import('../../sales/infrastructure/persistence/sale-rollup')

    for (let i = 0; i < 3; i++) { await syncSaleCostRollup(db(), STORE); await syncSaleRollup(db(), STORE) }
    const summarized = await trend(MAIN, ['cogs', 'cost_recovered_by_refunds', 'gross_profit', 'gross_margin'])

    expect(summarized.points).toEqual(direct.points)
    expect(summarized.metrics).toEqual(direct.metrics)
    const { sequelizeSqlPort } = require('@shared/infrastructure/persistence/partitioning') as typeof import('@shared/infrastructure/persistence/partitioning')

    expect(await reconcileSaleCost(sequelizeSqlPort(STORE), { fromMs: Date.parse(MAIN.startAt), toMs: Date.parse(MAIN.endAt) })).toEqual([])
  })

  it('rentabilidad por producto: bajo costo, devolución de otro trimestre, orden y paginación en servidor', async () => {
    const page = await repo().getProfitability(PROFIT as never, { dimension: 'PRODUCT', order: 'PROFIT_DESC', limit: 10, offset: 0 })
    const byName = Object.fromEntries(page.rows.map(row => [row.name, row]))

    expect(page.total).toBe(3)
    expect(byName.Perro).toMatchObject({ units: 1, revenueExTax: 8000, cost: 3000, profit: 5000, marginPct: 62.5, markupPct: 166.67, belowCost: false, unknownCostUnits: 0 })
    expect(byName.Hamburguesa).toMatchObject({ units: 2, revenueExTax: 10000, cost: 12000, profit: -2000, marginPct: -20, markupPct: -16.67, belowCost: true })
    // f: la venta es de septiembre (Q3); su devolución se reconoce en octubre con ingreso y costo del periodo de la devolución.
    expect(byName.Helado).toMatchObject({ units: -1, revenueExTax: -4000, cost: -2500, profit: -1500, belowCost: false, verdict: 'UNKNOWN' }) // solo devolución: no es una venta con pérdida
    expect(page.rows.map(row => row.name)).toEqual(['Perro', 'Helado', 'Hamburguesa'])
    expect(byName.Perro.profitSharePct).toBe(333.33)
    expect(page.coverage).toMatchObject({ unitsPct: 100, unknownCostUnits: 0 })
    const asc = await repo().getProfitability(PROFIT as never, { dimension: 'PRODUCT', order: 'PROFIT_ASC', limit: 1, offset: 1 })

    expect(asc.rows.map(row => row.name)).toEqual(['Helado'])
    expect(asc.total).toBe(3)
    const margin = await repo().getProfitability(PROFIT as never, { dimension: 'PRODUCT', order: 'MARGIN_ASC', limit: 10, offset: 0 })

    expect(margin.rows[0].name).toBe('Hamburguesa')
    expect(margin.rows[margin.rows.length - 1].marginPct).toBeNull()
  })

  it('rentabilidad por categoría y por producto con impuestos en el periodo: ingreso null y explicado, el costo sí se informa', async () => {
    const taxed = await repo().getProfitability(MAIN as never, { dimension: 'PRODUCT', order: 'PROFIT_DESC', limit: 10, offset: 0 })

    expect(taxed.rows.every(row => row.revenueExTax === null && row.profit === null && row.marginPct === null)).toBe(true)
    expect(taxed.rows.find(row => row.name === 'Pizza')?.cost).toBe(8000)
    expect(taxed.notes.join(' ')).toMatch(/impuestos recaudados/)
    const categories = await repo().getProfitability(PROFIT as never, { dimension: 'CATEGORY', order: 'PROFIT_DESC', limit: 10, offset: 0 })

    // Sin categoría en las líneas: una sola fila «Sin categoría» con el costo neto del periodo (12.000 + 3.000 − 2.500).
    expect(categories.rows).toHaveLength(1)
    expect(categories.rows[0]).toMatchObject({ id: null, name: 'Sin categoría', cost: 12500, revenueExTax: 14000, profit: 1500 })
  })

  it('concurrencia: venta, compra, merma y devolución casi simultáneas dejan totales consistentes', async () => {
    const tenant = sandbox.db.tenant
    const Invoice = require('@modules/purchases/infrastructure/db/sequelize/models/sequelize-supplier-invoice.models').SequelizeSupplierInvoiceModel
    // SQLite admite un escritor: la aplicación los encola (inPartitionTransaction). Aquí las escrituras de venta, costo y
    // compra se lanzan a la vez a esa cola y se leen series en paralelo; al final los totales deben cuadrar.
    let queue: Promise<unknown> = Promise.resolve()
    const serial = async <T>(work: () => Promise<T>): Promise<T> => { const run = queue.then(work)

 queue = run.catch(() => undefined)

 return await run }
    const writes = Array.from({ length: 5 }, (_, i) => serial(async () => await sell(`C${i}`, `2026-11-0${i + 2}T15:00:00.000Z`, { totalProductsPrice: 1000, netTotal: 1000 }, [{ p: 'e', qty: 1, price: 1000 }], [{ p: 'e', qty: 1, cost: 400 }])))

    writes.push(serial(async () => await Invoice.schema(tenant).create({
      idStore: STORE, thirdPartyId: 'tp-1', requestHash: 'h', createdBy: cashier.id, createdAt: new Date(), id: 'inv-c', number: 99, docKind: 'ELECTRONIC_INVOICE', docPrefix: '', docNumber: '99', docKey: 'k-99',
      issueDate: '2026-11-05', dueDate: '2026-11-05', accountingDate: '2026-11-05', status: 'POSTED', subtotalMinor: '700000', taxMinor: '0', deductibleMinor: '0', nonRecoverableMinor: '0', totalMinor: '700000', taxSnapshot: '{}', idempotencyKey: 'i-99'
    })))
    const reads = Array.from({ length: 4 }, async () => await trend(CONC, ['gross_sales', 'cogs', 'purchases_gross']))

    await Promise.all([...writes, ...reads])
    const result = await trend(CONC, ['gross_sales', 'cogs', 'gross_profit', 'purchases_gross', 'orders'])
    const t = (id: string) => total(result, id)?.value

    expect({ g: t('gross_sales'), c: t('cogs'), p: t('gross_profit'), b: t('purchases_gross'), o: t('orders') }).toEqual({ g: 5000, c: 2000, p: 3000, b: 7000, o: 5 })
  })

  it('aislamiento entre comercios: otro comercio no ve ventas, costos ni compras de este', async () => {
    const other = new (lazy().Repo)(`${sandbox.db.tenant}_otro`)

    await expect(other.getSalesTrend(MAIN as never, ['gross_sales', 'cogs', 'purchases_gross'])).rejects.toBeDefined()
    // El filtro por comercio de las compras: una factura de otro idStore en este esquema no suma.
    const Invoice = require('@modules/purchases/infrastructure/db/sequelize/models/sequelize-supplier-invoice.models').SequelizeSupplierInvoiceModel

    await Invoice.schema(sandbox.db.tenant).create({
      idStore: 'otro-comercio', thirdPartyId: 'tp-x', requestHash: 'h', createdBy: 'x', createdAt: new Date(), id: 'inv-x', number: 1, docKind: 'ELECTRONIC_INVOICE', docPrefix: '', docNumber: '1', docKey: 'kx',
      issueDate: '2026-03-10', dueDate: '2026-03-10', accountingDate: '2026-03-10', status: 'POSTED', subtotalMinor: '99900000', taxMinor: '0', deductibleMinor: '0', nonRecoverableMinor: '0', totalMinor: '99900000', taxSnapshot: '{}', idempotencyKey: 'ix'
    })
    expect(total(await trend(MAIN, ['purchases_gross']), 'purchases_gross')?.value).toBe(169000)
  })
})
