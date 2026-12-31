import { handlesTab } from '@shared/infrastructure/authorization/visibility-scope'

import type { TableSession, TableSessionItem } from '../domain/table-session'
import { TableSessionError } from '../domain/table-session'
import type {
 FloorTableRow, SessionEventRecord, SessionRepository, SessionTx, TableActivityEvent, TableLink
} from './table-sessions.ports'
import { TableSessionService } from './table-sessions.service'

/**
 * In-memory repository with the same guarantees as the SQL one:
 * transactions roll back on error and the "one active session per table"
 * unique index is enforced on insert/update.
 */
function memory (tables: FloorTableRow[]) {
  let state = {
    sessions: [] as TableSession[],
    items: [] as TableSessionItem[],
    events: [] as SessionEventRecord[],
    links: [] as Array<TableLink & { unlinkedAt: string | null }>,
    // Reservations moved with their lines (itemId → { sessionId, tableId }): no stock change.
    moved: [] as Array<{ itemIds: string[], fromSessionId: string, sessionId: string, tableId: string }>
  }
  const assertOneGroup = (links: typeof state.links) => {
    const active = links.filter(l => l.unlinkedAt === null).map(l => l.tableId)

    if (new Set(active).size !== active.length) throw new Error('UNIQUE constraint failed: table_session_tables.tableId')
  }
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
  const assertUnique = (sessions: TableSession[]) => {
    const active = sessions.filter(s => s.status === 'OPEN' || s.status === 'PAYMENT_PENDING').map(s => s.tableId)

    if (new Set(active).size !== active.length) throw new Error('UNIQUE constraint failed: table_sessions.tableId')
  }
  const charging = new Set<string>()
  const txOf = (draft: typeof state): SessionTx => ({
    findTable: async id => tables.find(t => t.tableId === id) ?? null,
    lockTable: async () => undefined,
    listTables: async () => tables,
    lockSession: async id => clone(draft.sessions.find(s => s.sessionId === id) ?? null),
    isBeingCharged: async id => charging.has(id),
    findSession: async id => clone(draft.sessions.find(s => s.sessionId === id) ?? null),
    findActiveByTable: async id => clone(draft.sessions.find(s => s.tableId === id && (s.status === 'OPEN' || s.status === 'PAYMENT_PENDING')) ?? null),
    lockClient: async () => true,
    listActiveSessions: async () => clone(draft.sessions.filter(s => s.status === 'OPEN' || s.status === 'PAYMENT_PENDING')),
    listHistory: async (id, limit, handler) => clone(draft.sessions.filter(s => (!id || s.tableId === id) && (!handler || handlesTab(s, handler))).slice(0, limit)),
    insertSession: async session => { const next = [...draft.sessions, clone(session)]

 assertUnique(next); draft.sessions = next },
    updateSession: async session => {
      const next = draft.sessions.map(s => s.sessionId === session.sessionId ? clone(session) : s)

 assertUnique(next); draft.sessions = next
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
    touchSession: async () => undefined,
    consumeSession: async () => undefined,
    findActiveLink: async id => clone(draft.links.find(l => l.tableId === id && l.unlinkedAt === null) ?? null),
    linksAvailable: async () => true,
    listLinks: async ids => clone(draft.links.filter(l => ids.includes(l.sessionId) && l.unlinkedAt === null)),
    insertLink: async link => { const next = [...draft.links, { ...clone(link), unlinkedAt: null }]

 assertOneGroup(next); draft.links = next },
    closeLinks: async (sessionId, at, tableId) => {
      draft.links = draft.links.map(l => l.sessionId === sessionId && l.unlinkedAt === null && (!tableId || l.tableId === tableId) ? { ...l, unlinkedAt: at } : l)
    },
    moveLinks: async (from, to) => { draft.links = draft.links.map(l => l.sessionId === from && l.unlinkedAt === null ? { ...l, sessionId: to } : l) },
    moveItems: async (itemIds, from, to, orderMap) => {
      draft.items = draft.items.map(i => i.sessionId === from && itemIds.includes(i.itemId)
        ? { ...i, sessionId: to, orderNumber: orderMap.get(i.orderNumber) ?? i.orderNumber }
        : i)
    },
    moveReservations: async (itemIds, fromSessionId, sessionId, tableId) => { draft.moved.push({ itemIds: [...itemIds], fromSessionId, sessionId, tableId }) },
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
      const links = [...state.links.filter(l => !draft.links.some(d => d.linkId === l.linkId)), ...draft.links]

      assertOneGroup(links)
      state = { sessions: merged, items: draft.items, events: draft.events, links, moved: draft.moved }

      return result
    },
    read: async work => work(txOf(clone(state)))
  }

  return { repository, charging, state: () => state, txOf: () => txOf(state) }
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

  it('mientras el cliente paga con QR la cuenta no cambia, ni desde ella ni desde otra que la toque', async () => {
    const { db, service, published } = setup()
    const paying = await service.open({ tableId: 't1' }, actor)
    const other = await service.open({ tableId: 't2' }, actor)

    await service.addItems({ sessionId: paying.session.sessionId, items: [{ pId: 'burger', quantity: 1 }] }, actor)
    await service.addItems({ sessionId: other.session.sessionId, items: [{ pId: 'burger', quantity: 1 }] }, actor)
    db.charging.add(paying.session.sessionId)
    const before = [JSON.stringify(db.state()), published.length]
    const itemIds = db.state().items.filter(item => item.sessionId === other.session.sessionId).map(item => item.itemId)

    for (const change of [
      () => service.addItems({ sessionId: paying.session.sessionId, items: [{ pId: 'burger', quantity: 1 }] }, actor),
      () => service.cancel({ sessionId: paying.session.sessionId, reason: 'Se fueron' }, actor, { canApprove: true }),
      () => service.moveItems({ sessionId: other.session.sessionId, itemIds, toTableId: 't1' }, actor),
      () => service.joinTables({ sessionId: other.session.sessionId, tableIds: ['t1'] }, actor)
    ]) await expect(change()).rejects.toMatchObject({ code: 'TABLE_SESSION_CHARGING' })
    expect([JSON.stringify(db.state()), published.length]).toEqual(before)
    db.charging.clear()
    await service.addItems({ sessionId: paying.session.sessionId, items: [{ pId: 'burger', quantity: 1 }] }, actor)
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

  it('una requestKey reutilizada por OTRO usuario no devuelve su resultado (REQUEST_CONFLICT)', async () => {
    const { service } = setup()
    const { session } = await service.open({ tableId: 't1' }, actor)

    await service.update({ sessionId: session.sessionId, guests: 3, requestKey: 'req-actor-0001' }, actor)
    expect(await code(service.update({ sessionId: session.sessionId, guests: 3, requestKey: 'req-actor-0001' }, { id: 'waiter-2', storeId: 'store-1' })))
      .toBe('TABLE_SESSION_REQUEST_CONFLICT')
    // El mismo usuario sí recupera su resultado (idempotencia intacta).
    expect((await service.update({ sessionId: session.sessionId, guests: 3, requestKey: 'req-actor-0001' }, actor)).session.guests).toBe(3)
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

describe('TableSessionService — unificar mesas y separar', () => {
  const GROUP_TABLES: FloorTableRow[] = [
    ...TABLES,
    { tableId: 't4', tableName: 'Mesa 4', seats: 4, section: 'Salón', tableState: 1, layout: null },
    { tableId: 't5', tableName: 'Mesa 5', seats: 4, section: 'Salón', tableState: 1, layout: null }
  ]
  const setupGroup = () => {
    const db = memory(GROUP_TABLES)
    const published: TableActivityEvent[] = []
    const catalog = {
      product: async (pId: string) => PRICES[pId] ? { pId, name: PRICES[pId].name, unitPriceMinor: PRICES[pId].minor } : null,
      extras: async () => []
    }
    const service = new TableSessionService('store-1', db.repository, catalog, { publish: event => { published.push(event) } })

    return { db, service, published }
  }
  const openWith = async (service: TableSessionService, tableId: string, orders: Array<Array<{ pId: string, quantity: number }>>, who = actor, guests: number | null = null) => {
    let view = await service.open({ tableId, guests }, who)

    for (const items of orders) view = await service.addItems({ sessionId: view.session.sessionId, expectedVersion: view.session.version, items }, who)

    return view
  }

  it('agrupa una mesa libre: queda ocupada por la cuenta y no se puede abrir ni recibir traslados', async () => {
    const { service, published } = setupGroup()
    const host = await openWith(service, 't1', [[{ pId: 'burger', quantity: 1 }]])
    const view = await service.joinTables({ sessionId: host.session.sessionId, expectedVersion: host.session.version, tableIds: ['t4'] }, actor)

    expect(view.session.version).toBe(host.session.version + 1)
    const floor = await service.floor()
    const t4 = floor.find(entry => entry.table.tableId === 't4')!

    expect(t4).toMatchObject({ status: 'OCCUPIED', linkedTo: { tableId: 't1', tableName: 'Mesa 1' } })
    expect(t4.session?.session.sessionId).toBe(host.session.sessionId)
    expect(floor.find(entry => entry.table.tableId === 't1')?.session?.tables).toEqual([{ tableId: 't1', tableName: 'Mesa 1' }, { tableId: 't4', tableName: 'Mesa 4' }])
    expect(await code(service.open({ tableId: 't4' }, actor))).toBe('TABLE_LINKED')
    const other = await service.open({ tableId: 't5' }, actor)

    expect(await code(service.transfer({ sessionId: other.session.sessionId, toTableId: 't4' }, actor))).toBe('TABLE_LINKED')
    // Realtime: the host table and the joined one.
    expect(published.filter(e => e.eventType === 'TABLE_LINKED').map(e => e.tableId).sort()).toEqual(['t1', 't4'])
  })

  it('une dos cuentas: líneas renumeradas, reservas movidas, origen MERGED y su mesa vinculada', async () => {
    const { service, db } = setupGroup()
    const host = await openWith(service, 't1', [[{ pId: 'burger', quantity: 2 }]], actor, 2)
    const guest = await openWith(service, 't2', [[{ pId: 'soda', quantity: 1 }], [{ pId: 'burger', quantity: 1 }]], actor, 3)

    await service.update({ sessionId: guest.session.sessionId, expectedVersion: guest.session.version, clientId: 'client-b' }, actor)
    const before = await service.get(guest.session.sessionId)
    const view = await service.joinTables({
      sessionId: host.session.sessionId,
      expectedVersion: host.session.version,
      tableIds: ['t2'],
      expectedVersions: { [guest.session.sessionId]: before!.session.version }
    }, actor)

    expect(view.items.filter(i => i.status === 'ACTIVE').map(i => [i.pId, i.orderNumber])).toEqual([['burger', 1], ['soda', 2], ['burger', 3]])
    expect(view.session).toMatchObject({ guests: 5, clientId: null, nextOrderNumber: 4, status: 'OPEN' })
    expect(view.totals.consumedMinor).toBe(BigInt(700000 * 2 + 350050 + 700000))
    const merged = db.state().sessions.find(s => s.sessionId === guest.session.sessionId)!

    expect(merged).toMatchObject({ status: 'MERGED', mergedIntoSessionId: host.session.sessionId })
    // Reservations follow their lines to the host tab/table (no release, no new reservation).
    expect(db.state().moved).toEqual([{ itemIds: before!.items.map(i => i.itemId), fromSessionId: guest.session.sessionId, sessionId: host.session.sessionId, tableId: 't1' }])
    // Audit: the lines that came from the merged tab and their renumbered orders (old → new).
    const origin = { sessionId: guest.session.sessionId, tableId: 't2', itemIds: before!.items.map(i => i.itemId), orderMap: { 1: 2, 2: 3 } }
    const mergedEvents = db.state().events.filter(e => e.type === 'TABLE_SESSIONS_MERGED')

    expect(mergedEvents.find(e => e.sessionId === guest.session.sessionId)?.payload).toMatchObject({ itemIds: origin.itemIds, orderMap: origin.orderMap })
    expect(mergedEvents.find(e => e.sessionId === host.session.sessionId)?.payload.origins).toEqual([origin])
    const floor = await service.floor()

    expect(floor.find(e => e.table.tableId === 't2')).toMatchObject({ status: 'OCCUPIED', linkedTo: { tableId: 't1' } })
  })

  it('una cuenta "Por cobrar" que recibe líneas vuelve a Abierta (la precuenta ya no vale)', async () => {
    const { service } = setupGroup()
    const host = await openWith(service, 't1', [[{ pId: 'burger', quantity: 1 }]])
    const billed = await service.requestBill({ sessionId: host.session.sessionId, expectedVersion: host.session.version }, actor)

    expect(billed.session.status).toBe('PAYMENT_PENDING')
    await openWith(service, 't2', [[{ pId: 'soda', quantity: 1 }]])
    const view = await service.joinTables({ sessionId: host.session.sessionId, expectedVersion: billed.session.version, tableIds: ['t2'] }, actor)

    expect(view.session.status).toBe('OPEN')
    // Only free tables joined: nothing changes in the bill.
    const again = await service.requestBill({ sessionId: host.session.sessionId, expectedVersion: view.session.version }, actor)
    const linked = await service.joinTables({ sessionId: host.session.sessionId, expectedVersion: again.session.version, tableIds: ['t4'] }, actor)

    expect(linked.session.status).toBe('PAYMENT_PENDING')
  })

  it('rechaza unir sin cambiar nada: versión vieja, cuenta ajena (OWN), mesa propia, inactiva o en otro grupo', async () => {
    const { service, db } = setupGroup()
    const host = await openWith(service, 't1', [[{ pId: 'burger', quantity: 1 }]])
    const guest = await openWith(service, 't2', [[{ pId: 'soda', quantity: 1 }]], { id: 'waiter-2', storeId: 'store-1' })
    const snapshot = JSON.stringify(db.state().sessions)
    const join = (tableIds: string[], extra: Record<string, unknown> = {}, who: typeof actor & { scope?: 'ALL' | 'OWN' } = actor) =>
      code(service.joinTables({ sessionId: host.session.sessionId, expectedVersion: host.session.version, tableIds, ...extra }, who))

    expect(await join(['t2'], { expectedVersions: { [guest.session.sessionId]: 1 } })).toBe('TABLE_SESSION_VERSION_CONFLICT')
    expect(await join(['t2'], {}, { ...actor, scope: 'OWN' })).toBe('TABLE_SESSION_FORBIDDEN')
    expect(await join(['t1'])).toBe('TABLE_GROUP_INVALID')
    expect(await join(['t3'])).toBe('TABLE_INACTIVE')
    expect(await join([])).toBe('TABLE_SESSION_INVALID_INPUT')
    expect(JSON.stringify(db.state().sessions)).toBe(snapshot)
    const other = await service.open({ tableId: 't5' }, actor)

    await service.joinTables({ sessionId: other.session.sessionId, expectedVersion: other.session.version, tableIds: ['t4'] }, actor)
    expect(await join(['t4'])).toBe('TABLE_LINKED')
  })

  it('misma requestKey: la unión se aplica una vez', async () => {
    const { service, db } = setupGroup()
    const host = await openWith(service, 't1', [[{ pId: 'burger', quantity: 1 }]])
    const input = { sessionId: host.session.sessionId, expectedVersion: host.session.version, tableIds: ['t4'], requestKey: 'join-req-0001' }

    await service.joinTables(input, actor)
    const replay = await service.joinTables(input, actor)

    expect(replay.session.version).toBe(host.session.version + 1)
    expect(db.state().links.filter(l => l.unlinkedAt === null)).toHaveLength(1)
  })

  it('cancelar o cobrar la cuenta libera todas las mesas del grupo', async () => {
    const { service, db } = setupGroup()
    const host = await service.open({ tableId: 't1' }, actor)
    const joined = await service.joinTables({ sessionId: host.session.sessionId, expectedVersion: 1, tableIds: ['t4', 't5'] }, actor)

    await service.cancel({ sessionId: host.session.sessionId, expectedVersion: joined.session.version }, actor, { canApprove: false })
    const floor = await service.floor()

    expect(['t1', 't4', 't5'].map(id => floor.find(e => e.table.tableId === id)?.status)).toEqual(['AVAILABLE', 'AVAILABLE', 'AVAILABLE'])

    const tab = await openWith(service, 't1', [[{ pId: 'burger', quantity: 1 }]])
    const grouped = await service.joinTables({ sessionId: tab.session.sessionId, expectedVersion: tab.session.version, tableIds: ['t4'] }, actor)
    const { events } = await TableSessionService.settle(db.txOf(), {
      storeId: 'store-1', sessionId: tab.session.sessionId, tableId: 't1', expectedVersion: grouped.session.version,
      saleId: 'sale-1', saleReference: 'V-1', saleTotal: '7000', lines: [{ pId: 'burger', quantity: 1, extras: [] }], actorId: 'cashier',
      currentPrice: async pId => PRICES[pId].minor, currentExtraPrice: async () => null
    })

    expect(events.map(e => [e.type, e.tableId])).toEqual([['TABLE_PAYMENT_REGISTERED', 't1'], ['TABLE_SESSION_CLOSED', 't1'], ['TABLE_UNLINKED', 't4']])
    expect(db.state().links.filter(l => l.unlinkedAt === null)).toHaveLength(0)
  })

  it('desvincula una mesa del grupo; la principal no', async () => {
    const { service } = setupGroup()
    const host = await service.open({ tableId: 't1' }, actor)
    const joined = await service.joinTables({ sessionId: host.session.sessionId, expectedVersion: 1, tableIds: ['t4'] }, actor)

    expect(await code(service.unlinkTable({ sessionId: host.session.sessionId, expectedVersion: joined.session.version, tableId: 't1' }, actor))).toBe('TABLE_GROUP_INVALID')
    expect(await code(service.unlinkTable({ sessionId: host.session.sessionId, expectedVersion: joined.session.version, tableId: 't5' }, actor))).toBe('TABLE_GROUP_INVALID')
    await service.unlinkTable({ sessionId: host.session.sessionId, expectedVersion: joined.session.version, tableId: 't4' }, actor)
    expect((await service.floor()).find(e => e.table.tableId === 't4')).toMatchObject({ status: 'AVAILABLE', linkedTo: null })
  })

  it('separa líneas: a una mesa libre abre una cuenta nueva; a una ocupada se suman al final', async () => {
    const { service, db } = setupGroup()
    const tab = await openWith(service, 't1', [[{ pId: 'burger', quantity: 1 }, { pId: 'soda', quantity: 2 }]])
    const soda = tab.items.find(i => i.pId === 'soda')!
    const after = await service.moveItems({ sessionId: tab.session.sessionId, expectedVersion: tab.session.version, itemIds: [soda.itemId], toTableId: 't4' }, actor)

    expect(after.items.filter(i => i.status === 'ACTIVE').map(i => i.pId)).toEqual(['burger'])
    const created = db.state().sessions.find(s => s.tableId === 't4' && s.status === 'OPEN')!

    expect(created).toMatchObject({ assignedTo: 'waiter-1', nextOrderNumber: 2 })
    expect(db.state().items.filter(i => i.sessionId === created.sessionId).map(i => [i.pId, i.orderNumber])).toEqual([['soda', 1]])
    expect(db.state().moved.at(-1)).toEqual({ itemIds: [soda.itemId], fromSessionId: tab.session.sessionId, sessionId: created.sessionId, tableId: 't4' })

    const busy = await openWith(service, 't2', [[{ pId: 'soda', quantity: 1 }]])
    const burger = after.items.find(i => i.pId === 'burger')!

    await service.moveItems({ sessionId: tab.session.sessionId, expectedVersion: after.session.version, itemIds: [burger.itemId], toTableId: 't2' }, actor)
    expect(db.state().items.filter(i => i.sessionId === busy.session.sessionId).sort((a, b) => a.orderNumber - b.orderNumber).map(i => [i.pId, i.orderNumber])).toEqual([['soda', 1], ['burger', 2]])
  })

  it('venta nueva bloqueada: separar a una mesa libre se rechaza sin cambiar nada; a una con cuenta (propia o de grupo) se permite', async () => {
    const { service, db } = setupGroup()
    const blocked = 'Tu suscripción venció'
    const tab = await openWith(service, 't1', [[{ pId: 'burger', quantity: 1 }, { pId: 'soda', quantity: 2 }]])
    const host = await service.open({ tableId: 't2' }, actor)
    const [first, second] = tab.items
    const move = (itemId: string, toTableId: string) => service.moveItems({ sessionId: tab.session.sessionId, itemIds: [itemId], toTableId }, actor, blocked)
    const snapshot = JSON.stringify(db.state())

    await expect(move(first.itemId, 't4')).rejects.toMatchObject({ code: 'LICENSE_REQUIRED', message: blocked })
    expect(JSON.stringify(db.state())).toBe(snapshot)
    await move(first.itemId, 't2')
    await service.joinTables({ sessionId: host.session.sessionId, tableIds: ['t4'] }, actor)
    await move(second.itemId, 't4')
    expect(db.state().items.filter(i => i.sessionId === host.session.sessionId)).toHaveLength(2)
  })

  it('separar rechaza líneas no activas, la propia mesa o una inactiva', async () => {
    const { service } = setupGroup()
    const tab = await openWith(service, 't1', [[{ pId: 'burger', quantity: 1 }]])
    const line = tab.items[0]
    const move = (itemIds: string[], toTableId: string) =>
      code(service.moveItems({ sessionId: tab.session.sessionId, expectedVersion: tab.session.version, itemIds, toTableId }, actor))

    expect(await move(['nope'], 't4')).toBe('TABLE_ITEMS_INVALID')
    expect(await move([line.itemId], 't1')).toBe('TABLE_ITEMS_INVALID')
    expect(await move([line.itemId], 't3')).toBe('TABLE_INACTIVE')
  })

  /** Service whose transactions see `sessionId` already moved to t5 once locked (a concurrent transfer committed first), recording the lock order. */
  const racing = (db: ReturnType<typeof memory>, sessionId: string | null, locks: string[] = []) => new TableSessionService('store-1', {
    ...db.repository,
    transaction: <T>(work: (tx: SessionTx) => Promise<T>) => db.repository.transaction(tx => work({
      ...tx,
      lockTable: async id => { locks.push(`table:${id}`); await tx.lockTable(id) },
      lockSession: async id => {
        locks.push(`session:${id}`)
        const session = await tx.lockSession(id)

        return session && id === sessionId ? { ...session, tableId: 't5' } : session
      }
    }))
  }, { product: async (pId: string) => ({ pId, name: PRICES[pId].name, unitPriceMinor: PRICES[pId].minor }), extras: async () => [] }, { publish: () => undefined })

  it('revalida bajo lock: si un traslado concurrente movió una cuenta, unir, separar o trasladar fallan sin cambiar nada', async () => {
    const { service, db } = setupGroup()
    const host = await openWith(service, 't1', [[{ pId: 'burger', quantity: 1 }]])
    const guest = await openWith(service, 't2', [[{ pId: 'soda', quantity: 1 }]])
    const snapshot = JSON.stringify(db.state())
    const hostId = host.session.sessionId
    const join = (moved: string) => code(racing(db, moved).joinTables({ sessionId: hostId, expectedVersion: host.session.version, tableIds: ['t2'] }, actor))
    const move = (moved: string, toTableId: string) =>
      code(racing(db, moved).moveItems({ sessionId: hostId, expectedVersion: host.session.version, itemIds: [host.items[0].itemId], toTableId }, actor))

    expect(await join(guest.session.sessionId)).toBe('TABLE_SESSION_VERSION_CONFLICT')
    expect(await join(hostId)).toBe('TABLE_SESSION_VERSION_CONFLICT')
    expect(await move(hostId, 't4')).toBe('TABLE_SESSION_VERSION_CONFLICT')
    expect(await move(guest.session.sessionId, 't2')).toBe('TABLE_SESSION_VERSION_CONFLICT')
    expect(await code(racing(db, hostId).transfer({ sessionId: hostId, expectedVersion: host.session.version, toTableId: 't4' }, actor))).toBe('TABLE_SESSION_VERSION_CONFLICT')
    expect(JSON.stringify(db.state())).toBe(snapshot)
  })

  it('trasladar bloquea las mesas en orden estable y luego la cuenta (mismo orden que unir/separar: sin deadlock)', async () => {
    const { service, db } = setupGroup()
    const tab = await service.open({ tableId: 't2' }, actor)
    const locks: string[] = []
    const view = await racing(db, null, locks).transfer({ sessionId: tab.session.sessionId, expectedVersion: tab.session.version, toTableId: 't1' }, actor)

    expect(view.session.tableId).toBe('t1')
    expect(locks).toEqual(['table:t1', 'table:t2', `session:${tab.session.sessionId}`])
  })

  it('separar hacia una mesa unida bloquea también la mesa principal del grupo antes de las cuentas, y revalida el grupo', async () => {
    const { service, db } = setupGroup()
    const host = await service.open({ tableId: 't1' }, actor)
    const joined = await service.joinTables({ sessionId: host.session.sessionId, expectedVersion: 1, tableIds: ['t4'] }, actor)
    const tab = await openWith(service, 't2', [[{ pId: 'soda', quantity: 1 }]])
    const move = { sessionId: tab.session.sessionId, expectedVersion: tab.session.version, itemIds: [tab.items[0].itemId], toTableId: 't4' }
    // The group's tab is moved off its main table under the lock: rejected, nothing changes.
    const snapshot = JSON.stringify(db.state())

    expect(await code(racing(db, host.session.sessionId).moveItems(move, actor))).toBe('TABLE_SESSION_VERSION_CONFLICT')
    expect(JSON.stringify(db.state())).toBe(snapshot)
    const locks: string[] = []

    await racing(db, null, locks).moveItems(move, actor)
    expect(locks).toEqual(['table:t1', 'table:t2', 'table:t4', `session:${tab.session.sessionId}`, `session:${host.session.sessionId}`])
    expect((await service.get(host.session.sessionId))!.session.version).toBe(joined.session.version + 1)
  })

  it('una cuenta unida (MERGED) explica que se unió a otra mesa', async () => {
    const { service } = setupGroup()
    const host = await service.open({ tableId: 't1' }, actor)
    const guest = await service.open({ tableId: 't2' }, actor)

    await service.joinTables({ sessionId: host.session.sessionId, expectedVersion: 1, tableIds: ['t2'] }, actor)
    await expect(service.addItems({ sessionId: guest.session.sessionId, expectedVersion: guest.session.version, items: [{ pId: 'soda', quantity: 1 }] }, actor))
      .rejects.toMatchObject({ code: 'TABLE_SESSION_NOT_ACTIVE', message: 'Esta cuenta se unió a otra mesa. Recarga el salón.' })
  })

  it('separar a una mesa libre: la cuenta nueva la atiende quien atendía la origen (o quien la abrió), no quien mueve', async () => {
    const { service, db } = setupGroup()
    const tab = await openWith(service, 't1', [[{ pId: 'burger', quantity: 1 }, { pId: 'soda', quantity: 1 }]])

    db.state().sessions.find(s => s.sessionId === tab.session.sessionId)!.assignedTo = 'system'
    const soda = tab.items.find(i => i.pId === 'soda')!

    await service.moveItems({ sessionId: tab.session.sessionId, expectedVersion: tab.session.version, itemIds: [soda.itemId], toTableId: 't4' }, { id: 'waiter-2', storeId: 'store-1' })
    expect(db.state().sessions.find(s => s.tableId === 't4' && s.status === 'OPEN')).toMatchObject({ assignedTo: 'waiter-1', openedBy: 'waiter-2' })
  })
})

describe('TableSessionService.consume · apertura de la cuenta (gracia de la licencia)', () => {
  it('devuelve cuándo se abrió la cuenta que se cobra', async () => {
    const { db, service } = setup()
    const view = await service.open({ tableId: 't1' }, actor)
    const draft = db.state()

    draft.sessions[0].updatedAt = '2099-01-01T00:00:00.000Z'
    await expect(TableSessionService.consume(db.txOf(), { sessionId: view.session.sessionId, tableId: 't1' }))
      .resolves.toEqual({ openedAt: view.session.openedAt })
  })
})
