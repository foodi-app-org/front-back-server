/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * «Orden manual» del tablero: moveOrderBoardStatus con vecinos (arriba/abajo) guarda la posición en
 * sale_index.boardRank y getSalesStoreBoard(sort: MANUAL) la respeta. Cubre: reordenar en la misma
 * columna (sin historial de estado), primero/último, hueco agotado (renumera sin perder el orden),
 * pedido nuevo que entra arriba, cambio de columna con y sin posición y vecinos inválidos.
 */
const STORE = 'store-board-manual-rank'
const OWNER = 'owner-board-manual-rank'
const sandbox = createTenantSandbox(STORE, { id: OWNER })

jest.setTimeout(300_000)

type Payload = { success: boolean, code: string | null, data: { changed: boolean } | null }
const DAY = Date.UTC(2026, 11, 13, 15)
const RANGE = { fromDate: '2026-12-13T00:00:00-05:00', toDate: '2026-12-13T23:59:59-05:00' }

describe('tablero: orden manual (SQLite)', () => {
  const lazy = () => ({
    resolvers: (require('../interfaces/graphql/resolvers/order.resolver') as typeof import('../interfaces/graphql/resolvers/order.resolver')).orderResolvers,
    seed: require('./support/seed-sale') as typeof import('./support/seed-sale')
  })
  const context = () => ({ restaurant: STORE, User: { id: OWNER, restaurant: { idStore: STORE } } })
  const db = () => sandbox.db.connect()
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const call = async <R>(kind: 'Query' | 'Mutation', name: string, args: unknown): Promise<R> =>
    await ((lazy().resolvers as unknown as Record<string, Record<string, (p: unknown, a: unknown, c: unknown) => Promise<R>>>)[kind][name])(null, args, context())
  const column = async (columnId: string): Promise<string[]> => {
    const board = await call<{ pages: Array<{ data: Array<{ pCodeRef: string }> }> }>('Query', 'getSalesStoreBoard',
      { ...RANGE, sort: 'MANUAL', pages: [{ columnIds: [columnId], page: 1 }], pageSize: 100 })

    return board.pages[0].data.map(row => row.pCodeRef)
  }
  const move = async (ref: string, from: string, to: string, above: string | null, below: string | null) =>
    await call<Payload>('Mutation', 'moveOrderBoardStatus', { input: { pCodeRef: ref, expectedStatusId: from, toStatusId: to, abovePCodeRef: above, belowPCodeRef: below } })
  const historyCount = async (): Promise<number> => {
    const tables = await db().query('SELECT "name" FROM sqlite_master WHERE "type" = \'table\' AND "name" LIKE :p', { type: 'SELECT', replacements: { p: `${sandbox.db.tenant}.sale_board_history%` } } as never) as unknown as Array<{ name: string }>
    let total = 0

    for (const t of tables) total += Number(((await db().query(`SELECT COUNT(1) AS "n" FROM "${t.name}"`, { type: 'SELECT' } as never)) as unknown as Array<{ n: number }>)[0].n)

    return total
  }
  let internal: string[] = []
  const add = async (ref: string, ms: number, status: string) =>
    await lazy().seed.seedSale(STORE, { pCodeRef: ref, idStatus: status, createdAt: new Date(ms), totalProductsPrice: 1000, netTotal: 1000, lines: [{ productId: 'p1', unitPrice: 1000, quantity: 1 }] })

  beforeAll(async () => {
    await sandbox.setup()
    const statuses = await db().query(`SELECT "idStatus", "state" FROM ${table('order_status_types')} WHERE "active" = 1 ORDER BY "priority"`, { type: 'SELECT' } as never) as unknown as Array<{ idStatus: string, state: number }>

    // Internal statuses (operational): no financial rule interferes with the moves.
    internal = statuses.filter(s => ![4, 5].includes(Number(s.state))).map(s => s.idStatus)
    expect(internal.length).toBeGreaterThanOrEqual(2)
    for (const [i, ref] of ['A', 'B', 'C', 'D'].entries()) await add(`RK-${ref}`, DAY + i * 60_000, internal[0])
    await add('RK-X', DAY + 10 * 60_000, internal[1])
  })
  afterAll(() => sandbox.teardown())

  it('sin posiciones el orden manual es el de fecha (más recientes arriba)', async () => {
    expect(await column(internal[0])).toEqual(['RK-D', 'RK-C', 'RK-B', 'RK-A'])
  })

  it('reordena dentro de la columna sin registrar un cambio de estado', async () => {
    const before = await historyCount()
    const result = await move('RK-A', internal[0], internal[0], 'RK-D', 'RK-C')

    expect(result).toMatchObject({ success: true, data: { changed: true } })
    expect(await column(internal[0])).toEqual(['RK-D', 'RK-A', 'RK-C', 'RK-B'])
    expect(await historyCount()).toBe(before)
  })

  it('mover dos veces o a la vez desde dos equipos: un solo cambio de estado y el segundo recibe STATUS_CONFLICT', async () => {
    await add('RK-T', DAY - 60_000, internal[0])
    const stateOf = async () => ((await db().query(`SELECT "boardStatusId","idStatus" FROM ${table('sale_index')} WHERE "pCodeRef"='RK-T'`, { type: 'SELECT' } as never)) as unknown as Array<{ boardStatusId: string | null, idStatus: string }>)[0]
    const before = await historyCount()
    const go = () => move('RK-T', internal[0], internal[1], null, null)
    const results = await Promise.all([go(), go()])

    results.push(await go())
    expect(results.map(r => r.success ? 'OK' : r.code).sort()).toEqual(['OK', 'STATUS_CONFLICT', 'STATUS_CONFLICT'])
    expect((await stateOf()).boardStatusId ?? (await stateOf()).idStatus).toBe(internal[1])
    expect(await historyCount()).toBe(before + 1)
    await db().query(`DELETE FROM ${table('sale_index')} WHERE "pCodeRef"='RK-T'`)
  })

  it('orden de columna: modo o etapa no válidos se rechazan sin cambiar nada; entre dos cambios queda el último', async () => {
    const sortOf = async () => ((await db().query(`SELECT "idStatus","boardSort" FROM ${table('order_status_types')} ORDER BY "idStatus"`, { type: 'SELECT' } as never)) as unknown as Array<{ idStatus: string, boardSort: string | null }>)
    const set = async (idStatus: string, sortMode: string) => await call<{ success: boolean, code: string | null }>('Mutation', 'setOrderBoardColumnSort', { idStatus, sortMode })
    const before = await sortOf()

    expect((await set(internal[0], 'RANDOM')).code).toBe('INVALID_INPUT')
    expect((await set(' ', 'DATE')).code).toBe('INVALID_INPUT')
    expect((await set('x'.repeat(37), 'DATE')).code).toBe('INVALID_INPUT')
    expect((await set('no-existe', 'DATE')).code).toBe('STATUS_NOT_FOUND')
    expect(await sortOf()).toEqual(before)
    expect([(await set(internal[0], 'DATE')).success, (await set(internal[0], 'MANUAL')).success]).toEqual([true, true])
    expect((await sortOf()).find(row => row.idStatus === internal[0])?.boardSort).toBe('MANUAL')
  })

  it('lleva al primer y al último lugar', async () => {
    await move('RK-B', internal[0], internal[0], null, 'RK-D')
    expect(await column(internal[0])).toEqual(['RK-B', 'RK-D', 'RK-A', 'RK-C'])
    await move('RK-D', internal[0], internal[0], 'RK-C', null)
    expect(await column(internal[0])).toEqual(['RK-B', 'RK-A', 'RK-C', 'RK-D'])
  })

  it('sin hueco entre vecinos renumera y conserva el orden pedido', async () => {
    // 40 inserciones en el mismo hueco: agota los enteros entre B y A y obliga a renumerar.
    for (let k = 0; k < 40; k++) {
      const order = await column(internal[0])
      const moving = order[order.length - 1]
      const rest = order.filter(ref => ref !== moving)
      const result = await move(moving, internal[0], internal[0], rest[0], rest[1])

      expect(result.success).toBe(true)
      expect(await column(internal[0])).toEqual([rest[0], moving, ...rest.slice(1)])
    }
  })

  it('un pedido nuevo entra arriba aunque haya posiciones manuales', async () => {
    await add('RK-NEW', DAY + 30 * 60_000, internal[0])
    expect((await column(internal[0]))[0]).toBe('RK-NEW')
  })

  it('cambio de columna con posición la respeta y registra el historial; sin posición vuelve a la fecha', async () => {
    const before = await historyCount()
    const order = await column(internal[0])

    await move(order[1], internal[0], internal[1], null, 'RK-X')
    expect(await column(internal[1])).toEqual([order[1], 'RK-X'])
    expect(await historyCount()).toBe(before + 1)
    await move(order[1], internal[1], internal[0], null, null)
    // Sin vecinos: por fecha dentro de la columna de destino (su boardRank se borra).
    const [{ boardRank }] = await db().query(`SELECT "boardRank" FROM ${table('sale_index')} WHERE "pCodeRef" = :ref`, { type: 'SELECT', replacements: { ref: order[1] } } as never) as unknown as Array<{ boardRank: number | null }>

    expect(boardRank).toBeNull()
  })

  it('rechaza vecinos de otra columna o en orden invertido sin escribir nada', async () => {
    const order = await column(internal[0])

    expect(await move(order[0], internal[0], internal[0], 'RK-X', null)).toMatchObject({ success: false, code: 'POSITION_CONFLICT' })
    expect(await move(order[0], internal[0], internal[0], order[3], order[2])).toMatchObject({ success: false, code: 'POSITION_CONFLICT' })
    expect(await move(order[0], internal[0], internal[0], order[0], null)).toMatchObject({ success: false, code: 'INVALID_INPUT' })
    expect(await column(internal[0])).toEqual(order)
  })

  it('una columna configurada por fecha ignora las posiciones y no se reordena; al volver a manual las recupera', async () => {
    const manual = await column(internal[0])
    const set = async (sortMode: string) => await call<{ success: boolean, code: string | null }>('Mutation', 'setOrderBoardColumnSort', { idStatus: internal[0], sortMode })

    expect(await set('DATE')).toMatchObject({ success: true })
    const columns = await call<Array<{ id: string, sortMode: string }>>('Query', 'getOrderBoardColumns', {})

    expect(columns.find(c => c.id === internal[0])?.sortMode).toBe('DATE')

    const byDate = await column(internal[0])
    const dates = await db().query(`SELECT "pCodeRef", "createdAtMs" FROM ${table('sale_index')} WHERE "pCodeRef" IN (:refs)`, { type: 'SELECT', replacements: { refs: byDate } } as never) as unknown as Array<{ pCodeRef: string, createdAtMs: number }>
    const at = new Map(dates.map(d => [d.pCodeRef, Number(d.createdAtMs)]))

    expect(byDate).toEqual([...byDate].sort((a, b) => at.get(b)! - at.get(a)!))

    expect(await move(byDate[2], internal[0], internal[0], null, byDate[0])).toMatchObject({ success: false, code: 'DATE_ORDERED_COLUMN' })
    // Entering a date column with a position: by date (the position is ignored).
    expect(await move('RK-X', internal[1], internal[0], null, byDate[0])).toMatchObject({ success: true })
    const [{ boardRank }] = await db().query(`SELECT "boardRank" FROM ${table('sale_index')} WHERE "pCodeRef" = 'RK-X'`, { type: 'SELECT' } as never) as unknown as Array<{ boardRank: number | null }>

    expect(boardRank).toBeNull()

    expect(await set('MANUAL')).toMatchObject({ success: true })
    expect((await column(internal[0])).filter(ref => ref !== 'RK-X')).toEqual(manual)
    expect(await set('OTRO')).toMatchObject({ success: false, code: 'INVALID_INPUT' })
  })

  it('con claves empatadas, renumerar no empuja debajo de la tarjeta las ventas mostradas antes que el vecino de arriba', async () => {
    const refs = ['RK-T1', 'RK-T2', 'RK-T3', 'RK-T4']

    for (const [i, ref] of refs.entries()) await add(ref, DAY + (40 + i) * 60_000, internal[1])
    // Same key for all: the column orders them by createdAt (T4, T3, T2, T1).
    await db().query(`UPDATE ${table('sale_index')} SET "boardRank" = :rank WHERE "pCodeRef" IN (:refs)`, { replacements: { rank: (DAY + 50 * 60_000) * 1000, refs } } as never)
    const tied = async () => (await column(internal[1])).filter(ref => refs.includes(ref))

    expect(await tied()).toEqual(['RK-T4', 'RK-T3', 'RK-T2', 'RK-T1'])
    expect(await move('RK-T1', internal[1], internal[1], 'RK-T3', 'RK-T2')).toMatchObject({ success: true })
    expect(await tied()).toEqual(['RK-T4', 'RK-T3', 'RK-T1', 'RK-T2'])
    // T4 and T3 still share a key; T4 (newer) is shown first: «above T3, below T4» is inverted.
    expect(await move('RK-T2', internal[1], internal[1], 'RK-T3', 'RK-T4')).toMatchObject({ success: false, code: 'POSITION_CONFLICT' })
    expect(await tied()).toEqual(['RK-T4', 'RK-T3', 'RK-T1', 'RK-T2'])
  })

  it('una venta rechazada no se reordena en su columna (sin escribir boardRank)', async () => {
    const statuses = await db().query(`SELECT "idStatus" FROM ${table('order_status_types')} WHERE "active" = 1 AND "state" = 5`, { type: 'SELECT' } as never) as unknown as Array<{ idStatus: string }>
    const rejected = String(statuses[0].idStatus)

    await add('RK-R1', DAY + 60 * 60_000, rejected)
    await add('RK-R2', DAY + 61 * 60_000, rejected)
    expect(await move('RK-R1', rejected, rejected, null, 'RK-R2')).toMatchObject({ success: false, code: 'FORBIDDEN_TRANSITION' })
    const [{ boardRank }] = await db().query(`SELECT "boardRank" FROM ${table('sale_index')} WHERE "pCodeRef" = 'RK-R1'`, { type: 'SELECT' } as never) as unknown as Array<{ boardRank: number | null }>

    expect(boardRank).toBeNull()
  })
})
