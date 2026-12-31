/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * getSalesStoreBoard (tablero paginado en SQL, global entre particiones trimestrales) frente a un
 * oráculo independiente: todas las ventas del rango leídas de sale_index, la columna decidida con
 * boardColumnOf + settleSale y el orden calculado en JS. Cubre varios trimestres y años, páginas
 * que cruzan el límite entre particiones, ventas con el mismo instante, particiones vacías o
 * inexistentes, devoluciones (total, parcial, pendiente), posiciones de tablero movidas, filtros
 * y los cuatro órdenes.
 */
const STORE = 'store-sales-board-it'
const OWNER = 'owner-sales-board'
const sandbox = createTenantSandbox(STORE, { id: OWNER })

jest.setTimeout(300_000)

type Sort = 'NEWEST' | 'OLDEST' | 'AMOUNT_DESC' | 'AMOUNT_ASC'
type Row = { pCodeRef: string, saleId: string }
type Board = {
  counts: Array<{ columnId: string, count: number, refundPending: number }>
  unclassified: { columnId: string, count: number, refundPending: number }
  pages: Array<{ columnIds: string[], pagination: { totalRecords: number, totalPages: number, currentPage: number }, data: Row[] }>
}

let seed = 11
const rnd = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648

 return seed / 2147483648 }
const pick = <V>(xs: readonly V[]): V => xs[Math.floor(rnd() * xs.length)]
// Bogotá (UTC-5): medianoche del 1 de abril de 2026 = 05:00 UTC, límite entre 2026-Q1 y 2026-Q2.
const Q2_2026 = Date.UTC(2026, 3, 1, 5, 0, 0)
const RANGES = {
  oneQuarter: { fromDate: '2026-04-01T00:00:00-05:00', toDate: '2026-06-30T23:59:59-05:00' },
  manyQuartersAndYears: { fromDate: '2025-07-01T00:00:00-05:00', toDate: '2026-12-31T23:59:59-05:00' },
  emptyQuarter: { fromDate: '2025-01-01T00:00:00-05:00', toDate: '2025-03-31T23:59:59-05:00' },
  noPartition: { fromDate: '2020-01-01T00:00:00-05:00', toDate: '2020-12-31T23:59:59-05:00' }
}

describe('getSalesStoreBoard — tablero paginado entre particiones (SQLite)', () => {
  const lazy = () => ({
    resolvers: (require('../interfaces/graphql/resolvers/order.resolver') as typeof import('../interfaces/graphql/resolvers/order.resolver')).orderResolvers,
    seed: require('./support/seed-sale') as typeof import('./support/seed-sale'),
    sales: require('@modules/sales/infrastructure/services') as typeof import('@modules/sales/infrastructure/services'),
    settlement: require('@modules/sales/domain/sale-settlement') as typeof import('@modules/sales/domain/sale-settlement'),
    policy: require('../domain/services/order-board-policy') as typeof import('../domain/services/order-board-policy'),
    usecase: require('../application/use-cases/get-sales-board.usecase') as typeof import('../application/use-cases/get-sales-board.usecase'),
    query: require('../infrastructure/persistence/sale-board.query') as typeof import('../infrastructure/persistence/sale-board.query'),
    ports: require('@shared/infrastructure/persistence/partitioning') as typeof import('@shared/infrastructure/persistence/partitioning')
  })
  const context = () => ({ restaurant: STORE, User: { id: OWNER, restaurant: { idStore: STORE } } })
  const db = () => sandbox.db.connect()
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const board = async (args: Record<string, unknown>): Promise<Board> =>
    await (lazy().resolvers.Query as unknown as Record<string, (p: unknown, a: unknown, c: unknown) => Promise<Board>>).getSalesStoreBoard(null, args, context())
  const columnsOf = async (): Promise<string[]> =>
    (await (lazy().resolvers.Query.getOrderBoardColumns as unknown as (p: unknown, a: unknown, c: unknown) => Promise<Array<{ id: string }>>)(null, {}, context())).map(c => c.id)
  let statuses: Array<{ idStatus: string, state: number }> = []

  beforeAll(async () => {
    await sandbox.setup()
    statuses = (await db().query(`SELECT "idStatus", "state" FROM ${table('order_status_types')}`, { type: 'SELECT' } as never)) as never
    const concluded = statuses.find(s => Number(s.state) === 4)!.idStatus
    const { seedSale } = lazy().seed
    const at = (ms: number) => new Date(ms)
    const created: Array<{ ref: string, saleId: string, net: number, status: string }> = []
    const add = async (i: number, createdAtMs: number, extra: Record<string, unknown> = {}) => {
      const status = (extra.idStatus as string) ?? (rnd() < 0.55 ? concluded : pick(statuses).idStatus)
      const net = pick([1000, 2500.5, 15000, 0, 999.99])
      const ref = `BRD-${String(i).padStart(4, '0')}${rnd() < 0.2 ? '-MESA' : ''}`
      const { saleId } = await seedSale(STORE, {
        pCodeRef: ref, idStatus: status, createdAt: at(createdAtMs), totalProductsPrice: net + 100, discountAmount: 100,
        netTotal: rnd() < 0.1 ? null : net, channel: rnd() < 0.3 ? 1 : 0, tableId: rnd() < 0.2 ? 'table-7' : null,
        boardStatusId: (extra.boardStatusId as string | undefined) ?? (rnd() < 0.08 ? pick(statuses).idStatus : null),
        lines: [{ productId: 'p1', unitPrice: net + 100, quantity: 1 }]
      })

      created.push({ ref, saleId, net, status })
    }
    let i = 0

    // 2025-Q3 … 2026-Q4, sin ventas en 2025-Q1 (trimestre vacío).
    for (; i < 260; i++) await add(i, Date.UTC(2025, 6, 1, 5) + Math.floor(rnd() * 540 * 86_400_000))
    // 30 ventas en el mismo instante justo en el límite Q1/Q2 de 2026 y 10 un milisegundo antes.
    for (let k = 0; k < 30; k++, i++) await add(i, Q2_2026)
    for (let k = 0; k < 10; k++, i++) await add(i, Q2_2026 - 1)
    // Posición de tablero que ya no es una columna (estado eliminado): grupo «sin clasificar».
    for (let k = 0; k < 3; k++, i++) await add(i, Date.UTC(2026, 7, 1 + k, 15), { boardStatusId: 'estado-eliminado' })

    // Devoluciones: totales, parciales y pendientes sobre ventas concluidas con neto > 0.
    const paid = created.filter(c => c.status === concluded && c.net > 0)
    const refund = async (n: number, sale: typeof paid[number], status: string, amountMinor: number) => {
      const id = `rf-${n}`

      await db().query(`INSERT INTO ${table('sale_refunds')}
        ("id","idStore","saleId","originalPaymentId","saleReference","cashSessionId","status","scope","amountMinor","reason","requestedBy","requestedAt","confirmedAt","idempotencyKey","requestHash")
        VALUES (:id,:store,:saleId,'pay-1',:ref,'session-1',:status,'SELECTED',:amountMinor,'prueba','cashier-1',:at,:confirmedAt,:id,'hash')`,
      { replacements: { id, store: STORE, saleId: sale.saleId, ref: sale.ref, status, amountMinor, at: '2026-12-01T00:00:00.000Z', confirmedAt: status === 'COMPLETED' ? '2026-12-01T00:00:00.000Z' : null } })
    }
    let n = 0

    for (const sale of paid.slice(0, 12)) await refund(n++, sale, 'COMPLETED', Math.round(sale.net * 100))
    for (const sale of paid.slice(12, 20)) await refund(n++, sale, 'COMPLETED', Math.round(sale.net * 50))
    for (const sale of paid.slice(18, 26)) await refund(n++, sale, 'PENDING_EXTERNAL', 100)
    // Cuatro de las devoluciones totales son internas: una corrección reemplazó esa versión de la venta. La base exige
    // pasar por cada estado (solicitada, aprobada, aplicada).
    const at0 = '2026-12-01T00:00:00.000Z'

    for (let k = 0; k < 4; k++) {
      const id = `cor-${k}`

      await db().query(`INSERT INTO ${table('sale_corrections')}
        ("id","idStore","saleId","saleReference","kind","status","draft","quote","quoteHash","reasonCode","reason","requestedBy","requestedAt","sessionId","idempotencyKey")
        VALUES (:id,:store,:saleId,:ref,'CONTENT','REQUESTED','{}','{}',:hash,'OTHER','prueba','cashier-1',:at,'session-1',:id)`,
      { replacements: { id, store: STORE, saleId: paid[k].saleId, ref: paid[k].ref, hash: 'h'.repeat(64), at: at0 } })
      await db().query(`UPDATE ${table('sale_corrections')} SET "status"='APPROVED',"approvedBy"='owner-1',"approvedAt"=:at,"approvalExpiresAt"=:at WHERE "id"=:id`, { replacements: { id, at: at0 } })
      await db().query(`UPDATE ${table('sale_corrections')} SET "status"='APPLIED',"appliedBy"='owner-1',"appliedAt"=:at,"refundId"=:refundId,"resultSaleId"=:resultId,"resultReference"=:resultRef WHERE "id"=:id`,
        { replacements: { id, at: at0, refundId: `rf-${k}`, resultId: `res-${k}`, resultRef: `${paid[k].ref}-V2` } })
    }
    // Índice del tablero (DDL de sale_index) presente en el comercio de prueba.
    const sql = lazy().ports.sequelizeSqlPort(STORE)

    await sql.exec(lazy().query.saleBoardIndexSql(table('sale_index'), lazy().query.saleBoardIndexName(sandbox.db.tenant)))
  })
  afterAll(() => sandbox.teardown())

  /** Oracle: every sale of the range with its column and sort keys, computed in JS. */
  const oracle = async (range: { fromDate: string, toDate: string }, filter: { search?: string, channel?: number, tableId?: string } = {}) => {
    const { fromMs, toMs } = lazy().usecase.boardRange(range.fromDate, range.toDate, 'America/Bogota')
    const rows = await db().query(`SELECT "saleId", "pCodeRef", "idStatus", "boardStatusId", "createdAtMs", "netTotal", "netMinor", "channel", "tableId"
      FROM ${table('sale_index')} WHERE "createdAtMs" >= :fromMs AND "createdAtMs" <= :toMs`, { type: 'SELECT', replacements: { fromMs, toMs } } as never) as unknown as Array<Record<string, unknown>>
    const kept = rows.filter(r => (!filter.search || String(r.pCodeRef).toLowerCase().includes(filter.search.toLowerCase())) &&
      (filter.channel === undefined || Number(r.channel) === filter.channel) && (!filter.tableId || r.tableId === filter.tableId))
    const facts = new Map((await lazy().sales.SalesServicesFactory(STORE).facts.byReferences(kept.map(r => String(r.pCodeRef)))).map(f => [f.saleReference, { ...lazy().settlement.settleSale(f), corrected: f.corrected }]))
    const columns = await columnsOf()
    const known = new Set(columns)

    return kept.map(r => {
      const s = facts.get(String(r.pCodeRef))!
      const column = lazy().policy.boardColumnOf({ idStatus: String(r.idStatus), boardStatusId: (r.boardStatusId as string) ?? null }, s.state === 'FULLY_REFUNDED', s.corrected)
      const settled = s.state === 'PAID' || s.state === 'PARTIALLY_REFUNDED' || s.state === 'FULLY_REFUNDED'

      return {
        pCodeRef: String(r.pCodeRef), saleId: String(r.saleId), createdAtMs: Number(r.createdAtMs),
        column: column && known.has(column) ? column : '__unclassified__',
        amount: settled ? Number(s.netMinor) : Number(r.netMinor), pending: s.refundPending
      }
    })
  }

  type O = Awaited<ReturnType<typeof oracle>>[number]
  const cmp = (sort: Sort) => (a: O, b: O): number => {
    const byDateDesc = b.createdAtMs - a.createdAtMs || (a.saleId < b.saleId ? 1 : a.saleId > b.saleId ? -1 : 0)

    if (sort === 'OLDEST') return -byDateDesc
    if (sort === 'AMOUNT_DESC') return b.amount - a.amount || byDateDesc
    if (sort === 'AMOUNT_ASC') return a.amount - b.amount || byDateDesc

    return byDateDesc
  }
  const expected = async (range: { fromDate: string, toDate: string }, columnIds: string[], sort: Sort, filter = {}) => {
    const all = await oracle(range, filter)
    const order = [...await columnsOf(), '__unclassified__']
    const groups = columnIds.length ? order.filter(id => columnIds.includes(id)) : order

    return groups.flatMap(id => all.filter(o => o.column === id).sort(cmp(sort))).map(o => o.pCodeRef)
  }
  /** Every page of one set of columns, one request per page. */
  const walk = async (range: { fromDate: string, toDate: string }, columnIds: string[], sort: Sort, pageSize: number, filter = {}) => {
    const out: string[] = []
    let total = -1

    for (let page = 1; page < 500; page++) {
      const result = await board({ ...range, ...filter, sort, pageSize, pages: [{ columnIds, page }] })
      const { pagination, data } = result.pages[0]

      total = pagination.totalRecords
      expect(data.length).toBeLessThanOrEqual(pageSize)
      out.push(...data.map(row => row.pCodeRef))
      if (page >= pagination.totalPages) break
    }

    return { refs: out, total }
  }

  it('contadores exactos por columna y filtros (incluye devueltas, pendientes y no clasificadas)', async () => {
    for (const filter of [{}, { search: 'mesa' }, { channel: 1 }, { tableId: 'table-7' }]) {
      const all = await oracle(RANGES.manyQuartersAndYears, filter)
      const result = await board({ ...RANGES.manyQuartersAndYears, ...filter, pages: [] })

      for (const c of [...result.counts, result.unclassified]) {
        expect({ filter, ...c }).toEqual({ filter, columnId: c.columnId, count: all.filter(o => o.column === c.columnId).length,
          refundPending: all.filter(o => o.column === c.columnId && o.pending).length })
      }
      expect(result.counts.reduce((s, c) => s + c.count, result.unclassified.count)).toBe(all.length)
    }
    const refunded = (await board({ ...RANGES.manyQuartersAndYears, pages: [] })).counts.find(c => c.columnId === 'REFUNDED')!

    expect(refunded.count).toBe(8)
    expect((await board({ ...RANGES.manyQuartersAndYears, pages: [] })).counts.find(c => c.columnId === 'CORRECTED')!.count).toBe(4)
    expect((await board({ ...RANGES.manyQuartersAndYears, pages: [] })).unclassified.count).toBe(3)
  })

  it('contadores desde el rollup refrescado (franjas guardadas) + ventas movidas: iguales al oráculo', async () => {
    const rollup = require('@modules/sales/infrastructure/persistence/sale-rollup') as typeof import('@modules/sales/infrastructure/persistence/sale-rollup')

    await db().transaction(async transaction => { await rollup.refreshSaleRollup(lazy().ports.sequelizeSqlPort(STORE, transaction, db())) })
    expect(await db().query(`SELECT 1 FROM ${table('sale_rollup_dirty')}`, { type: 'SELECT' } as never)).toEqual([])
    for (const range of [RANGES.manyQuartersAndYears, RANGES.oneQuarter]) {
      const all = await oracle(range)
      const result = await board({ ...range, pages: [] })

      for (const c of [...result.counts, result.unclassified]) {
        expect({ c: c.columnId, n: c.count, p: c.refundPending }).toEqual({ c: c.columnId, n: all.filter(o => o.column === c.columnId).length,
          p: all.filter(o => o.column === c.columnId && o.pending).length })
      }
    }
    expect(Number((await db().query(`SELECT COUNT(*) AS n FROM ${table('sale_index')} WHERE "boardStatusId" IS NOT NULL`, { type: 'SELECT' } as never) as unknown as Array<{ n: number }>)[0].n)).toBeGreaterThan(3)
  })

  it.each(['NEWEST', 'OLDEST', 'AMOUNT_DESC', 'AMOUNT_ASC'] as Sort[])('cada columna, página a página (%s): mismo orden, sin duplicados ni omitidos', async sort => {
    for (const columnId of [...await columnsOf(), '__unclassified__']) {
      const want = await expected(RANGES.manyQuartersAndYears, [columnId], sort)
      const { refs, total } = await walk(RANGES.manyQuartersAndYears, [columnId], sort, 7)

      expect({ columnId, refs }).toEqual({ columnId, refs: want })
      expect(total).toBe(want.length)
    }
  })

  it('páginas profundas por salto de franjas (rollup guardado y franjas sucias) y lectura invertida: iguales al oráculo', async () => {
    const { saleBoardTuning } = require('@modules/status_order/infrastructure/persistence/sale-board.query')
    const previous = saleBoardTuning.seekMinOffset

    saleBoardTuning.seekMinOffset = 1
    try {
      const pass = async () => {
        for (const sort of ['NEWEST', 'OLDEST'] as Sort[]) {
          for (const columnId of [...await columnsOf(), '__unclassified__']) {
            const want = await expected(RANGES.manyQuartersAndYears, [columnId], sort)
            const { refs } = await walk(RANGES.manyQuartersAndYears, [columnId], sort, 3)

            expect({ sort, columnId, refs }).toEqual({ sort, columnId, refs: want })
          }
        }
      }

      await pass()
      // La mitad de las franjas con revisión pendiente: esas se cuentan en vivo.
      await db().query(`INSERT OR IGNORE INTO ${table('sale_rollup_dirty')} ("slot") SELECT DISTINCT "slot" FROM ${table('sale_rollup_slot')} WHERE "slot" % 2 = 0`)
      await pass()
    } finally {
      saleBoardTuning.seekMinOffset = previous
    }
  })

  it.each(['NEWEST', 'AMOUNT_DESC'] as Sort[])('listado (todas las columnas, %s): páginas globales que cruzan columnas y trimestres', async sort => {
    const want = await expected(RANGES.manyQuartersAndYears, [], sort)
    const { refs, total } = await walk(RANGES.manyQuartersAndYears, [], sort, 9)

    expect(refs).toEqual(want)
    expect(new Set(refs).size).toBe(refs.length)
    expect(total).toBe(want.length)
  })

  it('un trimestre, ventas con el mismo instante en el límite y filtros combinados', async () => {
    for (const filter of [{}, { search: 'MESA' }, { channel: 0, tableId: 'table-7' }]) {
      const want = await expected(RANGES.oneQuarter, [], 'NEWEST', filter)

      expect((await walk(RANGES.oneQuarter, [], 'NEWEST', 4, filter)).refs).toEqual(want)
    }
    // Las 30 ventas del límite caen en Q2 (desde 00:00 Bogotá) y las 10 de un ms antes, fuera.
    const inQ2 = await oracle(RANGES.oneQuarter)

    expect(inQ2.filter(o => o.createdAtMs === Q2_2026)).toHaveLength(30)
    expect(inQ2.some(o => o.createdAtMs === Q2_2026 - 1)).toBe(false)
  })

  it('páginas independientes por columna en una sola petición', async () => {
    const columns = await columnsOf()
    const result = await board({ ...RANGES.manyQuartersAndYears, pageSize: 5, pages: columns.map((id, k) => ({ columnIds: [id], page: 1 + (k % 2) })) })

    for (const [k, id] of columns.entries()) {
      const want = (await expected(RANGES.manyQuartersAndYears, [id], 'NEWEST')).slice((k % 2) * 5, (k % 2) * 5 + 5)

      expect({ id, refs: result.pages[k].data.map(r => r.pCodeRef) }).toEqual({ id, refs: want })
    }
  })

  it('trimestre vacío y rango sin particiones: cero, sin error', async () => {
    for (const range of [RANGES.emptyQuarter, RANGES.noPartition]) {
      const result = await board({ ...range, pages: [{ columnIds: [], page: 1 }] })

      expect(result.counts.every(c => c.count === 0)).toBe(true)
      expect(result.unclassified.count).toBe(0)
      expect(result.pages[0]).toEqual({ columnIds: expect.any(Array), pagination: expect.objectContaining({ totalRecords: 0, totalPages: 0, currentPage: 1 }), data: [] })
    }
    // Una página más allá del final: vacía.
    const beyond = await board({ ...RANGES.oneQuarter, pages: [{ columnIds: [], page: 9999 }] })

    expect(beyond.pages[0].data).toEqual([])
  })

  it('valida rango obligatorio, tamaño de página, número de página y cantidad de páginas', async () => {
    await expect(board({ fromDate: '', toDate: '2026-01-01T00:00:00Z', pages: [] })).rejects.toThrow('DATE_RANGE_REQUIRED')
    await expect(board({ ...RANGES.oneQuarter, pageSize: 101, pages: [] })).rejects.toThrow('INVALID_PAGE_SIZE')
    await expect(board({ ...RANGES.oneQuarter, pages: [{ page: 0 }] })).rejects.toThrow('INVALID_PAGE')
    await expect(board({ ...RANGES.oneQuarter, pages: Array.from({ length: 33 }, () => ({ page: 1 })) })).rejects.toThrow('TOO_MANY_PAGES')
    await expect(board({ fromDate: '2026-01-01', toDate: '2026-02-01', pages: [] })).rejects.toThrow('DATE_TIMEZONE_REQUIRED')
  })

  it('EXPLAIN QUERY PLAN: una columna se lee por el índice del tablero, sin ordenar en memoria', async () => {
    const [column] = await columnsOf()
    const plan = await db().query(`EXPLAIN QUERY PLAN SELECT i."saleId" FROM ${table('sale_index')} i
      WHERE i."createdAtMs" >= 0 AND i."createdAtMs" <= 9e15 AND COALESCE(i."boardStatusId", i."idStatus") = :c
      ORDER BY i."createdAtMs" DESC, i."saleId" DESC LIMIT 20 OFFSET 40`, { type: 'SELECT', replacements: { c: column } } as never) as unknown as Array<{ detail: string }>
    const detail = plan.map(p => p.detail).join(' | ')

    expect(detail).toContain(lazy().query.saleBoardIndexName(sandbox.db.tenant))
    expect(detail).not.toContain('TEMP B-TREE')
  })
})
