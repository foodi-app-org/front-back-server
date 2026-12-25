/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import type { FiscalGateway, ServiceReply } from '../domain/ports'
import {
 CUSTOMER, ISSUER, testIdentity, xsdErrors
} from './support'

const STORE = '5a1e0000-0000-4000-8000-00000000f15c'
const cashier = { id: '5a1e0000-0000-4000-8000-0000000000c1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)
const profile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: 'RESPONSABLE_IVA', defaultTaxCode: null, pricesIncludeTax: true, deliveryTaxable: true }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))
jest.setTimeout(180_000)
process.env.POS_FISCAL_MASTER_KEY = Buffer.alloc(32, 7).toString('base64')

/** Venta y devolución reales sobre la base migrada; solo la DIAN es simulada. Es un recorrido: los casos van en orden sobre un mismo comercio. */
describe('facturación electrónica (integración)', () => {
  const context = {
    restaurant: STORE, User: { id: cashier.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) },
    access: { idStore: STORE, userId: cashier.id, isOwner: true, eId: null, role: null, permissions: {} as unknown }
  }
  const accepted: ServiceReply = { outcome: { kind: 'ACCEPTED' }, statusCode: '00', messages: [], applicationResponse: '<ApplicationResponse/>', trackId: null }
  const reply = (kind: ServiceReply['outcome']['kind'], statusCode: string | null = null): ServiceReply => ({ ...accepted, outcome: { kind }, statusCode, applicationResponse: null })
  let script: ServiceReply[] = []
  let calls: string[] = []
  let clock = 0
  /** Mientras exista, los envíos quedan esperando a la DIAN. */
  let gate: Promise<void> | null = null
  const gateway: FiscalGateway = {
    send: async file => { calls.push(`send:${file}`)
 if (gate) await gate

 return script.shift() ?? accepted },
    status: async () => { calls.push('status')

 return script.shift() ?? accepted },
    sendTestSet: async () => { throw new Error('sin set de pruebas') }, statusZip: async () => { throw new Error('sin set de pruebas') }
  }
  const fiscal = () => (require('../main/fiscal.factory') as typeof import('../main/fiscal.factory')).fiscalContext(STORE, { gateway: () => gateway, now: () => Date.now() + clock })
  const api = () => (require('../interfaces/graphql/electronic-invoicing.resolver') as typeof import('../interfaces/graphql/electronic-invoicing.resolver')).electronicInvoicingResolvers
  const orders = () => require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers
  const cash = () => require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier)
  const query = async <T>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> => await sandbox.db.connect().query(sql, { type: 'SELECT' as never, replacements }) as T[]
  const table = (name: string): string => `"${sandbox.db.tenant}.${name}"`
  const mutate = async (name: string, args: Record<string, unknown>) => await (api().Mutation as unknown as Record<string, (a: null, b: unknown, c: unknown) => Promise<{ success: boolean, message: string, code: string | null }>>)[name](null, args, context)
  let methodId: string
  let sessionId: string
  let product: string
  const sell = async (ref: string, quantity = 1, extra: Record<string, unknown> = {}): Promise<string> => {
    const total = 11_900 * quantity
    const result = await orders().Mutation.registerSalesStore(null, {
      input: [{ pId: product, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: quantity, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: methodId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: total,
      paymentInput: { methodId, amountApplied: total.toFixed(2), cashTendered: total.toFixed(2), expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }, ...extra
    }, context)

    if (!result.success) throw new Error(JSON.stringify(result))

    return String((await query<{ saleId: string }>(`SELECT "saleId" FROM ${table('sale_index')} WHERE "pCodeRef" = :ref`, { ref }))[0].saleId)
  }
  const until = async (ready: () => Promise<boolean>): Promise<void> => {
    const limit = Date.now() + 10_000

    while (!await ready()) {
      if (Date.now() > limit) throw new Error('No ocurrió a tiempo')
      await new Promise(resolve => { setTimeout(resolve, 10) })
    }
  }
  const issue = async (): Promise<void> => { const { repository, engine } = fiscal()

 for (const intent of await repository.dueIntents(Date.now() + clock, 100)) await engine.issue(intent) }
  const transmit = async (): Promise<void> => { const { repository, engine } = fiscal()

 for (const id of await repository.dueDocuments(Date.now() + clock, 100)) await engine.transmit(id) }
  const documentOf = async (sourceId: string) => (await fiscal().repository.document({ sourceId }))!
  const intentOf = async (sourceKind: string, sourceId: string) => fiscal().repository.intent({ sourceKind, sourceId })
  const refund = async (ref: string, quantity: number): Promise<string> => {
    const { SequelizeSaleRefundsRepository } = require('../../sales_refunds/infrastructure/repositories/sequelize-sale-refunds.repository')
    const { ManageSaleRefundsUseCase } = require('../../sales_refunds/application/use-cases/manage-sale-refunds.usecase')
    const repository = new SequelizeSaleRefundsRepository(STORE)
    const sale = await repository.read((work: { loadSale: (reference: string) => Promise<{ lines: Array<{ lineId: string }> }> }) => work.loadSale(ref))
    const result = await new ManageSaleRefundsUseCase(repository, cashier).request({
      saleReference: ref, scope: 'SELECTED', reason: 'Defecto del producto', idempotencyKey: `refund-${ref}-${quantity}`, cashSessionId: sessionId,
      items: [{ shoppingCartId: sale.lines[0].lineId, quantity, disposition: 'NO_STOCK' }]
    })

    return String(result.id)
  }

  beforeAll(async () => {
    await sandbox.setup()
    context.access.permissions = require('../../../shared/infrastructure/authorization/permission-catalog').fullPermissions()
    const register = await cash().operations.saveRegister({ code: 'C1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '50000.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

    methodId = (await cash().financialMethodReader.findAll(STORE)).find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    sessionId = (await cash().operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [methodId] })).id
    const row = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: 'Café & té', pCode: 'P-1', ProPrice: 11_900, pState: 1, idStore: STORE, manageStock: false, stock: 0, taxCode: 'IVA_19', priceIncludesTax: true } as never)

    product = String((row as unknown as { get: (key: string) => unknown }).get('pId'))
  })
  afterAll(() => sandbox.teardown())
  beforeEach(async () => {
    // Cola vacía: lo que otra prueba dejó pendiente no consume las respuestas de esta.
    script = []
    clock = 48 * 3_600_000
    await issue()
    await transmit()
    calls = []
    clock = 0
  })

  it('apagado: la venta no deja rastro fiscal, y no se puede activar con datos incompletos', async () => {
    const saleId = await sell('OFF-1')

    expect(await intentOf('SALE', saleId)).toBeNull()
    expect(await mutate('setFiscalEnabled', { enabled: true })).toMatchObject({ success: false, code: 'NOT_READY' })
  })

  it('se configura y activa; los secretos quedan sellados y ninguna consulta los devuelve', async () => {
    expect(await mutate('updateFiscalSettings', { input: { environment: 'TEST', defaultDocument: 'POS', issuer: { ...ISSUER, verificationDigit: null }, softwareId: '56f2ae4e-9812-4fad-9255-08fcfcd5ccb0', softwareName: 'pos', manufacturerId: '900373076', manufacturerName: 'FABRICANTE S.A.S.' } })).toMatchObject({ success: true })
    const range = { resolution: '18760000001', fromNumber: '1', toNumber: '1000', validFrom: '2020-01-01', validTo: '2099-12-31' }

    for (const [docType, prefix] of [['POS', 'EPOS'], ['INVOICE', 'SETP'], ['POS_ADJUSTMENT', 'NA'], ['CREDIT_NOTE', 'NC']]) expect(await mutate('createFiscalRange', { input: { ...range, docType, prefix } })).toMatchObject({ success: true })
    expect(await mutate('createFiscalRange', { input: { ...range, docType: 'POS', prefix: 'EPOS', fromNumber: '500', toNumber: '2000' } })).toMatchObject({ code: 'RANGE_OVERLAP' })
    const { loadCredential } = require('../main/fiscal-credentials.cli') as typeof import('../main/fiscal-credentials.cli')
    const fs = require('node:fs') as typeof import('node:fs')
    const path = require('node:path') as typeof import('node:path')
    const { workdir } = require('./support') as typeof import('./support')
    const { key, certificates } = testIdentity()

    fs.writeFileSync(path.join(workdir, 'k.pem'), key)
    fs.writeFileSync(path.join(workdir, 'c.pem'), certificates)
    await loadCredential(['certificate', STORE, path.join(workdir, 'k.pem'), path.join(workdir, 'c.pem')], () => '')
    await loadCredential(['pin', STORE], () => 'PIN-SECRETO')
    const invoice = (await fiscal().repository.ranges()).find(item => item.docType === 'INVOICE')!

    await loadCredential(['technical-key', STORE, invoice.id], () => 'CLAVE-TECNICA')
    expect(await mutate('setFiscalEnabled', { enabled: true })).toMatchObject({ success: true })
    const stored = JSON.stringify(await query(`SELECT "name", "sealed", "hint" FROM ${table('fiscal_secrets')}`))
    const visible = JSON.stringify([await api().Query.fiscalSettings(null, null, context as never), await api().Query.fiscalReadiness(null, null, context as never), await api().Query.fiscalRanges(null, null, context as never)])

    for (const text of [stored, visible]) for (const secret of ['PIN-SECRETO', 'CLAVE-TECNICA', 'PRIVATE KEY']) expect(text).not.toContain(secret)
    expect(visible).not.toContain('sealed')
  })

  it('venta → documento numerado, firmado y válido contra el XSD → aceptado, sin tocar la venta', async () => {
    const saleId = await sell('V-1', 2)

    expect(await intentOf('SALE', saleId)).toMatchObject({ status: 'PENDING' })
    await issue()
    const document = await documentOf(saleId)

    expect(document).toMatchObject({ docType: 'POS', fullNumber: 'EPOS1', status: 'READY', snapshot: { totals: { payable: '2380000', taxes: '380000', lines: '2000000' } } })
    // La caja y quien cobró salen de la sesión del cobro, no de un texto fijo.
    const [register] = await query<{ name: string }>(`SELECT r."name" FROM ${table('cash_registers')} r JOIN ${table('cash_sessions')} s ON s."registerId" = r."id" WHERE s."id" = '${sessionId}'`)

    expect(document.snapshot.pos).toMatchObject({ register: register!.name, cashier: expect.stringMatching(/\S/) })
    expect(document.xml).toContain(`<Value>${document.snapshot.pos!.cashier}</Value>`)
    expect(xsdErrors(document.xml, 'Invoice')).toBe('')
    await transmit()
    expect(await documentOf(saleId)).toMatchObject({ status: 'ACCEPTED', statusCode: '00', xml: document.xml, snapshotHash: document.snapshotHash })
    expect(await api().Query.fiscalRepresentation(null, { id: document.id }, context as never)).toMatchObject({ number: 'EPOS1', total: '23800.00', taxTotal: '3800.00', notice: 'Documento de prueba sin validez fiscal', software: { name: expect.stringMatching(/.+/), manufacturer: expect.stringMatching(/.+/), manufacturerId: expect.stringMatching(/^\d+$/) }, payment: { form: 'Contado' } })
  })

  it('un cliente identificado recibe factura con CUFE', async () => {
    const client = await sandbox.db.models.Client.schema(sandbox.db.tenant).create({ idStore: STORE, clientName: 'Ana', clientLastName: 'P', clientNumber: '3001234567', clState: 1, gender: 1, ccClient: '8355990', email: 'ana@test.local', default: false } as never)
    const clientId = String((client as unknown as { get: (key: string) => unknown }).get('cliId'))

    expect(await mutate('setFiscalCustomer', { clientId: STORE, party: { ...CUSTOMER } })).toMatchObject({ success: false, code: 'GENERIC_CLIENT' })
    expect(await mutate('setFiscalCustomer', { clientId, party: { ...CUSTOMER } })).toMatchObject({ success: true })
    const saleId = await sell('V-2', 1, { id: clientId })

    await issue()
    expect(await api().Query.fiscalCustomer(null, { clientId }, context as never)).toMatchObject({ documentNumber: '8355990', legalName: 'Ana Peña' })
    expect(await api().Query.fiscalCustomer(null, { clientId: 'otro' }, context as never)).toBeNull()
    expect(await documentOf(saleId)).toMatchObject({ docType: 'INVOICE', fullNumber: 'SETP1', snapshot: { counterparty: { documentNumber: '8355990' } } })
    await transmit()
  })

  it('ejecuciones simultáneas: un documento por venta y consecutivos sin huecos ni repetidos', async () => {
    const sales = await Promise.all(Array.from({ length: 8 }, (_, index) => sell(`C-${index}`)))

    await Promise.all([issue(), issue(), issue(), issue()])
    // Un conflicto de numeración reprograma la intención; la siguiente pasada la termina.
    for (let round = 0; round < 12; round++) { clock += 2 * 3_600_000; await issue() }
    const documents = await Promise.all(sales.map(documentOf))
    const numbers = documents.map(document => Number(document.issuance.number)).sort((a, b) => a - b)

    expect(numbers).toEqual(Array.from({ length: 8 }, (_, index) => numbers[0] + index))
    expect(new Set(documents.map(document => document.code)).size).toBe(8)
    await Promise.all([transmit(), transmit(), transmit()])
    expect(calls.filter(call => call.startsWith('send'))).toHaveLength(8)
    expect(new Set(calls).size).toBe(8)
  })

  it('devolución: espera la validación y referencia el original', async () => {
    const saleId = await sell('D-1', 3)
    const refundId = await refund('D-1', 1)

    await issue()
    expect(await intentOf('REFUND', refundId)).toMatchObject({ status: 'PENDING' })
    await transmit()
    clock = 3_600_000
    await issue()
    const note = await documentOf(refundId)
    const original = await documentOf(saleId)

    expect(note).toMatchObject({ docType: 'POS_ADJUSTMENT', originalId: original.id, snapshot: { totals: { payable: '1190000', taxes: '190000' }, reference: { number: original.fullNumber, code: original.code } } })
    expect(xsdErrors(note.xml, 'CreditNote')).toBe('')
  })

  it('resultado desconocido: consulta antes de reenviar y no duplica', async () => {
    await transmit()
    calls = []
    const saleId = await sell('U-1')

    await issue()
    script = [reply('SERVICE_FAILURE'), accepted]
    await transmit()
    expect(await documentOf(saleId)).toMatchObject({ status: 'UNCERTAIN', serviceFailures: 1 })
    await transmit()
    clock = 121_000
    await transmit()
    expect(calls).toEqual([expect.stringMatching(/^send:/), 'status'])
    expect(await documentOf(saleId)).toMatchObject({ status: 'ACCEPTED', attempts: 2 })
  })

  it('muerte durante el envío: al vencer el arrendamiento consulta; lo escrito tarde no pisa el resultado', async () => {
    const saleId = await sell('K-1')

    await issue()
    const { repository } = fiscal()
    const { id } = await documentOf(saleId)
    const now = Date.now()

    expect(await repository.claim(id, now, now + 1000)).toMatchObject({ from: 'READY' })
    expect(await repository.claim(id, now, now + 1000)).toBeNull()
    clock = 5_000
    script = [reply('NOT_FOUND', '66')]
    await transmit()
    expect(calls).toEqual(['status'])
    await transmit()
    expect(await documentOf(saleId)).toMatchObject({ status: 'ACCEPTED' })
    expect(await repository.finish(id, now + 1000, { status: 'REJECTED' }, { operation: 'SEND', outcome: 'REJECTED', statusCode: null, messages: [], xmlHash: 'x', startedAtMs: 0, endedAtMs: 0 })).toBe(false)
    expect(await documentOf(saleId)).toMatchObject({ status: 'ACCEPTED' })
  })

  it('factura: cinco fallos del servicio pasan a tipo 04 con el mismo número y código, conservando la versión anterior', async () => {
    const [{ clientId }] = await query<{ clientId: string }>(`SELECT "clientId" FROM ${table('fiscal_customers')}`)
    const saleId = await sell('T-1', 1, { id: clientId })

    await issue()
    const before = await documentOf(saleId)

    for (let round = 0; round < 5; round++) { script = [reply('SERVICE_FAILURE')]; await transmit(); clock += 125_000 }
    const after = await documentOf(saleId)

    expect(after).toMatchObject({ status: 'UNCERTAIN', contingency: true, fullNumber: before.fullNumber, code: before.code })
    expect(after.xml).toContain('<cbc:InvoiceTypeCode>04</cbc:InvoiceTypeCode>')
    expect((await query<{ previousXml: string }>(`SELECT "previousXml" FROM ${table('fiscal_documents')} WHERE "id" = :id`, { id: after.id }))[0].previousXml).toBe(before.xml)
    clock += 31 * 60_000
    script = [reply('NOT_FOUND', '66')]
    await transmit()
    await transmit()
    expect(await documentOf(saleId)).toMatchObject({ status: 'ACCEPTED', contingency: true })
  })

  it('la DIAN ya había validado la versión 01: tras la contingencia vuelve a ser la vigente', async () => {
    const [{ clientId }] = await query<{ clientId: string }>(`SELECT "clientId" FROM ${table('fiscal_customers')}`)
    const saleId = await sell('T-2', 1, { id: clientId })

    await issue()
    const before = await documentOf(saleId)

    for (let round = 0; round < 5; round++) { script = [reply('SERVICE_FAILURE')]; await transmit(); clock += 125_000 }
    expect(await documentOf(saleId)).toMatchObject({ contingency: true, contingencySent: false })
    clock += 31 * 60_000
    script = [accepted]
    await transmit()
    const after = await documentOf(saleId)

    expect(after).toMatchObject({ status: 'ACCEPTED', contingency: false, xml: before.xml, xmlHash: before.xmlHash })
    expect(after.previousXml).toContain('<cbc:InvoiceTypeCode>04</cbc:InvoiceTypeCode>')
  })

  it('rechazo: definitivo para el consecutivo; al reexpedir se conserva y se usa otro número', async () => {
    const saleId = await sell('R-1')

    await issue()
    script = [{ ...reply('REJECTED', '99'), messages: ['Regla: FAD06'] }]
    await transmit()
    const rejected = await documentOf(saleId)

    expect(rejected).toMatchObject({ status: 'REJECTED', messages: ['Regla: FAD06'] })
    expect(await mutate('reissueFiscalDocument', { id: rejected.id })).toMatchObject({ success: true })
    expect(await mutate('reissueFiscalDocument', { id: rejected.id })).toMatchObject({ success: false })
    clock = 1000
    await issue()
    const next = await documentOf(saleId)

    expect(next.id).not.toBe(rejected.id)
    expect(next.fullNumber).not.toBe(rejected.fullNumber)
    expect(await fiscal().repository.document({ id: rejected.id })).toMatchObject({ status: 'REJECTED', xml: rejected.xml })
    await transmit()
  })

  it('base restaurada: no reutiliza consecutivos y solo sigue tras conciliar', async () => {
    const range = (await fiscal().repository.ranges()).find(item => item.docType === 'POS')!

    await sandbox.db.connect().query(`UPDATE ${table('fiscal_ranges')} SET "nextNumber" = 2 WHERE "id" = :id`, { replacements: { id: range.id } })
    const saleId = await sell('B-1')

    await issue()
    const intent = await intentOf('SALE', saleId)

    expect(intent).toMatchObject({ status: 'BLOCKED', reasons: [{ code: 'NUMBERING_BEHIND' }] })
    expect(await mutate('reconcileFiscalRange', { id: range.id, nextNumber: '1' })).toMatchObject({ success: false })
    expect(await mutate('reconcileFiscalRange', { id: range.id, nextNumber: range.nextNumber.toString() })).toMatchObject({ success: true })
    // Conciliar reabre lo bloqueado: reintentarlo a mano ya no hace falta.
    expect(await mutate('retryFiscalIntent', { id: intent!.id })).toMatchObject({ code: 'NOT_BLOCKED' })
    clock = 1000
    await issue()
    expect((await documentOf(saleId)).fullNumber).toBe(`EPOS${range.nextNumber}`)
    await transmit()
  })

  it('cerrar y volver a crear el rango tras restaurar no repite números; un rango futuro no estorba al vigente', async () => {
    const pos = async () => (await fiscal().repository.ranges()).filter(item => item.docType === 'POS' && item.active)
    const [range] = await pos()
    const input = { docType: 'POS', resolution: '18760000001', prefix: 'EPOS', fromNumber: '1', toNumber: '1000', validFrom: '2020-01-01', validTo: '2099-12-31' }

    // (a) Base restaurada, rango cerrado y recreado con otra vigencia. (b) Respaldo anterior a la creación del rango.
    for (const forget of [`UPDATE ${table('fiscal_ranges')} SET "nextNumber" = 2, "active" = 0 WHERE "docType" = 'POS'`, `DELETE FROM ${table('fiscal_ranges')} WHERE "docType" = 'POS'`]) {
      await sandbox.db.connect().query(forget)
      expect(await mutate('createFiscalRange', { input })).toMatchObject({ success: true })
      expect(await pos()).toMatchObject([{ fromNumber: 1n, nextNumber: range.nextNumber }])
    }
    expect(await mutate('createFiscalRange', { input: { ...input, resolution: '18760000009', fromNumber: '1001', toNumber: '2000' } })).toMatchObject({ success: true })
    const saleId = await sell('B-2')

    await issue()
    expect((await documentOf(saleId)).fullNumber).toBe(`EPOS${range.nextNumber}`)
    await mutate('closeFiscalRange', { id: (await pos()).find(item => item.fromNumber === 1001n)!.id })
  })

  it('un rango mal escrito no quema numeración, el futuro no se adelanta y uno agotado sin marca se puede conciliar', async () => {
    const fs = require('node:fs') as typeof import('node:fs')
    const { fence } = fiscal()
    const input = { docType: 'SUPPORT_ADJUSTMENT', resolution: '', prefix: 'NS', fromNumber: '5001', toNumber: '6000', validFrom: '2020-01-01', validTo: '2099-12-31' }
    const active = async () => (await fiscal().repository.ranges()).filter(item => item.prefix === 'NS' && item.active)

    expect(await mutate('createFiscalRange', { input })).toMatchObject({ success: true })
    // El vigente se carga después del futuro: igual se usa primero.
    expect(await mutate('createFiscalRange', { input: { ...input, fromNumber: '1', toNumber: '10' } })).toMatchObject({ success: true })
    expect(await fiscal().repository.usableRange('SUPPORT_ADJUSTMENT', 'TEST', '2026-01-01')).toMatchObject({ fromNumber: 1n, nextNumber: 1n })
    const [current, future] = await active()

    await mutate('closeFiscalRange', { id: future.id })
    expect(await mutate('reconcileFiscalRange', { id: current.id, nextNumber: '12' })).toMatchObject({ success: false })
    expect(await mutate('reconcileFiscalRange', { id: current.id, nextNumber: '11' })).toMatchObject({ success: true })
    // Equipo nuevo: sin marca y con el rango agotado, conciliar permite cargar la siguiente resolución.
    fs.rmSync((fence as unknown as { file: (key: string) => string }).file('TEST-SUPPORT_ADJUSTMENT-NS'))
    const following = { ...input, fromNumber: '11', toNumber: '20' }

    expect(await mutate('createFiscalRange', { input: following })).toMatchObject({ code: 'NUMBERING_UNFENCED' })
    expect(await mutate('reconcileFiscalRange', { id: current.id, nextNumber: '11' })).toMatchObject({ success: true })
    expect(await mutate('createFiscalRange', { input: following })).toMatchObject({ success: true })
    expect(await fiscal().repository.usableRange('SUPPORT_ADJUSTMENT', 'TEST', '2026-01-01')).toMatchObject({ nextNumber: 11n })
  })

  it('credencial que no abre en este equipo: no se puede activar ni cambiar el documento principal', async () => {
    const sealed = async (value: string): Promise<void> => { await sandbox.db.connect().query(`UPDATE ${table('fiscal_secrets')} SET "sealed" = :value WHERE "name" = 'certificate'`, { replacements: { value } }) }
    const [{ value }] = await query<{ value: string }>(`SELECT "sealed" AS "value" FROM ${table('fiscal_secrets')} WHERE "name" = 'certificate'`)

    await sealed('de-otro-equipo')
    try {
      expect(await api().Query.fiscalReadiness(null, null, context as never)).toMatchObject({ ready: false, checks: expect.arrayContaining([expect.objectContaining({ code: 'CERTIFICATE', done: false }), expect.objectContaining({ code: 'PIN', done: true })]) })
      expect(await mutate('updateFiscalSettings', { input: { defaultDocument: 'INVOICE' } })).toMatchObject({ code: 'NOT_READY' })
    } finally { await sealed(value) }
    expect(await api().Query.fiscalReadiness(null, null, context as never)).toMatchObject({ ready: true })
  })

  it('fallo al guardar el documento: ni consecutivo consumido ni intención perdida', async () => {
    const saleId = await sell('F-1')
    const { repository, engine } = fiscal()
    const before = (await repository.ranges()).find(item => item.docType === 'POS')!.nextNumber
    const intent = (await intentOf('SALE', saleId))!

    jest.spyOn(repository, 'insertDocument').mockRejectedValueOnce(new Error('disco lleno'))
    await expect(engine.issue(intent)).rejects.toThrow('disco lleno')
    expect((await repository.ranges()).find(item => item.docType === 'POS')!.nextNumber).toBe(before)
    expect(await intentOf('SALE', saleId)).toMatchObject({ status: 'PENDING', attempts: 1 })
    clock = 3_600_000
    await issue()
    expect((await documentOf(saleId)).issuance.number).toBe(before.toString())
    await transmit()
  })

  it('producción bloqueada sin autorización del equipo, y el ambiente no cambia con el módulo activo', async () => {
    expect(await mutate('updateFiscalSettings', { input: { environment: 'PRODUCTION' } })).toMatchObject({ code: 'ENVIRONMENT_LOCKED' })
    await mutate('setFiscalEnabled', { enabled: false })
    expect(await mutate('updateFiscalSettings', { input: { environment: 'PRODUCTION' } })).toMatchObject({ success: true })
    expect(await mutate('setFiscalEnabled', { enabled: true })).toMatchObject({ success: false, message: expect.stringContaining('Ambiente autorizado') })
    await mutate('updateFiscalSettings', { input: { environment: 'TEST' } })
    await mutate('setFiscalEnabled', { enabled: true })
  })

  it('el resumen del período cuadra con la suma de los documentos', async () => {
    const day = new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10)
    const next = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)
    const rows = await api().Query.fiscalPeriodSummary(null, { from: day, to: next }, context as never) as Array<{ documents: number, payable: string }>
    const documents = await query<{ payableMinor: number }>(`SELECT "payableMinor" FROM ${table('fiscal_documents')}`)

    expect(documents.length).toBeGreaterThan(0)
    expect(rows.reduce((sum, item) => sum + item.documents, 0)).toBe(documents.length)
    expect(rows.reduce((sum, item) => sum + Math.round(Number(item.payable) * 100), 0)).toBe(documents.reduce((sum, item) => sum + Number(item.payableMinor), 0))
    await expect((async () => api().Query.fiscalPeriodSummary(null, { from: day, to: '2020-01-01' }, context as never))()).rejects.toThrow('período')
  })

  it('apagar no extingue lo vendido: al reactivar se expide, y lo bloqueado se reevalúa al corregir la causa', async () => {
    const saleId = await sell('OFF-2')

    await mutate('setFiscalEnabled', { enabled: false })
    await issue()
    expect(await intentOf('SALE', saleId)).toMatchObject({ status: 'PENDING', reasons: [{ code: 'NOT_ENABLED' }] })
    await mutate('setFiscalEnabled', { enabled: true })
    clock = 2 * 3_600_000
    await issue()
    expect(await documentOf(saleId)).toMatchObject({ status: 'READY' })
    const range = (await fiscal().repository.ranges()).find(item => item.docType === 'POS' && item.active)!
    const blockedSale = await sell('OFF-3')

    await mutate('closeFiscalRange', { id: range.id })
    await issue()
    expect(await intentOf('SALE', blockedSale)).toMatchObject({ status: 'BLOCKED', reasons: [{ code: 'NO_RANGE' }] })
    expect(await mutate('createFiscalRange', { input: { docType: 'POS', resolution: '18760000001', prefix: 'EPOS', fromNumber: range.nextNumber.toString(), toNumber: '1000', validFrom: '2020-01-01', validTo: '2099-12-31' } })).toMatchObject({ success: true })
    clock += 60_000
    await issue()
    expect((await documentOf(blockedSale)).fullNumber).toBe(`EPOS${range.nextNumber}`)
  })

  it('producto sin clasificar: no se expide un impuesto en cero sin que nadie lo sepa', async () => {
    const saved = product
    const row = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: 'Sin clasificar', pCode: 'P-2', ProPrice: 11_900, pState: 1, idStore: STORE, manageStock: false, stock: 0 } as never)

    profile.activity = null
    product = String((row as unknown as { get: (key: string) => unknown }).get('pId'))
    const saleId = await sell('N-1').finally(() => { product = saved })

    await issue()
    expect(await intentOf('SALE', saleId)).toMatchObject({ status: 'BLOCKED', reasons: [{ code: 'UNCLASSIFIED_TAX' }] })
    // El mismo criterio impide activar: después, cada venta quedaría bloqueada sin remedio.
    const done = async () => (await api().Query.fiscalReadiness(null, null, context as never)).checks.find(check => check.code === 'TAXES')!.done
    const saved2 = { ...profile }

    try {
      expect(await done()).toBe(false)
      Object.assign(profile, { defaultTaxCode: 'IVA_19' })
      expect(await done()).toBe(true)
      Object.assign(profile, saved2)
      await (row as unknown as { update: (change: unknown) => Promise<unknown> }).update({ pState: 0 })
      expect(await done()).toBe(true)
      Object.assign(profile, { taxEnabled: false })
      expect(await done()).toBe(false)
      await mutate('setFiscalEnabled', { enabled: false })
      expect(await mutate('setFiscalEnabled', { enabled: true })).toMatchObject({ code: 'NOT_READY', message: expect.stringContaining('Impuestos') })
      Object.assign(profile, { regime: 'NO_RESPONSABLE_IVA' })
      expect(await done()).toBe(true)
    } finally { Object.assign(profile, saved2) }
    expect(await mutate('setFiscalEnabled', { enabled: true })).toMatchObject({ success: true })
  })

  it('sobre 5 UVT sin impuestos: factura a consumidor final en lugar del documento POS', async () => {
    const saleId = await sell('L-1', 27)

    await issue()
    expect(await documentOf(saleId)).toMatchObject({ docType: 'INVOICE', snapshot: { counterparty: { documentNumber: '222222222222' } } })
  })

  it('sin las tablas del módulo las consultas de pantalla responden vacío; otro fallo se propaga', async () => {
    const scope = { ...context, restaurant: 'sin-tablas', User: { id: cashier.id, restaurant: { idStore: 'sin-tablas' } }, access: { ...context.access, idStore: 'sin-tablas' } } as never
    const { FiscalRepository } = require('../infrastructure/repositories/fiscal.repository') as typeof import('../infrastructure/repositories/fiscal.repository')

    expect(await api().Query.fiscalEnabled(null, null, scope)).toBe(false)
    expect(await api().Query.fiscalSaleState(null, { reference: 'X' }, scope)).toEqual({ enabled: false, intent: null, adjustments: [], documents: [] })
    expect(await api().Query.fiscalAttention(null, null, scope)).toEqual({ blocked: 0, rejected: 0, unsent: 0, unsentSince: null, unsentReason: null, deliveryFailed: 0, alerts: [] })
    // Con tablas pero sin haberlo activado nunca tampoco avisa de nada.
    const never = { ...await fiscal().repository.settings(), enabled: false, activatedAtMs: null }
    const unused = jest.spyOn(FiscalRepository.prototype, 'settings').mockResolvedValue(never)

    try { expect(await api().Query.fiscalAttention(null, null, context as never)).toMatchObject({ blocked: 0, unsent: 0, alerts: [] }) } finally { unused.mockRestore() }
    const broken = jest.spyOn(FiscalRepository.prototype, 'settings').mockRejectedValue(new Error('database is locked'))

    try { await expect(api().Query.fiscalEnabled(null, null, scope)).rejects.toThrow('locked') } finally { broken.mockRestore() }
  })

  it('sin la tabla fiscal la venta se registra igual', async () => {
    const { recordFiscalIntent } = require('../infrastructure/repositories/record-intent') as typeof import('../infrastructure/repositories/record-intent')

    expect(await sandbox.db.connect().transaction(async (transaction: never) => recordFiscalIntent('otro-comercio', transaction, { kind: 'SALE', id: 'x', reference: 'x' }))).toBe(false)
  })

  it('de pruebas a producción: ni ventas ni notas de la habilitación gastan numeración real', async () => {
    const saleId = await sell('P-1', 2)

    await issue()
    await transmit()
    const pendingSale = await sell('P-2')
    let realSale = ''

    await mutate('setFiscalEnabled', { enabled: false })
    process.env.POS_FISCAL_ALLOW_PRODUCTION = 'true'
    try {
      await mutate('updateFiscalSettings', { input: { environment: 'PRODUCTION' } })
      const range = { resolution: '18760000002', fromNumber: '1', toNumber: '1000', validFrom: '2020-01-01', validTo: '2099-12-31' }

      for (const [docType, prefix] of [['POS', 'RPOS'], ['INVOICE', 'RFE'], ['POS_ADJUSTMENT', 'RNA'], ['CREDIT_NOTE', 'RNC']]) await mutate('createFiscalRange', { input: { ...range, docType, prefix } })
      const invoice = (await fiscal().repository.ranges()).find(item => item.docType === 'INVOICE' && item.environment === 'PRODUCTION')!

      await (require('../main/fiscal-credentials.cli') as typeof import('../main/fiscal-credentials.cli')).loadCredential(['technical-key', STORE, invoice.id], () => 'CLAVE')
      expect(await mutate('setFiscalEnabled', { enabled: true })).toMatchObject({ success: true })
      const refundId = await refund('P-1', 1)

      clock = 2 * 3_600_000
      await issue()
      expect(await intentOf('SALE', pendingSale)).toMatchObject({ status: 'SKIPPED', reasons: [{ code: 'TEST_PERIOD' }] })
      expect(await intentOf('REFUND', refundId)).toMatchObject({ status: 'SKIPPED', reasons: [{ code: 'TEST_PERIOD' }] })
      expect(await documentOf(saleId)).toMatchObject({ environment: 'TEST', status: 'ACCEPTED' })
      expect((await fiscal().repository.ranges()).filter(item => item.environment === 'PRODUCTION').every(item => item.nextNumber === 1n)).toBe(true)

      // Cancelación real de una venta de producción: se cierra sola cuando la DIAN valida la nota.
      const { SaleCancellationsFactory } = require('../../sales_cancellations/main/factories/sale-cancellations.factory')
      const { closeCancellations } = require('../main/fiscal.factory') as typeof import('../main/fiscal.factory')
      const fiscalStatus = async (): Promise<string> => (await query<{ status: string }>(`SELECT "fiscalStatus" AS "status" FROM ${table('sale_cancellation_operations')} WHERE "saleReference" = 'P-3'`))[0].status

      await sell('P-3')
      realSale = await sell('P-4', 2)
      await issue()
      await transmit()
      await SaleCancellationsFactory(cashier).request({ saleReference: 'P-3', reason: 'Pedido equivocado', idempotencyKey: 'cancel-P-3', disposition: 'NO_STOCK', cashSessionId: sessionId })
      expect(await fiscalStatus()).toBe('CREDIT_NOTE_PENDING')
      expect(await closeCancellations(STORE, fiscal().source)).toBe(0)
      // La nota la expide el sistema: registrar otra a mano dejaría dos para una venta.
      const [{ operationId }] = await query<{ operationId: string }>(`SELECT "id" AS "operationId" FROM ${table('sale_cancellation_operations')} WHERE "saleReference" = 'P-3'`)
      const byHand = () => SaleCancellationsFactory(cashier).registerCreditNote({ operationId, documentReference: 'NC-MANUAL', issuedAt: new Date().toISOString() })

      await expect(byHand()).rejects.toMatchObject({ code: 'CANCELLATION_CREDIT_NOTE_AUTOMATIC' })
      expect(await fiscalStatus()).toBe('CREDIT_NOTE_PENDING')
      await issue()
      await transmit()
      expect(await closeCancellations(STORE, fiscal().source)).toBe(1)
      expect(await fiscalStatus()).toBe('CREDIT_NOTE_ISSUED')
      expect(await closeCancellations(STORE, fiscal().source)).toBe(0)

      const { reconcileFiscal } = require('../main/fiscal-worker') as typeof import('../main/fiscal-worker')
      const cancel = async (ref: string): Promise<{ operationId: string, refundId: string }> => {
        await SaleCancellationsFactory(cashier).request({ saleReference: ref, reason: 'Pedido equivocado', idempotencyKey: `cancel-${ref}`, disposition: 'NO_STOCK', cashSessionId: sessionId })

        return (await query<{ operationId: string, refundId: string }>(`SELECT "id" AS "operationId", "refundId" FROM ${table('sale_cancellation_operations')} WHERE "saleReference" = :ref`, { ref }))[0]
      }
      const register = (operationId: string, reference = 'NC-FUERA') => SaleCancellationsFactory(cashier).registerCreditNote({ operationId, documentReference: reference, issuedAt: new Date().toISOString() })
      const allowed = async (refundId: string) => api().FiscalIntent.manualNoteAllowed((await intentOf('REFUND', refundId))!, null, context as never)
      const power = async (enabled: boolean): Promise<void> => { expect(await mutate('setFiscalEnabled', { enabled })).toMatchObject({ success: true }) }

      for (const ref of ['P-6', 'P-7', 'P-8', 'P-9']) await sell(ref)
      await issue()
      script = [accepted, accepted, accepted, { ...reply('REJECTED', '99') }]
      await transmit()
      // Apagado: la devolución queda anotada, y la nota registrada a mano la cierra para siempre.
      await power(false)
      const off = await cancel('P-6')
      const stale = (await intentOf('REFUND', off.refundId))!

      expect(stale).toMatchObject({ status: 'PENDING', environment: 'PRODUCTION' })
      expect(await allowed(off.refundId)).toBe(true)
      await register(off.operationId)
      expect(await intentOf('REFUND', off.refundId)).toMatchObject({ status: 'SKIPPED', reasons: [{ code: 'EXTERNAL_NOTE' }] })
      // Una devolución que no se alcanzó a anotar tampoco vuelve por la conciliación.
      const lost = await cancel('P-7')

      await sandbox.db.connect().query(`DELETE FROM ${table('fiscal_intents')} WHERE "sourceId" = :id`, { replacements: { id: lost.refundId } })
      await register(lost.operationId, 'NC-FUERA-2')
      expect(await intentOf('REFUND', lost.refundId)).toMatchObject({ status: 'SKIPPED' })
      await sandbox.db.connect().query(`DELETE FROM ${table('fiscal_intents')} WHERE "sourceId" = :id`, { replacements: { id: lost.refundId } })
      await power(true)
      await reconcileFiscal(STORE, fiscal())
      expect(await intentOf('REFUND', lost.refundId)).toBeNull()
      // El motor llevaba la obligación leída antes del registro: no expide.
      expect(await fiscal().engine.issue(stale)).toBeNull()
      expect(await documentOf(off.refundId)).toBeNull()

      // La carrera al revés: la nota ya salió cuando se intenta registrar otra, también si la pantalla leyó antes.
      const raced = await cancel('P-8')

      expect(await allowed(raced.refundId)).toBe(false)
      await expect(register(raced.operationId)).rejects.toMatchObject({ code: 'CANCELLATION_CREDIT_NOTE_AUTOMATIC' })
      expect(await intentOf('REFUND', raced.refundId)).toMatchObject({ status: 'PENDING' })
      await issue()
      expect(await documentOf(raced.refundId)).toMatchObject({ status: 'READY' })
      await power(false)
      await expect(register(raced.operationId)).rejects.toMatchObject({ code: 'CANCELLATION_CREDIT_NOTE_AUTOMATIC' })
      expect(await intentOf('REFUND', raced.refundId)).toMatchObject({ status: 'ISSUED' })
      expect(await query(`SELECT "fiscalStatus" FROM ${table('sale_cancellation_operations')} WHERE "id" = :id`, { id: raced.operationId })).toEqual([{ fiscalStatus: 'CREDIT_NOTE_PENDING' }])
      // Apagado, la nota ya validada cierra su cancelación en el barrido.
      await transmit()
      const { startFiscal } = require('../main/fiscal-worker') as typeof import('../main/fiscal-worker')
      const stop = startFiscal()

      try { await until(async () => (await query<{ s: string }>(`SELECT "fiscalStatus" AS "s" FROM ${table('sale_cancellation_operations')} WHERE "id" = :id`, { id: raced.operationId }))[0].s === 'CREDIT_NOTE_ISSUED') } finally { await stop() }
      await power(true)
      // Venta rechazada y sin reexpedir: el sistema no tiene qué ajustar.
      const orphan = await cancel('P-9')

      expect(await allowed(orphan.refundId)).toBe(true)
      expect(await api().Query.fiscalAttention(null, null, context as never)).toMatchObject({ rejected: 1 })
      await register(orphan.operationId, 'NC-FUERA-3')
      expect(await intentOf('REFUND', orphan.refundId)).toMatchObject({ status: 'SKIPPED' })
    } finally {
      await mutate('setFiscalEnabled', { enabled: false })
      await mutate('updateFiscalSettings', { input: { environment: 'TEST' } })
      delete process.env.POS_FISCAL_ALLOW_PRODUCTION
      await mutate('setFiscalEnabled', { enabled: true })
    }
    // Una nota de pruebas validada no cierra la obligación de una cancelación.
    await sell('P-5')
    await issue()
    await transmit()
    await require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory(cashier).request({ saleReference: 'P-5', reason: 'Pedido equivocado', idempotencyKey: 'cancel-P-5', disposition: 'NO_STOCK', cashSessionId: sessionId })
    await issue()
    await transmit()
    expect(await fiscal().source.cancellationsToClose()).toEqual([])
    // En pruebas no hay nota del sistema que valga: la real se registra a mano.
    const [{ testOperation }] = await query<{ testOperation: string }>(`SELECT "id" AS "testOperation" FROM ${table('sale_cancellation_operations')} WHERE "saleReference" = 'P-5'`)

    await expect(require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory(cashier).registerCreditNote({ operationId: testOperation, documentReference: 'NC-MANUAL', issuedAt: new Date().toISOString() })).resolves.toMatchObject({ fiscalStatus: 'CREDIT_NOTE_ISSUED' })
    expect(await query(`SELECT d."status" FROM ${table('fiscal_documents')} d WHERE d."reference" = 'P-5' AND d."sourceKind" = 'REFUND'`)).toEqual([{ status: 'ACCEPTED' }])
    // De vuelta en pruebas, la nota de una venta real espera: no se descarta.
    expect(await documentOf(realSale)).toMatchObject({ environment: 'PRODUCTION', status: 'ACCEPTED' })
    const late = await refund('P-4', 1)

    await issue()
    expect(await intentOf('REFUND', late)).toMatchObject({ environment: 'PRODUCTION', status: 'PENDING', reasons: [{ code: 'ENVIRONMENT' }] })
  })

  it('número ya usado con otro código: se detiene y pide conciliar, sin reenviar', async () => {
    const saleId = await sell('X-1')

    await issue()
    script = [reply('SERVICE_FAILURE', 'DUPLICATE'), reply('NOT_FOUND', '66')]
    await transmit()
    clock = 125_000
    await transmit()
    expect(await documentOf(saleId)).toMatchObject({ status: 'UNCERTAIN', messages: [expect.stringContaining('concilia')] })
    clock += 31 * 60_000
    // Una consulta fallida en medio no borra el conflicto.
    script = [reply('UNREACHABLE')]
    await transmit()
    clock += 31 * 60_000
    script = [reply('NOT_FOUND', '66')]
    await transmit()
    expect(calls.filter(call => call.startsWith('send'))).toHaveLength(1)
    const stuck = await documentOf(saleId)
    const listed = async (id: string) => (await api().Query.fiscalDocuments(null, { limit: 100 }, context as never)).find(row => row.id === id)!
    const reissuable = async (id: string) => await api().FiscalDocument.reissuable(await listed(id), null, context as never)

    expect(await reissuable(stuck.id)).toBe(true)
    expect(await mutate('reissueFiscalDocument', { id: stuck.id })).toMatchObject({ success: true })
    clock += 60_000
    await issue()
    expect(await fiscal().repository.document({ id: stuck.id })).toMatchObject({ status: 'REJECTED', fullNumber: stuck.fullNumber })
    expect((await documentOf(saleId)).fullNumber).not.toBe(stuck.fullNumber)
    // Ya reemplazado, y uno aceptado: no se ofrece reexpedir.
    expect(await reissuable(stuck.id)).toBe(false)
    expect(await reissuable((await documentOf(saleId)).id)).toBe(false)
  })

  it('pagina documentos e intenciones sin repetir ni saltar los que comparten milisegundo', async () => {
    await sandbox.db.connect().query(`UPDATE ${table('fiscal_documents')} SET "issuedAtMs" = (SELECT MIN("issuedAtMs") FROM ${table('fiscal_documents')})`)
    await sandbox.db.connect().query(`UPDATE ${table('fiscal_intents')} SET "createdAtMs" = (SELECT MIN("createdAtMs") FROM ${table('fiscal_intents')})`)
    const walk = async (page: (after: string | null) => Promise<Array<{ id: string, cursor: string }>>): Promise<string[]> => {
      const seen: string[] = []

      for (let after: string | null = null, turn = 0; turn < 200; turn++) {
        const rows = await page(after)

        if (!rows.length) return seen
        seen.push(...rows.map(row => row.id))
        after = rows[rows.length - 1].cursor
      }
      throw new Error('La paginación no termina')
    }
    const [{ documents }] = await query<{ documents: number }>(`SELECT COUNT(*) AS "documents" FROM ${table('fiscal_documents')}`)
    const [{ intents }] = await query<{ intents: number }>(`SELECT COUNT(*) AS "intents" FROM ${table('fiscal_intents')} WHERE "status" = 'ISSUED'`)
    const seenDocuments = await walk(after => api().Query.fiscalDocuments(null, { after, limit: 2 }, context as never))
    const seenIntents = await walk(after => api().Query.fiscalIntents(null, { status: 'ISSUED', after, limit: 2 }, context as never))

    expect(documents).toBeGreaterThan(4)
    expect([seenDocuments.length, new Set(seenDocuments).size]).toEqual([documents, documents])
    expect([seenIntents.length, new Set(seenIntents).size]).toEqual([intents, intents])
    await expect(api().Query.fiscalDocuments(null, { after: '1\' OR 1=1' }, context as never)).rejects.toThrow('La página pedida no es válida')
  })

  it('el estado de una venta se consulta por su referencia e incluye las notas de sus devoluciones', async () => {
    const saleId = await sell('ST-1', 2)

    await issue()
    await transmit()
    await refund('ST-1', 1)
    const state = await api().Query.fiscalSaleState(null, { reference: 'ST-1' }, context as never)

    expect(state).toMatchObject({ enabled: true, intent: { sourceId: saleId, status: 'ISSUED' }, adjustments: [{ sourceKind: 'REFUND', status: 'PENDING' }] })
    expect(state.documents.map(row => [row.docType, row.status])).toEqual([['POS', 'ACCEPTED']])
    expect(await api().Query.fiscalSaleState(null, { reference: 'NO-EXISTE' }, context as never)).toMatchObject({ intent: null, adjustments: [], documents: [] })
  })

  it('avisos: lo bloqueado, lo rechazado sin reemplazo, lo que lleva más de una hora sin validar, la numeración y el certificado', async () => {
    const attention = async () => api().Query.fiscalAttention(null, null, context as never)
    const hour = 3_600_000
    const saleId = await sell('AT-1')

    await issue()
    const before = await fiscal().repository.attention()
    const { id } = await documentOf(saleId)

    await sandbox.db.connect().query(`UPDATE ${table('fiscal_documents')} SET "issuedAtMs" = ${Date.now() - 2 * hour}, "messages" = '["primero","DIAN sin respuesta"]' WHERE "id" = :id`, { replacements: { id } })
    const [{ stamp }] = await query<{ stamp: number }>(`SELECT "issuedAtMs" AS "stamp" FROM ${table('fiscal_documents')} WHERE "id" = :id`, { id })
    const now = await attention()

    expect(now).toMatchObject({ unsent: before!.unsent + 1, blocked: before!.blocked, rejected: before!.rejected, unsentSince: new Date(stamp).toISOString(), unsentReason: 'DIAN sin respuesta' })
    // El filtro «sin enviar» lista solo READY; el aviso también cuenta lo que quedó sin confirmar.
    const waiting = async () => (await fiscal().repository.counts()).find(row => row.status === 'DOCUMENT_UNSENT')!.total
    const status = async (value: string) => sandbox.db.connect().query(`UPDATE ${table('fiscal_documents')} SET "status" = :value WHERE "id" = :id`, { replacements: { value, id } })
    const ready = await waiting()

    await status('UNCERTAIN')
    expect(await waiting()).toBe(ready - 1)
    expect(await attention()).toMatchObject({ unsent: now.unsent })
    await status('READY')
    // Un rechazo cuenta hasta que se vuelve a expedir.
    script = [{ ...reply('REJECTED', '99') }]
    await transmit()
    expect(await attention()).toMatchObject({ unsent: before!.unsent, rejected: before!.rejected + 1 })
    await mutate('reissueFiscalDocument', { id })
    expect(await attention()).toMatchObject({ rejected: before!.rejected })
    const codes = async () => (await attention()).alerts.map(alert => alert.code)
    const [{ hint }] = await query<{ hint: string }>(`SELECT "hint" FROM ${table('fiscal_secrets')} WHERE "name" = 'certificate'`)
    const setHint = async (days: number) => sandbox.db.connect().query(`UPDATE ${table('fiscal_secrets')} SET "hint" = :hint WHERE "name" = 'certificate'`, { replacements: { hint: `Titular · vence ${new Date(Date.now() + days * 24 * hour).toISOString().slice(0, 10)}` } })

    await setHint(90)
    expect(await codes()).not.toContain('CERTIFICATE_EXPIRING')
    await setHint(10)
    expect(await codes()).toContain('CERTIFICATE_EXPIRING')
    await setHint(-3)
    expect(await codes()).toContain('CERTIFICATE_EXPIRED')
    await sandbox.db.connect().query(`UPDATE ${table('fiscal_secrets')} SET "hint" = :hint WHERE "name" = 'certificate'`, { replacements: { hint } })
    const range = (await fiscal().repository.ranges()).find(item => item.docType === 'INVOICE' && item.environment === 'TEST' && item.active)!
    const next = async (value: string) => sandbox.db.connect().query(`UPDATE ${table('fiscal_ranges')} SET "nextNumber" = :value WHERE "id" = :id`, { replacements: { value, id: range.id } })

    expect(await codes()).not.toContain('EXHAUSTED')
    await next(String(range.toNumber + 1n))
    expect((await attention()).alerts).toContainEqual({ code: 'EXHAUSTED', message: `Numeración ${range.prefix}: se agotaron los números` })
    await next(String(range.nextNumber))
  })

  it('configuración: rechaza valores vacíos o fuera de lista', async () => {
    for (const input of [{ courtesyPolicy: null }, { defaultDocument: 'CREDIT_NOTE' }, { softwareId: null }, { environment: null }, { softwareName: 'a\nb' }]) expect(await mutate('updateFiscalSettings', { input })).toMatchObject({ success: false })
    expect(await mutate('setFiscalCustomer', { clientId: 'no-existe', party: { ...CUSTOMER } })).toMatchObject({ code: 'CLIENT_NOT_FOUND' })
    expect(await mutate('setFiscalCustomer', { clientId: 'x', party: { ...CUSTOMER, taxScheme: 'XX' } })).toMatchObject({ success: false })
  })

  it('el trabajador expide y transmite solo, sin duplicar aunque lo despierten a la vez', async () => {
    const { runFiscal } = require('../main/fiscal-worker') as typeof import('../main/fiscal-worker')
    const { startSchedule, stopSchedule } = require('../infrastructure/fiscal-schedule') as typeof import('../infrastructure/fiscal-schedule')
    const sales = [await sell('W-1'), await sell('W-2')]
    const context = fiscal()

    startSchedule(async () => undefined)
    try {
      await Promise.all([runFiscal(STORE, context), runFiscal(STORE, context), runFiscal(STORE, context)])
      await runFiscal(STORE, context)
    } finally { stopSchedule() }
    expect((await Promise.all(sales.map(documentOf))).map(document => document.status)).toEqual(['ACCEPTED', 'ACCEPTED'])
    expect(calls.filter(call => call.startsWith('send'))).toHaveLength(2)
  })

  it('con la DIAN colgada se siguen expidiendo ventas, y lo expedido mientras tanto se transmite después', async () => {
    const { runFiscal } = require('../main/fiscal-worker') as typeof import('../main/fiscal-worker')
    const { startSchedule, stopSchedule } = require('../infrastructure/fiscal-schedule') as typeof import('../infrastructure/fiscal-schedule')
    const context = fiscal()
    let release = (): void => undefined

    gate = new Promise(resolve => { release = resolve })
    startSchedule(async () => undefined)
    try {
      const first = await sell('W-3')
      const sending = runFiscal(STORE, context)

      await until(async () => calls.length > 0)
      const second = await sell('W-4')
      const other = runFiscal(STORE, context)

      await until(async () => Boolean(await documentOf(second)))
      expect(await documentOf(first)).toMatchObject({ status: 'SENDING' })
      gate = null
      release()
      await Promise.all([sending, other])
      expect((await Promise.all([first, second].map(documentOf))).map(document => document.status)).toEqual(['ACCEPTED', 'ACCEPTED'])
    } finally { gate = null; release(); stopSchedule() }
  })

  it('la conciliación recupera una venta cuya intención se perdió', async () => {
    const saleId = await sell('M-1')

    await sandbox.db.connect().query(`DELETE FROM ${table('fiscal_intents')} WHERE "sourceId" = :saleId`, { replacements: { saleId } })
    const { reconcileFiscal } = require('../main/fiscal-worker') as typeof import('../main/fiscal-worker')

    expect(await reconcileFiscal(STORE, fiscal())).toBe(1)
    expect(await reconcileFiscal(STORE, fiscal())).toBe(0)
    expect(await intentOf('SALE', saleId)).toMatchObject({ status: 'PENDING' })
  })

  describe('entrega al cliente', () => {
    const RESPONSE = '<ApplicationResponse xmlns="urn:x" xmlns:cbc="urn:b" xmlns:cac="urn:a"><cbc:IssueDate>2026-12-24</cbc:IssueDate><cbc:IssueTime>10:00:05-05:00</cbc:IssueTime><cac:DocumentResponse><cac:Response><cbc:ResponseCode>02</cbc:ResponseCode></cac:Response></cac:DocumentResponse></ApplicationResponse>'
    const mails: Array<{ to: string, subject: string, attachments?: Array<{ filename: string, content: Buffer }> }> = []
    const withMail = () => (require('../main/fiscal.factory') as typeof import('../main/fiscal.factory')).fiscalContext(STORE, { gateway: () => gateway, mail: { send: async mail => { mails.push(mail) } } })
    const deliverPending = async (): Promise<void> => {
      const { startSchedule, stopSchedule } = require('../infrastructure/fiscal-schedule') as typeof import('../infrastructure/fiscal-schedule')

      startSchedule(async () => undefined)
      try { await Promise.all([1, 2].map(() => (require('../main/fiscal-worker') as typeof import('../main/fiscal-worker')).deliverPending(STORE, withMail()))) } finally { stopSchedule() }
    }

    it('el comprobante lleva el documento apenas existe, y sin él no se queda esperando', async () => {
      const { saleReceiptDocument } = require('../main/sale-receipt-document') as typeof import('../main/sale-receipt-document')

      await sell('RC-1')
      expect(await saleReceiptDocument(STORE, 'RC-1', 0)).toBeNull()
      const waiting = saleReceiptDocument(STORE, 'RC-1', 8_000)

      await issue()
      await transmit()
      expect(await waiting).toMatchObject({ codeName: 'CUDE', official: false, details: expect.arrayContaining([{ label: 'Caja', value: 'Caja' }]) })
      const started = Date.now()

      expect(await saleReceiptDocument(STORE, 'NO-EXISTE', 8_000)).toBeNull()
      expect(Date.now() - started).toBeLessThan(1_000)
    })

    it('descarga el contenedor válido; sin la respuesta de la DIAN lo explica', async () => {
      const saleId = await sell('DL-1')

      await issue()
      const document = await documentOf(saleId)

      await expect(api().Query.fiscalDocumentPackage(null, { id: document.id }, context as never)).rejects.toThrow('validación de la DIAN')
      script = [{ ...accepted, applicationResponse: RESPONSE }]
      await transmit()
      const { fileName, content } = await api().Query.fiscalDocumentPackage(null, { id: document.id }, context as never)
      const zip = Buffer.from(content, 'base64')
      const size = zip.readUInt32LE(18)
      const start = 30 + zip.readUInt16LE(26)
      const xml = (require('node:zlib') as typeof import('node:zlib')).inflateRawSync(zip.subarray(start, start + size)).toString('utf8')

      expect(fileName).toMatch(/^ad\d{10}000\d{2}[0-9A-F]{8}\.zip$/)
      expect(xsdErrors(xml, 'AttachedDocument')).toBe('')
    })

    it('sin correo configurado la pantalla recibe el motivo, y en pruebas no le llega a un cliente', async () => {
      const [document] = (await fiscal().repository.documents({ reference: 'DL-1' }, 1))

      expect(await mutate('sendFiscalDocument', { id: document.id, email: 'cliente@test.local' })).toMatchObject({ success: false, code: 'TEST_RECIPIENT' })
      expect(await mutate('sendFiscalDocument', { id: document.id, email: ISSUER.email })).toMatchObject({ success: false, code: 'MAIL_NOT_CONFIGURED' })
      expect(await fiscal().repository.deliveries(document.id)).toEqual([])
    })

    it('entrega automática: solo lo validado desde que se activó, una vez, y solo en producción', async () => {
      const document = (await query<{ id: string }>(`SELECT "id" FROM ${table('fiscal_documents')} WHERE "docType" = 'INVOICE' AND "status" = 'ACCEPTED' LIMIT 1`))[0]
      const set = async (sql: string): Promise<void> => { await sandbox.db.connect().query(`UPDATE ${table('fiscal_documents')} SET ${sql} WHERE "id" = :id`, { replacements: { id: document.id, response: RESPONSE, now: Date.now() } }) }

      await set('"applicationResponse" = :response, "acceptedAtMs" = :now')
      expect(await mutate('updateFiscalSettings', { input: { emailDelivery: true } })).toMatchObject({ success: true })
      const since = (await fiscal().repository.settings()).emailSinceMs!

      await deliverPending()
      expect(mails).toHaveLength(0)
      await set('"environment" = \'PRODUCTION\', "acceptedAtMs" = 1')
      await deliverPending()
      expect(mails).toHaveLength(0)
      await set(`"acceptedAtMs" = ${since + 1}`)
      await deliverPending()
      await deliverPending()
      expect(mails).toHaveLength(1)
      expect(mails[0].subject.split(';')).toHaveLength(5)
      expect(await fiscal().repository.deliveries(document.id)).toMatchObject([{ source: 'AUTO', status: 'SENT', recipient: mails[0].to }])
      await set('"environment" = \'TEST\'')
      expect(await mutate('updateFiscalSettings', { input: { emailDelivery: false } })).toMatchObject({ success: true })
      expect((await fiscal().repository.settings()).emailSinceMs).toBeNull()
    })

    describe('cola automática', () => {
      const DAY = 86_400_000
      const db = async (sql: string, replacements: Record<string, unknown> = {}): Promise<void> => { await sandbox.db.connect().query(sql, { replacements }) }
      let ids: { invoice: string, pos: string }
      let since = 0
      let fail: Error | null = null
      const sent: string[] = []
      const mailContext = (change: { clock?: number } = {}) => (require('../main/fiscal.factory') as typeof import('../main/fiscal.factory')).fiscalContext(STORE, { gateway: () => gateway, now: () => Date.now() + (change.clock ?? 0), mail: { send: async mail => { if (fail) throw fail
 sent.push(mail.to) } } })
      const pass = async (context: ReturnType<typeof mailContext>, now = Date.now()): Promise<void> => {
        const { startSchedule, stopSchedule } = require('../infrastructure/fiscal-schedule') as typeof import('../infrastructure/fiscal-schedule')

        startSchedule(async () => undefined)
        try { await (require('../main/fiscal-worker') as typeof import('../main/fiscal-worker')).deliverPending(STORE, context, now) } finally { stopSchedule() }
      }
      const put = async (id: string, sql: string): Promise<void> => db(`UPDATE ${table('fiscal_documents')} SET ${sql} WHERE "id" = :id`, { id, response: RESPONSE })
      const failures = async (): Promise<number> => (await api().Query.fiscalStatusCounts(null, null, context as never)).find(row => row.status === 'DELIVERY_FAILED')!.total
      const deliveries = async () => fiscal().repository.deliveries(ids.invoice)

      beforeAll(async () => {
        const invoices = await query<{ id: string }>(`SELECT "id" FROM ${table('fiscal_documents')} WHERE "docType" = 'INVOICE' AND "snapshot" LIKE '%ana@test.local%' LIMIT 1`)
        const [pos] = await query<{ id: string }>(`SELECT "id" FROM ${table('fiscal_documents')} WHERE "docType" = 'POS' AND "status" = 'ACCEPTED' LIMIT 1`)

        ids = { invoice: invoices[0].id, pos: pos.id }
        await mutate('updateFiscalSettings', { input: { emailDelivery: true } })
        since = (await fiscal().repository.settings()).emailSinceMs!
      })
      beforeEach(async () => {
        fail = null
        sent.length = 0
        await db(`DELETE FROM ${table('fiscal_deliveries')}`)
        await db(`UPDATE ${table('fiscal_documents')} SET "acceptedAtMs" = 1 WHERE "acceptedAtMs" IS NOT NULL`)
        await put(ids.invoice, `"environment" = 'PRODUCTION', "status" = 'ACCEPTED', "contingency" = 0, "versionUnconfirmed" = 0, "applicationResponse" = :response, "acceptedAtMs" = ${since + 1}`)
      })
      afterAll(async () => {
        await put(ids.invoice, '"environment" = \'TEST\', "acceptedAtMs" = 1')
        await db(`DELETE FROM ${table('fiscal_deliveries')}`)
        await mutate('updateFiscalSettings', { input: { emailDelivery: false } })
      })

      it('solo facturas y notas de producción, validadas desde la activación y con versión conocida', async () => {
        const listed = async () => fiscal().repository.undelivered(since, null, 100)

        expect(await listed()).toEqual([ids.invoice])
        await put(ids.pos, `"environment" = 'PRODUCTION', "acceptedAtMs" = ${since + 1}`)
        expect(await listed()).toEqual([ids.invoice])
        await put(ids.pos, '"environment" = \'TEST\', "acceptedAtMs" = 1')
        for (const sql of ['"environment" = \'TEST\'', '"environment" = \'PRODUCTION\', "versionUnconfirmed" = 1', `"versionUnconfirmed" = 0, "acceptedAtMs" = ${since - 1}`]) {
          await put(ids.invoice, sql)
          expect(await listed()).toEqual([])
          await pass(mailContext())
        }
        expect(sent).toEqual([])
        expect(await deliveries()).toEqual([])
      })

      it('lo que ya se envió a mano al mismo correo no se envía otra vez; a otro correo, sí', async () => {
        await mailContext().delivery.send(ids.invoice, 'ANA@test.local', 'MANUAL', 'u')
        await pass(mailContext())
        await pass(mailContext())
        expect(sent).toEqual(['ANA@test.local'])
        expect(await fiscal().repository.undelivered(since, null, 100)).toEqual([])
        await db(`DELETE FROM ${table('fiscal_deliveries')}`)
        await mailContext().delivery.send(ids.invoice, 'contador@test.local', 'MANUAL', 'u')
        await pass(mailContext())
        expect(sent).toEqual(['ANA@test.local', 'contador@test.local', 'ana@test.local'])
      })

      it('un corte antes de enviar se repite a su hora, sobre la misma fila; uno de resultado desconocido, no', async () => {
        const { EmailNotSentError } = require('../../../shared/infrastructure/mail/email-sender.port') as typeof import('../../../shared/infrastructure/mail/email-sender.port')

        fail = new EmailNotSentError('sin conexión')
        await pass(mailContext())
        const [first] = await deliveries()

        expect(first).toMatchObject({ source: 'AUTO', status: 'FAILED', attempts: 1, message: 'sin conexión' })
        expect(first.nextAttemptAtMs).toBeGreaterThan(Date.now() + 4 * 60_000)
        expect(await failures()).toBe(1)
        fail = null
        await pass(mailContext())
        expect(sent).toEqual([])
        // Aunque otra pasada traiga la lista vieja, la fila no se reabre antes de su hora.
        expect(await mailContext().delivery.send(ids.invoice, null, 'AUTO', 'system')).toBe('SKIPPED')
        const later = 6 * 60_000

        await Promise.all([1, 2, 3].map(() => pass(mailContext({ clock: later }), Date.now() + later)))
        expect(sent).toEqual(['ana@test.local'])
        expect(await deliveries()).toMatchObject([{ id: first.id, status: 'SENT', attempts: 2, nextAttemptAtMs: null }])
        expect(await failures()).toBe(0)
        await db(`DELETE FROM ${table('fiscal_deliveries')}`)
        fail = new Error('corte tras DATA')
        await pass(mailContext())
        fail = null
        await pass(mailContext({ clock: DAY }), Date.now() + DAY)
        expect(sent).toHaveLength(1)
        expect(await deliveries()).toMatchObject([{ status: 'FAILED', attempts: 1, nextAttemptAtMs: null }])
        // Quien lo reenvía a mano lo saca del aviso, y el reintento pendiente se descarta.
        await db(`UPDATE ${table('fiscal_deliveries')} SET "nextAttemptAtMs" = 1`)
        await mailContext({ clock: 1000 }).delivery.send(ids.invoice, null, 'MANUAL', 'u')
        expect(await failures()).toBe(0)
        await pass(mailContext({ clock: later }), Date.now() + later)
        expect(sent).toHaveLength(2)
        expect((await deliveries()).find(row => row.source === 'AUTO')).toMatchObject({ status: 'FAILED', nextAttemptAtMs: null })
      })

      it('un documento que nunca podrá salir queda fallido con el motivo y no estorba a los siguientes', async () => {
        await put(ids.invoice, '"applicationResponse" = NULL')
        await pass(mailContext())
        expect(await deliveries()).toMatchObject([{ status: 'FAILED', attempts: 0, nextAttemptAtMs: null, message: expect.stringContaining('validación de la DIAN') }])
        expect(await fiscal().repository.undelivered(since, null, 100)).toEqual([])
        expect(await failures()).toBe(1)
      })

      it('una contingencia enviada a mano antes de validarse no sustituye la entrega validada', async () => {
        await put(ids.invoice, '"status" = \'UNCERTAIN\', "contingency" = 1, "applicationResponse" = NULL, "acceptedAtMs" = NULL, "nextAttemptAtMs" = 99999999999999')
        expect(await mailContext().delivery.send(ids.invoice, null, 'MANUAL', 'u')).toBe('SENT')
        await new Promise(resolve => { setTimeout(resolve, 5) })
        await put(ids.invoice, `"status" = 'ACCEPTED', "applicationResponse" = :response, "nextAttemptAtMs" = NULL, "acceptedAtMs" = ${Date.now()}`)
        await pass(mailContext())
        expect(sent).toEqual(['ana@test.local', 'ana@test.local'])
      })

      it('cuenta como no entregado lo interrumpido y lo que no se sabe qué versión se validó, hasta que alguien lo envía', async () => {
        const count = async (clock = 0) => (await fiscal().repository.counts(Date.now() + clock)).find(row => row.status === 'DELIVERY_FAILED')!.total

        await fiscal().repository.openDelivery({ documentId: ids.invoice, source: 'AUTO', recipient: 'ana@test.local', status: 'SENDING' }, 'system', Date.now())
        expect(await count()).toBe(0)
        expect(await count(16 * 60_000)).toBe(1)
        await db(`DELETE FROM ${table('fiscal_deliveries')}`)
        await put(ids.invoice, '"versionUnconfirmed" = 1')
        expect(await count()).toBe(1)
        await mailContext().delivery.send(ids.invoice, null, 'MANUAL', 'u')
        expect(await count()).toBe(0)
      })

      it('sin correo configurado espera sin registrar nada; pasada la ventana queda fallido, no olvidado', async () => {
        await pass(fiscal())
        expect(await deliveries()).toEqual([])
        await pass(fiscal(), since + 4 * DAY)
        expect(await deliveries()).toMatchObject([{ status: 'FAILED', recipient: 'ana@test.local', message: expect.stringContaining('3 días') }])
        expect(await failures()).toBe(1)
        expect(sent).toEqual([])
      })

      it('si el correo no responde se corta la pasada, y al cerrar la ventana el reintento queda definitivo', async () => {
        const { EmailNotSentError } = require('../../../shared/infrastructure/mail/email-sender.port') as typeof import('../../../shared/infrastructure/mail/email-sender.port')
        const [other] = await query<{ id: string }>(`SELECT "id" FROM ${table('fiscal_documents')} WHERE "docType" = 'INVOICE' AND "status" = 'ACCEPTED' AND "id" <> :id AND "snapshot" LIKE '%ana@test.local%' LIMIT 1`, { id: ids.invoice })
        let tries = 0
        const down = mailContext()
        const broken = (require('../main/fiscal.factory') as typeof import('../main/fiscal.factory')).fiscalContext(STORE, { gateway: () => gateway, mail: { send: async () => { tries++; throw new EmailNotSentError('EAUTH') } } })

        await put(other.id, `"environment" = 'PRODUCTION', "applicationResponse" = :response, "acceptedAtMs" = ${since + 2}`)
        try {
          expect(await down.repository.undelivered(since, null, 100)).toHaveLength(2)
          await pass(broken)
          expect(tries).toBe(1)
          await pass(broken)
          expect(tries).toBe(2)
          expect(await deliveries()).toMatchObject([{ status: 'FAILED', nextAttemptAtMs: expect.any(Number) }])
          await pass(mailContext({ clock: 4 * DAY }), Date.now() + 4 * DAY)
          expect(sent).toEqual([])
          expect(await deliveries()).toMatchObject([{ status: 'FAILED', nextAttemptAtMs: null }])
        } finally { await put(other.id, '"environment" = \'TEST\', "acceptedAtMs" = 1') }
      })

      it('con solo orders:read: correo enmascarado, sin elegir destino; un corte del correo no gasta el cupo y el tope se respeta', async () => {
        const limited = { ...context, access: { ...context.access, isOwner: false, permissions: { orders: ['read'] } } }
        const send = async (email: string | null, scope: unknown = limited) => (api().Mutation.sendFiscalDocument as unknown as (a: null, b: unknown, c: unknown) => Promise<{ success: boolean, code: string | null }>)(null, { id: ids.invoice, email }, scope)
        const mail = require('../../../shared/infrastructure/mail/email-sender.factory') as typeof import('../../../shared/infrastructure/mail/email-sender.factory')
        const ready = jest.spyOn(mail, 'isEmailConfigured').mockReturnValue(true)
        const sender = jest.spyOn(mail, 'getEmailSender').mockReturnValue({ send: async item => { if (fail) throw fail
 sent.push(item.to) } })
        const { EmailNotSentError } = require('../../../shared/infrastructure/mail/email-sender.port') as typeof import('../../../shared/infrastructure/mail/email-sender.port')

        try {
          fail = new EmailNotSentError('sin conexión')
          for (let round = 0; round < 61; round++) expect(await send(null)).toMatchObject({ success: false, code: 'MAIL_FAILED' })
          fail = null
          expect(sent).toEqual([])
          expect(await send(null)).toMatchObject({ success: true })
          const view = async (scope: unknown) => [
            (await api().FiscalDocument.deliveries({ id: ids.invoice }, null, scope as never))[0].recipient, (await api().Query.fiscalRepresentation(null, { id: ids.invoice }, scope as never))!.customer.email
          ]

          expect(await view(limited)).toEqual(['a***@test.local', null])
          for (const permissions of [{ clients: ['read'] }, { finance: ['read'] }]) expect(await view({ ...context, access: { ...context.access, permissions } })).toEqual(['ana@test.local', 'ana@test.local'])
          expect(await send('contador@test.local', context)).toMatchObject({ success: true })
          // Un resultado desconocido sí gasta cupo: pudo haber salido.
          fail = new Error('corte tras DATA')
          for (let round = 0; round < 28; round++) expect(await send(null)).toMatchObject({ code: 'MAIL_FAILED' })
          // Probar direcciones también: si no, se podría adivinar la enmascarada.
          for (let round = 0; round < 30; round++) expect(await send('otro@test.local')).toMatchObject({ success: false, code: 'RECIPIENT_NOT_ALLOWED' })
          expect(await send(null)).toMatchObject({ success: false, code: 'RATE_LIMITED' })
        } finally { ready.mockRestore(); sender.mockRestore() }
      })

      it('la factura en contingencia se descarga sin la validación y se anuncia como entregable', async () => {
        await put(ids.invoice, '"status" = \'UNCERTAIN\', "contingency" = 1, "applicationResponse" = NULL, "nextAttemptAtMs" = 99999999999999')
        const view = async () => (await api().Query.fiscalDocument(null, { id: ids.invoice }, context as never))!

        expect(await view()).toMatchObject({ deliverable: true, versionUnconfirmed: false })
        expect((await api().Query.fiscalDocumentPackage(null, { id: ids.invoice }, context as never)).fileName).toMatch(/^ad/)
        await put(ids.invoice, '"contingency" = 0')
        expect(await view()).toMatchObject({ deliverable: false })
        await put(ids.invoice, '"status" = \'ACCEPTED\', "versionUnconfirmed" = 1')
        expect(await view()).toMatchObject({ deliverable: true, versionUnconfirmed: true })
      })
    })

    it('«Ajustado por» marca la nota pendiente y omite la rechazada', async () => {
      const { saleReceiptDocument } = require('../main/sale-receipt-document') as typeof import('../main/sale-receipt-document')

      await sell('AJ-1', 2)
      await issue()
      await transmit()
      const refundId = await refund('AJ-1', 1)

      await issue()
      const note = await documentOf(refundId)
      const shown = async () => (await saleReceiptDocument(STORE, 'AJ-1', 0))!.adjustments

      expect(await shown()).toEqual([`${note.fullNumber} (pendiente)`])
      script = [reply('REJECTED', '99')]
      await transmit()
      expect(await documentOf(refundId)).toMatchObject({ status: 'REJECTED' })
      expect(await shown()).toEqual([])
      await mutate('reissueFiscalDocument', { id: note.id })
      clock = 1000
      await issue()
      await transmit()
      expect(await shown()).toEqual([(await documentOf(refundId)).fullNumber])
    })
  })

  it('certificado: uno vencido no reemplaza al vigente y un titular ajeno se avisa sin bloquear', async () => {
    const { loadCredential, readStdin } = require('../main/fiscal-credentials.cli') as typeof import('../main/fiscal-credentials.cli')
    const fs = require('node:fs') as typeof import('node:fs')
    const path = require('node:path') as typeof import('node:path')
    const { workdir } = require('./support') as typeof import('./support')
    const load = (identity: { key: string, certificates: string }, passphrase = '') => {
      const [key, chain] = ['kx.pem', 'cx.pem'].map(name => path.join(workdir, name))

      fs.writeFileSync(key, identity.key)
      fs.writeFileSync(chain, identity.certificates)

      return loadCredential(['certificate', STORE, key, chain], () => passphrase)
    }
    const sealed = async () => (await query<{ sealed: string }>(`SELECT "sealed" FROM ${table('fiscal_secrets')} WHERE "name" = 'certificate'`))[0].sealed
    const before = await sealed()

    jest.useFakeTimers({ now: Date.now() + 60 * 86_400_000, doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'] })
    try { await expect(load(testIdentity())).rejects.toThrow('vigente') } finally { jest.useRealTimers() }
    expect(await sealed()).toBe(before)
    expect(await load(testIdentity('/C=CO/O=Otro/CN=Otro/serialNumber=800123456'))).toMatch(/800123456.*no coincide.*900373076/)
    expect(await load(testIdentity('/C=CO/O=Comercio/CN=Firmante/serialNumber=900373076-4'))).toBe('Certificado cargado')
    // La contraseña conserva sus espacios; solo se quita el salto final.
    const { createPrivateKey } = require('node:crypto') as typeof import('node:crypto')
    const plain = testIdentity()
    const locked = { ...plain, key: String(createPrivateKey(plain.key).export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: ' con espacios ' })) }

    await expect(load(locked, 'con espacios\n')).rejects.toThrow('contraseña')
    expect(await load(locked, ' con espacios \r\n')).toBe('Certificado cargado')

    const input = (...steps: Array<string | Error>) => (buffer: Buffer): number => { const step = steps.shift() ?? ''

 if (step instanceof Error) throw step

 return buffer.write(step) }
    const eof = Object.assign(new Error('EOF: end of file, read'), { code: 'EOF' })

    expect(readStdin(input(' a', 'b \n'))).toBe(' ab \n')
    expect(readStdin(input(eof))).toBe('')
    // En Windows ese error es el fin normal de la tubería: lo leído vale.
    expect(readStdin(input('a', eof))).toBe('a')
    expect(() => readStdin(input(Object.assign(new Error('EIO'), { code: 'EIO' })))).toThrow('EIO')
  })

  it('la orden de escritorio escribe una sola línea de resultado, sin rutas del equipo, y termina con su código', async () => {
    const { credentialCommandMain, RESULT_PREFIX, authorizeCredential } = require('../main/credential-command') as typeof import('../main/credential-command')
    const written: string[] = []
    const exit = jest.spyOn(process, 'exit').mockImplementation((code?: unknown) => { throw new Error(`salida ${String(code)}`) })
    const write = jest.spyOn(process.stdout, 'write').mockImplementation(((value: string, done?: () => void) => { written.push(value)
 done?.()

 return true }) as never)
    const saved = process.env.POS_FISCAL_GRANT

    try {
      process.env.POS_FISCAL_GRANT = await authorizeCredential(STORE, cashier.id)
      await expect(credentialCommandMain(['certificate', STORE, '/ruta/privada/no-existe.pem', '/ruta/privada/c.pem'])).rejects.toThrow('salida 1')
    } finally {
      write.mockRestore()
      exit.mockRestore()
      if (saved === undefined) delete process.env.POS_FISCAL_GRANT
      else process.env.POS_FISCAL_GRANT = saved
    }
    const [line] = written.filter(value => value.includes(RESULT_PREFIX))

    expect(line).toMatch(/^\n.*\n$/)
    expect(JSON.parse(line.trim().slice(RESULT_PREFIX.length))).toEqual({ ok: false, message: expect.stringContaining('Revisa el archivo') })
    expect(line).not.toContain('/ruta')
  })

  it('cargar una credencial desde el escritorio exige un permiso vigente, del comercio y de un solo uso', async () => {
    const { runCredentialCommand, authorizeCredential } = require('../main/credential-command') as typeof import('../main/credential-command')
    const load = (grant: string, pin = 'PIN-NUEVO') => runCredentialCommand(['pin', STORE], grant, () => pin)
    const { grant } = await api().Mutation.authorizeFiscalCredential(null, null, context as never) as { grant: string }

    expect(await load('otro')).toMatchObject({ ok: false })
    expect(await load('')).toMatchObject({ ok: false })
    expect(await load(grant)).toEqual({ ok: true, message: 'PIN cargado' })
    expect(await load(grant)).toMatchObject({ ok: false })
    expect(await load(await authorizeCredential(STORE, cashier.id, Date.now() - 11 * 60_000))).toMatchObject({ ok: false })
    const [row] = await query<{ updatedBy: string, sealed: string }>(`SELECT "updatedBy", "sealed" FROM ${table('fiscal_secrets')} WHERE "name" = 'software-pin'`)

    expect(row.updatedBy).toBe(cashier.id)
    expect(row.sealed).not.toContain('PIN-NUEVO')
    const twice = (await api().Mutation.authorizeFiscalCredential(null, null, context as never) as { grant: string }).grant

    expect((await Promise.all([load(twice), load(twice)])).filter(result => result.ok)).toHaveLength(1)
  })
})
