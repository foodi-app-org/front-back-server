import type { TableSession, TableSessionItem } from '../domain/table-session'
import { TableSessionError } from '../domain/table-session'
import type { FloorTableRow, SessionEventRecord, SessionRepository, SessionTx, TableActivityEvent } from './table-sessions.ports'
import { TableSessionService } from './table-sessions.service'

/**
 * In-memory repository with the same guarantees as the SQL one:
 * transactions roll back on error and the "one active session per table"
 * unique index is enforced on insert/update.
 */
function memory (tables: FloorTableRow[]) {
  let state = { sessions: [] as TableSession[], items: [] as TableSessionItem[], events: [] as SessionEventRecord[] }
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
  const assertUnique = (sessions: TableSession[]) => {
    const active = sessions.filter(s => s.status === 'OPEN' || s.status === 'PAYMENT_PENDING').map(s => s.tableId)
    if (new Set(active).size !== active.length) throw new Error('UNIQUE constraint failed: table_sessions.tableId')
  }
  const txOf = (draft: typeof state): SessionTx => ({
    findTable: async id => tables.find(t => t.tableId === id) ?? null,
    listTables: async () => tables,
    lockSession: async id => clone(draft.sessions.find(s => s.sessionId === id) ?? null),
    findSession: async id => clone(draft.sessions.find(s => s.sessionId === id) ?? null),
    findActiveByTable: async id => clone(draft.sessions.find(s => s.tableId === id && (s.status === 'OPEN' || s.status === 'PAYMENT_PENDING')) ?? null),
    listActiveSessions: async () => clone(draft.sessions.filter(s => s.status === 'OPEN' || s.status === 'PAYMENT_PENDING')),
    listHistory: async (id, limit) => clone(draft.sessions.filter(s => !id || s.tableId === id).slice(0, limit)),
    insertSession: async session => { const next = [...draft.sessions, clone(session)]; assertUnique(next); draft.sessions = next },
    updateSession: async session => {
      const next = draft.sessions.map(s => s.sessionId === session.sessionId ? clone(session) : s); assertUnique(next); draft.sessions = next
    },
    listItems: async ids => clone(draft.items.filter(i => ids.includes(i.sessionId))),
    insertItems: async items => { draft.items.push(...clone(items)) },
    voidItem: async (itemId, _sessionId, by, at, reason) => {
      draft.items = draft.items.map(i => i.itemId === itemId ? { ...i, status: 'VOID', voidedBy: by, voidedAt: at, voidReason: reason } : i)
    },
    // Inventory is exercised against a real database in the integration tests.
    lockUnits: async () => undefined,
    reserveItems: async () => undefined,
    releaseItems: async () => undefined,
    releaseSession: async () => undefined,
    moveSession: async () => undefined,
    consumeSession: async () => undefined,
    updateItemPrice: async (itemId, _sessionId, unitPriceMinor, lineTotalMinor, extras) => {
      draft.items = draft.items.map(i => i.itemId === itemId ? { ...i, unitPriceMinor, lineTotalMinor, extras: clone(extras) } : i)
    },
    findEventByRequestKey: async key => clone(draft.events.find(e => e.requestKey === key) ?? null),
    insertEvent: async event => {
      if (event.requestKey && draft.events.some(e => e.requestKey === event.requestKey)) throw new Error('UNIQUE constraint failed: requestKey')
      draft.events.push(clone(event))
    }
  })
  const repository: SessionRepository = {
    transaction: async work => {
      const draft = clone(state)
      const result = await work(txOf(draft))
      // Commit: merge onto the LATEST state and re-check the unique index, as the database
      // would for two concurrent transactions that both read the table as free.
      const merged = [...state.sessions.filter(s => !draft.sessions.some(d => d.sessionId === s.sessionId)), ...draft.sessions]
      assertUnique(merged)
      state = { sessions: merged, items: draft.items, events: draft.events }

      return result
    },
    read: async work => work(txOf(clone(state)))
  }

  return { repository, state: () => state, txOf: () => txOf(state) }
}

const TABLES: FloorTableRow[] = [
  { tableId: 't1', tableName: 'Mesa 1', seats: 4, section: 'Salón', tableState: 1, layout: null },
  { tableId: 't2', tableName: 'Mesa 2', seats: 2, section: 'Salón', tableState: 1, layout: null },
  { tableId: 't3', tableName: 'Mesa 3', seats: 6, section: 'Terraza', tableState: 0, layout: null }
]
const PRICES: Record<string, { name: string; minor: string }> = {
  burger: { name: 'Hamburguesa', minor: '700000' },
  soda: { name: 'Gaseosa', minor: '350050' }
}
const actor = { id: 'waiter-1', storeId: 'store-1' }

function setup () {
  const db = memory(TABLES)
  const published: TableActivityEvent[] = []
  const catalog = {
    product: async (pId: string) => PRICES[pId] ? { pId, name: PRICES[pId].name, unitPriceMinor: PRICES[pId].minor } : null,
    extras: async (_pId: string, selections: readonly { exPid: string; quantity: number }[]) =>
      selections.map(s => ({ exPid: s.exPid, name: `Extra ${s.exPid}`, unitPriceMinor: '100000', quantity: s.quantity }))
  }
  const service = new TableSessionService('store-1', db.repository, catalog, { publish: event => { published.push(event) } })

  return { db, service, published }
}

const code = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    if (error instanceof TableSessionError) return error.code
    throw error
  }

  return 'OK'
}

describe('TableSessionService', () => {
  it('abre una cuenta: la mesa pasa a OCUPADA y publica después del commit', async () => {
    const { service, published } = setup()
    const view = await service.open({ tableId: 't1', guests: 3 }, actor)
    expect(view.session).toMatchObject({ status: 'OPEN', guests: 3, version: 1, openedBy: 'waiter-1' })
    const floor = await service.floor()
    expect(floor.find(entry => entry.table.tableId === 't1')?.status).toBe('OCCUPIED')
    expect(floor.find(entry => entry.table.tableId === 't2')?.status).toBe('AVAILABLE')
    expect(floor.find(entry => entry.table.tableId === 't3')?.status).toBe('INACTIVE')
    expect(published).toEqual([expect.objectContaining({ eventType: 'TABLE_SESSION_OPENED', tableId: 't1', version: 1, storeId: 'store-1' })])
  })

  it('dos empleados abriendo la misma mesa: solo uno gana y el otro no publica', async () => {
    const { service, published } = setup()
    const results = await Promise.all([code(service.open({ tableId: 't1' }, actor)), code(service.open({ tableId: 't1' }, actor))])
    expect(results.sort()).toEqual(['OK', 'TABLE_ALREADY_OPEN'])
    expect(published).toHaveLength(1)
  })

  it('rechaza abrir una mesa inactiva o inexistente', async () => {
    const { service } = setup()
    expect(await code(service.open({ tableId: 't3' }, actor))).toBe('TABLE_INACTIVE')
    expect(await code(service.open({ tableId: 'nope' }, actor))).toBe('TABLE_NOT_FOUND')
  })

  it('varios pedidos en una cuenta: totales exactos en unidades menores', async () => {
    const { service } = setup()
    const { session } = await service.open({ tableId: 't1' }, actor)
    const first = await service.addItems({ sessionId: session.sessionId, expectedVersion: 1, items: [{ pId: 'burger', quantity: 2, extras: [{ exPid: 'cheese', quantity: 1 }] }] }, actor)
    const second = await service.addItems({ sessionId: session.sessionId, expectedVersion: first.session.version, items: [{ pId: 'soda', quantity: 3 }] }, actor)
    // 2×7000 + 1×1000 + 3×3500.50 = 25501.50 → 2550150 minor
    expect(second.totals.consumedMinor.toString()).toBe('2550150')
    expect(second.totals.pendingMinor.toString()).toBe('2550150')
    expect(second.totals.paidMinor.toString()).toBe('0')
    expect(second.totals.orderCount).toBe(2)
    expect(second.totals.itemCount).toBe(5)
    expect(second.items.map(item => item.orderNumber)).toEqual([1, 2])
  })

  it('dos empleados modificando la misma cuenta: el segundo recibe conflicto de versión', async () => {
    const { service } = setup()
    const { session } = await service.open({ tableId: 't1' }, actor)
    await service.addItems({ sessionId: session.sessionId, expectedVersion: 1, items: [{ pId: 'burger', quantity: 1 }] }, actor)
    expect(await code(service.addItems({ sessionId: session.sessionId, expectedVersion: 1, items: [{ pId: 'soda', quantity: 1 }] }, actor)))
      .toBe('TABLE_SESSION_VERSION_CONFLICT')
  })

  it('una operación repetida (misma requestKey) se aplica una sola vez', async () => {
    const { service, published } = setup()
    const { session } = await service.open({ tableId: 't1' }, actor)
    const input = { sessionId: session.sessionId, items: [{ pId: 'burger', quantity: 1 }], requestKey: 'req-add-000001' }
    const once = await service.addItems(input, actor)
    const twice = await service.addItems(input, actor)
    expect(twice.items).toHaveLength(1)
    expect(twice.session.version).toBe(once.session.version)
    expect(published.filter(event => event.eventType === 'TABLE_ORDER_ADDED')).toHaveLength(1)
  })

  it('un fallo dentro de la transacción no deja cambios ni publica', async () => {
    const { service, published, db } = setup()
    const { session } = await service.open({ tableId: 't1' }, actor)
    expect(await code(service.addItems({ sessionId: session.sessionId, items: [{ pId: 'ghost', quantity: 1 }] }, actor))).toBe('TABLE_PRODUCT_UNAVAILABLE')
    expect(db.state().items).toHaveLength(0)
    expect(published).toHaveLength(1)
  })

  it('pedir la cuenta exige consumos; agregar después la reabre', async () => {
    const { service } = setup()
    const { session } = await service.open({ tableId: 't1' }, actor)
    expect(await code(service.requestBill({ sessionId: session.sessionId }, actor))).toBe('TABLE_SESSION_EMPTY')
    await service.addItems({ sessionId: session.sessionId, items: [{ pId: 'burger', quantity: 1 }] }, actor)
    const billed = await service.requestBill({ sessionId: session.sessionId }, actor)
    expect(billed.session.status).toBe('PAYMENT_PENDING')
    expect((await service.floor()).find(entry => entry.table.tableId === 't1')?.status).toBe('PAYMENT_PENDING')
    const added = await service.addItems({ sessionId: session.sessionId, items: [{ pId: 'soda', quantity: 1 }] }, actor)
    expect(added.session.status).toBe('OPEN')
  })

  it('no cancela una cuenta con saldo sin autorización; con autorización exige motivo', async () => {
    const { service } = setup()
    const { session } = await service.open({ tableId: 't1' }, actor)
    await service.addItems({ sessionId: session.sessionId, items: [{ pId: 'burger', quantity: 1 }] }, actor)
    expect(await code(service.cancel({ sessionId: session.sessionId }, actor, { canApprove: false }))).toBe('TABLE_SESSION_HAS_BALANCE')
    expect(await code(service.cancel({ sessionId: session.sessionId }, actor, { canApprove: true }))).toBe('TABLE_SESSION_REASON_REQUIRED')
    const cancelled = await service.cancel({ sessionId: session.sessionId, reason: 'Cliente se fue' }, actor, { canApprove: true })
    expect(cancelled.session).toMatchObject({ status: 'CANCELLED', cancelReason: 'Cliente se fue', closedBy: 'waiter-1' })
    expect((await service.floor()).find(entry => entry.table.tableId === 't1')?.status).toBe('AVAILABLE')
  })

  it('una cuenta vacía se cancela sin autorización especial', async () => {
    const { service } = setup()
    const { session } = await service.open({ tableId: 't1' }, actor)
    expect((await service.cancel({ sessionId: session.sessionId }, actor, { canApprove: false })).session.status).toBe('CANCELLED')
  })

  it('traslada una cuenta a una mesa libre y nunca a una ocupada o inactiva', async () => {
    const { service, published } = setup()
    const a = await service.open({ tableId: 't1' }, actor)
    await service.open({ tableId: 't2' }, actor)
    expect(await code(service.transfer({ sessionId: a.session.sessionId, toTableId: 't2' }, actor))).toBe('TABLE_ALREADY_OPEN')
    expect(await code(service.transfer({ sessionId: a.session.sessionId, toTableId: 't3' }, actor))).toBe('TABLE_INACTIVE')
    await service.cancel({ sessionId: (await service.floor()).find(e => e.table.tableId === 't2')!.session!.session.sessionId }, actor, { canApprove: false })
    const moved = await service.transfer({ sessionId: a.session.sessionId, toTableId: 't2' }, actor)
    expect(moved.session.tableId).toBe('t2')
    expect(published.at(-1)).toMatchObject({ eventType: 'TABLE_SESSION_TRANSFERRED', tableId: 't2' })
  })

  describe('cobro (settle dentro de la transacción de la venta)', () => {
    const prepare = async () => {
      const ctx = setup()
      const { session } = await ctx.service.open({ tableId: 't1' }, actor)
      const view = await ctx.service.addItems({ sessionId: session.sessionId, items: [{ pId: 'burger', quantity: 2, extras: [{ exPid: 'cheese', quantity: 1 }] }] }, actor)

      return { ...ctx, view }
    }
    const settleInput = (sessionId: string, overrides: Record<string, unknown> = {}) => ({
      storeId: 'store-1', sessionId, tableId: 't1', expectedVersion: null, saleId: 'sale-1', saleReference: 'SALE-1', saleTotal: '15000.00',
      lines: [{ pId: 'burger', quantity: 2, extras: [{ exPid: 'cheese', quantity: 1 }] }], actorId: 'cashier-1',
      currentPrice: async (pId: string) => PRICES[pId]?.minor ?? null, currentExtraPrice: async () => '100000', ...overrides
    })

    it('cierra la cuenta con la venta, una sola vez', async () => {
      const { db, view } = await prepare()
      const { session, events } = await TableSessionService.settle(db.txOf(), settleInput(view.session.sessionId))
      expect(session).toMatchObject({ status: 'CLOSED', saleId: 'sale-1', saleReference: 'SALE-1', settledTotal: '15000.00', closedBy: 'cashier-1' })
      expect(events.map(event => event.type)).toEqual(['TABLE_PAYMENT_REGISTERED', 'TABLE_SESSION_CLOSED'])
      // A second settlement (duplicate payment) is rejected: the tab is no longer active.
      expect(await code(TableSessionService.settle(db.txOf(), settleInput(view.session.sessionId, { saleId: 'sale-2' })))).toBe('TABLE_SESSION_NOT_ACTIVE')
    })

    it('rechaza una venta que no coincide con los consumos', async () => {
      const { db, view } = await prepare()
      expect(await code(TableSessionService.settle(db.txOf(), settleInput(view.session.sessionId, {
        lines: [{ pId: 'burger', quantity: 1, extras: [] }]
      })))).toBe('TABLE_SESSION_LINES_MISMATCH')
    })

    it('acepta líneas agrupadas de otra forma si las cantidades coinciden', async () => {
      const { db, view } = await prepare()
      const { session } = await TableSessionService.settle(db.txOf(), settleInput(view.session.sessionId, {
        lines: [{ pId: 'burger', quantity: 1, extras: [{ exPid: 'cheese', quantity: 1 }] }, { pId: 'burger', quantity: 1, extras: [] }]
      }))
      expect(session.status).toBe('CLOSED')
    })

    it('rechaza si el precio de catálogo cambió (conserva el precio histórico mostrado)', async () => {
      const { db, view } = await prepare()
      expect(await code(TableSessionService.settle(db.txOf(), settleInput(view.session.sessionId, {
        currentPrice: async () => '800000'
      })))).toBe('TABLE_SESSION_PRICES_CHANGED')
    })

    it('rechaza si cambió el precio de un extra', async () => {
      const { db, view } = await prepare()
      expect(await code(TableSessionService.settle(db.txOf(), settleInput(view.session.sessionId, {
        currentExtraPrice: async () => '150000'
      })))).toBe('TABLE_SESSION_PRICES_CHANGED')
    })

    it('rechaza otra mesa o una versión antigua', async () => {
      const { db, view } = await prepare()
      expect(await code(TableSessionService.settle(db.txOf(), settleInput(view.session.sessionId, { tableId: 't2' })))).toBe('TABLE_SESSION_TABLE_MISMATCH')
      expect(await code(TableSessionService.settle(db.txOf(), settleInput(view.session.sessionId, { expectedVersion: 1 })))).toBe('TABLE_SESSION_VERSION_CONFLICT')
    })
  })

  it('una requestKey reutilizada para otra operación no devuelve otro resultado', async () => {
    const { service } = setup()
    const { session } = await service.open({ tableId: 't1', requestKey: 'req-shared-0001' }, actor)
    expect(await code(service.addItems({ sessionId: session.sessionId, items: [{ pId: 'burger', quantity: 1 }], requestKey: 'req-shared-0001' }, actor)))
      .toBe('TABLE_SESSION_REQUEST_REUSED')
  })

  it('actualizar precios lleva la cuenta al precio vigente y queda auditado', async () => {
    const { service, db } = setup()
    const { session } = await service.open({ tableId: 't1' }, actor)
    await service.addItems({ sessionId: session.sessionId, items: [{ pId: 'burger', quantity: 2 }] }, actor)
    PRICES.burger.minor = '800000'
    try {
      const view = await service.reprice({ sessionId: session.sessionId }, actor)
      expect(view.totals.consumedMinor.toString()).toBe('1600000')
      expect(db.state().events.at(-1)).toMatchObject({ type: 'TABLE_SESSION_UPDATED', payload: { repriced: true, previousTotalMinor: '1400000', totalMinor: '1600000' } })
    } finally {
      PRICES.burger.minor = '700000'
    }
  })
})
