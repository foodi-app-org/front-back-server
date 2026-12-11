/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-si-it'
const actor = { id: 'owner-si', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

describe('Facturas de proveedor — integración SQLite', () => {
  let supplierId: string
  let simpleId: string
  let rice: string
  let receiptLineId: string
  const db = () => sandbox.db.connect()
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  const layer = async (id: string) => (await db().query(`SELECT "qtyOnHand","valueMinor","costSource" FROM ${t('inventory_cost_layers')} WHERE "unitId"=:id`, { replacements: { id }, type: 'SELECT' }))[0]
  const entryLines = async (sourceType: string, sourceId: string) => await db().query(
    `SELECT a."code" AS "account", l."debitMinor" AS "debit", l."creditMinor" AS "credit" FROM ${t('journal_entry_lines')} l
     JOIN ${t('journal_entries')} e ON e."id"=l."entryId" JOIN ${t('accounting_accounts')} a ON a."id"=l."accountId"
     WHERE e."sourceType"=:sourceType AND e."sourceId"=:sourceId ORDER BY l."lineNo"`, { replacements: { sourceType, sourceId }, type: 'SELECT' })
  const invoiceInput = (overrides: Record<string, unknown> = {}, line: Record<string, unknown> = {}) => ({
    thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: '1001', issueDate: '2026-12-01',
    lines: [{ receiptLineId, qty: 10, unitPrice: '120', taxCode: 'IVA_19', ...line }], ...overrides
  })

  beforeAll(async () => {
    await sandbox.setup()
    // createTenantSandbox runs the real tenant migrations, including the suppliers module DDL.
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
    const pos = await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'si-key-0011', input: invoiceInput({ docKind: 'POS_TICKET' }, { qty: 5, unitPrice: '100', taxAmount: '95.50' }) }, context())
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
    expect(await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'si-key-0022', input: { ...invoiceInput({ thirdPartyId: simpleId, docNumber: '11' }), lines: [{ receiptLineId: receipt.receipt.lines[0].id, qty: 1, unitPrice: '100', taxCode: 'IVA_19' }] } }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_TAX_SUPPLIER_NOT_RESPONSIBLE' })
  })
})
