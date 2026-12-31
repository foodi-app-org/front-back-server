/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-cogs-it'
const actor = { id: 'owner-cogs', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const purchases = () => require('@modules/purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

describe('Costo de ventas (F11) — integración SQLite', () => {
  let rice: string
  let beans: string
  const db = () => sandbox.db.connect()
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  const product = () => sandbox.db.models.Product.schema(sandbox.db.tenant)
  const unit = () => new (require('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)
  const costing = (transaction: unknown) => new (require('../application/sale-costing').SaleCosting)(STORE, transaction)
  /** Filas de costo congelado de todas las particiones (columnas explícitas). */
  const costRows = async (columns: string, where: string, replacements: Record<string, unknown> = {}) => {
    // PostgreSQL no tiene particiones: el costo vive en la tabla única (adaptador de tabla única).
    if (db().getDialect() === 'postgres') return await db().query(`SELECT ${columns} FROM "${sandbox.db.tenant}"."sale_cost_lines" WHERE ${where}`, { replacements, type: 'SELECT' })
    const { partitionRouter } = require('@modules/partitioning/main/partition-catalog')
    const { sequelizeSqlPort } = require('@shared/infrastructure/persistence/partitioning')
    const sql = sequelizeSqlPort(STORE)
    const tables = await partitionRouter.forRange(sql, 'sale_cost_line', null, null)

    return await sql.query(tables.map((table: unknown) => `SELECT ${columns} FROM ${String(table)} WHERE ${where}`).join(' UNION ALL '), replacements)
  }
  const layer = async (id: string) => (await db().query(`SELECT "qtyOnHand","valueMinor" FROM ${t('inventory_cost_layers')} WHERE "unitId"=:id`, { replacements: { id }, type: 'SELECT' }))[0]
  const entry = async (sourceType: string, sourceId: string) => await db().query(
    `SELECT a."code" AS "account", l."debitMinor" AS "debit", l."creditMinor" AS "credit" FROM ${t('journal_entry_lines')} l
     JOIN ${t('journal_entries')} e ON e."id"=l."entryId" JOIN ${t('accounting_accounts')} a ON a."id"=l."accountId"
     WHERE e."sourceType"=:sourceType AND e."sourceId"=:sourceId ORDER BY l."lineNo"`, { replacements: { sourceType, sourceId }, type: 'SELECT' })
  /** Simula la venta: el stock ya bajó (como hace StockService) y luego se costea en la misma transacción. */
  const sell = async (saleRef: string, saleId: string, lines: Array<[string, number]>) => await unit().transaction(async (port: unknown, transaction: unknown) => {
    for (const [id, qty] of lines) {
      const row = await product().findOne({ attributes: ['stock'], where: { pId: id }, raw: true, transaction }) as { stock: number }

      await product().update({ stock: Number(row.stock) - qty }, { where: { pId: id }, transaction })
      await costing(transaction).issue({ unitType: 'PRODUCT', unitId: id }, qty, saleRef)
    }
    await costing(transaction).post(port, { saleRef, saleId, actorId: actor.id, accountingDate: '2026-12-09' })
  })
  const refund = async (saleId: string, id: string, qty: number, docRef: string) => await unit().transaction(async (port: unknown, transaction: unknown) => {
    const row = await product().findOne({ attributes: ['stock'], where: { pId: id }, raw: true, transaction }) as { stock: number }

    await product().update({ stock: Number(row.stock) + qty }, { where: { pId: id }, transaction })
    await costing(transaction).restore(port, { saleId, unit: { unitType: 'PRODUCT', unitId: id }, qty, docRef, actorId: actor.id, accountingDate: '2026-12-09' })
  })

  beforeAll(async () => {
    await sandbox.setup()
    // El sandbox ejecuta la migración real del módulo de proveedores, incluida la valoración.
    rice = String((await product().create({ pName: 'Arroz', pCode: 'A', ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 3 })).get('pId'))
    beans = String((await product().create({ pName: 'Frijol', pCode: 'F', ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 5 })).get('pId'))
    await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: 'cogs-open-01', lines: [{ unitType: 'PRODUCT', unitId: rice, unitCost: '100' }] }, context())
  })
  afterAll(async () => { await sandbox.teardown() })

  it('venta: sale al promedio, congela el costo y postea Dr 6135 / Cr 1435 (redondeo half-up; la última salida toma el residuo)', async () => {
    await db().query(`UPDATE ${t('inventory_cost_layers')} SET "valueMinor"=10000 WHERE "unitId"=:id`, { replacements: { id: rice } })
    await sell('V-1', 'sale-1', [[rice, 1]])
    expect(await layer(rice)).toMatchObject({ qtyOnHand: 2, valueMinor: 6667 })
    expect(await entry('SALE_COST', 'V-1')).toEqual([{ account: '6135', debit: 3333, credit: 0 }, { account: '1435', debit: 0, credit: 3333 }])
    await sell('V-2', 'sale-2', [[rice, 2]])
    expect(await layer(rice)).toMatchObject({ qtyOnHand: 0, valueMinor: 0 })
    expect(await entry('SALE_COST', 'V-2')).toEqual([{ account: '6135', debit: 6667, credit: 0 }, { account: '1435', debit: 0, credit: 6667 }])
  })

  it('devolución parcial: reingresa al costo congelado de esa venta (Dr 1435 / Cr 6135)', async () => {
    await refund('sale-2', rice, 1, 'r1:i1')
    expect(await layer(rice)).toMatchObject({ qtyOnHand: 1, valueMinor: 3334 })
    expect(await entry('REFUND_COST', `refund-cost:r1:i1:${rice}`)).toEqual([{ account: '1435', debit: 3334, credit: 0 }, { account: '6135', debit: 0, credit: 3334 }])
  })

  it('producto sin apertura valorada: la venta no falla, congela costo desconocido y no postea', async () => {
    await sell('V-3', 'sale-3', [[beans, 2]])
    expect(await entry('SALE_COST', 'V-3')).toEqual([])
    const lines = await costRows('"costMinor","costSource","saleId"', '"saleRef"=\'V-3\'')

    expect(lines).toEqual([{ costMinor: null, costSource: 'UNKNOWN', saleId: 'sale-3' }])
    await refund('sale-3', beans, 1, 'r2:i1')
    expect(await entry('REFUND_COST', `refund-cost:r2:i1:${beans}`)).toEqual([])
  })
  it('ajuste a la baja (merma): sale al promedio y postea Dr 519530 / Cr 1435', async () => {
    const { AdjustInventoryUseCase } = require('@modules/stock/application/use-cases/adjust-inventory.usecase')

    await product().update({ stock: 1 }, { where: { pId: rice } })
    await new AdjustInventoryUseCase(STORE, unit()).execute({ unitType: 'PRODUCT', unitId: rice, targetStock: 0, reason: 'Se dañó' }, { id: actor.id, canApprove: true })
    expect(await layer(rice)).toMatchObject({ qtyOnHand: 0, valueMinor: 0 })
    const rows = await db().query(`SELECT "sourceId" FROM ${t('journal_entries')} WHERE "sourceType"='INVENTORY_VALUATION' AND "sourceId" LIKE 'writeoff:%'`, { type: 'SELECT' }) as Array<{ sourceId: string }>

    expect(rows).toHaveLength(1)
    expect(await entry('INVENTORY_VALUATION', rows[0].sourceId)).toEqual([{ account: '519530', debit: 3334, credit: 0 }, { account: '1435', debit: 0, credit: 3334 }])
  })
  it('costos por unidad del periodo: ventas − reintegros, con unidades sin costo pendientes', async () => {
    const { loadUnitCosts } = require('../application/unit-costs')
    const costs = await loadUnitCosts(STORE, new Date('2000-01-01'), new Date('2100-01-01'))

    expect(costs.get(`PRODUCT:${rice}`)).toEqual({ costMinor: 6666n, unknownQty: 0, soldQty: 3 })
    expect(costs.get(`PRODUCT:${beans}`)).toEqual({ costMinor: 0n, unknownQty: 1, soldQty: 2 })
  })

  it.each([
    { name: 'tres partes', qty: 3, cost: 100, portions: [33, 34, 33] },
    { name: 'redondeo hacia arriba', qty: 2, cost: 6667, portions: [3334, 3333] },
    { name: 'costo menor que las unidades', qty: 4, cost: 2, portions: [1, 0, 1, 0] }
  ])('reintegros sucesivos conservan el costo exacto: $name', async ({ qty, cost, portions }) => {
    const id = String((await product().create({ pName: 'Residuo', pCode: 'R', ProPrice: 100, pState: 1, idStore: STORE, manageStock: true, stock: qty })).get('pId'))
    const opened = await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: `open-${id}`, lines: [{ unitType: 'PRODUCT', unitId: id, unitCost: '1' }] }, context())

    expect(opened.success).toBe(true)
    await db().query(`UPDATE ${t('inventory_cost_layers')} SET "valueMinor"=:cost WHERE "unitId"=:id`, { replacements: { id, cost } })
    await sell(id, id, [[id, qty]])
    expect(await entry('SALE_COST', id)).toEqual([{ account: '6135', debit: cost, credit: 0 }, { account: '1435', debit: 0, credit: cost }])
    let restored = 0

    for (const [index, portion] of portions.entries()) {
      const docRef = `partial-${index}`

      await refund(id, id, 1, docRef)
      restored += portion
      expect(await layer(id)).toMatchObject({ qtyOnHand: index + 1, valueMinor: restored })
      expect(await entry('REFUND_COST', `refund-cost:${docRef}:${id}`)).toEqual(portion === 0 ? [] : [
        { account: '1435', debit: portion, credit: 0 }, { account: '6135', debit: 0, credit: portion }
      ])
    }
    expect(restored).toBe(cost)
    // Un intento adicional debe revertir también el stock que el llamador ya aumentó.
    await expect(refund(id, id, 1, 'excess')).rejects.toMatchObject({ code: 'VALUATION_RETURN_EXCEEDS_SALE' })
    expect(await layer(id)).toMatchObject({ qtyOnHand: qty, valueMinor: cost })
    expect(Number((await product().findByPk(id)).get('stock'))).toBe(qty)
    expect(await entry('REFUND_COST', `refund-cost:excess:${id}`)).toEqual([])
    const returned = await costRows('"qty","costMinor"', '"saleId"=:id AND "kind"=\'RETURN\'', { id }) as Array<{ qty: number, costMinor: number }>

    expect(returned).toHaveLength(qty)
    expect(returned.reduce((sum, line) => sum + Number(line.costMinor), 0)).toBe(cost)
  })

  it('limita las unidades también cuando la venta tiene costo desconocido', async () => {
    const before = await layer(beans)
    const stock = Number((await product().findByPk(beans)).get('stock'))

    await expect(refund('sale-3', beans, 2, 'unknown-excess')).rejects.toMatchObject({ code: 'VALUATION_RETURN_EXCEEDS_SALE' })
    expect(await layer(beans)).toEqual(before)
    expect(Number((await product().findByPk(beans)).get('stock'))).toBe(stock)
    expect(await entry('REFUND_COST', `refund-cost:unknown-excess:${beans}`)).toEqual([])
  })

  it('permite reintegros de ventas antiguas sin snapshot de costeo', async () => {
    const id = String((await product().create({ pName: 'Anterior', pCode: 'L', ProPrice: 100, pState: 1, idStore: STORE, manageStock: true, stock: 1 })).get('pId'))

    await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: `open-${id}`, lines: [{ unitType: 'PRODUCT', unitId: id, unitCost: '1' }] }, context())
    await refund('legacy-sale', id, 1, 'legacy-1')
    expect(await layer(id)).toMatchObject({ qtyOnHand: 2, valueMinor: 200 })
  })

  it('unidad sin control de inventario: la venta deja una línea sin costo, sin asiento ni capa', async () => {
    const id = String((await product().create({ pName: 'Almuerzo', pCode: 'M', ProPrice: 100, pState: 1, idStore: STORE, manageStock: false, stock: 0 })).get('pId'))

    await unit().transaction(async (port: unknown, transaction: unknown) => {
      await costing(transaction).issue({ unitType: 'PRODUCT', unitId: id }, 3, 'V-SIN')
      await costing(transaction).post(port, { saleRef: 'V-SIN', saleId: 'sale-sin', actorId: actor.id, accountingDate: '2026-12-09' })
    })
    expect(await costRows('"kind","qty","costMinor","costSource","saleId"', '"saleRef"=\'V-SIN\'')).toEqual([{ kind: 'SALE', qty: 3, costMinor: null, costSource: 'UNKNOWN', saleId: 'sale-sin' }])
    expect(await entry('SALE_COST', 'V-SIN')).toEqual([])
    expect(await layer(id)).toBeUndefined()
    const costs = await require('../application/unit-costs').loadUnitCosts(STORE, new Date('2000-01-01'), new Date('2100-01-01'))

    expect(costs.get(`PRODUCT:${id}`)).toEqual({ costMinor: 0n, unknownQty: 3, soldQty: 3 })
  })

  it('reintegro sin costo de venta y con la capa vacía: entra sin costo conocido, nunca en cero', async () => {
    const id = String((await product().create({ pName: 'Vacío', pCode: 'E', ProPrice: 100, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))

    await refund('legacy-empty', id, 1, 'legacy-empty-1')
    expect(await costRows('"qty","costMinor","costSource"', '"saleId"=\'legacy-empty\'')).toEqual([{ qty: 1, costMinor: null, costSource: 'UNKNOWN' }])
    expect(await entry('REFUND_COST', `refund-cost:legacy-empty-1:${id}`)).toEqual([])
    // La unidad queda pendiente de valorar: valorarla después sí es posible.
    expect(await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: `open-${id}`, lines: [{ unitType: 'PRODUCT', unitId: id, unitCost: '1' }] }, context())).toMatchObject({ success: true })
    expect(await layer(id)).toMatchObject({ qtyOnHand: 1, valueMinor: 100 })
  })

  it('no carga a la última devolución el costo de un reintegro anterior sin valorar', async () => {
    const id = String((await product().create({ pName: 'Reapertura', pCode: 'U', ProPrice: 100, pState: 1, idStore: STORE, manageStock: true, stock: 3 })).get('pId'))

    await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: `open-${id}`, lines: [{ unitType: 'PRODUCT', unitId: id, unitCost: '1' }] }, context())
    await sell(id, id, [[id, 3]])
    // Una entrada manual deja la capa sin valor antes del primer reintegro.
    await product().update({ stock: 1 }, { where: { pId: id } })
    await refund(id, id, 1, 'unvalued-first')
    expect(await layer(id)).toMatchObject({ qtyOnHand: 2, valueMinor: null })
    expect(await entry('REFUND_COST', `refund-cost:unvalued-first:${id}`)).toEqual([])
    await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: `reopen-${id}`, lines: [{ unitType: 'PRODUCT', unitId: id, unitCost: '1' }] }, context())
    await refund(id, id, 2, 'valued-rest')
    expect(await layer(id)).toMatchObject({ qtyOnHand: 4, valueMinor: 400 })
    expect(await entry('REFUND_COST', `refund-cost:valued-rest:${id}`)).toEqual([
      { account: '1435', debit: 200, credit: 0 }, { account: '6135', debit: 0, credit: 200 }
    ])
  })
})
