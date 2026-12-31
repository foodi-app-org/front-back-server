/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/** Reglas de la cuenta de mesa por sus operaciones reales (SQLite): anular, repetir una petición y reimprimir. */
const mockPrint = jest.fn(async (..._args: unknown[]) => true)

jest.mock('@modules/pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter', () => ({
  EscposNetworkPrinterAdapter: jest.fn().mockImplementation(() => ({ print: (...args: unknown[]) => mockPrint(...args) }))
}))

const STORE = 'table-rules-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

const TABLES = Array.from({ length: 8 }, (_, i) => `bbbbbbbb-0000-4000-8000-${String(i + 1).padStart(12, '0')}`)
const context = {
  restaurant: STORE, User: { id: 'owner-1', restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) },
  access: { idStore: STORE, isOwner: true, permissions: {} }
}

describe('Cuenta de mesa — reglas (integración SQLite)', () => {
  type Session = { sessionId: string, version: number, consumedTotal: string, items: Array<{ itemId: string, pId: string, quantity: number, status: string, orderNumber: number }> }
  type Result = { success: boolean, code?: string | null, message: string, session: Session }
  const resolvers = () => require('../interfaces/graphql/resolvers/table-sessions.resolver').tableSessionsResolvers.Mutation as Record<string, (...args: unknown[]) => Promise<Result>>
  const call = (operation: string, input: Record<string, unknown>) => resolvers()[operation](null, { input }, context)
  const rows = async <T>(sql: string, replacements: Record<string, unknown> = {}) =>
    await sandbox.db.connect().query(sql.replace(/\{(\w+)\}/g, `"${sandbox.db.tenant}.$1"`), { type: 'SELECT', replacements }) as T[]
  const itemsOf = async (sessionId: string) => (await rows<{ pId: string, quantity: number, status: string }>(
    'SELECT "pId","quantity","status" FROM {table_session_items} WHERE "sessionId"=:sessionId ORDER BY "orderNumber"', { sessionId })).map(r => [r.pId, Number(r.quantity), r.status])
  const reserved = async () => Number((await rows<{ n: number }>(
    'SELECT COALESCE(SUM("quantity"-"consumedQty"-"releasedQty"),0) AS "n" FROM {inventory_reservations} WHERE "unitId"=\'combo\' AND "status"=\'ACTIVE\''))[0].n)
  let tableIndex = 0
  const openTab = async (quantity: number) => {
    const tableId = TABLES[tableIndex++]
    const { session } = await call('openTableSession', { tableId })
    const added = await call('addTableSessionItems', { sessionId: session.sessionId, items: [{ pId: 'combo', quantity }] })

    expect(added.success).toBe(true)

    return { tableId, session: added.session }
  }

  beforeAll(async () => {
    await sandbox.setup()
    await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pId: 'combo', idStore: STORE, pName: 'Combo', pCode: 'C1', pState: 1, ProPrice: 1000, stock: 50, manageStock: true } as never)
    const now = new Date().toISOString()

    for (const [index, tableId] of TABLES.entries()) {
      await sandbox.db.connect().query(`INSERT INTO "${sandbox.db.tenant}.store_tables" ("tableId","tableName","seats","section","tableState","createdAt","updatedAt")
        VALUES (:tableId,:name,4,'Salón',1,:now,:now)`, { replacements: { tableId, name: `Mesa ${index + 1}`, now } })
    }
  })
  afterAll(() => sandbox.teardown())
  beforeEach(() => mockPrint.mockClear())

  it('anular exige motivo y devuelve las unidades; en una mesa ya cobrada se rechaza y la línea queda como se vendió', async () => {
    const { tableId, session } = await openTab(2)
    const itemId = session.items[0].itemId

    expect(await reserved()).toBe(2)
    expect(await call('voidTableSessionItem', { sessionId: session.sessionId, itemId, reason: '  ' })).toMatchObject({ success: false, code: 'TABLE_SESSION_REASON_REQUIRED' })
    expect([await itemsOf(session.sessionId), await reserved()]).toEqual([[['combo', 2, 'ACTIVE']], 2])

    const { RegisterSaleFactory } = require('../../status_order/main/factories/register-sale.factory')
    const { tableSessionSettlement } = require('../main/factories/table-sessions.factory')
    const command = { pCodeRef: 'T-RULES-1', shoppingCartRefCode: 'REF-RULES-1', totalProductsPrice: 2000, change: 0, valueDelivery: 0, tip: 0, tableId, tableSessionId: session.sessionId,
      input: [{ pId: 'combo', cantProducts: 2, refCodePid: 'r1', shoppingCartRefCode: 'c1', ProPrice: 1000, comments: '', dataOptional: [], dataExtra: [] }] }
    const sale = RegisterSaleFactory({ idStore: STORE, financialEnabled: false, cashActor: () => { throw new Error('no') }, command, publish: async () => undefined,
      tableSessions: () => tableSessionSettlement(STORE), publishTableSale: async () => undefined })

    expect(await sale.execute(command, { userId: 'owner-1' })).toMatchObject({ success: true })
    expect(await call('voidTableSessionItem', { sessionId: session.sessionId, itemId, reason: 'Se arrepintió' })).toMatchObject({ success: false, code: expect.stringMatching(/^TABLE_SESSION_/) })
    expect(await itemsOf(session.sessionId)).toEqual([['combo', 2, 'ACTIVE']])
    expect(await reserved()).toBe(0)
  })

  it('la misma clave con otro contenido se rechaza: no responde «listo» sobre productos que no agregó', async () => {
    const { session } = await openTab(1)
    const send = (quantity: number) => call('addTableSessionItems', { sessionId: session.sessionId, items: [{ pId: 'combo', quantity }], requestKey: 'pedido-clave-0001' })

    expect(await send(3)).toMatchObject({ success: true })
    // Reintento idéntico: mismo resultado, una sola vez.
    expect(await send(3)).toMatchObject({ success: true })
    const expected = [['combo', 1, 'ACTIVE'], ['combo', 3, 'ACTIVE']]

    expect(await itemsOf(session.sessionId)).toEqual(expected)
    expect(await send(5)).toMatchObject({ success: false, code: 'TABLE_SESSION_REQUEST_REUSED' })
    expect(await itemsOf(session.sessionId)).toEqual(expected)
  })

  it('anular dos líneas distintas con la misma clave: la segunda se rechaza y sigue en la cuenta', async () => {
    const { session } = await openTab(1)
    const { session: full } = await call('addTableSessionItems', { sessionId: session.sessionId, items: [{ pId: 'combo', quantity: 4 }] })
    const [first, second] = full.items
    const remove = (itemId: string) => call('voidTableSessionItem', { sessionId: session.sessionId, itemId, reason: 'Error', requestKey: 'anular-clave-0001' })

    expect(await remove(first.itemId)).toMatchObject({ success: true })
    expect(await remove(second.itemId)).toMatchObject({ success: false, code: 'TABLE_SESSION_REQUEST_REUSED' })
    expect((await rows<{ itemId: string, status: string }>('SELECT "itemId","status" FROM {table_session_items} WHERE "itemId" IN (:ids)', { ids: [first.itemId, second.itemId] }))
      .sort((a, b) => a.status.localeCompare(b.status))).toEqual([{ itemId: second.itemId, status: 'ACTIVE' }, { itemId: first.itemId, status: 'VOID' }])
  })

  it('la comanda reimpresa sale como COPIA; si la primera impresión falló, la siguiente sigue siendo el original', async () => {
    const { session } = await openTab(1)
    const print = (orderNumber = 1) => resolvers().printTableOrder(null, { sessionId: session.sessionId, orderNumber }, context)
    const titles = () => mockPrint.mock.calls.map(([document]) => (document as { info: { title: string } }).info.title)

    mockPrint.mockResolvedValueOnce(false)
    expect(await print()).toMatchObject({ success: false })
    expect(await print()).toMatchObject({ success: true })
    expect(await print()).toMatchObject({ success: true })
    expect(titles()).toEqual(['COMANDA', 'COMANDA', 'COPIA - COMANDA'])
    expect((mockPrint.mock.calls[2][0] as { info: { lines: string[] } }).info.lines[0]).toBe('COPIA: este pedido ya se imprimió')
    // Otro pedido de la misma mesa es un original; imprimir no cambia la versión de la cuenta.
    const next = await call('addTableSessionItems', { sessionId: session.sessionId, items: [{ pId: 'combo', quantity: 1 }], expectedVersion: session.version })

    expect(next).toMatchObject({ success: true })
    await print(2)
    expect(titles().at(-1)).toBe('COMANDA')
  })
})
