/** @jest-environment node */
import { stockNoticesOf } from '../../cash_management/__tests__/support/stock-notices'
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-cn-it'
const actor = { id: 'owner-cn', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

describe('Devoluciones y notas crédito de proveedor — integración SQLite', () => {
  let supplierId: string
  let rice: string
  let receiptLineId: string
  let invoice: { id: string, lines: Array<{ id: string }> }
  const db = () => sandbox.db.connect()
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  const product = () => sandbox.db.models.Product.schema(sandbox.db.tenant)
  const stockOf = async () => Number((await product().findOne({ attributes: ['stock'], where: { pId: rice }, raw: true }) as { stock: number }).stock)
  const layer = async () => (await db().query(`SELECT "qtyOnHand","valueMinor" FROM ${t('inventory_cost_layers')} WHERE "unitId"=:id`, { replacements: { id: rice }, type: 'SELECT' }))[0]
  const entry = async (sourceType: string, sourceId: string) => await db().query(
    `SELECT a."code" AS "account", l."debitMinor" AS "debit", l."creditMinor" AS "credit" FROM ${t('journal_entry_lines')} l
     JOIN ${t('journal_entries')} e ON e."id"=l."entryId" JOIN ${t('accounting_accounts')} a ON a."id"=l."accountId"
     WHERE e."sourceType"=:sourceType AND e."sourceId"=:sourceId ORDER BY l."lineNo"`, { replacements: { sourceType, sourceId }, type: 'SELECT' })

  beforeAll(async () => {
    await sandbox.setup()
    // createTenantSandbox runs the real tenant migrations, including the suppliers module DDL.
    supplierId = (await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina', isSupplier: true, isCustomer: false },
      profile: { vatResponsible: true, validFrom: '2026-01-01' }
    }, context())).thirdParty.id
    rice = String((await product().create({ pName: 'Arroz', pCode: 'A', ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    const receipt = await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'cn-rec-0001', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: rice, qty: 10, unitCost: '100' }] } }, context())

    receiptLineId = receipt.receipt.lines[0].id
  })
  afterAll(async () => { await sandbox.teardown() })

  it('devolución de mercancía dañada sin facturar: sale al costo de la recepción, Dr 220510 / Cr 1435', async () => {
    const returned = await purchases().Mutation.returnGoodsToSupplier(null, { idempotencyKey: 'cn-ret-0001', receiptLineId, qty: 2, reason: 'Llegaron rotos' }, context())

    expect(returned).toMatchObject({ success: true, cost: '200.00', replayed: false })
    expect((await purchases().Mutation.returnGoodsToSupplier(null, { idempotencyKey: 'cn-ret-0001', receiptLineId, qty: 2, reason: 'Llegaron rotos' }, context())).replayed).toBe(true)
    expect(await stockOf()).toBe(8)
    expect(await layer()).toMatchObject({ qtyOnHand: 8, valueMinor: 80000 })
    expect(await entry('PURCHASE_RETURN', returned.id)).toEqual([{ account: '220510', debit: 20000, credit: 0 }, { account: '1435', debit: 0, credit: 20000 }])
    expect((await purchases().Query.pendingReceiptLines(null, { thirdPartyId: supplierId }, context())).items[0].pending).toBe(8)
  })

  it('nota crédito con devolución física: unidad sale al costo facturado; revierte IVA descontable; reduce saldo', async () => {
    invoice = (await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'cn-inv-0001', input: {
      thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: 'F1', issueDate: '2026-12-01', lines: [{ receiptLineId, qty: 8, unitPrice: '120', taxCode: 'IVA_19', destination: 'TAXED' }]
    } }, context())).invoice
    expect(await layer()).toMatchObject({ qtyOnHand: 8, valueMinor: 96000 })
    expect(await purchases().Mutation.returnGoodsToSupplier(null, { idempotencyKey: 'cn-ret-0002', receiptLineId, qty: 1, reason: 'x' }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_RETURN_EXCEEDS_PENDING' })
    const note = await purchases().Mutation.registerSupplierCreditNote(null, { idempotencyKey: 'cn-nc-0001', input: {
      invoiceId: invoice.id, docNumber: 'NC1', issueDate: '2026-12-05', reason: 'Unidad defectuosa', lines: [{ invoiceLineId: invoice.lines[0].id, qty: 1 }]
    } }, context())

    expect(note).toMatchObject({ success: true, creditNote: { base: '120.00', tax: '22.80', deductible: '22.80', total: '142.80' } })
    // Un día solo con nota crédito deja el neto negativo: la gráfica no debe fallar con 'Negative amount'.
    const { SequelizeSupplierCreditNoteModel } = require('../infrastructure/db/sequelize/models/sequelize-supplier-credit-note.models')

    // La nota se contabiliza hoy; se mueve a un día sin facturas para aislar el neto negativo.
    await SequelizeSupplierCreditNoteModel.schema(sandbox.db.tenant).update({ accountingDate: '2026-11-15' }, { where: { id: note.creditNote.id } })
    const trend = await purchases().Query.purchaseTrend(null, { from: '2026-11-15', to: '2026-11-15' }, context())

    expect(trend).toMatchObject({ success: true, total: '-142.80', purchases: '0.00', credits: '142.80', items: [{ date: '2026-11-15', purchases: '0.00', credits: '142.80', net: '-142.80' }] })
    expect(await stockOf()).toBe(7)
    expect(await layer()).toMatchObject({ qtyOnHand: 7, valueMinor: 84000 })
    expect(await entry('SUPPLIER_CREDIT_NOTE', note.creditNote.id)).toEqual([
      { account: '2205', debit: 14280, credit: 0 }, { account: '1435', debit: 0, credit: 12000 }, { account: '240810', debit: 0, credit: 2280 }
    ])
    expect(await purchases().Mutation.registerSupplierCreditNote(null, { idempotencyKey: 'cn-nc-0002', input: {
      invoiceId: invoice.id, docNumber: 'NC1', issueDate: '2026-12-05', reason: 'dup', lines: [{ invoiceLineId: invoice.lines[0].id, qty: 1 }]
    } }, context())).toMatchObject({ success: false, code: 'PURCHASE_CREDIT_NOTE_DUPLICATE' })
  })

  it('rebaja sin devolución con unidades ya vendidas: reparte el menor costo entre 1435 y 6135; tope por línea y saldo', async () => {
    await product().update({ stock: 4 }, { where: { pId: rice } })
    const note = await purchases().Mutation.registerSupplierCreditNote(null, { idempotencyKey: 'cn-nc-0003', input: {
      invoiceId: invoice.id, docNumber: 'NC2', issueDate: '2026-12-06', reason: 'Descuento comercial', lines: [{ invoiceLineId: invoice.lines[0].id, qty: 0, base: '70' }]
    } }, context())

    expect(note).toMatchObject({ success: true, creditNote: { total: '83.30', lines: [{ inStock: '40.00', sold: '30.00' }] } })
    expect(await layer()).toMatchObject({ qtyOnHand: 4, valueMinor: 44000 })
    expect(await entry('SUPPLIER_CREDIT_NOTE', note.creditNote.id)).toEqual([
      { account: '2205', debit: 8330, credit: 0 }, { account: '1435', debit: 0, credit: 4000 }, { account: '6135', debit: 0, credit: 3000 }, { account: '240810', debit: 0, credit: 1330 }
    ])
    const after = (await purchases().Query.supplierInvoices(null, {}, context())).items[0]

    expect(after).toMatchObject({ credited: '226.10', balance: '916.30' })
    expect(await purchases().Mutation.registerSupplierCreditNote(null, { idempotencyKey: 'cn-nc-0004', input: {
      invoiceId: invoice.id, docNumber: 'NC3', issueDate: '2026-12-06', reason: 'x', lines: [{ invoiceLineId: invoice.lines[0].id, qty: 0, base: '771' }]
    } }, context())).toMatchObject({ success: false, code: 'PURCHASE_CREDIT_EXCEEDS_LINE' })
    expect(await purchases().Mutation.voidSupplierInvoice(null, { id: invoice.id, reason: 'x' }, context())).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_HAS_PAYMENTS' })
    expect((await purchases().Query.supplierPayables(null, { asOf: '2026-12-09' }, context())).items[0]).toMatchObject({ openInvoices: '916.30', ledgerPayable: '916.30', reconciled: true })
  })

  it('recepción, reverso y nota crédito con devolución avisan las existencias al instante', async () => {
    const beans = String((await product().create({ pName: 'Fríjol', pCode: 'F', ProPrice: 9000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    const receive = async (idempotencyKey: string, qty: number) => await stockNoticesOf(STORE, async () =>
      await purchases().Mutation.receiveGoods(null, { idempotencyKey, input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: beans, qty, unitCost: '100' }] } }, context()))
    const mistaken = await receive('cn-rt-0001', 5)

    expect(mistaken.notices).toEqual([{ unitId: beans, onHand: 5, available: 5 }])
    const reversed = await stockNoticesOf(STORE, async () => await purchases().Mutation.reverseGoodsReceipt(null, { id: mistaken.result.receipt.id, reason: 'Error' }, context()))

    expect(reversed.result.success).toBe(true)
    expect(reversed.notices).toEqual([{ unitId: beans, onHand: 0, available: 0 }])

    const { receipt } = (await receive('cn-rt-0002', 3)).result
    const billed = (await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'cn-rt-0003', input: {
      thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: 'FRT', issueDate: '2026-12-01', lines: [{ receiptLineId: receipt.lines[0].id, qty: 3, unitPrice: '100', destination: 'TAXED' }]
    } }, context())).invoice
    const credited = await stockNoticesOf(STORE, async () => await purchases().Mutation.registerSupplierCreditNote(null, { idempotencyKey: 'cn-rt-0004', input: {
      invoiceId: billed.id, docNumber: 'NCRT', issueDate: '2026-12-05', reason: 'Dañado', lines: [{ invoiceLineId: billed.lines[0].id, qty: 1 }]
    } }, context()))

    expect(credited.result.success).toBe(true)
    expect(credited.notices).toEqual([{ unitId: beans, onHand: 2, available: 2 }])
  })

  it('reportes de compras (F14): lista con saldo, IVA descontable neto de notas crédito y recepciones sin factura', async () => {
    const { PurchaseReports } = require('../application/purchase-reports')
    const reports = new PurchaseReports(STORE)

    expect(await reports.ready()).toBe(true)
    const list = await reports.purchasesList('2000-01-01', '2100-12-31')

    expect(list.length).toBeGreaterThan(0)
    for (const row of list) expect(row.balance).toBeLessThanOrEqual(row.total)
    const vat = await reports.vatDeductible('2000-01-01', '2100-12-31')
    const credit = vat.find((row: { taxCode: string }) => row.taxCode === 'Notas crédito')

    expect(credit).toBeDefined()
    expect(credit.deductible).toBeLessThanOrEqual(0)
    const pending = await reports.receiptsNotInvoiced()

    for (const row of pending) {
      expect(row.qty).toBeGreaterThan(0)
      expect(row.product).not.toBe('Producto eliminado')
    }
  })
})
