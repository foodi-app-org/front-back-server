/** @jest-environment node */
import { randomUUID } from 'node:crypto'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/** Alta, documento repetido, cliente predeterminado y borrado con cuentas abiertas, sobre un comercio SQLite real. */
// UUID, como en un comercio real: su id también sería una clave de alta con formato válido.
const STORE = '3f2b8c1e-7a4d-4c55-9e10-5b6a7c8d9e0f'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

const context = { restaurant: STORE, User: { id: 'owner-1', restaurant: { idStore: STORE } } }
const mutation = () => require('../interfaces/graphql/resolvers/clients.resolver').clientResolvers.Mutation

describe('Clientes — integración SQLite', () => {
  const rows = async <T>(sql: string, replacements: Record<string, unknown> = {}) =>
    await sandbox.db.connect().query(sql.replace(/\{(\w+)\}/g, `"${sandbox.db.tenant}.$1"`), { type: 'SELECT', replacements }) as T[]
  const run = async (sql: string, replacements: Record<string, unknown>) => {
    await sandbox.db.connect().query(sql.replace(/\{(\w+)\}/g, `"${sandbox.db.tenant}.$1"`), { replacements })
  }
  const total = async () => Number((await rows<{ n: number }>('SELECT COUNT(*) AS "n" FROM {clients}'))[0].n)
  const stateOf = async (cliId: string) => Number((await rows<{ clState: number }>('SELECT "clState" FROM {clients} WHERE "cliId"=:cliId', { cliId }))[0].clState)
  const create = (input: Record<string, unknown>) => mutation().createClients(null, { input: { clientName: 'Ana', gender: 0, ...input } }, context)

  beforeAll(() => sandbox.setup())
  afterAll(() => sandbox.teardown())

  it('registra al cliente activo en el comercio de la sesión con los datos enviados', async () => {
    const before = await total()
    const created = await create({ clientLastName: 'Gómez', clientNumber: '3001234567', ccClient: '1001', idStore: 'otro-comercio' })

    expect(created).toMatchObject({ success: true, data: { idStore: STORE, clState: 1, clientName: 'Ana', clientLastName: 'Gómez', clientNumber: '3001234567', ccClient: '1001' } })
    expect(await total()).toBe(before + 1)
  })

  it('un documento repetido se reconoce por el tipo de error y no crea otro cliente', async () => {
    const before = await total()

    expect(await create({ clientName: 'Beto', ccClient: '1001' })).toMatchObject({ success: false, code: 'DUPLICATE_DOCUMENT', message: 'Ya existe un cliente con ese documento', data: null })
    expect(await create({ clientName: 'Beto', ccClient: '1001', createKey: randomUUID() })).toMatchObject({ success: false, code: 'DUPLICATE_DOCUMENT' })
    expect(await total()).toBe(before)
  })

  it('repetir el alta con la misma clave (también a la vez) deja un solo cliente; con otros datos avisa', async () => {
    const before = await total()
    const createKey = randomUUID()
    const input = { clientName: 'Caro', clientNumber: '3110000000', createKey }
    const results = await Promise.all([create(input), create(input)])

    results.push(await create(input))
    expect(results.map(r => [r.success, r.data?.cliId])).toEqual(Array.from({ length: 3 }, () => [true, createKey]))
    expect(await create({ ...input, clientName: 'Diana' })).toMatchObject({ success: false, code: 'CREATE_KEY_REUSED', data: null })
    expect(await total()).toBe(before + 1)
    // Sin clave (cliente anterior) sigue registrando.
    expect(await create({ clientName: 'Caro', clientNumber: '3110000000' })).toMatchObject({ success: true })
  })

  it('una clave que no es UUID o que es el id del comercio (reservado al predeterminado) se rechaza', async () => {
    const before = await total()

    for (const createKey of ['x', '', STORE]) expect(await create({ createKey })).toMatchObject({ success: false, code: 'VALIDATION' })
    expect(await total()).toBe(before)
  })

  it('el cliente predeterminado no se desactiva ni se elimina: las ventas sin cliente lo siguen encontrando', async () => {
    expect(await stateOf(STORE)).toBe(1)
    expect(await mutation().setClientStatus(null, { cliId: STORE, clState: 0 }, context)).toMatchObject({ success: false, code: 'DEFAULT_CLIENT' })
    expect(await mutation().deleteClient(null, { cliId: STORE, clState: -1 }, context)).toMatchObject({ success: false, code: 'DEFAULT_CLIENT' })
    expect(await stateOf(STORE)).toBe(1)
    const { ClientServicesTenantFactory } = require('../main/factories/roles-services.factory')

    expect((await ClientServicesTenantFactory(STORE).findById.execute(STORE)).data.cliId).toBe(STORE)
  })

  it('con una mesa abierta o un pedido en espera no se elimina; al cerrarlos, sí', async () => {
    const { cliId } = (await create({ clientName: 'Eva' })).data
    const remove = () => mutation().deleteClient(null, { cliId, clState: -1 }, context)
    const now = new Date().toISOString()

    await run(`INSERT INTO {table_sessions} ("sessionId","idStore","tableId","status","clientId","version","nextOrderNumber","openedBy","openedAt","updatedAt")
      VALUES ('s-1',:store,'t-1','OPEN',:cliId,1,1,'owner-1',:now,:now)`, { store: STORE, cliId, now })
    expect(await remove()).toMatchObject({ success: false, code: 'HAS_OPEN_ORDERS' })
    // Desactivarlo sí se puede, pero avisa de la cuenta abierta; el último cambio de estado es el que queda.
    const setState = (clState: number) => mutation().setClientStatus(null, { cliId, clState }, context)

    expect(await setState(0)).toMatchObject({ success: true, message: expect.stringContaining('Tiene mesas abiertas') })
    expect(await stateOf(cliId)).toBe(0)
    expect((await Promise.all([setState(1), setState(1)])).map(r => r.success)).toEqual([true, true])
    expect(await stateOf(cliId)).toBe(1)
    await run('UPDATE {table_sessions} SET "status"=\'PAYMENT_PENDING\' WHERE "sessionId"=\'s-1\'', {})
    expect(await remove()).toMatchObject({ success: false, code: 'HAS_OPEN_ORDERS' })
    await run('UPDATE {table_sessions} SET "status"=\'CLOSED\' WHERE "sessionId"=\'s-1\'', {})

    const { PendingSalesFactory } = require('../../pending_sales/main/factories/pending-sales.factory')
    const park = (id: string, ticket: string, values: object, comment = '') => PendingSalesFactory(STORE).save({ id, ticket, itemCount: 1, total: '1000',
      snapshot: JSON.stringify({ products: [{ pId: 'p-x', ProQuantity: 1, comment }], values }) }, 'owner-1')

    await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pId: 'p-x', pName: 'Café', pCode: 'CF', pState: 1, ProPrice: 1000, idStore: STORE, stock: 0, manageStock: false } as never)
    await park('order_cli_0001', 'ESP-CL1', { cliId })
    expect(await remove()).toMatchObject({ success: false, code: 'HAS_OPEN_ORDERS' })
    expect(await stateOf(cliId)).toBe(1)
    await PendingSalesFactory(STORE).setStatus('order_cli_0001', 'CANCELLED', 'owner-1')
    // Mencionar el id en otra parte del carrito no cuenta como cliente de la orden.
    await park('order_cli_0002', 'ESP-CL2', {}, cliId)
    expect(await remove()).toMatchObject({ success: true })
    expect(await stateOf(cliId)).toBe(-1)
    expect(await remove()).toMatchObject({ success: false, code: 'NOT_FOUND' })
  })

  it('un dato editado por error se devuelve a su valor anterior, y borrar un campo opcional también', async () => {
    const { data } = await create({ clientLastName: 'Gómez', clientNumber: '3009998877', ccClient: '7001', clientAddress: 'Calle 1' })
    const read = async () => (await rows('SELECT "clientName","clientLastName","clientNumber","ccClient","clientAddress","gender","clState" FROM {clients} WHERE "cliId"=:cliId', { cliId: data.cliId }))[0]
    const original = await read()
    const edit = (changes: Record<string, unknown>) => mutation().editOneClient(null, {
      input: { cliId: data.cliId, clientName: 'Ana', clientLastName: 'Gómez', clientNumber: '3009998877', ccClient: '7001', clientAddress: 'Calle 1', gender: 0, ...changes }
    }, context)

    expect(await edit({ clientName: 'Eva', ccClient: '7002', clientAddress: '' })).toMatchObject({ success: true })
    expect(await read()).toMatchObject({ clientName: 'Eva', ccClient: '7002', clientAddress: null })
    expect(await edit({})).toMatchObject({ success: true })
    expect(await read()).toEqual(original)
  })
})
