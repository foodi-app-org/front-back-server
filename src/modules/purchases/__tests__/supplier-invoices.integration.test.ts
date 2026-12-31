/** @jest-environment node */
import { bogotaDate } from '@modules/third_parties/domain/third-party'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import { dueDateOf } from '../domain/supplier-invoice'
import { setupPurchaseSandbox } from './purchase-sandbox'

const STORE = '11000000-0000-4000-8000-000000000015'
const actor = { id: '21000000-0000-4000-8000-000000000015', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

describe('Facturas de proveedor — integración', () => {
  let supplierId: string
  let simpleId: string
  let rice: string
  let receiptLineId: string
  const db = () => sandbox.db.connect()
  const t = (tableName: string) => db().getQueryInterface().queryGenerator.quoteTable({ schema: sandbox.db.tenant, tableName })
  const layer = async (id: string) => (await db().query(`SELECT "qtyOnHand",CAST("valueMinor" AS INTEGER) AS "valueMinor","costSource" FROM ${t('inventory_cost_layers')} WHERE "unitId"=:id`, { replacements: { id }, type: 'SELECT' }))[0]
  const entryLines = async (sourceType: string, sourceId: string) => await db().query(
    `SELECT a."code" AS "account", CAST(l."debitMinor" AS INTEGER) AS "debit", CAST(l."creditMinor" AS INTEGER) AS "credit" FROM ${t('journal_entry_lines')} l
     JOIN ${t('journal_entries')} e ON e."id"=l."entryId" JOIN ${t('accounting_accounts')} a ON a."id"=l."accountId"
     WHERE e."sourceType"=:sourceType AND e."sourceId"=:sourceId ORDER BY l."lineNo"`, { replacements: { sourceType, sourceId }, type: 'SELECT' })
  const invoiceInput = (overrides: Record<string, unknown> = {}, line: Record<string, unknown> = {}) => ({
    thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: '1001', issueDate: '2026-12-01',
    lines: [{ receiptLineId, qty: 10, unitPrice: '120', taxCode: 'IVA_19', destination: 'TAXED', ...line }], ...overrides
  })

  beforeAll(async () => {
    await setupPurchaseSandbox(sandbox)
    const party = async (docNumber: string, name: string, vatResponsible: boolean) => (await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber, name, isSupplier: true, isCustomer: false, paymentTermDays: 30 },
      profile: { vatResponsible, validFrom: '2026-01-01' }
    }, context())).thirdParty.id

    supplierId = await party('800197268', 'Distribuidora Andina', true)
    simpleId = await party('900123456', 'Tienda Simple', false)
    rice = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: 'Arroz', pCode: 'A', ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    const receipt = await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'si-rec-0001', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: rice, qty: 10, unitCost: '100' }] } }, context())

    receiptLineId = receipt.receipt.lines[0].id
    // Se venden 4 antes de la factura (ventas aún sin valoración: la capa se concilia al promedio).
    await sandbox.db.models.Product.schema(sandbox.db.tenant).update({ stock: 6 }, { where: { pId: rice } })
  })
  afterAll(async () => { await sandbox.teardown() })

  it('pendientes por facturar del proveedor', async () => {
    const pending = await purchases().Query.pendingReceiptLines(null, { thirdPartyId: supplierId }, context())

    expect(pending.items).toEqual([expect.objectContaining({ receiptLineId, unitName: 'Arroz', pending: 10, unitCost: '100.00' })])
  })

  it('escenario K: Δ 200 repartido 6/10 al inventario y 4/10 al costo de ventas; IVA descontable; 2205 por el total', async () => {
    const registered = await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'si-key-0001', input: invoiceInput() }, context())

    expect(registered).toMatchObject({ success: true, invoice: {
      number: 1, status: 'POSTED', subtotal: '1200.00', tax: '228.00', deductible: '228.00', nonRecoverable: '0.00', total: '1428.00', balance: '1428.00', dueDate: '2026-12-31',
      lines: [{ deductReason: 'DEDUCTIBLE', provisional: '1000.00', costAdjustment: '120.00', soldAdjustment: '80.00' }]
    } })
    expect(await layer(rice)).toMatchObject({ qtyOnHand: 6, valueMinor: 72000, costSource: 'VALUED' })
    expect(await entryLines('SUPPLIER_INVOICE', registered.invoice.id)).toEqual([
      { account: '220510', debit: 100000, credit: 0 },
      { account: '1435', debit: 12000, credit: 0 },
      { account: '6135', debit: 8000, credit: 0 },
      { account: '240810', debit: 22800, credit: 0 },
      { account: '2205', debit: 0, credit: 142800 }
    ])
    // Reintento idéntico → misma factura; mismo documento con otra clave → duplicada; nada pendiente por facturar.
    expect((await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'si-key-0001', input: invoiceInput() }, context())).invoice.id).toBe(registered.invoice.id)
    expect(await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'si-key-0002', input: invoiceInput() }, context())).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DUPLICATE' })
    expect(await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'si-key-0003', input: invoiceInput({ docNumber: '1002' }) }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_INVOICE_EXCEEDS_RECEIPT' })
  })

  it('anulación: devuelve el ajuste de costo, el saldo por facturar y reversa el asiento; el documento queda libre', async () => {
    const { items: [invoice] } = await purchases().Query.supplierInvoices(null, {}, context())
    const voided = await purchases().Mutation.voidSupplierInvoice(null, { id: invoice.id, reason: 'Precio mal digitado' }, context())

    expect(voided).toMatchObject({ success: true, invoice: { status: 'VOIDED', balance: '0.00' } })
    expect(await layer(rice)).toMatchObject({ qtyOnHand: 6, valueMinor: 60000, costSource: 'PROVISIONAL' })
    expect(await entryLines('REVERSAL', `invoice-void:${invoice.id}`)).toHaveLength(5)
    expect((await purchases().Query.pendingReceiptLines(null, { thirdPartyId: supplierId }, context())).items[0].pending).toBe(10)
    expect(await purchases().Mutation.voidSupplierInvoice(null, { id: invoice.id, reason: 'x' }, context())).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_ALREADY_VOIDED' })
  })

  it('tiquete POS: IVA no descontable se capitaliza (5 de 6 en existencia → todo al inventario); impuesto fuera de tolerancia se rechaza; el número anulado se reutiliza', async () => {
    expect(await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'si-key-0010', input: invoiceInput({}, { taxAmount: '230.01' }) }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_TAX_MISMATCH' })
    const pos = await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'si-key-0011', input: invoiceInput({ docKind: 'POS_TICKET', dueDate: dueDateOf(bogotaDate(), 60) }, { qty: 5, unitPrice: '100', taxAmount: '95.50' }) }, context())

    expect(pos).toMatchObject({ success: true, invoice: { deductible: '0.00', nonRecoverable: '95.50', total: '595.50', lines: [{ deductReason: 'DOC_NOT_SUPPORTING', costAdjustment: '95.50', soldAdjustment: '0.00' }] } })
    expect(await entryLines('SUPPLIER_INVOICE', pos.invoice.id)).toEqual([
      { account: '220510', debit: 50000, credit: 0 },
      { account: '1435', debit: 9550, credit: 0 },
      { account: '2205', debit: 0, credit: 59550 }
    ])
    expect(await layer(rice)).toMatchObject({ valueMinor: 69550, costSource: 'PROVISIONAL' })
  })

  it('proveedor no responsable de IVA no puede cobrarlo; recepción de otro proveedor; fecha futura', async () => {
    expect(await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'si-key-0020', input: invoiceInput({ thirdPartyId: simpleId, docNumber: '9' }, { qty: 1 }) }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_INVOICE_SUPPLIER_MISMATCH' })
    expect(await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'si-key-0021', input: invoiceInput({ docNumber: '10', issueDate: '2999-01-01' }, { qty: 1 }) }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DATE_FUTURE' })
    const receipt = await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'si-rec-0002', input: { thirdPartyId: simpleId, lines: [{ unitType: 'PRODUCT', unitId: rice, qty: 1, unitCost: '100' }] } }, context())

    expect(await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'si-key-0022', input: { ...invoiceInput({ thirdPartyId: simpleId, docNumber: '11' }), lines: [{ receiptLineId: receipt.receipt.lines[0].id, qty: 1, unitPrice: '100', taxCode: 'IVA_19', destination: 'TAXED' }] } }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_TAX_SUPPLIER_NOT_RESPONSIBLE' })
    expect(await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'si-key-0023', input: invoiceInput({ docNumber: '12' }, { qty: 1, destination: null }) }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_LINE_DESTINATION_REQUIRED' })
  })

  it('listado en servidor: por pagar, vencimiento, búsqueda y orden coherentes con el total; resumen de saldos agregado', async () => {
    const today = bogotaDate()
    const reg = async (key: string, docNumber: string, issueDate: string, dueDate: string, unitPrice = '100') => await purchases().Mutation.registerSupplierInvoice(null, {
      idempotencyKey: key, input: invoiceInput({ docPrefix: 'FV', docNumber, issueDate, dueDate }, { qty: 1, unitPrice, taxCode: null })
    }, context())

    expect(await reg('si-key-0030', '3001', '2026-12-01', '2026-12-05')).toMatchObject({ success: true })
    expect(await reg('si-key-0031', '3002', today, dueDateOf(today, 3))).toMatchObject({ success: true })
    // Bordes del vencimiento: vence hoy (aún no vencida) y vence en exactamente 7 días (dentro de «por vencer»).
    // 3003 se factura a 40 sobre un costo provisional de 100: ajuste negativo (−60) al inventario, abono a 1435.
    const valueBefore = Number((await layer(rice) as { valueMinor: number }).valueMinor)
    const below = await reg('si-key-0032', '3003', today, today, '40')

    expect(below).toMatchObject({ success: true, invoice: { total: '40.00', lines: [{ provisional: '100.00', costAdjustment: '-60.00', soldAdjustment: '0.00' }] } })
    expect(await layer(rice)).toMatchObject({ valueMinor: valueBefore - 6000 })
    expect(await entryLines('SUPPLIER_INVOICE', below.invoice.id)).toEqual([
      { account: '220510', debit: 10000, credit: 0 },
      { account: '1435', debit: 0, credit: 6000 },
      { account: '2205', debit: 0, credit: 4000 }
    ])
    expect(await reg('si-key-0033', '3004', today, dueDateOf(today, 7), '170')).toMatchObject({ success: true })
    // Vencida pero pagada por completo: saldo 0, no debe contar como abierta ni como vencida.
    const settled = await reg('si-key-0034', '3005', '2026-12-01', '2026-12-05')

    expect(await purchases().Mutation.paySupplier(null, { idempotencyKey: 'si-pay-0034', input: {
      thirdPartyId: supplierId, method: 'BANK', amount: '100', applications: [{ invoiceId: settled.invoice.id, amount: '100' }]
    } }, context())).toMatchObject({ success: true })
    const list = async (args: Record<string, unknown>) => await purchases().Query.supplierInvoices(null, args, context())
    const docs = (page: { items: Array<{ docNumber: string }> }) => page.items.map(item => item.docNumber).sort()

    // Anulada + POS + 5 nuevas = 7; por pagar excluye la anulada y la pagada, y el total coincide con la página.
    expect((await list({})).total).toBe(7)
    const open = await list({ onlyOpen: true })

    expect(open).toMatchObject({ success: true, total: 5 })
    expect(docs(open)).not.toContain('3005')
    expect(docs(await list({ onlyOpen: true, limit: 2 }))).toHaveLength(2)
    expect(docs(await list({ dueState: 'OVERDUE' }))).toEqual(['3001'])
    expect(docs(await list({ dueState: 'DUE_SOON' }))).toEqual(['3002', '3003', '3004'])
    expect(await list({ dueState: 'LATE' })).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_FILTER_INVALID' })
    // Fecha contable (la de la tendencia de compras, día de registro, no de emisión): rango inclusivo y validado.
    const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - 86400000).toISOString().slice(0, 10)

    expect((await list({ accountingFrom: today, accountingTo: today })).total).toBe(7)
    expect((await list({ accountingFrom: today, accountingTo: today, onlyOpen: true })).total).toBe(5)
    expect((await list({ accountingTo: yesterday })).total).toBe(0)
    expect(await list({ accountingFrom: today, accountingTo: yesterday })).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_FILTER_INVALID' })
    expect(await list({ accountingFrom: '01/12/2026' })).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_FILTER_INVALID' })
    expect(docs(await list({ search: 'FV-3001' }))).toEqual(['3001'])
    expect((await list({ search: 'andina' })).total).toBe(7)
    expect((await list({ search: '800197268', onlyOpen: true })).total).toBe(5)
    expect((await list({ search: '#2' })).items.map((item: { number: number }) => item.number)).toEqual([2])
    expect((await list({ search: 'no-existe' })).total).toBe(0)
    const byBalance = await list({ onlyOpen: true, sortBy: 'balance', sortDir: 'DESC' })

    expect(byBalance.items.map((item: { balance: string }) => item.balance)).toEqual(['595.50', '170.00', '100.00', '100.00', '40.00'])
    expect(byBalance.items[0].supplierName).toBe('Distribuidora Andina')
    // «Todas» por saldo: la anulada (total 1428) muestra saldo 0 y va al final, tras la pagada (#7), por número desc.
    const allByBalance = await list({ sortBy: 'balance', sortDir: 'DESC' })

    expect(allByBalance.items.map((item: { balance: string }) => item.balance)).toEqual(['595.50', '170.00', '100.00', '100.00', '40.00', '0.00', '0.00'])
    expect(allByBalance.items.map((item: { number: number }) => item.number).slice(-2)).toEqual([7, 1])
    // Clave de orden heredada de Object.prototype → orden por defecto (número), sin error.
    const inherited = await list({ sortBy: 'constructor', sortDir: 'ASC' })

    expect(inherited).toMatchObject({ success: true, total: 7 })
    expect(inherited.items.map((item: { number: number }) => item.number)).toEqual([1, 2, 3, 4, 5, 6, 7])

    expect(await purchases().Query.supplierInvoiceSummary(null, { asOf: today }, context())).toMatchObject({ success: true, summary: {
      asOf: today, dueSoonDays: 7, openCount: 5, openBalance: '1005.50', overdueCount: 1, overdueBalance: '100.00', dueSoonCount: 3, dueSoonBalance: '310.00'
    } })
    expect(await purchases().Query.supplierInvoiceSummary(null, { asOf: '18/12/2026' }, context())).toMatchObject({ success: false })
  })

  it('vista previa tributaria: misma tarifa, tolerancia y tratamiento que el registro, sin escribir', async () => {
    const preview = async (input: Record<string, unknown>) => (await purchases().Query.supplierInvoiceTaxPreview(null, { input: {
      thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', issueDate: '2026-12-01', ...input
    } }, context()))
    const result = await preview({ lines: [
      { key: 'a', qty: 10, unitPrice: '120', taxCode: 'IVA_19', destination: 'TAXED' },
      { key: 'b', qty: 10, unitPrice: '120', taxCode: 'IVA_19', taxAmount: '230.01' },
      { key: 'c', qty: 10, unitPrice: '120', taxCode: 'IVA_19', taxAmount: '228.50' },
      { key: 'd', qty: 1, unitPrice: '1.234' },
      { key: 'e', qty: 10, unitPrice: '120', taxCode: 'IVA_19', taxAmount: '229.00' }
    ] })

    expect(result).toMatchObject({ success: true, preview: { tolerance: '1.00', lines: [
      { key: 'a', base: '1200.00', computed: '228.00', declared: null, tax: '228.00', withinTolerance: true, deductible: '228.00', deductReason: 'DEDUCTIBLE', issue: null },
      { key: 'b', declared: '230.01', difference: '2.01', withinTolerance: false, issue: 'PURCHASE_TAX_MISMATCH' },
      { key: 'c', tax: '228.50', difference: '0.50', withinTolerance: true, issue: null },
      { key: 'd', issue: 'PURCHASE_LINE_PRICE_INVALID' },
      { key: 'e', declared: '229.00', difference: '1.00', withinTolerance: true, issue: null }
    ] } })
    expect((await preview({ docKind: 'POS_TICKET', lines: [{ key: 'a', qty: 10, unitPrice: '120', taxCode: 'IVA_19' }] })).preview)
      .toMatchObject({ subtotal: '1200.00', tax: '228.00', deductible: '0.00', nonRecoverable: '228.00', total: '1428.00', lines: [{ deductReason: 'DOC_NOT_SUPPORTING' }] })
    // Proveedor no responsable de IVA: el impuesto es inválido, no se descuenta ni suma al total; el resumen es provisional.
    expect((await preview({ thirdPartyId: simpleId, lines: [
      { key: 'a', qty: 10, unitPrice: '4500.50', taxCode: 'IVA_5', destination: 'TAXED' },
      { key: 'b', qty: 2, unitPrice: '100' }
    ] })).preview).toMatchObject({
      subtotal: '45205.00', tax: '0.00', deductible: '0.00', nonRecoverable: '0.00', excludedTax: '2250.25', pendingTax: '0.00', total: '45205.00',
      provisional: true, supplierVatResponsible: false,
      lines: [
        { key: 'a', base: '45005.00', tax: '2250.25', deductible: '0.00', nonRecoverable: '0.00', issue: 'PURCHASE_TAX_SUPPLIER_NOT_RESPONSIBLE' },
        { key: 'b', tax: '0.00', destinationRequired: false, issue: null }
      ]
    })
    // Sin destinación el tratamiento queda pendiente (no se presume descontable); el impuesto sí es válido.
    expect((await preview({ lines: [
      { key: 'a', qty: 10, unitPrice: '4500.50', taxCode: 'IVA_5' },
      { key: 'b', qty: 3, unitPrice: '0.33', taxCode: 'IVA_19', destination: 'EXCLUDED' },
      { key: 'c', qty: 1, unitPrice: '100' }
    ] })).preview).toMatchObject({
      subtotal: '45105.99', tax: '2250.44', deductible: '0.00', nonRecoverable: '0.19', pendingTax: '2250.25', excludedTax: '0.00', total: '47356.43',
      provisional: true, supplierVatResponsible: true,
      lines: [
        { key: 'a', tax: '2250.25', deductible: '0.00', nonRecoverable: '0.00', deductReason: 'PENDING_DESTINATION', destinationRequired: true, issue: null },
        { key: 'b', base: '0.99', tax: '0.19', nonRecoverable: '0.19', deductReason: 'EXCLUDED_DESTINATION', destinationRequired: true },
        { key: 'c', destinationRequired: false, deductReason: 'NO_TAX' }
      ]
    })
    // Documento sin descuento: la destinación no cambia nada, no se exige y el resumen es definitivo.
    expect((await preview({ docKind: 'POS_TICKET', lines: [{ key: 'a', qty: 1, unitPrice: '100', taxCode: 'IVA_19' }] })).preview)
      .toMatchObject({ provisional: false, pendingTax: '0.00', lines: [{ destinationRequired: false, deductReason: 'DOC_NOT_SUPPORTING', nonRecoverable: '19.00' }] })
    expect(await preview({ issueDate: '2026-13-01', lines: [] })).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DATE_INVALID' })

    // Proveedor sin perfil tributario: el registro lo rechaza antes de validar líneas, así que la vista previa lo marca en todas.
    const orphanId = (await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '901555777', name: 'Sin Perfil', isSupplier: true, isCustomer: false, paymentTermDays: 30 },
      profile: { vatResponsible: true, validFrom: '2026-01-01' }
    }, context())).thirdParty.id

    await require('@modules/third_parties/infrastructure/db/sequelize/models/sequelize-third-party.model').SequelizeThirdPartyTaxProfileModel
      .schema(sandbox.db.tenant).destroy({ where: { thirdPartyId: orphanId } })
    expect(await preview({ thirdPartyId: orphanId, lines: [
      { key: 'a', qty: 10, unitPrice: '120', taxCode: 'IVA_19', taxAmount: '228.00' },
      { key: 'b', qty: 10, unitPrice: '120', taxCode: 'IVA_19', taxAmount: '230.01' }
    ] })).toMatchObject({ success: true, preview: { subtotal: '2400.00', lines: [
      { key: 'a', tax: '228.00', withinTolerance: true, issue: 'PURCHASE_SUPPLIER_PROFILE_MISSING' },
      { key: 'b', difference: '2.01', withinTolerance: false, issue: 'PURCHASE_SUPPLIER_PROFILE_MISSING' }
    ] } })
    expect(await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'si-key-0040', input: invoiceInput({ thirdPartyId: orphanId, docNumber: '4001' }, { qty: 1 }) }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_SUPPLIER_PROFILE_MISSING' })
  })

  it('filtra por la orden exacta incluso con varias recepciones en la misma factura', async () => {
    const unit = { unitType: 'PRODUCT', unitId: rice }
    const { order } = await purchases().Mutation.createPurchaseOrder(null, {
      idempotencyKey: 'si-order-link', input: { thirdPartyId: supplierId, lines: [{ ...unit, qty: 2, unitPrice: '100' }] }
    }, context())

    await purchases().Mutation.approvePurchaseOrder(null, { id: order.id }, context())
    const lines: Array<{ receiptLineId: string, qty: number, unitPrice: string }> = []

    for (const n of [1, 2]) {
      const { receipt } = await purchases().Mutation.receiveGoods(null, {
        idempotencyKey: `si-link-${n}`, input: { thirdPartyId: supplierId, purchaseOrderId: order.id, lines: [{ ...unit, purchaseOrderLineId: order.lines[0].id, qty: 1 }] }
      }, context())

      lines.push({ receiptLineId: receipt.lines[0].id, qty: 1, unitPrice: '100' })
    }
    const registered = await purchases().Mutation.registerSupplierInvoice(null, {
      idempotencyKey: 'si-invoice-link', input: invoiceInput({ docNumber: '8098', lines })
    }, context())

    expect(registered.success).toBe(true)
    const list = async (purchaseOrderId: string, offset = 0) => purchases().Query.supplierInvoices(null, { purchaseOrderId, limit: 1, offset }, context())

    expect(await list(order.id)).toMatchObject({ total: 1, items: [{ id: registered.invoice.id }] })
    expect(await list(order.id, 1)).toMatchObject({ total: 1, items: [] })
    expect(await list('otra\'orden')).toMatchObject({ total: 0, items: [] })
  })
})
