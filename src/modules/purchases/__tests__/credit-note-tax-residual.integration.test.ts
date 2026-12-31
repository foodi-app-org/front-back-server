/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * FV-02 (formal/models/purchases/credit-note-tax.tla.ts, invariantes `fullCreditLeavesNoBalance` y
 * `roundingNeverBlocksACredit`): el impuesto de cada nota crédito se prorrateaba con redondeo independiente. En notas
 * sucesivas la suma no coincidía con el impuesto facturado: quedaba un saldo de centavos imposible de acreditar o, si
 * el redondeo iba hacia arriba, la última nota se rechazaba por superar el saldo.
 */
const STORE = 'store-cn-tax-residual-it'
const actor = { id: 'owner-cn', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

describe('FV-02: residuo de impuesto en notas crédito sucesivas — integración SQLite', () => {
  let supplierId: string
  const product = () => sandbox.db.models.Product.schema(sandbox.db.tenant)
  const invoiceOf = async (code: string, qty: number, unitPrice: string) => {
    const unitId = String((await product().create({ pName: code, pCode: code, ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    const receipt = await purchases().Mutation.receiveGoods(null, { idempotencyKey: `rec-${code}-0001`, input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId, qty, unitCost: unitPrice }] } }, context())

    expect(receipt).toMatchObject({ success: true })
    const registered = await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: `inv-${code}-0001`, input: {
      thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: `F-${code}`, issueDate: '2026-12-01',
      lines: [{ receiptLineId: receipt.receipt.lines[0].id, qty, unitPrice, taxCode: 'IVA_19', destination: 'TAXED' }]
    } }, context())

    expect(registered).toMatchObject({ success: true })

    return registered.invoice as { id: string, total: string, lines: Array<{ id: string }> }
  }
  const rebate = async (invoice: { id: string, lines: Array<{ id: string }> }, docNumber: string, base: string) =>
    await purchases().Mutation.registerSupplierCreditNote(null, { idempotencyKey: `nc-${docNumber}-0001`, input: {
      invoiceId: invoice.id, docNumber, issueDate: '2026-12-05', reason: 'Descuento comercial', lines: [{ invoiceLineId: invoice.lines[0].id, qty: 0, base }]
    } }, context())
  const stateOf = async (id: string) => (await purchases().Query.supplierInvoices(null, {}, context())).items.find((item: { id: string }) => item.id === id)

  beforeAll(async () => {
    await sandbox.setup()
    supplierId = (await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina', isSupplier: true, isCustomer: false },
      profile: { vatResponsible: true, validFrom: '2026-01-01' }
    }, context())).thirdParty.id
  })
  afterAll(async () => { await sandbox.teardown() })

  it('tres rebajas que cubren toda la base acreditan todo el impuesto: la factura queda sin saldo', async () => {
    // Base 1.000,00 · IVA 190,00. Cada tercio prorratea 63,33 (redondeo hacia abajo): antes sumaban 189,99.
    const invoice = await invoiceOf('RES-A', 10, '100')

    expect(invoice.total).toBe('1190.00')
    const notes = [await rebate(invoice, 'NCA1', '333.33'), await rebate(invoice, 'NCA2', '333.33'), await rebate(invoice, 'NCA3', '333.34')]

    expect(notes.map(note => note.success)).toEqual([true, true, true])
    expect(notes.map(note => note.creditNote.total)).toEqual(['396.66', '396.66', '396.68'])
    expect(await stateOf(invoice.id)).toMatchObject({ credited: '1190.00', balance: '0.00' })
  })

  it('el redondeo hacia arriba no bloquea la última rebaja ni acredita más impuesto del facturado', async () => {
    // Base 2,50 · IVA 0,48 (0,475 half-up). Cada quinto prorratea 0,096 → 0,10: antes la quinta nota superaba el saldo.
    const invoice = await invoiceOf('RES-B', 5, '0.50')

    expect(invoice.total).toBe('2.98')
    const notes: Array<{ success: boolean, code?: string, creditNote: { total: string } }> = []

    for (let index = 1; index <= 5; index++) notes.push(await rebate(invoice, `NCB${index}`, '0.50'))
    expect(notes.map(note => note.success)).toEqual([true, true, true, true, true])
    expect(notes.map(note => note.creditNote.total)).toEqual(['0.60', '0.60', '0.60', '0.60', '0.58'])
    expect(await stateOf(invoice.id)).toMatchObject({ credited: '2.98', balance: '0.00' })
  })
})
