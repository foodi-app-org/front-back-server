/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * F15 — casos transversales del roadmap 07 (A, C, D, F, M, N) de punta a punta: recepción → factura → venta →
 * devolución → pago → libro. Sin SQL de dialecto: corre igual con TEST_DB=postgres (DATABASE_URL local).
 */
const STORE = '11000000-0000-4000-8000-000000000003'
const actor = { id: '21000000-0000-4000-8000-000000000003', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(180_000)

const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })
const unit = () => new (require('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)
const costing = (transaction: unknown) => new (require('@modules/inventory_valuation/application/sale-costing').SaleCosting)(STORE, transaction)

describe('Ciclo de proveedor de punta a punta (F15)', () => {
  let andina: string
  let simple: string
  let keySeq = 0
  const key = (prefix: string) => `${prefix}-cy-${String(++keySeq).padStart(4, '0')}`
  const product = () => sandbox.db.models.Product.schema(sandbox.db.tenant)
  const newProduct = async (name: string) => String((await product().create({ pName: name, pCode: name.slice(0, 3), ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
  const stockOf = async (id: string) => Number((await product().findOne({ attributes: ['stock'], where: { pId: id }, raw: true }) as unknown as { stock: number }).stock)
  const layer = async (id: string) => (await purchases().Query.inventoryValuations(null, { units: [{ unitType: 'PRODUCT', unitId: id }] }, context())).items[0]
  const receive = async (thirdPartyId: string, unitId: string, qty: number, unitCost: string) => {
    const result = await purchases().Mutation.receiveGoods(null, { idempotencyKey: key('rec'), input: { thirdPartyId, lines: [{ unitType: 'PRODUCT', unitId, qty, unitCost }] } }, context())

    expect(result).toMatchObject({ success: true })

    return result.receipt.lines[0].id as string
  }
  const invoice = async (thirdPartyId: string, receiptLineId: string, qty: number, unitPrice: string) => {
    const result = await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: key('inv'), input: {
      thirdPartyId, docKind: 'ELECTRONIC_INVOICE', docNumber: key('F'), issueDate: '2026-12-01', lines: [{ receiptLineId, qty, unitPrice, taxCode: 'IVA_19', destination: 'TAXED' }]
    } }, context())

    expect(result).toMatchObject({ success: true })

    return result.invoice
  }
  const sell = async (saleRef: string, unitId: string, qty: number) => await unit().transaction(async (port: unknown, transaction: unknown) => {
    const current = Number((await product().findOne({ attributes: ['stock'], where: { pId: unitId }, raw: true, transaction }) as unknown as { stock: number }).stock)

    await product().update({ stock: current - qty }, { where: { pId: unitId }, transaction })
    await costing(transaction).issue({ unitType: 'PRODUCT', unitId }, qty, saleRef)
    await costing(transaction).post(port, { saleRef, saleId: `id-${saleRef}`, actorId: actor.id, accountingDate: '2026-12-09' })
  })
  const refund = async (saleRef: string, unitId: string, qty: number) => await unit().transaction(async (port: unknown, transaction: unknown) => {
    const current = Number((await product().findOne({ attributes: ['stock'], where: { pId: unitId }, raw: true, transaction }) as unknown as { stock: number }).stock)

    await product().update({ stock: current + qty }, { where: { pId: unitId }, transaction })
    await costing(transaction).restore(port, { saleId: `id-${saleRef}`, unit: { unitType: 'PRODUCT', unitId }, qty, docRef: key('dev'), actorId: actor.id, accountingDate: '2026-12-09' })
  })
  /** Saldo del libro por cuenta (débito − crédito) en pesos. */
  const ledger = async (): Promise<Map<string, number>> => {
    const { trialBalance } = require('@modules/accounting/application/accounting-queries')
    const balance = await unit().transaction(async (tx: unknown) => await trialBalance(tx, STORE))

    return new Map((balance.rows as Array<{ code: string, debit: string, credit: string }>).map(row => [row.code, Math.round((Number(row.debit) - Number(row.credit)) * 100) / 100]))
  }
  const payableOf = async (thirdPartyId: string) => (await purchases().Query.supplierPayables(null, { asOf: '2026-12-09' }, context())).items.find((row: { thirdPartyId: string }) => row.thirdPartyId === thirdPartyId)

  beforeAll(async () => {
    await sandbox.setup()
    const party = async (docNumber: string, name: string) => (await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber, name, isSupplier: true, isCustomer: false, paymentTermDays: 30 },
      profile: { vatResponsible: true, validFrom: '2026-01-01' }
    }, context())).thirdParty.id

    andina = await party('800197268', 'Distribuidora Andina')
    simple = await party('900123456', 'Proveedora Simple')
  })
  afterAll(async () => { await sandbox.teardown() })

  it('A — compra con IVA descontable y venta total: 2408d 11.400, CMV 60.000, inventario en 0', async () => {
    const item = await newProduct('Aceite')
    const line = await receive(andina, item, 10, '6000')

    await invoice(andina, line, 10, '6000')
    await sell('A-1', item, 10)
    const balances = await ledger()

    expect(balances.get('240810')).toBe(11400)
    expect(balances.get('6135')).toBe(60000)
    expect(await layer(item)).toMatchObject({ qtyOnHand: 0, value: '0.00' })
    expect(await payableOf(andina)).toMatchObject({ openInvoices: '71400.00', reconciled: true })
  })

  it('C + M — promedio ponderado: CMV 750, quedan 15 u por 2.250; devolución al costo congelado 300 → 22 u por 3.800', async () => {
    const item = await newProduct('Lenteja')

    await receive(simple, item, 10, '100')
    await receive(simple, item, 10, '200')
    await sell('C-1', item, 5)
    expect(await layer(item)).toMatchObject({ qtyOnHand: 15, value: '2250.00', averageCost: '150.00' })
    await receive(simple, item, 5, '250')
    expect(await layer(item)).toMatchObject({ qtyOnHand: 20, value: '3500.00' })
    const before = (await ledger()).get('6135') ?? 0

    await refund('C-1', item, 2)
    expect(await layer(item)).toMatchObject({ qtyOnHand: 22, value: '3800.00' })
    expect(await stockOf(item)).toBe(22)
    expect((await ledger()).get('6135')).toBe(before - 300)
  })

  it('F — devolución física con nota crédito: Dr 2205 14.280 / Cr 1435 12.000, Cr 2408d 2.280; quedan 8 u por 48.000', async () => {
    const item = await newProduct('Harina')
    const line = await receive(andina, item, 10, '6000')
    const bill = await invoice(andina, line, 10, '6000')
    const vatBefore = (await ledger()).get('240810') ?? 0
    const note = await purchases().Mutation.registerSupplierCreditNote(null, { idempotencyKey: key('nc'), input: {
      invoiceId: bill.id, docNumber: key('NC'), issueDate: '2026-12-05', reason: 'Empaque dañado', lines: [{ invoiceLineId: bill.lines[0].id, qty: 2 }]
    } }, context())

    if (!note.success) throw new Error(`${note.code}: ${note.message}`)
    expect(note).toMatchObject({ success: true, creditNote: { base: '12000.00', tax: '2280.00', total: '14280.00' } })
    expect(await layer(item)).toMatchObject({ qtyOnHand: 8, value: '48000.00' })
    expect(await stockOf(item)).toBe(8)
    expect((await ledger()).get('240810')).toBe(vatBefore - 2280)
  })

  it('D + N — abono parcial y varios proveedores: saldos por tercero cuadran con 2205 y promedio 1.100', async () => {
    const item = await newProduct('Azúcar')
    const fromAndina = await invoice(andina, await receive(andina, item, 10, '1000'), 10, '1000')

    await invoice(simple, await receive(simple, item, 10, '1200'), 10, '1200')
    expect(await layer(item)).toMatchObject({ qtyOnHand: 20, averageCost: '1100.00' })
    const andinaBefore = Number((await payableOf(andina)).openInvoices)
    const paid = await purchases().Mutation.paySupplier(null, { idempotencyKey: key('pay'), input: {
      thirdPartyId: andina, method: 'BANK', amount: '5000', reference: 'TRF 1', applications: [{ invoiceId: fromAndina.id, amount: '5000' }]
    } }, context())

    expect(paid).toMatchObject({ success: true })
    const view = await purchases().Query.supplierInvoice(null, { id: fromAndina.id }, context())

    expect(view.invoice ?? view).toMatchObject({ balance: '6900.00' })
    expect(Number((await payableOf(andina)).openInvoices)).toBe(andinaBefore - 5000)
    const rows = (await purchases().Query.supplierPayables(null, { asOf: '2026-12-09' }, context())).items as Array<{ openInvoices: string, advances: string, reconciled: boolean }>

    for (const row of rows) expect(row.reconciled).toBe(true)
    const total = rows.reduce((sum, row) => sum + Number(row.openInvoices) - Number(row.advances), 0)

    expect(-((await ledger()).get('2205') ?? 0)).toBe(Math.round(total * 100) / 100)
  })
})
