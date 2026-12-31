/** @jest-environment node */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import * as XLSX from 'xlsx'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * D-01: una compra documentada importada por Excel debe registrar el MISMO documento que la compra directa manual:
 * impuesto de compra declarado por línea (independiente del impuesto de venta), costo antes o con IVA, destinación,
 * y bloqueo antes de cualquier efecto económico si falta el tratamiento o el documento no cuadra.
 * Valores esperados escritos a mano (COP). El archivo es un .xlsx real escrito y leído con la librería del front.
 */
const STORE = 'store-d01-it'
const actor = { id: 'owner-d01', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)
const mockProfile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: false }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...mockProfile })) }))
jest.setTimeout(300_000)

const FULL = { products: ['read', 'create', 'update'], categories: ['create', 'update'], purchases: ['read', 'update', 'approve'], suppliers: ['update'], finance: ['read', 'approve'], inventory: ['update', 'approve'], settings: ['update'] }
const context = { restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) }, access: { idStore: STORE, isOwner: true, permissions: FULL } }
const imports = () => require('../interfaces/graphql/resolvers/product-imports.resolver').productImportsResolvers
const purchases = () => require('@modules/purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const runner = () => require('../infrastructure/processing/product-import-runner') as typeof import('../infrastructure/processing/product-import-runner')
/** Encabezados de la plantilla → campo del servidor (mismos nombres que la plantilla y los sinónimos del front). */
const HEADERS: Record<string, string> = {
  Nombre: 'name', 'Código interno (SKU)': 'sku', 'Precio de venta': 'salePrice', Costo: 'unitCost', Cantidad: 'quantity',
  Proveedor: 'supplier', Impuesto: 'taxCode', 'IVA de compra': 'purchaseTaxCode', 'Costo incluye IVA': 'costIncludesTax'
}
/** Escribe un .xlsx real y lo vuelve a leer como texto (igual que el navegador: todas las celdas como texto). */
const xlsxRows = (rows: Array<Record<string, string | number | null>>): Array<Record<string, unknown>> => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'd01-')), 'compra.xlsx')
  const headers = Object.keys(HEADERS)
  const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows.map(row => headers.map(header => row[header] ?? null))])
  const book = XLSX.utils.book_new()

  XLSX.utils.book_append_sheet(book, sheet, 'Productos')
  XLSX.writeFile(book, file)
  const read = XLSX.readFile(file, { raw: false })
  const table = XLSX.utils.sheet_to_json<string[]>(read.Sheets[read.SheetNames[0]], { header: 1, raw: false, defval: '' })
  const [head, ...body] = table

  return body.map((cells, index) => {
    const out: Record<string, unknown> = { rowNumber: index + 2 }

    head.forEach((header, column) => {
      const field = HEADERS[header]
      const value = String(cells[column] ?? '').trim()

      out[field] = field === 'quantity' ? (value === '' ? null : Number(value)) : (value === '' ? null : value)
    })

    return out
  })
}

describe('D-01 — compra importada por Excel con su impuesto de compra', () => {
  const t = () => sandbox.db.tenant
  const model = (name: string) => sandbox.db.models[name].schema(t())
  const q = async (sql: string, replacements: Record<string, unknown> = {}) => (await sandbox.db.connect().query(sql, { replacements, type: 'SELECT' as never })) as Array<Record<string, unknown>>
  const balances = async () => {
    const rows = await q(`SELECT a."code" AS code, l."debitMinor" AS d, l."creditMinor" AS c FROM "${t()}.journal_entry_lines" l JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId"`)
    const out: Record<string, number> = {}

    for (const r of rows) out[String(r.code)] = (out[String(r.code)] ?? 0) + (Number(r.d) - Number(r.c)) / 100

    return out
  }
  const delta = (a: Record<string, number>, b: Record<string, number>) => {
    const out: Record<string, number> = {}

    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = Math.round(((b[k] ?? 0) - (a[k] ?? 0)) * 100) / 100

 if (d !== 0) out[k] = d }

    return out
  }
  const footprint = async () => ({ ledger: await balances(), invoices: await model('SupplierInvoice').count(), receipts: await model('GoodsReceipt').count(), kardex: await model('StockHistory').count() })
  let responsible: string
  let notResponsible: string
  let seq = 0

  type Row = { id: string, rowNumber: number, state: string, issues: Array<{ level: string, code: string }>, purchaseTaxCode?: string | null }
  const rowsOf = async (jobId: string): Promise<Row[]> => (await imports().Query.productImportRows(null, { jobId, limit: 200 }, context)).items
  const document = (supplierId: string, docNumber: string) => ({ key: `F-${docNumber}`, supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber, issueDate: '2026-03-31', dueDate: '2026-04-30' })
  /** Borrador validado con todas sus filas como compra de una factura y destinación indicada (o no). */
  const draft = async (cells: Array<Record<string, string | number | null>>, docNumber: string, opts: { supplierId?: string, destination?: string | null } = {}) => {
    const { job } = await imports().Mutation.createProductImport(null, { idempotencyKey: `d01-import-${String(++seq).padStart(4, '0')}`, fileName: `compra-${seq}.xlsx` }, context)

    expect(await imports().Mutation.appendProductImportRows(null, { jobId: job.id, rows: xlsxRows(cells) }, context)).toMatchObject({ success: true })
    const doc = document(opts.supplierId ?? responsible, docNumber)

    expect(await imports().Mutation.setProductImportDocuments(null, { jobId: job.id, documents: [doc] }, context)).toMatchObject({ success: true })
    expect(await imports().Mutation.validateProductImport(null, { jobId: job.id }, context)).toMatchObject({ success: true })
    const destination = opts.destination === undefined ? 'TAXED' : opts.destination
    const patches = (await rowsOf(job.id)).map(row => ({ id: row.id, stockMode: 'PURCHASE', documentKey: doc.key, ...(destination ? { purchaseDestination: destination } : {}) }))

    expect(await imports().Mutation.updateProductImportRows(null, { jobId: job.id, patches }, context)).toMatchObject({ success: true })

    return job.id as string
  }
  const process = async (jobId: string) => {
    const confirmed = await imports().Mutation.confirmProductImport(null, { jobId }, context)

    if (!confirmed.success) return { confirmed, done: null }

    return { confirmed, done: await runner().createProductImportProcessor(STORE, {}).run(jobId) }
  }
  const invoiceOf = async (docNumber: string) => (await purchases().Query.supplierInvoices(null, { search: docNumber }, context)).items.find((i: { docNumber: string }) => i.docNumber === docNumber)
  const line = (name: string, extra: Record<string, string | number | null>) => ({ Nombre: name, 'Precio de venta': '23800', Cantidad: 10, Proveedor: 'Proveedor IVA', ...extra })

  beforeAll(async () => {
    await sandbox.setup()
    const parties = require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
    const party = async (docNumber: string, name: string, vatResponsible: boolean) => (await parties.Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber, name, isSupplier: true, isCustomer: false, paymentTermDays: 30 }, profile: { vatResponsible, validFrom: '2026-01-01' }
    }, context)).thirdParty.id

    responsible = await party('800197268', 'Proveedor IVA', true)
    notResponsible = await party('900123456', 'Proveedor No Responsable', false)
  })
  afterAll(async () => { await sandbox.teardown() })

  const cases: Array<[string, Array<Record<string, string | number | null>>, { subtotal: string, tax: string, total: string }, Record<string, number>]> = [
    ['10 × 10.000 antes de IVA 19 %', [line('A1', { Costo: '10000', 'IVA de compra': 'IVA 19%' })],
      { subtotal: '100000.00', tax: '19000.00', total: '119000.00' }, { 1435: 100000, 240810: 19000, 2205: -119000 }],
    ['10 × 11.900 con IVA 19 % incluido', [line('A2', { Costo: '11900', 'IVA de compra': 'IVA_19', 'Costo incluye IVA': 'Sí' })],
      { subtotal: '100000.00', tax: '19000.00', total: '119000.00' }, { 1435: 100000, 240810: 19000, 2205: -119000 }],
    ['IVA de compra 5 % con IVA de venta 19 %', [line('A3', { Costo: '10000', 'IVA de compra': 'IVA 5%', Impuesto: 'IVA 19%' })],
      { subtotal: '100000.00', tax: '5000.00', total: '105000.00' }, { 1435: 100000, 240810: 5000, 2205: -105000 }],
    ['6 × 10.000 al 19 % y 4 × 10.000 al 5 %', [line('A4a', { Cantidad: 6, Costo: '10000', 'IVA de compra': 'IVA 19%' }), line('A4b', { Cantidad: 4, Costo: '10000', 'IVA de compra': 'IVA 5%' })],
      { subtotal: '100000.00', tax: '13400.00', total: '113400.00' }, { 1435: 100000, 240810: 13400, 2205: -113400 }],
    ['tratamiento explícito sin IVA (excluido)', [line('A5', { Costo: '10000', 'IVA de compra': 'Excluido de IVA' })],
      { subtotal: '100000.00', tax: '0.00', total: '100000.00' }, { 1435: 100000, 2205: -100000 }]
  ]

  it.each(cases)('%s: documento, kardex y asiento como la compra directa', async (_label, cells, totals, ledger) => {
    const docNumber = `X-${++seq}`
    const before = await footprint()
    const jobId = await draft(cells, docNumber)
    const { confirmed, done } = await process(jobId)

    if (!confirmed.success) throw new Error(`${confirmed.code}: ${confirmed.message}`)
    expect(done).toMatchObject({ status: 'COMPLETED', failedRows: 0 })
    expect(await invoiceOf(docNumber)).toMatchObject({ ...totals, paid: '0.00', balance: totals.total })
    expect(delta(before.ledger, await balances())).toEqual(Object.fromEntries(Object.entries(ledger).map(([k, v]) => [k, v])))
    const after = await footprint()

    expect({ invoices: after.invoices - before.invoices, receipts: after.receipts - before.receipts, kardex: after.kardex - before.kardex }).toEqual({ invoices: 1, receipts: 1, kardex: cells.length })
  })

  it.each([
    ['descontable: solo la base', 'TAXED', { Costo: '10000' }, '100000.00', '10000.00'],
    ['descontable con costo que incluye IVA: solo la base', 'TAXED', { Costo: '11900', 'Costo incluye IVA': 'Sí' }, '100000.00', '10000.00'],
    ['no recuperable: base + IVA', 'EXCLUDED', { Costo: '10000' }, '119000.00', '11900.00'],
    ['no recuperable con centavos: total exacto', 'EXCLUDED', { Costo: '3333.33', Cantidad: 3 }, '11899.99', '3966.66']
  ])('inversión anunciada = reporte = inventario contable (%s)', async (_label, destination, cost, total, unitCost) => {
    const before = await footprint()
    const jobId = await draft([line(`M11-${++seq}`, { ...cost, 'IVA de compra': 'IVA 19%' })], `M-${++seq}`, { destination })
    const draftJob = (await imports().Query.productImport(null, { id: jobId }, context)).job

    expect(draftJob.summary.investment).toBe(total)
    expect((await rowsOf(jobId))[0]).toMatchObject({ state: 'READY', profit: { unitCost, investment: total } })
    expect((await process(jobId)).done).toMatchObject({ status: 'COMPLETED', failedRows: 0 })
    expect((await imports().Query.productImport(null, { id: jobId }, context)).job.report.inventoryValue).toBe(total)
    expect(delta(before.ledger, await balances())['1435']).toBe(Number(total))
  })

  it('impuesto de compra omitido: la fila espera decisión, la confirmación se bloquea y no hay efectos', async () => {
    const before = await footprint()
    const jobId = await draft([line('B1', { Costo: '10000' })], `B-${++seq}`)
    const [row] = await rowsOf(jobId)

    expect(row.state).toBe('NEEDS_DECISION')
    expect(row.issues.map(issue => issue.code)).toContain('PURCHASE_TAX_REQUIRED')
    expect((await process(jobId)).confirmed).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_HAS_PENDING' })
    // Completar en la revisión desbloquea la misma compra.
    expect(await imports().Mutation.updateProductImportRows(null, { jobId, patches: [{ id: row.id, purchaseTaxCode: 'IVA_19' }] }, context)).toMatchObject({ success: true })
    expect((await rowsOf(jobId))[0].state).toBe('READY')
    expect(await footprint()).toEqual(before)
  })

  it('una factura con una fila sin resolver no se registra parcial ni con «solo válidas»', async () => {
    const before = await footprint()
    const jobId = await draft([line('C1', { Costo: '10000', 'IVA de compra': 'IVA 19%' }), line('C2', { Costo: '10000' })], `C-${++seq}`)

    expect(await imports().Mutation.confirmProductImport(null, { jobId, onlyValid: true }, context)).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_DOCUMENT_INCOMPLETE' })
    expect(await footprint()).toEqual(before)
  })

  it('destinación requerida sin indicar: se bloquea antes de procesar', async () => {
    const before = await footprint()
    const jobId = await draft([line('D1', { Costo: '10000', 'IVA de compra': 'IVA 19%' })], `D-${++seq}`, { destination: null })

    expect((await rowsOf(jobId))[0].issues.map(issue => issue.code)).toEqual(['PURCHASE_DESTINATION_REQUIRED'])
    expect((await process(jobId)).confirmed).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_HAS_PENDING' })
    expect(await footprint()).toEqual(before)
  })

  it('proveedor no responsable de IVA que factura IVA: se bloquea con la misma regla de la factura manual', async () => {
    const before = await footprint()
    const jobId = await draft([{ ...line('E1', { Costo: '10000', 'IVA de compra': 'IVA 19%' }), Proveedor: 'Proveedor No Responsable' }], `E-${++seq}`, { supplierId: notResponsible })
    const [row] = await rowsOf(jobId)

    expect(row).toMatchObject({ state: 'NEEDS_DECISION', issues: [expect.objectContaining({ code: 'PURCHASE_TAX_INVALID', message: expect.stringContaining('no es responsable de IVA') })] })
    expect((await process(jobId)).confirmed).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_HAS_PENDING' })
    // «Solo válidas» tampoco registra la factura a medias.
    expect(await imports().Mutation.confirmProductImport(null, { jobId, onlyValid: true }, context)).toMatchObject({ success: false })
    expect(await footprint()).toEqual(before)
  })

  it('escenario completo: 119.000 de deuda; abono 50.000 y nota por 2 u → deuda 45.200, IVA neto 15.200; sin salida de dinero al registrar', async () => {
    const docNumber = `F-${++seq}`
    const before = await footprint()
    const { done } = await process(await draft([line('F1', { Costo: '10000', 'IVA de compra': 'IVA 19%' })], docNumber))

    expect(done).toMatchObject({ status: 'COMPLETED' })
    const invoice = await invoiceOf(docNumber)
    const afterRegister = delta(before.ledger, await balances())

    expect(afterRegister['111005'] ?? 0).toBe(0)
    expect(afterRegister['1105'] ?? 0).toBe(0)
    const full = (await purchases().Query.supplierInvoice(null, { id: invoice.id }, context))
    const detail = full.invoice ?? full

    expect(await purchases().Mutation.paySupplier(null, { idempotencyKey: `d01-pay-${seq}`, input: { thirdPartyId: responsible, method: 'BANK', amount: '50000', reference: 'P', applications: [{ invoiceId: invoice.id, amount: '50000' }] } }, context)).toMatchObject({ success: true })
    expect(await purchases().Mutation.registerSupplierCreditNote(null, { idempotencyKey: `d01-nc-${seq}`, input: { invoiceId: invoice.id, docNumber: `NC-${seq}`, issueDate: '2026-04-03', reason: 'x', lines: [{ invoiceLineId: detail.lines[0].id, qty: 2 }] } }, context)).toMatchObject({ success: true, creditNote: { total: '23800.00' } })
    expect(await invoiceOf(docNumber)).toMatchObject({ balance: '45200.00' })
    const net = delta(before.ledger, await balances())

    expect(net['240810']).toBe(15200)
    expect(net['2205']).toBe(-45200)
    expect(net['1435']).toBe(80000)
  })

  it('reintento: reconfirmar y reprocesar un trabajo terminado no duplica la factura ni la deuda', async () => {
    const docNumber = `G-${++seq}`
    const jobId = await draft([line('G1', { Costo: '10000', 'IVA de compra': 'IVA 19%' })], docNumber)

    await process(jobId)
    const before = await footprint()

    expect(await imports().Mutation.confirmProductImport(null, { jobId }, context)).toMatchObject({ success: true })
    expect(await runner().createProductImportProcessor(STORE, { leaseMs: 0 }).run(jobId)).toBeNull()
    expect(await footprint()).toEqual(before)
  })

  describe('límites, factura dividida, concurrencia y fallo al final de la factura', () => {
    const plainRows = (from: number, count: number, prefix: string, extra: Record<string, unknown> = {}) =>
      Array.from({ length: count }, (_v, k) => ({ rowNumber: from + k, name: `${prefix} ${from + k}`, salePrice: '23800', unitCost: '10000', quantity: 1, supplier: 'Proveedor IVA', purchaseTaxCode: 'IVA 19%', ...extra }))
    const newJob = async () => (await imports().Mutation.createProductImport(null, { idempotencyKey: `d01-import-${String(++seq).padStart(4, '0')}`, fileName: `l-${seq}.csv` }, context)).job.id as string
    const append = async (jobId: string, rows: unknown[]) => await imports().Mutation.appendProductImportRows(null, { jobId, rows }, context)

    it('por envío: 499 y 500 se aceptan; 501 se rechaza sin guardar filas', async () => {
      expect(await append(await newJob(), plainRows(2, 499, 'L499'))).toMatchObject({ success: true })
      expect(await append(await newJob(), plainRows(2, 500, 'L500'))).toMatchObject({ success: true })
      const job = await newJob()

      expect(await append(job, plainRows(2, 501, 'L501'))).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_TOO_MANY_ROWS' })
      expect((await imports().Query.productImportRows(null, { jobId: job, limit: 1 }, context)).total).toBe(0)
    })

    it('por trabajo: 20.000 filas se aceptan en 40 envíos; la 20.001 se rechaza', async () => {
      const job = await newJob()

      for (let k = 0; k < 40; k++) expect(await append(job, plainRows(2 + k * 500, 500, 'T'))).toMatchObject({ success: true })
      expect(await append(job, plainRows(20_002, 1, 'T'))).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_TOO_MANY_ROWS' })
      expect((await imports().Query.productImportRows(null, { jobId: job, limit: 1 }, context)).total).toBe(20_000)
    })

    const purchaseJob = async (rows: unknown[][], docNumber: string) => {
      const jobId = await newJob()

      for (const chunk of rows) expect(await append(jobId, chunk)).toMatchObject({ success: true })
      const doc = document(responsible, docNumber)

      await imports().Mutation.setProductImportDocuments(null, { jobId, documents: [doc] }, context)
      await imports().Mutation.validateProductImport(null, { jobId }, context)
      expect(await imports().Mutation.bulkUpdateProductImportRows(null, { jobId, patch: { filter: {}, stockMode: 'PURCHASE', documentKey: doc.key, purchaseDestination: 'TAXED' } }, context)).toMatchObject({ success: true })

      return jobId
    }

    it('una factura de 200 líneas enviada en dos bloques conserva su identidad: UNA factura por el total', async () => {
      const docNumber = `S-${++seq}`
      const before = await footprint()
      const jobId = await purchaseJob([plainRows(2, 100, `S${seq}`), plainRows(102, 100, `S${seq}`)], docNumber)
      const { done } = await process(jobId)

      expect(done).toMatchObject({ status: 'COMPLETED', failedRows: 0 })
      expect(await invoiceOf(docNumber)).toMatchObject({ subtotal: '2000000.00', tax: '380000.00', total: '2380000.00' })
      const after = await footprint()

      expect(after.invoices - before.invoices).toBe(1)
      expect(delta(before.ledger, after.ledger)).toEqual({ 1435: 2000000, 240810: 380000, 2205: -2380000 })
    })

    it('201 líneas en la misma factura: se rechaza al confirmar (una factura no se parte)', async () => {
      const before = await footprint()
      const jobId = await purchaseJob([plainRows(2, 101, `U${seq}`), plainRows(103, 100, `U${seq}`)], `U-${++seq}`)

      expect((await process(jobId)).confirmed).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_DOCUMENT_TOO_LARGE' })
      expect(await footprint()).toEqual(before)
    })

    it('dos confirmaciones y dos procesadores concurrentes registran UNA sola compra', async () => {
      const docNumber = `V-${++seq}`
      const before = await footprint()
      const jobId = await purchaseJob([plainRows(2, 3, `V${seq}`)], docNumber)
      const results = await Promise.all([1, 2].map(async () => await imports().Mutation.confirmProductImport(null, { jobId }, context)))

      // Una confirmación gana; la simultánea devuelve el mismo trabajo o se rechaza por validación en curso, sin encolar dos veces.
      expect(results.some(result => result.success)).toBe(true)
      for (const result of results) if (!result.success) expect(result.code).toMatch(/PRODUCT_IMPORT_(VALIDATION_IN_PROGRESS|NOT_EDITABLE|BUSY)/)
      await Promise.all([1, 2].map(async () => await runner().createProductImportProcessor(STORE, {}).run(jobId).catch(() => null)))
      await runner().createProductImportProcessor(STORE, { leaseMs: 0 }).run(jobId)
      const after = await footprint()

      expect(after.invoices - before.invoices).toBe(1)
      expect(await invoiceOf(docNumber)).toMatchObject({ subtotal: '30000.00', tax: '5700.00', total: '35700.00', balance: '35700.00' })
    })

    it('si la última fila de la factura falla al procesar, no queda una obligación parcial', async () => {
      const docNumber = `W-${++seq}`
      const before = await footprint()
      const jobId = await purchaseJob([[...plainRows(2, 2, `W${seq}`), { ...plainRows(4, 1, `W${seq}`)[0], barcode: '7700000000099' }]], docNumber)

      expect(await imports().Mutation.confirmProductImport(null, { jobId }, context)).toMatchObject({ success: true })
      // Otro producto toma el código de barras después de confirmar: la fila 4 falla en el catálogo al procesar.
      await model('Product').create({ pName: 'Intruso', pCode: 'INT-1', ProBarCode: '7700000000099', ProPrice: 1000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })
      const done = await runner().createProductImportProcessor(STORE, {}).run(jobId)

      expect(done).toMatchObject({ status: 'COMPLETED_WITH_ERRORS' })
      expect(await invoiceOf(docNumber)).toBeUndefined()
      const after = await footprint()

      expect({ invoices: after.invoices - before.invoices, receipts: after.receipts - before.receipts, ledger: delta(before.ledger, after.ledger) }).toEqual({ invoices: 0, receipts: 0, ledger: {} })
    })
  })

  it('diagnóstico de solo lectura: detecta facturas importadas antes de D-01 (líneas sin impuesto) y no las corregidas ni las manuales', async () => {
    const sqlText = fs.readFileSync(path.resolve(__dirname, '../../../../scripts/audit/d01-imported-purchases.sql'), 'utf8').split('\n').filter(line => !line.trim().startsWith('--')).join('\n').split('{{T}}').join(`${t()}.`)
    const product = String((await model('Product').create({ pName: 'Legado', pCode: 'LEG-1', ProPrice: 23800, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    // Lo que hacía el importador antes de la corrección: compra directa con la nota del trabajo y SIN código de impuesto.
    const legacy = await purchases().Mutation.registerDirectPurchase(null, { idempotencyKey: 'd01-legacy-0001', input: { thirdPartyId: responsible, docKind: 'ELECTRONIC_INVOICE', docNumber: 'LEG-1', issueDate: '2026-03-31', notes: 'Importación masiva job-legado',
      lines: [{ unitType: 'PRODUCT', unitId: product, qty: 10, unitPrice: '10000' }] } }, context)

    expect(legacy).toMatchObject({ success: true, invoice: { tax: '0.00', total: '100000.00' } })
    const found = await q(sqlText, { store: STORE })

    expect(found.map(row => [row.document, row.classification, Number(row.linesWithoutTax)])).toEqual([['LEG-1', 'REVISAR_CONTRA_FACTURA', 1]])
  })
})
