/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Inventory reservations against a real SQLite tenant built by the real migrations:
 * table orders commit stock, every channel sells only what is available, a charged
 * tab consumes its own commitment (no double decrement) and the outbox is written
 * in the same transaction.
 */
const STORE = 'inventory-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

const T1 = '11111111-1111-4111-8111-111111111111'
const T2 = '22222222-2222-4222-8222-222222222222'
const T3 = '33333333-3333-4333-8333-333333333333'

describe('Reservas de inventario — integración SQLite', () => {
  let TableSessionService: typeof import('../../tables/application/table-sessions.service').TableSessionService
  let SequelizeTableSessionRepository: typeof import('../../tables/infrastructure/repositories/sequelize-table-session.repository').SequelizeTableSessionRepository
  let TableSessionError: typeof import('../../tables/domain/table-session').TableSessionError
  let StockServicesTenantFactory: typeof import('../main/factories/stock.factory').StockServicesTenantFactory
  let InsufficientStockError: typeof import('../domain/errors/errors').InsufficientStockError
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const sql = async <T = Record<string, unknown>>(query: string, replacements: Record<string, unknown> = {}) =>
    await sandbox.db.connect().query(query, { type: 'SELECT', replacements }) as T[]
  const exec = async (query: string, replacements: Record<string, unknown> = {}) => { await sandbox.db.connect().query(query, { replacements }) }
  const catalog = {
    product: async (pId: string) => ({ pId, name: pId, unitPriceMinor: '100000' }),
    extras: async (_pId: string, selections: readonly { exPid: string; quantity: number }[]) =>
      selections.map(selection => ({ exPid: selection.exPid, name: selection.exPid, unitPriceMinor: '10000', quantity: selection.quantity }))
  }
  const actor = { id: 'waiter-1', storeId: STORE }
  const service = () => new TableSessionService(STORE, new SequelizeTableSessionRepository(STORE), catalog, { publish: () => undefined })
  const code = async (promise: Promise<unknown>) => {
    try { await promise } catch (error) {
      if (error instanceof TableSessionError) return error.code
      if (error instanceof InsufficientStockError) return 'INSUFFICIENT_STOCK'
      throw error
    }

    return 'OK'
  }
  const stockOf = async (pId: string) => Number((await sql<{ stock: number }>(`SELECT "stock" FROM ${table('product_models')} WHERE "pId"=:pId`, { pId }))[0].stock)
  const reservedOf = async (unitId: string) => Number((await sql<{ r: number | null }>(
    `SELECT SUM("quantity"-"consumedQty"-"releasedQty") AS "r" FROM ${table('inventory_reservations')} WHERE "unitId"=:unitId AND "status"='ACTIVE'`, { unitId }))[0].r ?? 0)
  const setStock = (pId: string, stock: number) => exec(`UPDATE ${table('product_models')} SET "stock"=:stock WHERE "pId"=:pId`, { pId, stock })
  /** Direct POS sale of `quantity` units (the same StockService every sale uses). */
  const directSale = (pId: string, quantity: number) =>
    sandbox.db.connect().transaction(tx => StockServicesTenantFactory(STORE, undefined as never).decrement(pId, quantity, STORE, tx))
  const openWith = async (tableId: string, pId: string, quantity: number, extras: Array<{ exPid: string; quantity: number }> = []) => {
    const { session } = await service().open({ tableId }, actor)
    const view = await service().addItems({ sessionId: session.sessionId, items: [{ pId, quantity, extras }] }, actor)

    return view
  }
  const cancelAll = async () => {
    for (const entry of await service().floor()) {
      if (entry.session) await service().cancel({ sessionId: entry.session.session.sessionId, reason: 'reset' }, actor, { canApprove: true })
    }
  }

  beforeAll(async () => {
    await sandbox.setup()
    ;({ TableSessionService } = await import('../../tables/application/table-sessions.service'))
    ;({ SequelizeTableSessionRepository } = await import('../../tables/infrastructure/repositories/sequelize-table-session.repository'))
    ;({ TableSessionError } = await import('../../tables/domain/table-session'))
    ;({ StockServicesTenantFactory } = await import('../main/factories/stock.factory'))
    ;({ InsufficientStockError } = await import('../domain/errors/errors'))
    const { models } = await import('@shared/infrastructure/db/sequelize/orm/models')

    for (const [pId, stock, manageStock] of [['combo', 12, true], ['coffee', 0, false]] as const) {
      await models.Product.schema(sandbox.db.tenant).create({ pId, pName: pId, pCode: pId, pState: 1, sTateLogistic: 1, ProPrice: 1000, stock, manageStock } as never)
    }
    await models.ProductExtra.schema(sandbox.db.tenant).create({ exPid: 'cheese', pId: 'combo', idStore: STORE, extraName: 'Queso', extraPrice: 100, exState: 1, stock: 3, manageStock: true } as never)
    const now = new Date().toISOString()

    for (const [tableId, name] of [[T1, 'Mesa 1'], [T2, 'Mesa 2'], [T3, 'Mesa 3']] as const) {
      await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt")
        VALUES (:tableId,:name,4,'Salón',1,:now,:now)`, { tableId, name, now })
    }
  })
  afterAll(() => sandbox.teardown())
  afterEach(async () => { await cancelAll(); await setStock('combo', 12) })

  it('stock 12, mesa con 7: venta directa de 6 se rechaza y de 5 se permite', async () => {
    await openWith(T1, 'combo', 7)
    expect(await reservedOf('combo')).toBe(7)
    expect(await code(directSale('combo', 6))).toBe('INSUFFICIENT_STOCK')
    expect(await stockOf('combo')).toBe(12)
    expect(await code(directSale('combo', 5))).toBe('OK')
    expect(await stockOf('combo')).toBe(7)
  })

  it('escenario de la spec: 12 / mesa 7 / venta 6 rechazada / venta 3 / la mesa paga sus 7 → quedan 2', async () => {
    const tab = await openWith(T1, 'combo', 7)

    expect(await code(directSale('combo', 6))).toBe('INSUFFICIENT_STOCK')
    expect(await code(directSale('combo', 3))).toBe('OK')
    expect([await stockOf('combo'), await reservedOf('combo')]).toEqual([9, 7])
    // Disponible 2 y otra venta de 3 tampoco pasa: las 7 de la mesa siguen protegidas.
    expect(await code(directSale('combo', 3))).toBe('INSUFFICIENT_STOCK')
    const repository = new SequelizeTableSessionRepository(STORE)

    await sandbox.db.connect().transaction(async tx => {
      await TableSessionService.consume(repository.bind(tx), { sessionId: tab.session.sessionId, tableId: T1 })
      await StockServicesTenantFactory(STORE, undefined as never).decrement('combo', 7, STORE, tx)
    })
    expect([await stockOf('combo'), await reservedOf('combo')]).toEqual([2, 0])
  })

  it('el error de venta directa trae el desglose para la UI', async () => {
    await openWith(T1, 'combo', 7)
    await expect(directSale('combo', 6)).rejects.toMatchObject({ payload: { pId: 'combo', requested: 6, available: 5, onHand: 12, reserved: 7 } })
  })

  it('dos empleados reservan 7 de 12 a la vez: solo una reserva se confirma', async () => {
    const results = await Promise.all([code(openWith(T1, 'combo', 7)), code(openWith(T2, 'combo', 7))])

    expect(results.sort()).toEqual(['OK', 'TABLE_STOCK_UNAVAILABLE'])
    expect(await reservedOf('combo')).toBe(7)
  })

  it('un pedido sin disponibilidad no deja nada (rollback total) y explica el motivo', async () => {
    const first = await openWith(T1, 'combo', 7)
    const { session } = await service().open({ tableId: T2 }, actor)

    await expect(service().addItems({ sessionId: session.sessionId, items: [{ pId: 'combo', quantity: 6 }] }, actor))
      .rejects.toMatchObject({ code: 'TABLE_STOCK_UNAVAILABLE', details: { unitId: 'combo', requested: 6, available: 5, reserved: 7, onHand: 12 } })
    expect((await service().get(session.sessionId))!.items).toHaveLength(0)
    expect(await reservedOf('combo')).toBe(7)
    expect(first.items).toHaveLength(1)
  })

  it('anular libera solo esa línea; cancelar libera todo; trasladar conserva', async () => {
    const view = await openWith(T1, 'combo', 3)
    const more = await service().addItems({ sessionId: view.session.sessionId, items: [{ pId: 'combo', quantity: 4 }] }, actor)

    expect(await reservedOf('combo')).toBe(7)
    await service().voidItem({ sessionId: more.session.sessionId, itemId: more.items[0].itemId, reason: 'error' }, actor)
    expect(await reservedOf('combo')).toBe(4)
    const moved = await service().transfer({ sessionId: view.session.sessionId, toTableId: T3 }, actor)

    expect(await reservedOf('combo')).toBe(4)
    const [row] = await sql<{ tableId: string }>(`SELECT DISTINCT "tableId" FROM ${table('inventory_reservations')} WHERE "sessionId"=:s AND "status"='ACTIVE'`, { s: moved.session.sessionId })

    expect(row.tableId).toBe(T3)
    await service().cancel({ sessionId: moved.session.sessionId, reason: 'cliente se fue' }, actor, { canApprove: true })
    expect(await reservedOf('combo')).toBe(0)
  })

  it('cobrar la mesa usa sus unidades comprometidas: sin competir y sin doble descuento', async () => {
    const tab = await openWith(T1, 'combo', 7)

    await openWith(T2, 'combo', 5)
    // Available is 0 now: a direct sale fails, but the tab being charged must succeed.
    expect(await code(directSale('combo', 1))).toBe('INSUFFICIENT_STOCK')
    const repository = new SequelizeTableSessionRepository(STORE)

    await sandbox.db.connect().transaction(async tx => {
      await TableSessionService.consume(repository.bind(tx), { sessionId: tab.session.sessionId, tableId: T1 })
      await StockServicesTenantFactory(STORE, undefined as never).decrement('combo', 7, STORE, tx)
    })
    expect(await stockOf('combo')).toBe(5)
    expect(await reservedOf('combo')).toBe(5)
    const [consumed] = await sql<{ status: string; consumedQty: number }>(`SELECT "status","consumedQty" FROM ${table('inventory_reservations')} WHERE "sessionId"=:s`, { s: tab.session.sessionId })

    expect(consumed).toMatchObject({ status: 'CONSUMED', consumedQty: 7 })
  })

  it('si la venta falla después de consumir, la reserva vuelve a estar activa', async () => {
    const tab = await openWith(T1, 'combo', 7)
    const repository = new SequelizeTableSessionRepository(STORE)

    await expect(sandbox.db.connect().transaction(async tx => {
      await TableSessionService.consume(repository.bind(tx), { sessionId: tab.session.sessionId, tableId: T1 })
      throw new Error('payment failed')
    })).rejects.toThrow('payment failed')
    expect(await reservedOf('combo')).toBe(7)
  })

  it('reintento de la misma operación no reserva dos veces', async () => {
    const { session } = await service().open({ tableId: T1 }, actor)
    const input = { sessionId: session.sessionId, items: [{ pId: 'combo', quantity: 4 }], requestKey: 'inv-retry-000001' }

    await service().addItems(input, actor)
    await service().addItems(input, actor)
    expect(await reservedOf('combo')).toBe(4)
  })

  it('extras con stock también se comprometen, agrupados entre líneas', async () => {
    expect(await code(openWith(T1, 'combo', 2, [{ exPid: 'cheese', quantity: 4 }]))).toBe('TABLE_STOCK_UNAVAILABLE')
    // Opening and ordering are separate operations: the first tab stays open (empty).
    await openWith(T2, 'combo', 2, [{ exPid: 'cheese', quantity: 2 }])
    expect(await reservedOf('cheese')).toBe(2)
  })

  it('productos sin control de stock nunca se limitan ni se comprometen', async () => {
    await openWith(T1, 'coffee', 50)
    expect(await reservedOf('coffee')).toBe(0)
  })

  it('cada cambio deja un evento en el outbox dentro de la misma transacción', async () => {
    const before = (await sql<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${table('outbox_events')}`))[0].n

    await openWith(T1, 'combo', 1)
    const after = (await sql<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${table('outbox_events')}`))[0].n

    expect(Number(after)).toBeGreaterThan(Number(before))
  })

  it('el relay publica la disponibilidad actual y marca el outbox (al menos una vez, sin republicar)', async () => {
    const { flushInventoryOutbox, INVENTORY_AVAILABILITY_EVENT } = await import('../infrastructure/outbox/inventory-outbox.relay')
    const { eventBus } = await import('@shared/infrastructure/event-bus')

    await flushInventoryOutbox(STORE)
    const received: Array<{ units: Array<{ unitId: string; available: number; reserved: number; onHand: number }> }> = []
    const unsubscribe = eventBus.subscribe({ eventName: INVENTORY_AVAILABILITY_EVENT, options: { type: 'light' }, handler: async (event: { payload: never }) => { received.push(event.payload) } } as never)

    await openWith(T1, 'combo', 7)
    // The repository schedules a flush right after commit; give it a tick, then sweep anything left.
    await new Promise(resolve => setTimeout(resolve, 100))
    await flushInventoryOutbox(STORE)
    await new Promise(resolve => setTimeout(resolve, 50))
    // Clients keep the newest version: the last event for the unit is what they show.
    const combo = received.flatMap(event => event.units).filter(unit => unit.unitId === 'combo').at(-1)

    expect(combo).toMatchObject({ onHand: 12, reserved: 7, available: 5 })
    const [{ n }] = await sql<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${table('outbox_events')} WHERE "publishedAt" IS NULL`)

    expect(Number(n)).toBe(0)
    expect(await flushInventoryOutbox(STORE)).toBe(0)
    if (typeof unsubscribe === 'function') unsubscribe()
  })

  describe('updateStock en tiempo real, manageStock y ajuste con aprobación', () => {
    /** Collects the availability events published by the relay (what the WS subscription forwards). */
    const listen = async () => {
      const { flushInventoryOutbox, INVENTORY_AVAILABILITY_EVENT } = await import('../infrastructure/outbox/inventory-outbox.relay')
      const { eventBus } = await import('@shared/infrastructure/event-bus')

      await flushInventoryOutbox(STORE)
      const received: Array<{ units: Array<{ unitType: string; unitId: string; available: number; reserved: number; onHand: number; managed?: boolean }> }> = []
      const unsubscribe = eventBus.subscribe({ eventName: INVENTORY_AVAILABILITY_EVENT, options: { type: 'light' }, handler: async (event: { payload: never }) => { received.push(event.payload) } } as never)

      return {
        /** Latest state each device would show for the unit (after the relay runs). */
        last: async (unitId: string) => {
          await new Promise(resolve => setTimeout(resolve, 50))
          await flushInventoryOutbox(STORE)
          await new Promise(resolve => setTimeout(resolve, 30))

          return received.flatMap(event => event.units).filter(unit => unit.unitId === unitId).at(-1)
        },
        stop: () => { if (typeof unsubscribe === 'function') unsubscribe() }
      }
    }
    const pending = async () => Number((await sql<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${table('outbox_events')} WHERE "publishedAt" IS NULL`))[0].n)
    const ledger = async () => {
      const { SequelizeCashRepository } = await import('../../cash_management/infrastructure/repositories/sequelize-cash.repository')
      const { InventoryLedger } = await import('../infrastructure/reservations/inventory-ledger')

      return (unit: { unitType: 'PRODUCT' | 'EXTRA'; unitId: string }, managed: boolean) =>
        new SequelizeCashRepository(STORE).transaction(tx => new InventoryLedger(tx, STORE).syncManagement(unit, managed))
    }
    const adjust = async (input: Record<string, unknown>, canApprove: boolean) => {
      const { AdjustInventoryUseCase } = await import('../application/use-cases/adjust-inventory.usecase')
      const { SequelizeCashRepository } = await import('../../cash_management/infrastructure/repositories/sequelize-cash.repository')

      return new AdjustInventoryUseCase(STORE, new SequelizeCashRepository(STORE))
        .execute({ unitType: 'PRODUCT', unitId: 'combo', reason: 'Conteo físico', ...input } as never, { id: 'owner-1', canApprove })
    }
    const errorCode = async (promise: Promise<unknown>) => { try { await promise

 return 'OK' } catch (error) { return (error as { code?: string }).code ?? String(error) } }

    beforeEach(async () => {
      await cancelAll()
      await setStock('combo', 12)
      await exec(`UPDATE ${table('product_models')} SET "manageStock"=1 WHERE "pId"='combo'`)
    })

    it('entrada de inventario (restockProduct): todos ven el nuevo disponible', async () => {
      await openWith(T1, 'combo', 7)
      const live = await listen()

      await sandbox.db.connect().transaction(tx => StockServicesTenantFactory(STORE, undefined as never).restock('combo', 3, tx))
      expect(await live.last('combo')).toMatchObject({ onHand: 15, reserved: 7, available: 8 })
      expect(await pending()).toBe(0)
      live.stop()
    })

    it('entrada de un extra: también se publica', async () => {
      const live = await listen()
      const { ExtraStockServicesTenantFactory } = await import('../../product_extra/infrastructure/inventory/extra-stock.factory')
      const before = Number((await sql<{ stock: number }>(`SELECT "stock" FROM ${table('products_extras')} WHERE "exPid"='cheese'`))[0].stock)

      await ExtraStockServicesTenantFactory(STORE, undefined as never).restock('cheese', 2)
      expect(await live.last('cheese')).toMatchObject({ onHand: before + 2 })
      live.stop()
    })

    it('desactivar manageStock con mesa abierta libera lo comprometido; activarlo lo vuelve a apartar', async () => {
      const view = await openWith(T1, 'combo', 7, [{ exPid: 'cheese', quantity: 1 }])

      expect(await reservedOf('combo')).toBe(7)
      const { SequelizeStockRepository } = await import('../infrastructure/repositories/sequelize.controller.repository')
      const repository = new SequelizeStockRepository(sandbox.db.tenant)
      const live = await listen()

      await repository.updateProductManageStock('combo', false)
      expect(await reservedOf('combo')).toBe(0)
      expect(await live.last('combo')).toMatchObject({ reserved: 0 })

      await repository.updateProductManageStock('combo', true)
      // Re-enabled: the 7 units of the open tab are committed again (same line, no duplicate).
      expect(await reservedOf('combo')).toBe(7)
      const [{ n }] = await sql<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${table('inventory_reservations')} WHERE "unitId"='combo' AND "sessionId"=:s`, { s: (view as { session: { sessionId: string } }).session.sessionId })

      expect(Number(n)).toBe(1)
      expect(await live.last('combo')).toMatchObject({ reserved: 7, available: Number(await stockOf('combo')) - 7 })
      // Idempotent.
      const sync = await ledger()

      await sync({ unitType: 'PRODUCT', unitId: 'combo' }, true)
      expect(await reservedOf('combo')).toBe(7)
      live.stop()
    })

    it('activar manageStock de un extra con mesa abierta aparta sus unidades', async () => {
      await openWith(T1, 'combo', 2, [{ exPid: 'cheese', quantity: 2 }])
      expect(await reservedOf('cheese')).toBe(2)
      const sync = await ledger()

      await sync({ unitType: 'EXTRA', unitId: 'cheese' }, false)
      expect(await reservedOf('cheese')).toBe(0)
      await sync({ unitType: 'EXTRA', unitId: 'cheese' }, true)
      expect(await reservedOf('cheese')).toBe(2)
    })

    it('ajuste a la baja: motivo obligatorio, solo baja, y por debajo de lo comprometido exige aprobación', async () => {
      await openWith(T1, 'combo', 7)
      expect(await errorCode(adjust({ targetStock: 10, reason: '  ' }, false))).toBe('INVENTORY_REASON_REQUIRED')
      expect(await errorCode(adjust({ targetStock: 20 }, true))).toBe('INVENTORY_ONLY_DECREASE')
      expect(await errorCode(adjust({ targetStock: -1 }, true))).toBe('INVENTORY_INVALID_TARGET')

      // 12 → 9: sigue cubriendo las 7 comprometidas, no requiere aprobación.
      const live = await listen()

      expect(await adjust({ targetStock: 9, reason: 'Merma' }, false)).toMatchObject({ previous: 12, stock: 9, reserved: 7, available: 2, shortage: 0 })
      expect(await live.last('combo')).toMatchObject({ onHand: 9, reserved: 7, available: 2 })

      // 9 → 5 (< 7 comprometidas): sin permiso se rechaza y nada cambia.
      expect(await errorCode(adjust({ targetStock: 5 }, false))).toBe('INVENTORY_BELOW_COMMITTED')
      expect(await stockOf('combo')).toBe(9)

      // Con inventory.approve: se registra, queda faltante visible y no se puede vender más.
      expect(await adjust({ targetStock: 5, reason: 'Conteo físico' }, true)).toMatchObject({ stock: 5, reserved: 7, available: 0, shortage: 2 })
      expect(await live.last('combo')).toMatchObject({ onHand: 5, reserved: 7, available: 0 })
      expect(await code(directSale('combo', 1))).toBe('INSUFFICIENT_STOCK')
      const [kardex] = await sql<{ delta: number; type: string; meta: string }>(
        `SELECT "delta","type","meta" FROM ${table('stock_history')} WHERE "pId"='combo' AND "type"='ADJUST' ORDER BY "createdAt" DESC LIMIT 1`)

      expect(kardex).toMatchObject({ delta: -4, type: 'ADJUST' })
      expect(JSON.parse(kardex.meta)).toMatchObject({ reason: 'Conteo físico', previous: 9, target: 5, reserved: 7, approved: true, shortage: 2, actorId: 'owner-1' })
      live.stop()
    })

    it('ajuste de un producto sin control de stock o inexistente se rechaza', async () => {
      expect(await errorCode(adjust({ unitId: 'coffee', targetStock: 0 }, true))).toBe('INVENTORY_UNMANAGED')
      expect(await errorCode(adjust({ unitId: 'nope', targetStock: 0 }, true))).toBe('INVENTORY_UNIT_NOT_FOUND')
    })
  })
})
