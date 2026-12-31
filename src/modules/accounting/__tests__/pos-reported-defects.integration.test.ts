/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import { auditReconcile } from './support/audit-reconciler'
import type { Query } from './support/rt02-reconciler'

/**
 * Casos hallados por la revisión del 2026-12-21 (simulador `pos-simulation` y lectura de código). Cada uno afirma
 * el resultado correcto con cifras escritas a mano; el libro es la referencia.
 */
const STORE = 'store-defects-it'
const actor = { id: 'owner-def', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)
const profile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: false }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))
jest.setTimeout(300_000)
jest.useFakeTimers({
  now: new Date('2026-05-04T10:00:00-05:00'),
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']
})
const FULL = { dashboard: ['read'], orders: ['read', 'create', 'update', 'approve'], finance: ['read', 'approve'], products: ['read', 'create', 'update', 'delete'], purchases: ['read', 'update', 'approve'], suppliers: ['update'], inventory: ['create', 'read', 'update', 'approve'] }
const context = { restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) }, access: { idStore: STORE, isOwner: true, permissions: FULL } }
const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actor),
  refunds: require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(actor).refunds,
  cancellations: require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory(actor),
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
  purchases: require('../../purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers,
  parties: require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers,
  inventory: require('../../stock/interfaces/graphql/resolvers/inventory-availability.resolver').inventoryAvailabilityResolvers,
  stock: require('../../stock/interfaces/graphql/resolvers/stock.resolver').stockResolvers,
  ReportDataService: require('../../reports/infrastructure/data/report-data.service').ReportDataService,
  dashboard: Object.values(require('../../dashboard_commercial/interfaces/graphql/resolvers/dashboard-commercial.resolver') as Record<string, any>).find(v => v?.Query?.getDashboardSalesTrend)
})

describe('Defectos hallados en la revisión del POS', () => {
  const t = () => sandbox.db.tenant
  const q: Query = async (sql, replacements = {}) => (await sandbox.db.connect().query(sql, { replacements, type: 'SELECT' as never })) as Array<Record<string, unknown>>
  let sessionId = '', cashId = '', supplierId = '', n = 0, date = 4
  /** Cada caso ocupa su propio día: los reportes se piden solo de ese día. */
  const newDay = () => { date++; const d = `2026-05-${String(date).padStart(2, '0')}`

 jest.setSystemTime(new Date(`${d}T20:30:00-05:00`))

 return d }
  const ledger = async (day?: string) => Object.fromEntries((await q(`SELECT a."code" AS code, SUM(l."debitMinor")-SUM(l."creditMinor") AS v FROM "${t()}.journal_entry_lines" l
    JOIN "${t()}.journal_entries" e ON e."id"=l."entryId" JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId" WHERE (:day IS NULL OR e."accountingDate"=:day) GROUP BY a."code"`, { day: day ?? null })).map(r => [String(r.code), Number(r.v) / 100])) as Record<string, number>
  const layers = async () => Number((await q(`SELECT COALESCE(SUM("valueMinor"),0) AS v FROM "${t()}.inventory_cost_layers"`))[0].v) / 100
  const product = async (name: string, price: number, extra: Record<string, unknown> = {}) => String((await sandbox.db.models.Product.schema(t()).create({ pName: name, pCode: name, ProPrice: price, pState: 1, idStore: STORE, manageStock: false, stock: 0, taxCode: 'INC_8', priceIncludesTax: true, ...extra })).get('pId'))
  const addExtra = async (pId: string, price: number) => String((await sandbox.db.models.ProductExtra.schema(t()).create({ pId, extraName: 'Queso', extraPrice: price, exState: 1, state: 1, manageStock: false, stock: 0, idStore: STORE })).get('exPid'))
  const sell = async (pId: string, qty: number, total: number, more: Record<string, unknown> = {}, extras: Array<{ exPid: string, price: number, quantity: number }> = []) => {
    const ref = `D-${++n}`
    const r = await lazy().orders.Mutation.registerSalesStore(null, { input: [{ pId, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}`, cantProducts: qty, comments: '', dataOptional: [], dataExtra: extras.map(e => ({ pId, exPid: e.exPid, exState: 1, extraName: 'Queso', extraPrice: e.price, quantity: e.quantity, newExtraPrice: e.price * e.quantity })) }],
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: cashId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: total,
      paymentInput: { methodId: cashId, amountApplied: total.toFixed(2), cashTendered: total.toFixed(2), expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }, ...more }, context)

    expect(r).toMatchObject({ success: true })

    return ref
  }
  const giveBack = async (ref: string, quantity: number, disposition = 'NO_STOCK') => {
    const line = (await lazy().refunds.preview(ref)).lines[0]

    return await lazy().refunds.request({ saleReference: ref, scope: 'SELECTED', cashSessionId: sessionId, items: [{ shoppingCartId: line.shoppingCartId, quantity, disposition }], reason: 'Prueba', idempotencyKey: `ref-${ref}-${++n}` })
  }
  const report = async (id: string, day: string) => await new (lazy().ReportDataService)(t()).build(id, day, day, 'America/Bogota')
  const summaryOf = (r: { summary: Array<{ label: string, value: unknown }> }, label: RegExp) => r.summary.find(x => label.test(x.label))?.value
  const metrics = async (day: string, ids: string[]) => Object.fromEntries((await lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'custom', from: day, to: day, timezone: 'America/Bogota' }, metrics: ids }, context)).metrics.map((m: { id: string, value: number | null }) => [m.id, m.value]))
  const receive = async (unitId: string, qty: number, unitCost: string) => {
    const r = await lazy().purchases.Mutation.receiveGoods(null, { idempotencyKey: `receipt-${++n}-x`, input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId, qty, unitCost }] } }, context)

    expect(r).toMatchObject({ success: true })

    return r.receipt.lines[0].id as string
  }
  const control = async (pId: string, manageStock: boolean) => { expect(await lazy().stock.Mutation.updateManageStock(undefined, { input: { pId, manageStock } }, context)).toMatchObject({ success: true }) }

  beforeAll(async () => {
    await sandbox.setup()
    const { cash, parties } = lazy()

    supplierId = (await parties.Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Andina', isSupplier: true, isCustomer: false }, profile: { vatResponsible: true, validFrom: '2026-01-01' } }, context)).thirdParty.id
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Principal', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

    cashId = (await cash.financialMethodReader.findAll(STORE)).find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 10 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-def', selectedPaymentMethodIds: [cashId] })).id
  })
  afterAll(async () => { jest.useRealTimers(); await sandbox.teardown() })

  it('margen por producto: el complemento no se cuenta dos veces (venta y devolución)', async () => {
    const day = newDay(); const id = await product('Hamburguesa', 20000); const exPid = await addExtra(id, 5000)
    const ref = await sell(id, 1, 25000, {}, [{ exPid, price: 5000, quantity: 1 }])

    expect((await ledger(day))['4135']).toBe(-23148.15)
    expect(summaryOf(await report('financial.productMargin', day), /Ingreso neto/)).toBe(23148.15)
    await giveBack(ref, 1)
    expect(summaryOf(await report('financial.productMargin', day), /Ingreso neto/)).toBe(0)
  })

  it('margen por producto: respeta el descuento en un comercio que no maneja impuestos', async () => {
    const day = newDay(); const id = await product('Camisa', 100000, { taxCode: null })

    profile.taxEnabled = false
    try {
      await sell(id, 1, 80000, { discount: { type: 'PERCENT', value: 20 } })
      expect((await ledger(day))['4135']).toBe(-80000)
      expect(summaryOf(await report('financial.productMargin', day), /Ingreso neto/)).toBe(80000)
    } finally { profile.taxEnabled = true }
  })

  it('ventas por producto: la suma del ingreso es la venta neta', async () => {
    const day = newDay(); const id = await product('Pizza', 40000); const exPid = await addExtra(id, 3000)

    await sell(id, 2, 74700, { discount: { type: 'PERCENT', value: 10 } }, [{ exPid, price: 3000, quantity: 1 }])
    const r = await report('sales.byProduct', day)

    expect(r.rows.reduce((sum: number, row: { total: number }) => sum + row.total, 0)).toBe(74700)
  })

  it('auditor: un plato sin inventario no es una «venta sin costo» y dos devoluciones iguales no son un duplicado', async () => {
    newDay(); const id = await product('Almuerzo', 15000); const ref = await sell(id, 3, 45000)

    await giveBack(ref, 1); await giveBack(ref, 1)
    expect(await auditReconcile(q, t(), STORE)).toMatchObject({ salesWithoutCost: [], duplicatedEconomicEntries: [] })
  })

  it('tablero: lo vendido sin costo conocido no se presenta con margen del 100 %', async () => {
    const day = newDay(); const id = await product('Sancocho', 15000)

 await sell(id, 10, 150000)
    expect(await metrics(day, ['gross_profit', 'gross_margin'])).toEqual({ gross_profit: null, gross_margin: null })
  })

  it('factura del proveedor con el inventario apagado: la capa conserva el valor de la cuenta 1435', async () => {
    newDay(); const id = await product('Aceite', 20000, { manageStock: true, taxCode: 'IVA_EXCLUIDO' }); const before = (await ledger())['1435'] ?? 0
    const receiptLineId = await receive(id, 10, '10000')

 await control(id, false)
    expect(await lazy().purchases.Mutation.registerSupplierInvoice(null, { idempotencyKey: 'def-invoice-1', input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: 'F-77', issueDate: '2026-05-01', lines: [{ receiptLineId, qty: 10, unitPrice: '10000', taxCode: 'IVA_EXCLUIDO', destination: 'EXCLUDED' }] } }, context)).toMatchObject({ success: true })
    await control(id, true)
    expect((await ledger())['1435'] - before).toBe(100000)
    expect(await layers()).toBe((await ledger())['1435'])
  })

  it('nota crédito de solo valor con el inventario apagado: rebaja el inventario, no el costo de ventas', async () => {
    const day = newDay(); const id = await product('Harina', 20000, { manageStock: true, taxCode: 'IVA_EXCLUIDO' }); const receiptLineId = await receive(id, 10, '10000')
    const { invoice } = await lazy().purchases.Mutation.registerSupplierInvoice(null, { idempotencyKey: 'def-invoice-2', input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: 'F-78', issueDate: '2026-05-01', lines: [{ receiptLineId, qty: 10, unitPrice: '10000', taxCode: 'IVA_EXCLUIDO', destination: 'EXCLUDED' }] } }, context)

    await control(id, false)
    const note = (lines: Array<Record<string, unknown>>) => lazy().purchases.Mutation.registerSupplierCreditNote(null, { idempotencyKey: `def-note-${++n}`, input: { invoiceId: invoice.id, docNumber: `NC-${n}`, issueDate: day, reason: 'Rebaja', lines } }, context)

    // Devolver unidades exige el control encendido: se rechaza sin tocar la capa.
    expect(await note([{ invoiceLineId: invoice.lines[0].id, qty: 2 }])).toMatchObject({ success: false, code: 'INVENTORY_UNIT_NOT_MANAGED' })
    expect(await note([{ invoiceLineId: invoice.lines[0].id, qty: 0, base: '20000' }])).toMatchObject({ success: true })
    expect((await ledger(day))['6135'] ?? 0).toBe(0)
    expect((await ledger(day))['1435']).toBe(80000)
    expect(await q(`SELECT "qtyOnHand","valueMinor" FROM "${t()}.inventory_cost_layers" WHERE "unitId"=:id`, { id })).toEqual([{ qtyOnHand: 10, valueMinor: 8000000 }])
  })

  it('auditor: compras, facturas, pagos, mermas y gastos de caja iguales no son duplicados si cada uno tiene su documento', async () => {
    newDay(); const id = await product('Arepa', 3000, { manageStock: true, taxCode: 'IVA_EXCLUIDO' })

    for (const i of [1, 2]) {
      const bought = await lazy().purchases.Mutation.registerDirectPurchase(null, { idempotencyKey: `def-same-buy-${i}`, input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: `IG-${i}`, issueDate: '2026-05-01',
        lines: [{ unitType: 'PRODUCT', unitId: id, qty: 10, unitPrice: '1000', taxCode: 'IVA_EXCLUIDO', destination: 'EXCLUDED' }] } }, context)

      expect(bought).toMatchObject({ success: true })
      expect(await lazy().purchases.Mutation.paySupplier(null, { idempotencyKey: `def-same-pay-${i}`, input: { thirdPartyId: supplierId, method: 'BANK', amount: '5000', reference: `P-${i}`, applications: [{ invoiceId: bought.invoice.id, amount: '5000' }] } }, context)).toMatchObject({ success: true })
      expect(await lazy().purchases.Mutation.registerSupplierCreditNote(null, { idempotencyKey: `def-same-note-${i}`, input: { invoiceId: bought.invoice.id, docNumber: `IG-NC-${i}`, issueDate: '2026-05-01', reason: 'Rota', lines: [{ invoiceLineId: bought.invoice.lines[0].id, qty: 1 }] } }, context)).toMatchObject({ success: true })
      await receive(id, 3, '1000')
      await lazy().cash.operations.move({ sessionId, type: 'EXPENSE', amount: '1000.00', reason: 'Hielo', reference: `H-${i}`, idempotencyKey: `def-same-exp-${i}` })
    }
    for (const [i, targetStock] of [22, 20].entries()) await lazy().inventory.Mutation.adjustInventoryStock(null, { input: { unitType: 'PRODUCT', unitId: id, targetStock, reason: `Merma ${i}` } }, context)
    for (const i of [1, 2]) expect(await lazy().inventory.Mutation.registerInventoryEntry(null, { input: { idempotencyKey: `def-same-entry-${i}`, unitId: id, origin: 'PRODUCTION', units: 2, unitCost: '1000', note: '' } }, context)).toMatchObject({ success: true })
    const repeated = await q(`SELECT "sourceType" AS st, COUNT(*) AS n FROM "${t()}.journal_entries" WHERE "sourceType" IN ('PURCHASE_RECEIPT','SUPPLIER_PAYMENT','SUPPLIER_CREDIT_NOTE','CASH_MOVEMENT','INVENTORY_VALUATION') GROUP BY "sourceType"`)

    expect(repeated.filter(row => Number(row.n) >= 2)).toHaveLength(5)
    expect(await auditReconcile(q, t(), STORE)).toMatchObject({ duplicatedEconomicEntries: [] })
  })

  it('rentabilidad por categoría: el ingreso y el costo del producto y de su complemento quedan en la misma fila', async () => {
    const day = newDay()
    const category = String((await sandbox.db.models.CategoryProduct.schema(t()).create({ idStore: STORE, pName: 'Bebidas' })).get('carProId'))
    const id = await product('Limonada', 20000, { manageStock: true, taxCode: 'IVA_EXCLUIDO', carProId: category })

 await receive(id, 5, '8000')
    const exPid = await addExtra(id, 3000)

 await sandbox.db.models.ProductExtra.schema(t()).update({ manageStock: true }, { where: { exPid } })
    expect(await lazy().purchases.Mutation.receiveGoods(null, { idempotencyKey: 'def-extra-in', input: { thirdPartyId: supplierId, lines: [{ unitType: 'EXTRA', unitId: exPid, qty: 4, unitCost: '500' }] } }, context)).toMatchObject({ success: true })
    const ref = await sell(id, 2, 43000, {}, [{ exPid, price: 3000, quantity: 1 }])
    const rows = async () => (await lazy().dashboard.Query.getDashboardProfitability(null, { filter: { preset: 'custom', from: day, to: day, timezone: 'America/Bogota' }, dimension: 'CATEGORY' }, context)).rows

    // Ingreso 2 × 20.000 + 3.000; costo 2 × 8.000 + 500.
    expect(await rows()).toEqual([expect.objectContaining({ id: category, name: 'Bebidas', revenueExTax: 43000, cost: 16500, profit: 26500, unknownCostUnits: 0 })])
    // El costo usa la categoría congelada en la línea de venta, aunque el producto cambie después.
    await sandbox.db.models.Product.schema(t()).update({ carProId: null }, { where: { pId: id } })
    await giveBack(ref, 1, 'RESTOCK')
    expect(await rows()).toEqual([expect.objectContaining({ id: category, revenueExTax: 21500, cost: 8500, profit: 13000 })])
  })

  it('devolver al proveedor toda la existencia a un costo distinto del promedio no deja valor sin unidades', async () => {
    const day = newDay(); const id = await product('Panela', 9000, { manageStock: true, taxCode: 'IVA_EXCLUIDO' })
    const buy = async (docNumber: string, unitPrice: string) => (await lazy().purchases.Mutation.registerDirectPurchase(null, { idempotencyKey: `def-${docNumber}`, input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber, issueDate: '2026-05-01',
      lines: [{ unitType: 'PRODUCT', unitId: id, qty: 10, unitPrice, taxCode: 'IVA_EXCLUIDO', destination: 'EXCLUDED' }] } }, context)).invoice
    const giveAll = async (invoice: { id: string, lines: Array<{ id: string }> }, docNumber: string) => expect(await lazy().purchases.Mutation.registerSupplierCreditNote(null, { idempotencyKey: `def-${docNumber}`, input: { invoiceId: invoice.id, docNumber, issueDate: '2026-05-01', reason: 'Vencida', lines: [{ invoiceLineId: invoice.lines[0].id, qty: 10 }] } }, context)).toMatchObject({ success: true })
    const cheap = await buy('RES-1', '1000'); const dear = await buy('RES-2', '2000')

    await sell(id, 10, 90000) // Promedio 1.500: quedan 10 u por 15.000 y el costo de ventas es 15.000.
    expect((await ledger(day))['6135']).toBe(15000)
    // Se devuelven las 10 de la compra a 1.000: Dr 2205 10.000 + Dr 6135 5.000 / Cr 1435 15.000.
    await giveAll(cheap, 'RES-NC-1')
    expect(await ledger(day)).toMatchObject({ 1435: 0, 6135: 20000, 2205: -20000 })
    expect(await q(`SELECT "qtyOnHand","valueMinor" FROM "${t()}.inventory_cost_layers" WHERE "unitId"=:id`, { id })).toEqual([{ qtyOnHand: 0, valueMinor: 0 }])
    // Costo acreditado mayor que el valor que queda: el exceso es menor costo de ventas.
    await buy('RES-3', '1000')
    await giveAll(dear, 'RES-NC-2')
    expect(await ledger(day)).toMatchObject({ 1435: 0, 6135: 10000, 2205: -10000 })
    // Mercancía sin facturar: misma regla contra la cuenta puente (Cr 6135 por la diferencia).
    await receive(id, 5, '1000'); const last = await receive(id, 5, '3000')

    await lazy().inventory.Mutation.adjustInventoryStock(null, { input: { unitType: 'PRODUCT', unitId: id, targetStock: 5, reason: 'Merma' } }, context)
    expect(await lazy().purchases.Mutation.returnGoodsToSupplier(null, { idempotencyKey: 'def-res-return', receiptLineId: last, qty: 5, reason: 'Vencida' }, context)).toMatchObject({ success: true })
    expect(await ledger(day)).toMatchObject({ 1435: 0, 6135: 5000, 519530: 10000 })
    expect(await layers()).toBe((await ledger())['1435'])
    // Una nota con dos líneas del mismo producto ve la existencia que dejó la primera.
    const lines = [await receive(id, 5, '1000'), await receive(id, 5, '1000')].map(receiptLineId => ({ receiptLineId, qty: 5, unitPrice: '1000', taxCode: 'IVA_EXCLUIDO', destination: 'EXCLUDED' }))
    const twice = await lazy().purchases.Mutation.registerSupplierInvoice(null, { idempotencyKey: 'def-RES-4', input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: 'RES-4', issueDate: '2026-05-01', lines } }, context)

    expect(twice).toMatchObject({ success: true })
    expect(await lazy().purchases.Mutation.registerSupplierCreditNote(null, { idempotencyKey: 'def-RES-NC-4', input: { invoiceId: twice.invoice.id, docNumber: 'RES-NC-4', issueDate: '2026-05-01', reason: 'Vencida', lines: twice.invoice.lines.map((l: { id: string }) => ({ invoiceLineId: l.id, qty: 5 })) } }, context)).toMatchObject({ success: true })
    expect(await q(`SELECT "qtyOnHand","valueMinor" FROM "${t()}.inventory_cost_layers" WHERE "unitId"=:id`, { id })).toEqual([{ qtyOnHand: 0, valueMinor: 0 }])
  })

  // [VALIDAR CONTADOR]: lo vendido sin inventario entra hoy al promedio vigente (Dr 1435 / Cr 6135). Si se define que
  // reingrese sin costo, este caso pasa a `it`.
  it.failing('devolución de lo vendido sin inventario: no inventa costo al reintegrar', async () => {
    const day = newDay(); const id = await product('Jugo', 8000, { manageStock: true })

 await receive(id, 10, '1000'); await control(id, false)
    const ref = await sell(id, 1, 8000)

 await control(id, true)
    await giveBack(ref, 1, 'RESTOCK')
    expect((await ledger(day))['6135'] ?? 0).toBe(0)
  })

  it('desactivar un producto dando de baja sus existencias asienta la pérdida', async () => {
    const day = newDay(); const id = await product('Vela', 5000, { manageStock: true })

 await receive(id, 10, '10000')
    const r = await lazy().inventory.Mutation.disableProductWithInventory(null, { input: { pId: id, inventory: 'WRITE_OFF', reason: 'Descontinuado' } }, context)

    expect(r).toMatchObject({ success: true })
    expect((await ledger(day))['519530']).toBe(100000)
    expect(await layers()).toBe((await ledger())['1435'])
  })

  it('eliminado conservando existencias: informe, valor en libros y 1435 coinciden, y la baja posterior lo cierra', async () => {
    const day = newDay(); const id = await product('Farol', 5000, { manageStock: true })

 await receive(id, 10, '10000')
    const loose = await product('Mecha', 500, { manageStock: true })

 await receive(loose, 4, '1000'); await control(loose, false)
    const act = async (input: Record<string, unknown>) => await lazy().inventory.Mutation.disableProductWithInventory(null, { input }, context)
    const held = async (as: unknown = context) => await lazy().inventory.Query.inactiveInventory(null, { pIds: [id, loose] }, as)
    const row = async (name: string) => (await report('inventory.current', day)).rows.find((r: { name: string }) => r.name === name)
    const book = (await ledger())['1435']

    for (const pId of [id, loose]) expect(await act({ pId, inventory: 'KEEP' })).toMatchObject({ success: true })

    // Eliminar no mueve la contabilidad y lo conservado sigue a la vista.
    expect((await ledger())['1435']).toBe(book)
    expect(await row('Farol')).toMatchObject({ stock: 10, status: 'Inactivo con existencias', value: null })
    const before = await held()

    expect(before.items).toEqual([
      { pId: id, units: 10, bookValue: '100000.00', uncontrolledValue: '0.00', uncostedUnits: 0 },
      { pId: loose, units: 0, bookValue: '4000.00', uncontrolledValue: '4000.00', uncostedUnits: 0 }
    ])
    const seller = { ...context, access: { idStore: STORE, isOwner: false, permissions: { products: ['read'] } } }

    expect((await held(seller)).items[0]).toMatchObject({ units: 10, bookValue: null })
    expect(await lazy().inventory.Query.productDisableImpact(null, { pId: loose }, context)).toMatchObject({ state: 0, totalUnits: 0, held: { units: 0, uncontrolledValue: '4000.00' } })

    expect(await act({ pId: id, inventory: 'WRITE_OFF', reason: 'Vencido', expectedState: 0 })).toMatchObject({ success: true, writtenOffUnits: 10 })
    expect((await ledger(day))['519530']).toBe(100000)
    expect(await layers()).toBe((await ledger())['1435'])
    expect(await row('Farol')).toBeUndefined()

    // Camino que indica el aviso para lo que quedó sin control: restaurar, volver a contar y eliminar dando de baja.
    expect(await sandbox.db.models.Product.schema(t()).update({ pState: 1 }, { where: { pId: loose } })).toBeTruthy()
    await control(loose, true)
    expect(await act({ pId: loose, inventory: 'WRITE_OFF', reason: 'Conteo', expectedState: 1 })).toMatchObject({ success: true, writtenOffUnits: 4 })
    expect((await ledger(day))['519530']).toBe(104000)
    expect((await held()).items).toEqual([])
    expect(await layers()).toBe((await ledger())['1435'])
  })

  it('un producto con inventario se reintegra aunque lleve un complemento sin inventario', async () => {
    newDay(); const id = await product('Malta', 4000, { manageStock: true })

 await receive(id, 5, '1000'); const exPid = await addExtra(id, 1000)
    const ref = await sell(id, 1, 5000, {}, [{ exPid, price: 1000, quantity: 1 }])
    const refund = await giveBack(ref, 1, 'RESTOCK')

    expect(refund.status).toBe('COMPLETED')
    expect(Number((await q(`SELECT "stock" FROM "${t()}.product_models" WHERE "pId"=:id`, { id }))[0].stock)).toBe(5)
    // El complemento no mueve existencias ni costo, y la conciliación de la devolución lo sabe.
    expect(Number((await q(`SELECT "stock" FROM "${t()}.products_extras" WHERE "exPid"=:exPid`, { exPid }))[0].stock)).toBe(0)
    const { auditRefundKardexQuantitative } = require('../../sales_refunds/infrastructure/repositories/refund-kardex-reconciliation')
    const { SequelizeCashRepository } = require('../../cash_management/infrastructure/repositories/sequelize-cash.repository')
    const audit = async () => await new SequelizeCashRepository(STORE).read(async (port: unknown) => await auditRefundKardexQuantitative(port, refund.id, STORE))

    expect(await audit()).toMatchObject({ verified: true, issues: [] })
    await sandbox.db.models.ProductExtra.schema(t()).update({ manageStock: true }, { where: { exPid } })
    expect(await audit()).toMatchObject({ verified: true, issues: [] })
  })

  it('detalle de ventas: la fecha es la de Colombia, igual que «Ventas por día»', async () => {
    const day = newDay()

 await sell(await product('Tinto', 2000), 1, 2000)
    const [row] = (await report('sales.detail', day)).rows as Array<{ date: string }>

    expect(String(row.date).slice(0, 10)).toBe(day)
  })

  it('ventas canceladas: incluye la venta cobrada que se canceló por completo', async () => {
    const day = newDay(); const ref = await sell(await product('Torta', 50000), 1, 50000)

    await lazy().cancellations.request({ saleReference: ref, reason: 'Error', idempotencyKey: `can-${ref}`, disposition: 'NO_STOCK', cashSessionId: sessionId })
    expect((await report('sales.cancelled', day)).rows.map((r: { code: string }) => r.code)).toContain(ref)
  })

  it('categorías: devolver todo un producto con IVA por fuera deja la categoría en 0', async () => {
    const day = newDay(); const [category] = await q(`SELECT "carProId" AS id FROM "${t()}.category_products" LIMIT 1`)
    const id = await product('Libreta', 10000, { taxCode: 'IVA_19', priceIncludesTax: false, ...(category ? { carProId: category.id } : {}) })

    await giveBack(await sell(id, 1, 11900), 1)
    const r = await lazy().dashboard.Query.getDashboardTopProducts?.(null, { filter: { preset: 'custom', from: day, to: day, timezone: 'America/Bogota' }, limit: 10 }, context) ?? []
    const own = (Array.isArray(r) ? r : r.items ?? []).filter((x: { name?: string, productName?: string }) => /Libreta/.test(String(x.name ?? x.productName)))

    expect(own.reduce((sum: number, x: { revenue?: number, total?: number }) => sum + Number(x.revenue ?? x.total ?? 0), 0)).toBe(0)
  })

  const recipeOf = async (dish: string, lines: Array<{ ingredientId: string, qty: number }>) => await new (require('../../recipes/infrastructure/recipe.repository').SequelizeRecipeRepository)(STORE).save(dish, lines, actor.id)
  const layerOf = async (id: string) => (await q(`SELECT "qtyOnHand","valueMinor" FROM "${t()}.inventory_cost_layers" WHERE "unitId"=:id`, { id }))[0]
  const manage = async (pId: string, manageStock: boolean) => await lazy().stock.Mutation.updateManageStock(undefined, { input: { pId, manageStock } }, context)
  const buyLot = async (id: string, docNumber: string, qty: number, unitPrice: string) => (await lazy().purchases.Mutation.registerDirectPurchase(null, { idempotencyKey: `def-lot-${docNumber}`, input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber, issueDate: '2026-05-01',
    lines: [{ unitType: 'PRODUCT', unitId: id, qty, unitPrice, taxCode: 'IVA_EXCLUIDO', destination: 'EXCLUDED' }] } }, context)).invoice

  it('receta activa: no deja encender el control del plato ni apagar el de un insumo', async () => {
    newDay(); const dish = await product('Sopa', 9000); const potato = await product('Papa', 1000, { manageStock: true })

 await receive(potato, 10, '1000')
    await recipeOf(dish, [{ ingredientId: potato, qty: 2 }])
    expect(await manage(dish, true)).toMatchObject({ success: false, message: expect.stringContaining('receta') })
    expect(await manage(potato, false)).toMatchObject({ success: false, message: expect.stringContaining('Sopa') })
    expect(await q(`SELECT "stock","manageStock" FROM "${t()}.product_models" WHERE "pId"=:potato`, { potato })).toEqual([{ stock: 10, manageStock: 1 }])
    // Un plato archivado ya no se vende: su receta no retiene el control del insumo.
    const plate = sandbox.db.models.Product.schema(t())

    await plate.update({ pState: -1 }, { where: { pId: dish } })
    expect(await manage(potato, false)).toMatchObject({ success: true })
    expect(await manage(potato, true)).toMatchObject({ success: true })
    await plate.update({ pState: 1 }, { where: { pId: dish } })
    await new (require('../../recipes/infrastructure/recipe.repository').SequelizeRecipeRepository)(STORE).remove(dish)
    expect(await manage(potato, false)).toMatchObject({ success: true })
    expect(await manage(dish, true)).toMatchObject({ success: true })
  })

  it('plato que ya controlaba inventario con receta activa: se vende como producto propio y 1435 sigue a la capa', async () => {
    const day = newDay(); const dish = await product('Tamal', 9000, { taxCode: 'IVA_EXCLUIDO' }); const corn = await product('Maíz', 1000, { manageStock: true })

 await receive(corn, 10, '1000')
    await recipeOf(dish, [{ ingredientId: corn, qty: 2 }])
    await sandbox.db.models.Product.schema(t()).update({ manageStock: true }, { where: { pId: dish } })
    await receive(dish, 10, '5000')
    const ref = await sell(dish, 4, 36000)

    // Salen 4 tamales de 5.000; los insumos no se tocan (10 × 1.000).
    expect(await ledger(day)).toMatchObject({ 1435: 40000, 6135: 20000 })
    expect(await layerOf(dish)).toEqual({ qtyOnHand: 6, valueMinor: 3000000 })
    expect(await layerOf(corn)).toEqual({ qtyOnHand: 10, valueMinor: 1000000 })
    await giveBack(ref, 4, 'RESTOCK')
    expect(await ledger(day)).toMatchObject({ 1435: 60000, 6135: 0 })
  })

  it('devolución parcial al proveedor más cara que lo que queda en la capa: sale al promedio y la diferencia va a 6135', async () => {
    const day = newDay(); const id = await product('Cuajada', 9000, { manageStock: true, taxCode: 'IVA_EXCLUIDO' })

    await buyLot(id, 'CAP-1', 10, '100'); const dear = await buyLot(id, 'CAP-2', 5, '1000')

    await sell(id, 13, 117000) // Promedio 400: quedan 2 u por 800.
    const note = await lazy().purchases.Mutation.registerSupplierCreditNote(null, { idempotencyKey: 'def-cap-nc', input: { invoiceId: dear.id, docNumber: 'CAP-NC', issueDate: '2026-05-01', reason: 'Vencida', lines: [{ invoiceLineId: dear.lines[0].id, qty: 1 }] } }, context)

    expect(note).toMatchObject({ success: true })
    expect(await layerOf(id)).toEqual({ qtyOnHand: 1, valueMinor: 40000 })
    // 5.200 de la venta − 600 (se acreditan 1.000 y salen 400).
    expect(await ledger(day)).toMatchObject({ 1435: 400, 6135: 4600, 2205: -5000 })
  })

  it('complemento con inventario y existencia 0: nace sin unidades y admite su primera compra', async () => {
    newDay(); const id = await product('Perro', 9000)
    const created = await require('../../product_extra/interfaces/graphql/resolvers/product-extra.resolver').productExtraResolvers.Mutation.updateMultipleExtProduct(null, { inputLineItems: { setData: [
      { pId: id, extraName: 'Tocineta', extraPrice: 2000, manageStock: true, stock: 0 }, { pId: id, extraName: 'Huevo', extraPrice: 1000, manageStock: true, stock: 3 }] } }, context)

    expect(created).toMatchObject({ success: true })
    const [bacon, egg] = created.data.map((row: { exPid: string }) => String(row.exPid))

    expect(await q(`SELECT "stock" FROM "${t()}.products_extras" WHERE "exPid" IN (:ids) ORDER BY "stock"`, { ids: [bacon, egg] })).toEqual([{ stock: 0 }, { stock: 3 }])
    expect(await q(`SELECT "pId","delta" FROM "${t()}.stock_history" WHERE "pId" IN (:ids)`, { ids: [bacon, egg] })).toEqual([{ pId: egg, delta: 3 }])
    // Complemento y entrada inicial van juntos: si el kardex falla no queda el complemento con unidades sin movimiento.
    jest.spyOn(sandbox.db.models.StockHistory, 'schema').mockImplementationOnce(() => ({ create: async () => { throw new Error('kardex caído') } }) as never)
    expect(await require('../../product_extra/interfaces/graphql/resolvers/product-extra.resolver').productExtraResolvers.Mutation.updateMultipleExtProduct(null, { inputLineItems: { setData: [
      { pId: id, extraName: 'Fantasma', extraPrice: 1000, manageStock: true, stock: 2 }] } }, context)).toMatchObject({ success: false })
    expect(await q(`SELECT "exPid" FROM "${t()}.products_extras" WHERE "extraName"='Fantasma'`)).toEqual([])
    expect(await lazy().purchases.Mutation.receiveGoods(null, { idempotencyKey: 'def-bacon-in', input: { thirdPartyId: supplierId, lines: [{ unitType: 'EXTRA', unitId: bacon, qty: 4, unitCost: '500' }] } }, context)).toMatchObject({ success: true })
    expect(await layerOf(bacon)).toEqual({ qtyOnHand: 4, valueMinor: 200000 })
  })

  it('producto sin inventario con complemento que sí lo controla: el complemento vuelve con su costo', async () => {
    const day = newDay(); const id = await product('Combo', 9000, { taxCode: 'IVA_EXCLUIDO' }); const exPid = await addExtra(id, 2000)

    await sandbox.db.models.ProductExtra.schema(t()).update({ manageStock: true }, { where: { exPid } })
    expect(await lazy().purchases.Mutation.receiveGoods(null, { idempotencyKey: 'def-soda-in', input: { thirdPartyId: supplierId, lines: [{ unitType: 'EXTRA', unitId: exPid, qty: 5, unitCost: '1000' }] } }, context)).toMatchObject({ success: true })
    const ref = await sell(id, 1, 11000, {}, [{ exPid, price: 2000, quantity: 1 }])

    expect(await ledger(day)).toMatchObject({ 1435: 4000, 6135: 1000 })
    const refund = await giveBack(ref, 1, 'RESTOCK')

    expect(refund.status).toBe('COMPLETED')
    expect(await ledger(day)).toMatchObject({ 1435: 5000, 6135: 0 })
    expect(await layerOf(exPid)).toEqual({ qtyOnHand: 5, valueMinor: 500000 })
    const { auditRefundKardexQuantitative } = require('../../sales_refunds/infrastructure/repositories/refund-kardex-reconciliation')
    const { SequelizeCashRepository } = require('../../cash_management/infrastructure/repositories/sequelize-cash.repository')

    expect(await new SequelizeCashRepository(STORE).read(async (port: unknown) => await auditRefundKardexQuantitative(port, refund.id, STORE))).toMatchObject({ verified: true, issues: [] })
    // Sin ninguna unidad controlada no hay nada que reintegrar: se rechaza como antes.
    const plain = await sell(id, 1, 9000)

    await expect(giveBack(plain, 1, 'RESTOCK')).rejects.toMatchObject({ code: 'REFUND_STOCK_UNMANAGED' })
  })

  it('eliminar un complemento con existencias o valor se rechaza; agotado sí se puede', async () => {
    newDay(); const id = await product('Salchipapa', 9000, { taxCode: 'IVA_EXCLUIDO' }); const exPid = await addExtra(id, 2000)

    await sandbox.db.models.ProductExtra.schema(t()).update({ manageStock: true }, { where: { exPid } })
    const remove = async (state: number) => await require('../../product_extra/interfaces/graphql/resolvers/product-extra.resolver').productExtraResolvers.Mutation.deleteExtraProduct(null, { id: exPid, state }, context)
    const stateOf = async () => (await q(`SELECT "exState" FROM "${t()}.products_extras" WHERE "exPid"=:exPid`, { exPid }))[0].exState

    // Con unidades sin costo (sin capa) tampoco: hay mercancía por dar de baja.
    await sandbox.db.models.ProductExtra.schema(t()).update({ stock: 2 }, { where: { exPid } })
    expect(await remove(1)).toMatchObject({ success: false, message: expect.stringContaining('existencias') })
    expect(await stateOf()).toBe(1)
    await sandbox.db.models.ProductExtra.schema(t()).update({ stock: 0 }, { where: { exPid } })
    await lazy().purchases.Mutation.receiveGoods(null, { idempotencyKey: 'def-del-in', input: { thirdPartyId: supplierId, lines: [{ unitType: 'EXTRA', unitId: exPid, qty: 1, unitCost: '1000' }] } }, context)
    expect(await remove(1)).toMatchObject({ success: false })
    // Con el control apagado la mercancía sigue valorada en la capa.
    await sandbox.db.models.ProductExtra.schema(t()).update({ manageStock: false, stock: 0 }, { where: { exPid } })
    expect(await remove(1)).toMatchObject({ success: false })
    await sandbox.db.models.ProductExtra.schema(t()).update({ manageStock: true, stock: 1 }, { where: { exPid } })
    await sell(id, 1, 11000, {}, [{ exPid, price: 2000, quantity: 1 }])
    expect(await remove(1)).toMatchObject({ success: true })
    expect(await stateOf()).toBe(0)
  })

  it('orden en espera de un plato con receta: aparta los insumos y el cobro los descuenta', async () => {
    newDay(); const dish = await product('Ajiaco', 9000, { taxCode: 'IVA_EXCLUIDO' }); const chicken = await product('Pollo', 1000, { manageStock: true })

 await receive(chicken, 10, '1000')
    await recipeOf(dish, [{ ingredientId: chicken, qty: 3 }])
    const { PendingSalesFactory } = require('../../pending_sales/main/factories/pending-sales.factory')
    const park = (id: string, quantity: number) => PendingSalesFactory(STORE).save({ id, ticket: id.slice(-4), itemCount: 1, total: String(9000 * quantity), snapshot: JSON.stringify({ products: [{ pId: dish, pName: 'Ajiaco', ProQuantity: quantity, ProPrice: 9000 }], values: {} }), itemsSummary: 'Ajiaco' }, actor.id)
    const held = async () => Number((await q(`SELECT COALESCE(SUM("quantity"-"consumedQty"-"releasedQty"),0) AS n FROM "${t()}.inventory_reservations" WHERE "unitId"=:chicken AND "status"='ACTIVE'`, { chicken }))[0].n)
    const first = '22222222-2222-4222-8222-222222220001'

    await park(first, 2)
    expect(await held()).toBe(6)
    await expect(park('22222222-2222-4222-8222-222222220002', 2)).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' })
    // Insumo que quedó apagado con la receta activa (dato anterior a la regla): al encenderlo se vuelve a apartar.
    await sandbox.db.models.Product.schema(t()).update({ manageStock: false }, { where: { pId: chicken } })
    await sandbox.db.connect().query(`UPDATE "${t()}.inventory_reservations" SET "releasedQty"="quantity","status"='RELEASED' WHERE "unitId"=:chicken`, { replacements: { chicken } })
    expect(await manage(chicken, true)).toMatchObject({ success: true })
    expect(await held()).toBe(6)
    await sell(dish, 2, 18000, { pendingSaleId: first })
    expect(await held()).toBe(0)
    expect(await layerOf(chicken)).toEqual({ qtyOnHand: 4, valueMinor: 400000 })
  })

  it('auditor: la suma de las capas es el saldo de 1435, también con complementos, y una capa alterada se detecta', async () => {
    newDay()
    expect(await auditReconcile(q, t(), STORE)).toMatchObject({ kardexMismatch: [], inventoryValueMismatch: [] })
    const [layer] = await q(`SELECT "unitId","valueMinor","qtyOnHand" FROM "${t()}.inventory_cost_layers" WHERE "unitType"='EXTRA' AND "valueMinor" > 0 LIMIT 1`)
    const put = async (patch: string) => { await sandbox.db.connect().query(`UPDATE "${t()}.inventory_cost_layers" SET ${patch} WHERE "unitId"=:id`, { replacements: { id: layer.unitId } }) }

    await put('"valueMinor"="valueMinor"+1')
    expect((await auditReconcile(q, t(), STORE)).inventoryValueMismatch).toHaveLength(1)
    await put('"valueMinor"="valueMinor"-1,"qtyOnHand"="qtyOnHand"+1')
    expect((await auditReconcile(q, t(), STORE)).kardexMismatch).toContain(`layer:${String(layer.unitId)}`)
    await put('"qtyOnHand"="qtyOnHand"-1')
  })
})
