/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/** Repetir un alta de complemento cuya respuesta se perdió, pero corregida: la primera ya está guardada. */
const STORE = 'extra-replay-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

describe('Alta de complementos: repetir con otros datos', () => {
  let resolvers: Record<string, (...args: unknown[]) => Promise<{ success: boolean, message: string }>>
  const context = { restaurant: STORE, User: { id: 'owner-1', restaurant: { idStore: STORE } }, pubsub: { publish: async () => undefined } }
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const query = async (sql: string) => (await sandbox.db.connect().query(sql))[0] as Array<Record<string, unknown>>
  const row = { createKey: '11111111-1111-4111-8111-111111111111', extraName: 'Tocineta', extraPrice: 3000, exState: 1, pId: 'pizza', manageStock: true, stock: 7 }
  const create = async (...rows: Array<Record<string, unknown>>) => await resolvers.updateMultipleExtProduct({}, { inputLineItems: { setData: rows } }, context)
  const saved = async () => ({
    extras: await query(`SELECT "extraName","extraPrice","stock" FROM ${table('products_extras')} ORDER BY "extraName"`),
    kardex: await query(`SELECT "pId","delta" FROM ${table('stock_history')}`)
  })

  beforeAll(async () => {
    await sandbox.setup()
    const module = await import('../interfaces/graphql/resolvers/product-extra.resolver') as unknown as Record<string, { Mutation?: typeof resolvers }>

    resolvers = Object.values(module).find(item => item?.Mutation?.updateMultipleExtProduct)?.Mutation as typeof resolvers
    await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pId: 'pizza', idStore: STORE, pName: 'Pizza', pCode: 'PIZZA', pState: 1, ProPrice: 1000, stock: 0, manageStock: false } as never)
    expect(await create(row)).toMatchObject({ success: true })
  })
  afterAll(async () => { await sandbox.teardown() })

  it.each([['precio', { extraPrice: 4500 }], ['nombre', { extraName: 'Tocino' }], ['existencia', { stock: 9 }]])(
    'con otro %s lo dice y no guarda nada del envío, tampoco la línea nueva', async (_field, change) => {
      const before = await saved()
      const answer = await create({ ...row, createKey: '22222222-2222-4222-8222-222222222222', extraName: 'Queso' }, { ...row, ...change })

      expect(answer).toMatchObject({ success: false, message: '«Tocineta» ya se había guardado en el intento anterior. Recarga la página y edítalo desde la lista.' })
      expect(await saved()).toEqual(before)
      expect(before).toEqual({ extras: [{ extraName: 'Tocineta', extraPrice: 3000, stock: 7 }], kardex: [{ pId: row.createKey, delta: 7 }] })
    })
})
