/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Desactivar un producto con su inventario, contra un tenant SQLite real (migraciones reales):
 * - las lecturas de existencias (KPI, vista "Unidades", reportes) no cuentan los extras de un producto desactivado;
 * - KEEP deja stock y kardex intactos y restaurar devuelve todo;
 * - WRITE_OFF da de baja producto + extras con un ADJUST por unidad, en una sola transacción;
 * - con unidades comprometidas se exige autorización; repetir no duplica movimientos.
 */
const STORE = 'disable-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

describe('Desactivar producto con inventario — integración SQLite', () => {
  let DisableProductInventoryUseCase: typeof import('../application/use-cases/disable-product-inventory.usecase').DisableProductInventoryUseCase
  let DisableProductError: typeof import('../application/use-cases/disable-product-inventory.usecase').DisableProductError
  let SequelizeCashRepository: typeof import('../../cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository
  let SequelizeStockRepository: typeof import('../infrastructure/repositories/sequelize.controller.repository').SequelizeStockRepository
  let SequelizeProductExtraRepository: typeof import('../../product_extra/infrastructure/repositories/sequelize.controller.repository').SequelizeProductExtraRepository
  let reportSql: typeof import('../../reports/infrastructure/data/report-data.helpers').reportSql
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const query = async <T = Record<string, unknown>>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> =>
    (await sandbox.db.connect().query(sql, { replacements }))[0] as T[]
  const exec = async (sql: string, replacements: Record<string, unknown> = {}) => { await sandbox.db.connect().query(sql, { replacements }) }
  const useCase = () => new DisableProductInventoryUseCase(STORE, new SequelizeCashRepository(STORE))
  const admin = { id: 'admin-1', canApprove: true }
  const staff = { id: 'staff-1', canApprove: false }
  const stockOf = async (id: string, kind: 'product_models' | 'products_extras') =>
    Number((await query<{ stock: number }>(`SELECT "stock" FROM ${table(kind)} WHERE "${kind === 'product_models' ? 'pId' : 'exPid'}"=:id`, { id }))[0].stock)
  const state = async (id: string) => Number((await query<{ pState: number }>(`SELECT "pState" FROM ${table('product_models')} WHERE "pId"=:id`, { id }))[0].pState)
  const adjustments = async () => query<{ pId: string, delta: number, meta: string }>(
    `SELECT "pId","delta","meta" FROM ${table('stock_history')} WHERE "type"='ADJUST' ORDER BY "pId"`)
  const kpi = async () => new SequelizeStockRepository(sandbox.db.tenant).findTotalProductsInStock()
  const reportExtras = async () => query<{ code: string }>(reportSql.inventoryCurrentExtras(sandbox.db.tenant, models as never), { active: 1 })
  const reportCatalogExtraActive = async (id: string) => {
    const rows = await query<{ code: string, exState: number }>(reportSql.catalogExtras(sandbox.db.tenant, models as never))

    return Number(rows.find(row => row.code === id)?.exState)
  }
  const reserve = (unitType: 'PRODUCT' | 'EXTRA', unitId: string, quantity: number, source: string) => exec(
    `INSERT INTO ${table('inventory_reservations')}
      ("reservationId","idStore","unitType","unitId","sourceType","sourceId","sessionId","tableId","quantity","consumedQty","releasedQty",
       "status","createdBy","createdAt","updatedAt","version")
      VALUES (:id,:store,:unitType,:unitId,'TABLE_SESSION_ITEM',:source,'s-1','t-1',:quantity,0,0,'ACTIVE','waiter-1',:now,:now,1)`,
    { id: `res-${source}`, store: STORE, unitType, unitId, source, quantity, now: new Date().toISOString() })
  let models: Record<string, string>

  beforeAll(async () => {
    await sandbox.setup()
    ;({ DisableProductInventoryUseCase, DisableProductError } = await import('../application/use-cases/disable-product-inventory.usecase'))
    ;({ SequelizeCashRepository } = await import('../../cash_management/infrastructure/repositories/sequelize-cash.repository'))
    ;({ SequelizeStockRepository } = await import('../infrastructure/repositories/sequelize.controller.repository'))
    ;({ SequelizeProductExtraRepository } = await import('../../product_extra/infrastructure/repositories/sequelize.controller.repository'))
    ;({ reportSql } = await import('../../reports/infrastructure/data/report-data.helpers'))
    models = { PRODUCT_MODEL: 'product_models', EXTRA_PRODUCT_MODEL: 'products_extras', EXTRA_PRODUCT_MODEL_SOLD: 'products_extras_sold' }
  })
  afterAll(async () => { await sandbox.teardown() })

  const seed = async () => {
    const { models: orm } = sandbox.db
    const tenant = sandbox.db.tenant

    for (const t of ['stock_history', 'inventory_reservations', 'products_extras', 'product_models']) await exec(`DELETE FROM ${table(t)}`)
    const product = (pId: string, stock: number, extra: Record<string, unknown> = {}) => orm.Product.schema(tenant).create({ pId, pName: pId, pCode: pId, pState: 1, sTateLogistic: 1, ProPrice: 1000, stock, manageStock: true, ...extra } as never)
    const extra = (exPid: string, pId: string, stock: number, extraState = 1, manageStock = true) => orm.ProductExtra.schema(tenant).create({ exPid, pId, idStore: STORE, extraName: exPid, extraPrice: 500, exState: extraState, manageStock, stock } as never)

    await product('combo', 10)
    await extra('ex-queso', 'combo', 5)
    await extra('ex-salsa', 'combo', 0)
    await extra('ex-sin-control', 'combo', 9, 1, false)
    await extra('ex-borrado', 'combo', 3, 0)
    await product('otro', 4)
    await extra('ex-otro', 'otro', 7)
  }

  beforeEach(seed)

  it('antes de desactivar cuenta producto + extras activos con control de stock', async () => {
    expect(await kpi()).toBe(10 + 5 + 4 + 7)
    expect((await reportExtras()).map(r => r.code).sort()).toEqual(['ex-otro', 'ex-queso', 'ex-salsa'])
  })

  it('vista previa: lista producto y extras con control de stock y lo comprometido, sin modificar nada', async () => {
    await reserve('EXTRA', 'ex-queso', 2, 'item-1')
    const impact = await useCase().impact('combo')

    expect(impact).toMatchObject({ pId: 'combo', state: 1, totalUnits: 15, totalReserved: 2 })
    expect(impact.units.map(u => `${u.unitType}:${u.unitId}`).sort()).toEqual(['EXTRA:ex-queso', 'EXTRA:ex-salsa', 'PRODUCT:combo'])
    expect(await state('combo')).toBe(1)
    expect(await adjustments()).toHaveLength(0)
  })

  it('KEEP: desactiva, el stock y el kardex quedan intactos y las lecturas dejan de contar los extras', async () => {
    const result = await useCase().execute({ pId: 'combo', inventory: 'KEEP' }, staff)

    expect(result).toMatchObject({ stateChanged: true, mode: 'KEEP', writtenOff: [] })
    expect(await state('combo')).toBe(0)
    expect(await stockOf('combo', 'product_models')).toBe(10)
    expect(await stockOf('ex-queso', 'products_extras')).toBe(5)
    expect(await adjustments()).toHaveLength(0)

    // Solo queda el inventario del otro producto: ni el producto ni sus extras cuentan.
    expect(await kpi()).toBe(4 + 7)
    expect((await reportExtras()).map(r => r.code)).toEqual(['ex-otro'])
    const units = await new SequelizeStockRepository(sandbox.db.tenant).findManagedUnitsInStock({ page: 1, pageSize: 50 })

    expect(units.data.map(u => u.id).sort()).toEqual(['ex-otro', 'otro'])
    const inStock = await new SequelizeProductExtraRepository(sandbox.db.tenant).getAllInStockByStore()

    expect((inStock ?? []).map(e => e.exPid)).toEqual(['ex-otro'])
    expect(await reportCatalogExtraActive('ex-queso')).toBe(0)
    expect(await reportCatalogExtraActive('ex-otro')).toBe(1)

    // Restaurar devuelve todo tal cual estaba.
    await exec(`UPDATE ${table('product_models')} SET "pState"=1 WHERE "pId"='combo'`)
    expect(await kpi()).toBe(10 + 5 + 4 + 7)
    expect(await reportCatalogExtraActive('ex-queso')).toBe(1)
  })

  it('WRITE_OFF: pone en 0 producto y extras con un ADJUST auditado por unidad, y el kardex suma la baja', async () => {
    const result = await useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'Producto descontinuado' }, staff)

    expect(result.stateChanged).toBe(true)
    expect(result.writtenOff.map(u => `${u.unitId}:${u.units}`).sort()).toEqual(['combo:10', 'ex-queso:5'])
    expect(await stockOf('combo', 'product_models')).toBe(0)
    expect(await stockOf('ex-queso', 'products_extras')).toBe(0)
    // Lo que no se controla o ya estaba en 0 / borrado no se toca.
    expect(await stockOf('ex-sin-control', 'products_extras')).toBe(9)
    expect(await stockOf('ex-borrado', 'products_extras')).toBe(3)

    const rows = await adjustments()

    expect(rows.map(r => `${r.pId}:${r.delta}`)).toEqual(['combo:-10', 'ex-queso:-5'])
    const meta = JSON.parse(rows[0].meta)

    expect(meta).toMatchObject({ reason: 'Producto desactivado: Producto descontinuado', previous: 10, target: 0, actorId: 'staff-1', source: 'product-disabled', ownerPId: 'combo' })
    expect(await kpi()).toBe(4 + 7)
  })

  it('WRITE_OFF exige motivo y un modo válido; no cambia nada si falla', async () => {
    await expect(useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF' }, staff)).rejects.toMatchObject({ code: 'INVENTORY_REASON_REQUIRED' })
    await expect(useCase().execute({ pId: 'combo', inventory: 'BORRAR' }, staff)).rejects.toMatchObject({ code: 'INVENTORY_MODE_INVALID' })
    await expect(useCase().execute({ pId: 'no-existe', inventory: 'KEEP' }, staff)).rejects.toBeInstanceOf(DisableProductError)
    expect(await state('combo')).toBe(1)
    expect(await stockOf('combo', 'product_models')).toBe(10)
    expect(await adjustments()).toHaveLength(0)
  })

  it('con unidades comprometidas exige autorización y, sin ella, no cambia nada', async () => {
    await reserve('PRODUCT', 'combo', 3, 'item-p')
    await reserve('EXTRA', 'ex-queso', 1, 'item-e')
    await expect(useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'x' }, staff))
      .rejects.toMatchObject({ code: 'PRODUCT_HAS_COMMITMENTS', message: expect.stringContaining('no se podrán cobrar'), details: expect.objectContaining({ reserved: 4 }) })
    expect(await state('combo')).toBe(1)
    expect(await stockOf('combo', 'product_models')).toBe(10)
    expect(await adjustments()).toHaveLength(0)

    const approved = await useCase().execute({ pId: 'combo', inventory: 'KEEP' }, admin)

    expect(approved.stateChanged).toBe(true)
    expect(await state('combo')).toBe(0)
  })

  it('es idempotente: repetir no duplica bajas ni cambia el estado de nuevo', async () => {
    await useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'Descontinuado' }, staff)
    const again = await useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'Descontinuado' }, staff)

    expect(again).toMatchObject({ stateChanged: false, writtenOff: [] })
    expect(await adjustments()).toHaveLength(2)
  })

  it('un producto ya desactivado con stock permite darlo de baja después', async () => {
    await useCase().execute({ pId: 'combo', inventory: 'KEEP' }, staff)
    expect(await kpi()).toBe(4 + 7)
    const later = await useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'Merma confirmada' }, staff)

    expect(later.stateChanged).toBe(false)
    expect(later.writtenOff.map(u => u.unitId).sort()).toEqual(['combo', 'ex-queso'])
    expect(await stockOf('combo', 'product_models')).toBe(0)
  })

  it('no toca otros productos ni sus extras', async () => {
    await useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'Descontinuado' }, staff)
    expect(await state('otro')).toBe(1)
    expect(await stockOf('otro', 'product_models')).toBe(4)
    expect(await stockOf('ex-otro', 'products_extras')).toBe(7)
  })

  it('un motivo de más de 500 caracteres devuelve INVENTORY_REASON_TOO_LONG y no cambia nada', async () => {
    await expect(useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'x'.repeat(501) }, staff)).rejects.toMatchObject({ code: 'INVENTORY_REASON_TOO_LONG' })
    expect(await state('combo')).toBe(1)
    expect(await adjustments()).toHaveLength(0)
  })

  it('producto archivado: KEEP y WRITE_OFF se rechazan con PRODUCT_ARCHIVED; la vista previa informa state -1', async () => {
    await exec(`UPDATE ${table('product_models')} SET "pState"=-1 WHERE "pId"='combo'`)
    await expect(useCase().execute({ pId: 'combo', inventory: 'KEEP' }, admin)).rejects.toMatchObject({ code: 'PRODUCT_ARCHIVED' })
    await expect(useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'x' }, admin)).rejects.toMatchObject({ code: 'PRODUCT_ARCHIVED' })
    expect((await useCase().impact('combo')).state).toBe(-1)
    expect(await state('combo')).toBe(-1)
    expect(await stockOf('combo', 'product_models')).toBe(10)
    expect(await adjustments()).toHaveLength(0)
  })

  it('WRITE_OFF con reservas y aprobador: solo baja lo libre; el stock queda igual a lo comprometido y el kardex cuadra', async () => {
    await reserve('PRODUCT', 'combo', 3, 'item-p')
    await reserve('EXTRA', 'ex-queso', 1, 'item-e')
    const result = await useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'Descontinuado' }, admin)

    expect(result.writtenOff.map(u => `${u.unitId}:${u.units}`).sort()).toEqual(['combo:7', 'ex-queso:4'])
    expect(result.committedUnits).toBe(4)
    expect(await stockOf('combo', 'product_models')).toBe(3)
    expect(await stockOf('ex-queso', 'products_extras')).toBe(1)
    const rows = await adjustments()

    expect(rows.map(r => `${r.pId}:${r.delta}`)).toEqual(['combo:-7', 'ex-queso:-4'])
    expect(JSON.parse(rows[0].meta)).toMatchObject({ previous: 10, target: 3, reserved: 3, approved: true, shortage: 0 })
    // Repetir no baja más.
    expect((await useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'Descontinuado' }, admin)).writtenOff).toEqual([])
    expect(await adjustments()).toHaveLength(2)
  })

  it('WRITE_OFF asienta la pérdida de lo que se da de baja, del producto y de sus extras, y conserva el valor de lo reservado', async () => {
    const layer = async (unitId: string) => (await query(`SELECT "qtyOnHand","valueMinor" FROM ${table('inventory_cost_layers')} WHERE "unitId"=:unitId`, { unitId }))[0]
    const losses = async () => (await query<{ account: string, net: number }>(`SELECT a."code" AS "account", SUM(l."debitMinor"-l."creditMinor") AS "net"
      FROM ${table('journal_entry_lines')} l JOIN ${table('journal_entries')} e ON e."id"=l."entryId" JOIN ${table('accounting_accounts')} a ON a."id"=l."accountId"
      WHERE e."sourceId" LIKE 'writeoff:%' GROUP BY a."code" ORDER BY a."code"`)).map(row => [row.account, Number(row.net)])

    await exec(`DELETE FROM ${table('inventory_cost_layers')}`)
    const { InventoryValuation } = await import('../../inventory_valuation/application/inventory-valuation')

    await new SequelizeCashRepository(STORE).transaction(async (_port, transaction) => {
      const valuation = new InventoryValuation(STORE, transaction)

      for (const [unitType, unitId, qty, value] of [['PRODUCT', 'combo', 10, 100_000n], ['EXTRA', 'ex-queso', 5, 1_000n]] as const) {
        await valuation.open(await valuation.lock({ unitType, unitId }, qty), qty, value)
      }
    })
    await reserve('PRODUCT', 'combo', 3, 'item-cost')
    // Si falla la segunda baja, tampoco queda el asiento ni la salida de capa de la primera.
    const real = new SequelizeCashRepository(STORE)
    let inserts = 0
    const failing = { idStore: STORE, transaction: <T>(fn: (tx: never) => Promise<T>) => real.transaction(async tx => {
      const port = Object.create(tx) as typeof tx

      port.exec = async (sql, params) => {
        if (/INSERT INTO .*stock_history/.test(sql) && ++inserts === 2) throw new Error('fallo simulado')

        return await tx.exec(sql, params)
      }

      return await fn(port as never)
    }) } as unknown as InstanceType<typeof SequelizeCashRepository>

    await expect(new DisableProductInventoryUseCase(STORE, failing).execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'x' }, admin)).rejects.toThrow('fallo simulado')
    expect(await losses()).toEqual([])
    expect(await layer('combo')).toEqual({ qtyOnHand: 10, valueMinor: 100_000 })

    await useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'Descontinuado' }, admin)
    // 7 de 10 unidades a 100,00 = 700,00 y los 5 extras a 2,00 = 10,00.
    expect(await losses()).toEqual([['1435', -71_000], ['519530', 71_000]])
    expect(await layer('combo')).toEqual({ qtyOnHand: 3, valueMinor: 30_000 })
    expect(await layer('ex-queso')).toEqual({ qtyOnHand: 0, valueMinor: 0 })
    expect((await adjustments()).map(row => JSON.parse(row.meta).costMinor)).toEqual(['70000', '1000'])
  })

  it('una baja desde «Eliminados» no vuelve a desactivar un producto que otra persona restauró', async () => {
    await expect(useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'x', expectedState: 0 }, admin)).rejects.toMatchObject({ code: 'PRODUCT_STATE_CHANGED', details: { state: 1 } })
    expect(await state('combo')).toBe(1)
    expect(await stockOf('combo', 'product_models')).toBe(10)
    expect(await adjustments()).toHaveLength(0)
    await useCase().execute({ pId: 'combo', inventory: 'KEEP', expectedState: 1 }, staff)
    expect((await useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'x', expectedState: 0 }, staff)).writtenOff).toHaveLength(2)
  })

  it('lo que conservan los eliminados: unidades, valor en libros, valor sin control y unidades sin costo', async () => {
    const { heldInventoryOf, inactiveInventoryOf } = await import('../infrastructure/repositories/inactive-inventory.queries')
    const { InventoryValuation } = await import('../../inventory_valuation/application/inventory-valuation')
    const read = async (pIds: string[], costs = true) => await new SequelizeCashRepository(STORE).read(async tx => await inactiveInventoryOf(tx, STORE, pIds, costs))

    await exec(`DELETE FROM ${table('inventory_cost_layers')}`)
    await new SequelizeCashRepository(STORE).transaction(async (_port, transaction) => {
      const valuation = new InventoryValuation(STORE, transaction)

      for (const [unitType, unitId, qty, value] of [['PRODUCT', 'combo', 10, 100_000n], ['EXTRA', 'ex-sin-control', 9, 1_800n], ['PRODUCT', 'otro', 4, 4_000n]] as const) {
        await valuation.open(await valuation.lock({ unitType, unitId }, qty), qty, value)
      }
    })
    expect(await read(['combo'])).toEqual({ products: 0, units: 0, bookValue: '0.00', uncontrolledValue: '0.00', uncostedUnits: 0, items: [] })

    await useCase().execute({ pId: 'combo', inventory: 'KEEP' }, staff)
    // 10 del producto y 5 de queso (sin costo). El extra sin control aporta solo su valor; el borrado y «otro» no entran.
    const held = { units: 15, bookValue: '1018.00', uncontrolledValue: '18.00', uncostedUnits: 5 }

    expect(await read(['combo', 'otro'])).toEqual({ products: 1, ...held, items: [{ pId: 'combo', ...held }] })
    expect(await read([], false)).toEqual({ products: 1, units: 15, bookValue: null, uncontrolledValue: null, uncostedUnits: 5, items: [] })
    // La vista previa del diálogo lee lo mismo, y sin permiso no recibe costos.
    const preview = async (costs: boolean) => await new SequelizeCashRepository(STORE).read(async tx => await heldInventoryOf(tx, STORE, 'combo', costs))

    expect(await preview(true)).toEqual(held)
    expect((await preview(false)).bookValue).toBeNull()

    await useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'Merma' }, staff)
    expect(await read(['combo'])).toMatchObject({ products: 1, units: 0, bookValue: '18.00', uncontrolledValue: '18.00', uncostedUnits: 0 })
  })

  it('el informe de existencias lista aparte lo inactivo con unidades y nada se cuenta dos veces', async () => {
    const codes = async (sql: string) => (await query<{ code: string, stock: number }>(sql, { active: 1 })).map(row => `${row.code}:${Number(row.stock)}`).sort()
    const inactive = async () => (await codes(reportSql.inventoryInactiveProducts(sandbox.db.tenant, models as never))).concat(await codes(reportSql.inventoryInactiveExtras(sandbox.db.tenant, models as never)))

    expect(await inactive()).toEqual(['ex-borrado:3'])
    await useCase().execute({ pId: 'combo', inventory: 'KEEP' }, staff)
    expect(await inactive()).toEqual(['combo:10', 'ex-borrado:3', 'ex-queso:5'])
    expect(await codes(reportSql.inventoryCurrentProducts(sandbox.db.tenant, models as never))).toEqual(['otro:4'])
    await useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'Merma' }, staff)
    expect(await inactive()).toEqual(['ex-borrado:3'])
  })

  it('WRITE_OFF con reservas mayores al stock no baja nada de esa unidad', async () => {
    await reserve('PRODUCT', 'combo', 12, 'item-big')
    const result = await useCase().execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'x' }, admin)

    expect(result.writtenOff.map(u => `${u.unitId}:${u.units}`)).toEqual(['ex-queso:5'])
    expect(await stockOf('combo', 'product_models')).toBe(10)
  })

  /** Repositorio que deja intervenir en la transacción real (simula concurrencia o fallos). */
  const withHook = (hook: (sql: string, kind: 'query' | 'exec', tx: import('../../cash_management/domain/repositories/cash.repository').TransactionPort) => Promise<void>) => {
    const real = new SequelizeCashRepository(STORE)

    return {
      ...real,
      idStore: STORE,
      bind: real.bind.bind(real),
      transaction: <T>(fn: (tx: never) => Promise<T>) => real.transaction(async tx => fn({
        table: (name: string) => tx.table(name),
        query: async (sql: string, params?: Record<string, unknown>) => { const rows = await tx.query(sql, params)

 await hook(sql, 'query', tx)

 return rows },
        exec: async (sql: string, params?: Record<string, unknown>) => { await hook(sql, 'exec', tx)

 return tx.exec(sql, params) }
      } as never))
    } as unknown as InstanceType<typeof SequelizeCashRepository>
  }
  const insertExtra = (tx: { exec: (sql: string, p?: Record<string, unknown>) => Promise<void> }, id: string) => tx.exec(
    `INSERT INTO ${table('products_extras')} ("exPid","pId","idStore","extraName","extraPrice","exState","manageStock","stock","createdAt","updatedAt")
      VALUES (:id,'combo',:store,:id,1,1,1,6,:now,:now)`, { id, store: STORE, now: new Date().toISOString() })

  it('atomicidad: si falla la 2ª baja del kardex, ni el estado ni el stock cambian', async () => {
    let inserts = 0
    const repo = withHook(async sql => { if (/INSERT INTO .*stock_history/.test(sql) && ++inserts === 2) throw new Error('fallo simulado') })

    await expect(new DisableProductInventoryUseCase(STORE, repo).execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'x' }, staff)).rejects.toThrow('fallo simulado')
    expect(await state('combo')).toBe(1)
    expect(await stockOf('combo', 'product_models')).toBe(10)
    expect(await stockOf('ex-queso', 'products_extras')).toBe(5)
    expect(await adjustments()).toHaveLength(0)
  })

  it('TOCTOU: si el stock cambia entre la lectura y el UPDATE, aborta con PRODUCT_STOCK_CHANGED y revierte todo', async () => {
    let tampered = false
    const repo = withHook(async (sql, kind, tx) => {
      if (kind === 'exec' && !tampered && sql.includes('"previousStock"') && sql.includes('products_extras')) {
        tampered = true
        await tx.exec(`UPDATE ${table('products_extras')} SET "stock"=99 WHERE "exPid"='ex-queso'`)
      }
    })

    await expect(new DisableProductInventoryUseCase(STORE, repo).execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'x' }, staff)).rejects.toMatchObject({ code: 'PRODUCT_STOCK_CHANGED' })
    expect(await state('combo')).toBe(1)
    expect(await stockOf('combo', 'product_models')).toBe(10)
    expect(await stockOf('ex-queso', 'products_extras')).toBe(5)
    expect(await adjustments()).toHaveLength(0)
  })

  it('un extra creado entre la sonda y el bloqueo se bloquea y se da de baja (kardex cuadra)', async () => {
    let created = false
    const repo = withHook(async (sql, kind, tx) => {
      if (kind === 'query' && !created && sql.includes('"exState"=:active')) { created = true; await insertExtra(tx, 'ex-nuevo') }
    })
    const result = await new DisableProductInventoryUseCase(STORE, repo).execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'x' }, staff)

    expect(result.writtenOff.map(u => `${u.unitId}:${u.units}`).sort()).toEqual(['combo:10', 'ex-nuevo:6', 'ex-queso:5'])
    expect(await stockOf('ex-nuevo', 'products_extras')).toBe(0)
    expect((await adjustments()).map(r => `${r.pId}:${r.delta}`)).toContain('ex-nuevo:-6')
  })

  it('si las unidades no se estabilizan en 3 pasadas falla con PRODUCT_UNITS_UNSTABLE sin cambios', async () => {
    let n = 0
    const repo = withHook(async (sql, kind, tx) => { if (kind === 'query' && sql.includes('"exState"=:active')) await insertExtra(tx, `ex-race-${n++}`) })

    await expect(new DisableProductInventoryUseCase(STORE, repo).execute({ pId: 'combo', inventory: 'WRITE_OFF', reason: 'x' }, staff)).rejects.toMatchObject({ code: 'PRODUCT_UNITS_UNSTABLE' })
    expect(await state('combo')).toBe(1)
    expect(await stockOf('combo', 'product_models')).toBe(10)
    expect(await adjustments()).toHaveLength(0)
  })

  it('getDeletedByProductId lista solo los extras eliminados (exState 0) de ese producto', async () => {
    await exec(`INSERT INTO ${table('products_extras')} ("exPid","pId","idStore","extraName","extraPrice","exState","manageStock","stock","createdAt","updatedAt")
      VALUES ('ex-otro-borrado','otro',:store,'x',1,0,1,2,:now,:now)`, { store: STORE, now: new Date().toISOString() })
    const repo = new SequelizeProductExtraRepository(sandbox.db.tenant)

    expect(((await repo.getDeletedByProductId('combo')) ?? []).map(e => e.exPid)).toEqual(['ex-borrado'])
    expect(((await repo.getDeletedByProductId('otro')) ?? []).map(e => e.exPid)).toEqual(['ex-otro-borrado'])
    expect(await repo.getDeletedByProductId('no-existe')).toEqual([])
  })
})
