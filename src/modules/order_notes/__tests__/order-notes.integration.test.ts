/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-notes-it'
const actor = { id: 'owner-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const resolvers = () => require('../interfaces/graphql/resolvers/order-notes.resolver').orderNotesResolvers
const context = (store = STORE, id = actor.id) => ({ restaurant: store, User: { id, restaurant: { idStore: store } }, pubsub: { publish: jest.fn(async () => undefined) } })
const add = (pCodeRef: string, body: string, requestId: string, ctx = context()) =>
  resolvers().Mutation.addOrderNote(null, { pCodeRef, body, requestId }, ctx)
const list = (pCodeRef: string, ctx = context()) => resolvers().Query.getOrderNotes(null, { pCodeRef }, ctx)
const createOrder = (_box: typeof sandbox, store: string, ref: string) =>
  (require('../../status_order/__tests__/support/seed-sale') as typeof import('../../status_order/__tests__/support/seed-sale')).seedSale(store, { pCodeRef: ref, idStatus: 'x' })

describe('Notas del pedido — integración SQLite', () => {
  beforeAll(async () => {
    await sandbox.setup()
    await createOrder(sandbox, STORE, 'T-1')
    await createOrder(sandbox, STORE, 'T-2')
  })
  afterAll(async () => { await sandbox.teardown() })

  it('guarda varias notas con su autor, la más nueva primero', async () => {
    expect(await add('T-1', '  Sin cebolla  ', 'req-00000001')).toMatchObject({ success: true, note: { body: 'Sin cebolla', authorId: 'owner-1' } })
    expect(await add('T-1', 'Entregar en portería', 'req-00000002', context(STORE, 'owner-3'))).toMatchObject({ success: true })
    const { notes } = await list('T-1')

    expect(notes.map((n: { body: string }) => n.body)).toEqual(['Entregar en portería', 'Sin cebolla'])
    expect(notes[0]).toMatchObject({ authorId: 'owner-3' })
    expect(typeof notes[0].authorName).toBe('string')
    expect((await list('T-2')).notes).toEqual([])
  })

  it('es idempotente por requestId y rechaza reutilizarlo en otro pedido', async () => {
    const first = await add('T-1', 'Una vez', 'req-00000003')
    const again = await add('T-1', 'Una vez', 'req-00000003')

    expect(again.note.id).toBe(first.note.id)
    expect((await list('T-1')).notes.filter((n: { body: string }) => n.body === 'Una vez')).toHaveLength(1)
    expect(await add('T-2', 'Una vez', 'req-00000003')).toMatchObject({ success: false, code: 'ORDER_NOTE_INVALID_REQUEST' })
  })

  it('valida vacío, largo, solicitud y pedido inexistente', async () => {
    expect(await add('T-1', '   ', 'req-00000004')).toMatchObject({ success: false, code: 'ORDER_NOTE_EMPTY' })
    expect(await add('T-1', 'x'.repeat(241), 'req-00000005')).toMatchObject({ success: false, code: 'ORDER_NOTE_TOO_LONG' })
    expect(await add('T-1', 'x'.repeat(240), 'req-00000006')).toMatchObject({ success: true })
    expect(await add('T-1', 'hola', 'corta')).toMatchObject({ success: false, code: 'ORDER_NOTE_INVALID_REQUEST' })
    expect(await add('NO-EXISTE', 'hola', 'req-00000007')).toMatchObject({ success: false, code: 'ORDER_NOTE_ORDER_NOT_FOUND' })
  })
})
