/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-cost-part-it'
const STORE_B = 'store-cost-part-it-b'
const actor = { id: 'owner-cost-part', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(180_000)

const ms = (iso: string): number => Date.parse(iso)
const SLOT = 900_000
const GROUP = 'sale_history'
const purchases = () => require('@modules/purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })
const partitioning = () => require('@modules/partitioning/main/partition-catalog') as typeof import('@modules/partitioning/main/partition-catalog')
const port = (store = STORE, tx?: unknown) => (require('@shared/infrastructure/persistence/partitioning') as typeof import('@shared/infrastructure/persistence/partitioning')).sequelizeSqlPort(store, tx as never)
const rollup = () => require('../infrastructure/persistence/sale-cost-rollup') as typeof import('../infrastructure/persistence/sale-cost-rollup')
const writer = () => require('../infrastructure/persistence/sale-cost-line.writer') as typeof import('../infrastructure/persistence/sale-cost-line.writer')
const inTx = async <T>(store: string, work: (sql: ReturnType<typeof port>) => Promise<T>): Promise<T> =>
  await (require('@shared/infrastructure/persistence/partitioning') as typeof import('@shared/infrastructure/persistence/partitioning')).inPartitionTransaction(store, async sql => await work(sql))
// Las particiones, los disparadores y el resumen existen solo en SQLite: en PostgreSQL rige el adaptador de tabla única
// (sale-cost-single-table.integration.test.ts y sale-costing.integration.test.ts).
const sqliteOnly = process.env.TEST_DB === 'postgres' ? describe.skip : describe

sqliteOnly('Costo de ventas particionado (Parte A) — integración SQLite', () => {
  const db = () => sandbox.db.connect()
  const t = (name: string, tenant = sandbox.db.tenant) => `\`${tenant}.${name}\``
  const product = () => sandbox.db.models.Product.schema(sandbox.db.tenant)
  const cash = () => new (require('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)
  const costing = (transaction: unknown, now: number, store?: unknown) => new (require('../application/sale-costing').SaleCosting)(STORE, transaction, { now: () => new Date(now), store })
  const layer = async (id: string) => (await db().query(`SELECT "qtyOnHand","valueMinor" FROM ${t('inventory_cost_layers')} WHERE "unitId"=:id`, { replacements: { id }, type: 'SELECT' }))[0]
  const entry = async (sourceType: string, sourceId: string) => await db().query(
    `SELECT a."code" AS "account", l."debitMinor" AS "debit", l."creditMinor" AS "credit" FROM ${t('journal_entry_lines')} l
     JOIN ${t('journal_entries')} e ON e."id"=l."entryId" JOIN ${t('accounting_accounts')} a ON a."id"=l."accountId"
     WHERE e."sourceType"=:sourceType AND e."sourceId"=:sourceId ORDER BY l."lineNo"`, { replacements: { sourceType, sourceId }, type: 'SELECT' })
  /** Todas las filas de costo (columnas explícitas), con la partición de cada una. */
  const costRows = async (store = STORE, where = '1=1') => {
    const sql = port(store)
    const tables = await partitioning().partitionRouter.forRange(sql, 'sale_cost_line', null, null)

    if (!tables.length) return []

    return await sql.query<Record<string, unknown>>(tables.map(table => `SELECT '${table.partitionKey}' AS "partition", "saleId","saleRef","kind","unitType","unitId","sourceUnitId","categoryId","qty","costMinor","costSource","recognizedAtMs","createdAtMs" FROM ${String(table)} WHERE ${where}`).join(' UNION ALL ') + ' ORDER BY 1, "recognizedAtMs", "saleRef", "kind"')
  }
  const addSale = async (saleId: string, pCodeRef: string, atMs: number, store = STORE): Promise<string> => await inTx(store, async sql => {
    const tables = await partitioning().partitionRouter.forWrite(sql, GROUP, new Date(atMs))

    await sql.exec(`INSERT INTO ${tables.sale} ("saleId","pCodeRef","shoppingCartRefCode","createdAtMs","totalProductsPrice") VALUES (:saleId,:p,:c,:at,0)`, { saleId, p: pCodeRef, c: `cart-${saleId}`, at: atMs })
    const [{ saleNo }] = await sql.query<{ saleNo: number }>(`SELECT "saleNo" FROM ${tables.sale} WHERE "saleId"=:saleId`, { saleId })

    await sql.exec(`INSERT INTO ${sql.table('sale_index')} ("saleId","pCodeRef","partitionKey","saleNo","createdAtMs","idStatus","pSState","updatedAtMs") VALUES (:saleId,:p,:k,:no,:at,'done','1',:at)`,
      { saleId, p: pCodeRef, k: tables.partitionKey, no: saleNo, at: atMs })

    return tables.partitionKey
  })
  const sell = async (saleRef: string, saleId: string, lines: Array<[string, number]>, at: number, store?: unknown) => await cash().transaction(async (tx: unknown, transaction: unknown) => {
    for (const [id, qty] of lines) {
      const row = await product().findOne({ attributes: ['stock'], where: { pId: id }, raw: true, transaction }) as { stock: number }

      await product().update({ stock: Number(row.stock) - qty }, { where: { pId: id }, transaction })
      await costing(transaction, at, store).issue({ unitType: 'PRODUCT', unitId: id }, qty, saleRef)
    }
    await costing(transaction, at, store).post(tx, { saleRef, saleId, actorId: actor.id, accountingDate: '2026-12-09' })
  })
  const refund = async (saleId: string, id: string, qty: number, docRef: string, at: number, store?: unknown) => await cash().transaction(async (tx: unknown, transaction: unknown) => {
    const row = await product().findOne({ attributes: ['stock'], where: { pId: id }, raw: true, transaction }) as { stock: number }

    await product().update({ stock: Number(row.stock) + qty }, { where: { pId: id }, transaction })
    await costing(transaction, at, store).restore(tx, { saleId, unit: { unitType: 'PRODUCT', unitId: id }, qty, docRef, actorId: actor.id, accountingDate: '2026-12-09' })
  })
  const newProduct = async (name: string, stock: number, valueMinor: number | null, carProId?: string) => {
    const id = String((await product().create({ pName: name, pCode: name.slice(0, 3), ProPrice: 1000, pState: 1, idStore: STORE, manageStock: true, stock, ...(carProId ? { carProId } : {}) })).get('pId'))

    if (valueMinor !== null) {
      await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: `open-${id}`, lines: [{ unitType: 'PRODUCT', unitId: id, unitCost: '1' }] }, context())
      await db().query(`UPDATE ${t('inventory_cost_layers')} SET "valueMinor"=:v WHERE "unitId"=:id`, { replacements: { v: valueMinor, id } })
    }

    return id
  }
  /** Tabla antigua `sale_cost_lines` (la migración real la elimina): se crea limpia para la migración y el adaptador de tabla única. */
  const freshOldTable = async () => {
    await db().query(`DROP TABLE IF EXISTS ${t('sale_cost_lines')}`)
    const { saleCostLineColumns } = require('../infrastructure/db/sequelize/models/sequelize-cost-layer.model')

    await db().getQueryInterface().createTable({ tableName: 'sale_cost_lines', schema: sandbox.db.tenant }, saleCostLineColumns)
  }
  const oldRow = async (r: { id: string, saleRef: string, saleId: string | null, kind: string, unitId: string, qty: number, cost: number | null, at: string, source?: string | null }) =>
    await db().query(`INSERT INTO ${t('sale_cost_lines')} ("id","idStore","saleRef","saleId","kind","docRef","unitType","unitId","qty","costMinor","costSource","sourceUnitId","createdAt")
      VALUES (:id,:store,:saleRef,:saleId,:kind,NULL,'PRODUCT',:unitId,:qty,:cost,:src,:source,:at)`,
    { replacements: { ...r, store: STORE, source: r.source ?? null, src: r.cost === null ? 'UNKNOWN' : 'VALUED' } })

  beforeAll(async () => {
    await sandbox.setup()
    // Trimestres anteriores al de hoy: la política del grupo parte del 2025 para que las ventas de 2026 tengan su propia partición.
    await db().query(`UPDATE ${t('partition_policy')} SET "activeFromUtc"='2025-01-01T00:00:00.000Z'`)
  })
  afterAll(async () => { await sandbox.teardown() })

  it('la plantilla v4 crea sale_cost_line con los índices y la hora de reconocimiento; el slot coincide con el del resumen de ventas', async () => {
    const { COST_SLOT_MS } = require('../infrastructure/persistence/sale-cost-line.partition')
    const { SALE_SLOT_MS } = require('@modules/status_order/infrastructure/persistence/sale-history.views')

    expect(COST_SLOT_MS).toBe(SALE_SLOT_MS)
    const { saleHistoryGroup } = require('@modules/status_order/infrastructure/persistence/sale-history.partitions')

    expect(saleHistoryGroup.templateVersion).toBe(4)
    await addSale('tpl-sale', 'TPL-1', ms('2026-02-10T15:00:00.000Z'))
    const sql = port()
    const [table] = await partitioning().partitionRouter.forRange(sql, 'sale_cost_line', null, null)

    expect(table.partitionKey).toBe('2026Q1')
    const indexes = await sql.query<{ name: string }>('SELECT "name" FROM sqlite_master WHERE "type"=\'index\' AND "tbl_name"=:t AND "name" LIKE \'px\\_%\' ESCAPE \'\\\'', { t: String(table).replace(/^"|"$/g, '') })

    expect(indexes).toHaveLength(4)
    const triggers = await sql.query<{ name: string }>('SELECT "name" FROM sqlite_master WHERE "type"=\'trigger\' AND "tbl_name"=:t', { t: String(table).replace(/^"|"$/g, '') })

    expect(triggers).toHaveLength(3)
  })

  it('upgradeTemplates lleva una partición v3 sin sale_cost_line a v4 y es reanudable (segunda corrida no hace nada)', async () => {
    const { partitionLifecycle } = partitioning()

    await inTx(STORE, async sql => {
      await sql.exec(`DROP TABLE IF EXISTS ${sql.table('sale_cost_line_p_2026_q1')}`)
      await sql.exec(`DELETE FROM ${sql.table('partition_registry')} WHERE "logicalTable"='sale_cost_line'`)
      await sql.exec(`UPDATE ${sql.table('partition_registry')} SET "templateVersion"=3 WHERE "partitionGroup"='sale_history'`)
    })
    const first = await inTx(STORE, async sql => await partitionLifecycle.upgradeTemplates(sql))

    expect(first.filter(u => u.logicalTable === 'sale_cost_line').map(u => u.partitionKey)).toContain('2026Q1')
    expect(first.filter(u => u.logicalTable === 'sale').every(u => u.from === 3 && u.to === 4)).toBe(true)
    const second = await inTx(STORE, async sql => await partitionLifecycle.upgradeTemplates(sql))

    expect(second).toEqual([])
    const sql = port()

    expect((await sql.query<{ v: number }>(`SELECT "templateVersion" AS "v" FROM ${sql.table('partition_registry')} WHERE "logicalTable"='sale_cost_line' AND "partitionKey"='2026Q1'`))[0].v).toBe(4)
  })

  describe('venta, devolución en otro trimestre y cambio de costo', () => {
    let rice: string
    let beans: string
    const SALE_AT = ms('2026-02-10T15:00:00.000Z')
    const RETURN_AT = ms('2026-08-20T12:00:00.000Z')

    beforeAll(async () => {
      rice = await newProduct('Arroz', 10, 10000, 'cat-arroz')
      beans = await newProduct('Frijol', 5, null)
    })

    it('la venta guarda el costo en la partición de su trimestre con recognizedAtMs de la venta; costo desconocido queda nulo', async () => {
      const key = await addSale('sale-part-1', 'PART-1', SALE_AT)

      expect(key).toBe('2026Q1')
      await sell('PART-1', 'sale-part-1', [[rice, 4], [beans, 2]], SALE_AT)
      expect(await costRows(STORE, '"saleRef"=\'PART-1\'')).toEqual([
        { partition: '2026Q1', saleId: 'sale-part-1', saleRef: 'PART-1', kind: 'SALE', unitType: 'PRODUCT', unitId: rice, sourceUnitId: null, categoryId: 'cat-arroz', qty: 4, costMinor: 4000, costSource: 'VALUED', recognizedAtMs: SALE_AT, createdAtMs: SALE_AT },
        { partition: '2026Q1', saleId: 'sale-part-1', saleRef: 'PART-1', kind: 'SALE', unitType: 'PRODUCT', unitId: beans, sourceUnitId: null, categoryId: null, qty: 2, costMinor: null, costSource: 'UNKNOWN', recognizedAtMs: SALE_AT, createdAtMs: SALE_AT }
      ])
      expect(await entry('SALE_COST', 'PART-1')).toEqual([{ account: '6135', debit: 4000, credit: 0 }, { account: '1435', debit: 0, credit: 4000 }])
    })

    it('una venta que falla no deja filas de costo (la transacción las descarta) ni queda nada en memoria', async () => {
      await addSale('sale-part-fail', 'PART-FAIL', SALE_AT)
      const before = (await costRows()).length

      await expect(cash().transaction(async (tx: unknown, transaction: unknown) => {
        await costing(transaction, SALE_AT).issue({ unitType: 'PRODUCT', unitId: rice }, 1, 'PART-FAIL')
        await costing(transaction, SALE_AT).post(tx, { saleRef: 'PART-FAIL', saleId: 'sale-part-fail', actorId: actor.id, accountingDate: '2026-12-09' })
        throw new Error('falla posterior')
      })).rejects.toThrow('falla posterior')
      expect((await costRows()).length).toBe(before)
      expect(await layer(rice)).toMatchObject({ qtyOnHand: 6, valueMinor: 6000 })
    })

    it('la devolución confirmada meses después queda en el trimestre de la venta original, se reconoce en su fecha y usa el costo congelado', async () => {
      // El costo actual de la unidad cambia (promedio 10000 por unidad): el histórico no debe moverse.
      await db().query(`UPDATE ${t('inventory_cost_layers')} SET "valueMinor"=60000 WHERE "unitId"=:id`, { replacements: { id: rice } })
      await refund('sale-part-1', rice, 1, 'dev-1:i1', RETURN_AT)
      const rows = await costRows(STORE, '"kind"=\'RETURN\'')

      expect(rows).toEqual([{ partition: '2026Q1', saleId: 'sale-part-1', saleRef: 'PART-1', kind: 'RETURN', unitType: 'PRODUCT', unitId: rice, sourceUnitId: null, categoryId: 'cat-arroz', qty: 1, costMinor: 1000, costSource: 'VALUED', recognizedAtMs: RETURN_AT, createdAtMs: RETURN_AT }])
      expect(await entry('REFUND_COST', `refund-cost:dev-1:i1:${rice}`)).toEqual([{ account: '1435', debit: 1000, credit: 0 }, { account: '6135', debit: 0, credit: 1000 }])
      // Segunda devolución: el costo pendiente es 4000 − 1000 repartido entre 3 unidades.
      await refund('sale-part-1', rice, 3, 'dev-2:i1', RETURN_AT + 60_000)
      expect((await costRows(STORE, '"kind"=\'RETURN\' AND "qty"=3'))[0]).toMatchObject({ costMinor: 3000, recognizedAtMs: RETURN_AT + 60_000 })
      await expect(refund('sale-part-1', rice, 1, 'dev-3:i1', RETURN_AT)).rejects.toMatchObject({ code: 'VALUATION_RETURN_EXCEEDS_SALE' })
    })

    it('los totales por periodo cuentan la venta en febrero y la devolución en agosto (loadUnitCosts, franjas, unidades y categorías)', async () => {
      const { loadUnitCosts } = require('../application/unit-costs')
      const feb = { fromMs: ms('2026-02-01T00:00:00.000Z'), toMs: ms('2026-03-01T00:00:00.000Z') }
      const aug = { fromMs: ms('2026-08-01T00:00:00.000Z'), toMs: ms('2026-09-01T00:00:00.000Z') }
      const febCosts = await loadUnitCosts(STORE, new Date(feb.fromMs), new Date(feb.toMs))

      expect(febCosts.get(`PRODUCT:${rice}`)).toEqual({ costMinor: 4000n, unknownQty: 0, soldQty: 4 })
      expect(febCosts.get(`PRODUCT:${beans}`)).toEqual({ costMinor: 0n, unknownQty: 2, soldQty: 2 })
      const augCosts = await loadUnitCosts(STORE, new Date(aug.fromMs), new Date(aug.toMs))

      expect(augCosts.get(`PRODUCT:${rice}`)).toEqual({ costMinor: -4000n, unknownQty: 0, soldQty: 0 })
      const store = new (require('../infrastructure/persistence/partitioned-sale-cost-store').PartitionedSaleCostStore)(STORE, null)

      expect(await store.slotTotals(aug)).toEqual([
        { slot: Math.floor(RETURN_AT / SLOT), kind: 'RETURN', qty: 1, costMinor: 1000n, unknownQty: 0 },
        { slot: Math.floor((RETURN_AT + 60_000) / SLOT), kind: 'RETURN', qty: 3, costMinor: 3000n, unknownQty: 0 }
      ].reduce((acc: unknown[], row) => {
        const last = acc[acc.length - 1] as { slot: number, qty: number, costMinor: bigint } | undefined

        if (last && last.slot === row.slot) { last.qty += row.qty; last.costMinor += row.costMinor } else acc.push({ ...row })

        return acc
      }, []))
      expect(await store.categoryTotals(feb)).toEqual(expect.arrayContaining([
        { categoryId: 'cat-arroz', kind: 'SALE', qty: 4, costMinor: 4000n, unknownQty: 0, extraQty: 0 }, { categoryId: '', kind: 'SALE', qty: 2, costMinor: 0n, unknownQty: 2, extraQty: 0 }
      ]))
      // Un periodo anterior a la venta no ve nada, aunque la partición de la venta exista.
      expect(await store.unitTotals({ fromMs: ms('2026-01-01T00:00:00.000Z'), toMs: ms('2026-02-01T00:00:00.000Z') })).toEqual([])
    })

    it('una devolución tardía reabre la partición sellada de su venta en lugar de bloquearse o dejar el sello falso', async () => {
      const { partitionLifecycle, partitionRegistry } = partitioning()

      await addSale('sale-part-seal', 'PART-SEAL', SALE_AT + 1000)
      await sell('PART-SEAL', 'sale-part-seal', [[rice, 1]], SALE_AT + 1000)
      await inTx(STORE, async sql => { await partitionLifecycle.sealClosedPeriods(sql, new Date('2027-06-01T00:00:00.000Z')) })
      const sealed = await partitionRegistry.find(port(), 'sale_cost_line', '2026Q1')

      expect(sealed?.state).toBe('SEALED')
      expect(await inTx(STORE, async sql => await partitionLifecycle.verify(sql))).toEqual([])
      await refund('sale-part-seal', rice, 1, 'dev-seal:i1', RETURN_AT + 5 * 86_400_000)
      const reopened = await partitionRegistry.find(port(), 'sale_cost_line', '2026Q1')

      expect(reopened?.state).toBe('OPEN')
      expect(reopened?.reopenedAt).not.toBeNull()
      expect((await costRows(STORE, '"docRef"=\'dev-seal:i1\'')).map(r => r.partition)).toEqual(['2026Q1'])
    })
  })

  describe('migración de datos desde sale_cost_lines', () => {
    const base = async () => {
      await freshOldTable()
      await addSale('mig-sale-a', 'MIG-A', ms('2026-03-05T14:59:59.000Z'))
      await addSale('mig-sale-b', 'MIG-B', ms('2026-05-05T15:59:59.000Z'))
      await oldRow({ id: 'o1', saleRef: 'MIG-A', saleId: 'mig-sale-a', kind: 'SALE', unitId: 'p1', qty: 2, cost: 500, at: '2026-03-05 15:00:00.250 +00:00' })
      await oldRow({ id: 'o2', saleRef: 'MIG-B', saleId: null, kind: 'SALE', unitId: 'p2', qty: 3, cost: null, at: '2026-05-05 16:00:00.000 +00:00' })
      await oldRow({ id: 'o3', saleRef: 'MIG-A', saleId: 'mig-sale-a', kind: 'RETURN', unitId: 'p1', qty: 1, cost: 250, at: '2026-09-01 10:00:00.500 +00:00' })
      await oldRow({ id: 'o4', saleRef: 'GHOST', saleId: 'ghost', kind: 'SALE', unitId: 'p3', qty: 1, cost: 70, at: '2026-07-07 07:00:00.000 +00:00' })
      await oldRow({ id: 'o5', saleRef: 'MIG-A', saleId: 'mig-sale-a', kind: 'SALE', unitId: 'ing', qty: 5, cost: 123, at: '2026-03-05 15:00:00.250 +00:00', source: 'dish-1' })
    }

    it('mueve cada fila a la partición de su venta, rellena recognizedAtMs, ubica la huérfana por fecha y elimina la tabla antigua', async () => {
      await base()
      const { moveSaleCostLinesToPartitions } = require('../infrastructure/persistence/sale-cost-line.migration')
      const before = (await costRows()).length
      const result = await inTx(STORE, async sql => await moveSaleCostLinesToPartitions(sql))

      expect(result).toEqual({ moved: 5, unlocated: 1, partitions: { '2026Q1': 3, '2026Q2': 1, '2026Q3': 1 } })
      const rows = await costRows(STORE, '"saleRef" IN (\'MIG-A\',\'MIG-B\',\'GHOST\')')

      expect(rows.length).toBe(5)
      expect(await costRows()).toHaveLength(before + 5)
      const pick = (unitId: string) => rows.find(row => row.unitId === unitId)

      expect(pick('p1')).toMatchObject({ partition: '2026Q1', kind: 'SALE', qty: 2, costMinor: 500, recognizedAtMs: ms('2026-03-05T14:59:59.000Z'), createdAtMs: ms('2026-03-05T15:00:00.250Z'), saleId: 'mig-sale-a' })
      expect(rows.find(row => row.kind === 'RETURN')).toMatchObject({ partition: '2026Q1', qty: 1, costMinor: 250, recognizedAtMs: ms('2026-09-01T10:00:00.500Z') })
      expect(pick('p2')).toMatchObject({ partition: '2026Q2', saleId: 'mig-sale-b', costMinor: null, costSource: 'UNKNOWN', recognizedAtMs: ms('2026-05-05T15:59:59.000Z') })
      expect(pick('p3')).toMatchObject({ partition: '2026Q3', saleId: 'ghost', costMinor: 70, recognizedAtMs: ms('2026-07-07T07:00:00.000Z') })
      expect(pick('ing')).toMatchObject({ sourceUnitId: 'dish-1', qty: 5, costMinor: 123 })
      const sql = port()

      expect((await sql.query<{ n: number }>('SELECT COUNT(*) AS "n" FROM sqlite_master WHERE "name"=:n', { n: `${sandbox.db.tenant}.sale_cost_lines` }))[0].n).toBe(0)
      // Los disparadores marcaron las franjas movidas: el resumen las calcula en vivo hasta el siguiente refresco.
      expect((await sql.query<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${sql.table('sale_cost_rollup_dirty')} WHERE "slot"=:s`, { s: Math.floor(ms('2026-09-01T10:00:00.500Z') / SLOT) }))[0].n).toBe(1)
      // Idempotente: sin tabla antigua no hay nada que mover.
      expect(await inTx(STORE, async s => await moveSaleCostLinesToPartitions(s))).toEqual({ moved: 0, unlocated: 0, partitions: {} })
      expect(await costRows()).toHaveLength(before + 5)
    })

    it('una fila que no puede escribirse revierte todo: la tabla antigua y las particiones quedan intactas', async () => {
      await freshOldTable()
      await oldRow({ id: 'g1', saleRef: 'MIG-A', saleId: 'mig-sale-a', kind: 'SALE', unitId: 'g-ok', qty: 1, cost: 10, at: '2026-03-05 15:00:00.000 +00:00' })
      await oldRow({ id: 'g2', saleRef: 'MIG-A', saleId: 'mig-sale-a', kind: 'BOGUS', unitId: 'g-bad', qty: 1, cost: 10, at: '2026-03-05 15:00:00.000 +00:00' })
      const { moveSaleCostLinesToPartitions } = require('../infrastructure/persistence/sale-cost-line.migration')
      const before = (await costRows()).length

      await expect(inTx(STORE, async sql => await moveSaleCostLinesToPartitions(sql))).rejects.toThrow()
      expect(await costRows()).toHaveLength(before)
      expect(await db().query(`SELECT "id" FROM ${t('sale_cost_lines')} ORDER BY "id"`, { type: 'SELECT' })).toEqual([{ id: 'g1' }, { id: 'g2' }])
      await db().query(`DROP TABLE ${t('sale_cost_lines')}`)
    })
  })

  describe('equivalencia entre el adaptador particionado y el de tabla única', () => {
    const SALE_AT = ms('2026-04-10T15:00:00.000Z')
    const RETURN_AT = ms('2026-11-02T09:00:00.000Z')
    const observe = async (label: 'P' | 'S') => {
      const { PartitionedSaleCostStore } = require('../infrastructure/persistence/partitioned-sale-cost-store')
      const { SingleTableSaleCostStore } = require('../infrastructure/persistence/single-table-sale-cost-store')
      const known = await newProduct(`Conocido${label}`, 9, 9000)
      const unknown = await newProduct(`Sin costo${label}`, 4, null)
      const adapter = (transaction: unknown, at: number) => label === 'P' ? new PartitionedSaleCostStore(STORE, transaction, () => new Date(at)) : new SingleTableSaleCostStore(STORE, transaction)

      if (label === 'P') await addSale(`contract-${label}`, `CT-${label}`, SALE_AT)
      const run = async (work: (transaction: unknown, tx: unknown) => Promise<void>) => await cash().transaction(async (tx: unknown, transaction: unknown) => { await work(transaction, tx) })

      await run(async (transaction, tx) => {
        for (const [id, qty] of [[known, 6], [unknown, 3]] as Array<[string, number]>) {
          await product().update({ stock: Number((await product().findOne({ attributes: ['stock'], where: { pId: id }, raw: true, transaction })).stock) - qty }, { where: { pId: id }, transaction })
          await costing(transaction, SALE_AT, adapter(transaction, SALE_AT)).issue({ unitType: 'PRODUCT', unitId: id }, qty, `CT-${label}`)
        }
        await costing(transaction, SALE_AT, adapter(transaction, SALE_AT)).post(tx, { saleRef: `CT-${label}`, saleId: `contract-${label}`, actorId: actor.id, accountingDate: '2026-12-09' })
      })
      const returns: Array<[string, number, string]> = [[known, 4, 'r1'], [known, 2, 'r2'], [unknown, 1, 'r3']]

      for (const [id, qty, doc] of returns) {
        await run(async (transaction, tx) => {
          await product().update({ stock: Number((await product().findOne({ attributes: ['stock'], where: { pId: id }, raw: true, transaction })).stock) + qty }, { where: { pId: id }, transaction })
          await costing(transaction, RETURN_AT, adapter(transaction, RETURN_AT)).restore(tx, { saleId: `contract-${label}`, unit: { unitType: 'PRODUCT', unitId: id }, qty, docRef: `${doc}-${label}`, actorId: actor.id, accountingDate: '2026-12-09' })
        })
      }
      let excess: unknown = null

      await run(async (transaction, tx) => { await costing(transaction, RETURN_AT, adapter(transaction, RETURN_AT)).restore(tx, { saleId: `contract-${label}`, unit: { unitType: 'PRODUCT', unitId: known }, qty: 1, docRef: `r9-${label}`, actorId: actor.id, accountingDate: '2026-12-09' }) }).catch((error: { code?: string }) => { excess = error.code })
      const name = (id: string) => id === known ? 'known' : 'unknown'
      const store = adapter(null, RETURN_AT)
      const range = { fromMs: SALE_AT - 3_600_000, toMs: RETURN_AT + 3_600_000 }
      const mine = (row: { unitId: string }) => row.unitId === known || row.unitId === unknown

      return {
        excess,
        entries: [await entry('SALE_COST', `CT-${label}`), await entry('REFUND_COST', `refund-cost:r1-${label}:${known}`), await entry('REFUND_COST', `refund-cost:r2-${label}:${known}`), await entry('REFUND_COST', `refund-cost:r3-${label}:${unknown}`)],
        units: (await store.unitTotals(range)).filter(mine).map((row: { unitId: string, kind: string, qty: number, costMinor: bigint, unknownQty: number }) => ({ ...row, unitId: name(row.unitId) })).sort((a: { unitId: string, kind: string }, b: { unitId: string, kind: string }) => `${a.unitId}${a.kind}`.localeCompare(`${b.unitId}${b.kind}`)),
        slots: (await store.slotTotals(range)).filter((row: { slot: number }) => [Math.floor(SALE_AT / SLOT), Math.floor(RETURN_AT / SLOT)].includes(row.slot)),
        open: (await store.openUnknownUnits(range)).filter(mine).map((row: { unitId: string, qty: number }) => [name(row.unitId), row.qty]),
        openReturnOnly: (await store.openUnknownUnits({ fromMs: SALE_AT + 1, toMs: range.toMs })).filter(mine).map((row: { unitId: string, qty: number }) => [name(row.unitId), row.qty]),
        unitCosts: [...(await require('../application/unit-costs').loadUnitCosts(STORE, new Date(range.fromMs), new Date(range.toMs), store)).entries()].filter(([key]: [string]) => key.endsWith(known) || key.endsWith(unknown)).map(([key, value]: [string, unknown]) => [key.replace(known, 'known').replace(unknown, 'unknown'), value]).sort((a: unknown[], b: unknown[]) => String(a[0]).localeCompare(String(b[0])))
      }
    }

    it('misma suite de contrato: mismos importes, errores, asientos y totales con ambos adaptadores', async () => {
      await freshOldTable()
      const partitioned = await observe('P')
      const single = await observe('S')

      expect(partitioned.excess).toBe('VALUATION_RETURN_EXCEEDS_SALE')
      expect(partitioned.units).toEqual([
        { unitType: 'PRODUCT', unitId: 'known', kind: 'RETURN', qty: 6, costMinor: 6000n, unknownQty: 0 },
        { unitType: 'PRODUCT', unitId: 'known', kind: 'SALE', qty: 6, costMinor: 6000n, unknownQty: 0 },
        { unitType: 'PRODUCT', unitId: 'unknown', kind: 'RETURN', qty: 1, costMinor: 0n, unknownQty: 1 },
        { unitType: 'PRODUCT', unitId: 'unknown', kind: 'SALE', qty: 3, costMinor: 0n, unknownQty: 3 }
      ])
      // 3 vendidas y 1 devuelta sin costo de la misma venta: faltan 2; si solo se mira la devolución, falta 1.
      expect(partitioned.open).toEqual([['unknown', 2]])
      expect(partitioned.openReturnOnly).toEqual([['unknown', 1]])
      expect(partitioned.entries[1]).toEqual([{ account: '1435', debit: 4000, credit: 0 }, { account: '6135', debit: 0, credit: 4000 }])
      expect(partitioned.entries[2]).toEqual([{ account: '1435', debit: 2000, credit: 0 }, { account: '6135', debit: 0, credit: 2000 }])
      expect(single).toEqual(partitioned)
      await db().query(`DROP TABLE IF EXISTS ${t('sale_cost_lines')}`)
    })
  })

  describe('resumen de costo por franja', () => {
    const T0 = ms('2026-02-10T15:00:00.000Z')
    const row = (over: Record<string, unknown>) => ({
      saleId: null, saleRef: 'R', kind: 'SALE', docRef: null, unitType: 'PRODUCT', unitId: 'u1', sourceUnitId: null, categoryId: null, qty: 1, costMinor: 0n, costSource: 'VALUED', createdAtMs: T0, recognizedAtMs: T0, ...over
    })
    const rows = [
      row({ unitId: 'u1', categoryId: 'c1', qty: 2, costMinor: 200n, recognizedAtMs: T0 + 60_000 }),
      row({ unitId: 'u1', categoryId: 'c1', qty: 1, costMinor: 100n, recognizedAtMs: T0 + 14 * 60_000 }),
      row({ unitId: 'u2', qty: 3, costMinor: null, recognizedAtMs: T0 + 16 * 60_000 }),
      row({ unitType: 'EXTRA', unitId: 'x2', qty: 1, costMinor: 50n, recognizedAtMs: T0 + 16 * 60_000 + 1000 }),
      row({ unitId: 'ing', sourceUnitId: 'dish', categoryId: 'c2', qty: 2, costMinor: 40n, recognizedAtMs: T0 + 31 * 60_000 }),
      row({ kind: 'RETURN', unitId: 'u1', categoryId: 'c1', qty: 1, costMinor: 100n, recognizedAtMs: T0 + 40 * 60_000 })
    ]
    const hour = { fromMs: T0, toMs: T0 + 3_600_000 }
    const expectedSlots = [
      { slot: T0 / SLOT, kind: 'SALE', qty: 3, costMinor: 300n, unknownQty: 0 },
      { slot: T0 / SLOT + 1, kind: 'SALE', qty: 4, costMinor: 50n, unknownQty: 3 },
      { slot: T0 / SLOT + 2, kind: 'SALE', qty: 2, costMinor: 40n, unknownQty: 0 },
      { slot: T0 / SLOT + 2, kind: 'RETURN', qty: 1, costMinor: 100n, unknownQty: 0 }
    ]
    const sorted = <T extends { kind: string }>(list: T[]) => [...list].sort((a, b) => JSON.stringify(a, (_k, v) => typeof v === 'bigint' ? v.toString() : v).localeCompare(JSON.stringify(b, (_k, v) => typeof v === 'bigint' ? v.toString() : v)))
    const store = () => port()

    beforeAll(async () => {
      // Todo el resumen en limpio para medir solo estas filas.
      await inTx(STORE, async sql => { for (const table of await partitioning().partitionRouter.forRange(sql, 'sale_cost_line', null, null)) await sql.exec(`DELETE FROM ${table}`) })
      await inTx(STORE, async sql => {
        await rollup().installSaleCostRollup(sql)
        await rollup().resetSaleCostRollup(sql)
        // Dos devoluciones y una venta en trimestres distintos a los de la hora consultada: viven en la partición de su venta (2026_q1)
        const table = await writer().costTableFor(sql, '2026Q1')

        await writer().insertCostLines(sql, table, rows as never)
        await writer().insertCostLines(sql, table, [row({ kind: 'RETURN', unitId: 'u1', categoryId: 'c1', qty: 1, costMinor: 77n, recognizedAtMs: ms('2026-08-01T00:07:00.000Z') }) as never])
      })
    })

    it('antes de cualquier refresco la lectura es exacta (todo se calcula en vivo)', async () => {
      expect(sorted(await rollup().rollupCostSlots(store(), hour))).toEqual(sorted(expectedSlots as never))
      expect(sorted(await rollup().rollupCostByUnit(store(), hour))).toEqual(sorted([
        { unitType: 'PRODUCT', unitId: 'u1', kind: 'SALE', qty: 3, costMinor: 300n, unknownQty: 0 },
        { unitType: 'PRODUCT', unitId: 'u2', kind: 'SALE', qty: 3, costMinor: 0n, unknownQty: 3 },
        { unitType: 'EXTRA', unitId: 'x2', kind: 'SALE', qty: 1, costMinor: 50n, unknownQty: 0 },
        { unitType: 'PRODUCT', unitId: 'dish', kind: 'SALE', qty: 2, costMinor: 40n, unknownQty: 0 },
        { unitType: 'PRODUCT', unitId: 'u1', kind: 'RETURN', qty: 1, costMinor: 100n, unknownQty: 0 }
      ] as never))
      expect(sorted(await rollup().rollupCostByCategory(store(), hour))).toEqual(sorted([
        { categoryId: 'c1', kind: 'SALE', qty: 3, costMinor: 300n, unknownQty: 0, extraQty: 0 }, { categoryId: '', kind: 'SALE', qty: 4, costMinor: 50n, unknownQty: 3, extraQty: 1 },
        { categoryId: 'c2', kind: 'SALE', qty: 2, costMinor: 40n, unknownQty: 0, extraQty: 0 }, { categoryId: 'c1', kind: 'RETURN', qty: 1, costMinor: 100n, unknownQty: 0, extraQty: 0 }
      ] as never))
      // La devolución de agosto (partición del primer trimestre) cuenta en agosto y no en febrero.
      expect(await rollup().rollupCostSlots(store(), { fromMs: ms('2026-08-01T00:00:00.000Z'), toMs: ms('2026-09-01T00:00:00.000Z') })).toEqual([
        { slot: Math.floor(ms('2026-08-01T00:07:00.000Z') / SLOT), kind: 'RETURN', qty: 1, costMinor: 77n, unknownQty: 0 }])
    })

    it('tras el refresco las franjas limpias salen del resumen con los mismos valores y la reconciliación da cero', async () => {
      expect(await inTx(STORE, async sql => await rollup().refreshSaleCostRollup(sql))).toBeGreaterThan(0)
      const sql = port()

      expect((await sql.query<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${sql.table('sale_cost_rollup_dirty')}`))[0].n).toBe(0)
      expect((await sql.query<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${sql.table('sale_cost_rollup_slot')}`))[0].n).toBe(5)
      expect((await sql.query<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${sql.table('sale_cost_rollup')}`))[0].n).toBe(6)
      expect(sorted(await rollup().rollupCostSlots(store(), hour))).toEqual(sorted(expectedSlots as never))
      expect(await rollup().rollupCostByCategory(store(), hour)).toContainEqual({ categoryId: '', kind: 'SALE', qty: 4, costMinor: 50n, unknownQty: 3, extraQty: 1 })
      expect(await rollup().reconcileSaleCost(store(), { fromMs: ms('2026-01-01T00:00:00.000Z'), toMs: ms('2027-01-01T00:00:00.000Z') })).toEqual([])
    })

    it('rango largo (año) con el índice cubriente: mismos totales por unidad y categoría que sin índice; rango corto no lo usa', async () => {
      const year = { fromMs: ms('2026-01-01T00:00:00.000Z'), toMs: ms('2027-01-01T00:00:00.000Z') }
      const sql = port()
      const indexes = async () => (await sql.query<{ name: string }>('SELECT "name" FROM sqlite_master WHERE "type"=\'index\' AND "name" LIKE \'%sale_cost_rollup_by_%\' ORDER BY "name"')).map(row => row.name.split('.').pop())

      expect(await indexes()).toEqual(['sale_cost_rollup_by_category', 'sale_cost_rollup_by_unit'])
      const withIndex = { unit: sorted(await rollup().rollupCostByUnit(store(), year)), category: sorted(await rollup().rollupCostByCategory(store(), year)) }
      const planOf = async (from: number, to: number) => (await sql.query<{ detail: string }>(`EXPLAIN QUERY PLAN SELECT "unitType" FROM ${sql.table('sale_cost_rollup')} ${to - from >= rollup().LONG_RANGE_SLOTS ? `INDEXED BY ${sql.table('sale_cost_rollup_by_unit')}` : ''} WHERE "slot" >= :from AND "slot" < :to GROUP BY "unitType", "unitId", "kind"`, { from, to })).map(row => row.detail).join(' | ')

      expect(await planOf(0, rollup().LONG_RANGE_SLOTS)).toContain('COVERING INDEX')
      expect(await planOf(0, 4)).toContain('PRIMARY KEY')
      // Sin los índices (comercio aún no migrado) la consulta cae a la clave primaria con la misma respuesta.
      await inTx(STORE, async tx => { for (const index of ['sale_cost_rollup_by_unit', 'sale_cost_rollup_by_category']) await tx.exec(`DROP INDEX ${tx.table(index)}`) })
      // Copia aislada del módulo (sin la caché de índices ya vistos), sin tocar el registro de módulos del resto de la suite.
      let fresh: typeof import('../infrastructure/persistence/sale-cost-rollup') = rollup()

      jest.isolateModules(() => { fresh = require('../infrastructure/persistence/sale-cost-rollup') })
      expect({ unit: sorted(await fresh.rollupCostByUnit(store(), year)), category: sorted(await fresh.rollupCostByCategory(store(), year)) }).toEqual(withIndex)
      await inTx(STORE, async tx => { await fresh.installSaleCostRollupIndexes(tx) })
    })

    it('bordes parciales y franja sucia se calculan en vivo: una fila nueva se ve sin refrescar', async () => {
      // [T0+5min, T0+50min): bordes parciales de la primera y última franjas.
      const partial = { fromMs: T0 + 5 * 60_000, toMs: T0 + 50 * 60_000 }

      expect(sorted(await rollup().rollupCostSlots(store(), partial))).toEqual(sorted([
        { slot: T0 / SLOT, kind: 'SALE', qty: 1, costMinor: 100n, unknownQty: 0 }, expectedSlots[1], expectedSlots[2], expectedSlots[3]] as never))
      await inTx(STORE, async sql => { await writer().insertCostLines(sql, await writer().costTableFor(sql, '2026Q1'), [row({ unitId: 'u1', categoryId: 'c1', qty: 5, costMinor: 500n, recognizedAtMs: T0 + 2 * 60_000 }) as never]) })
      const sql = port()

      expect((await sql.query<{ slot: number }>(`SELECT "slot" FROM ${sql.table('sale_cost_rollup_dirty')}`)).map(r => Number(r.slot))).toEqual([T0 / SLOT])
      expect((await rollup().rollupCostSlots(store(), hour)).find(s => s.slot === T0 / SLOT && s.kind === 'SALE')).toEqual({ slot: T0 / SLOT, kind: 'SALE', qty: 8, costMinor: 800n, unknownQty: 0 })
      // Lo almacenado sigue en 300 hasta el refresco; la reconciliación ignora la franja sucia.
      expect((await sql.query<{ c: number }>(`SELECT "costMinor" AS "c" FROM ${sql.table('sale_cost_rollup_slot')} WHERE "slot"=:s AND "kind"='SALE'`, { s: T0 / SLOT }))[0].c).toBe(300)
      expect(await rollup().reconcileSaleCost(store(), hour)).toEqual([])
      await inTx(STORE, async s => { await rollup().refreshSaleCostRollup(s) })
      expect((await rollup().rollupCostSlots(store(), hour)).find(s => s.slot === T0 / SLOT && s.kind === 'SALE')?.costMinor).toBe(800n)
    })

    it('la reconciliación detecta una discrepancia inyectada en el resumen (franja y detalle)', async () => {
      await db().query(`UPDATE ${t('sale_cost_rollup_slot')} SET "costMinor"="costMinor"+7 WHERE "slot"=:s AND "kind"='SALE'`, { replacements: { s: T0 / SLOT + 1 } })
      await db().query(`UPDATE ${t('sale_cost_rollup')} SET "qty"="qty"+1 WHERE "slot"=:s AND "kind"='SALE' AND "unitId"='dish'`, { replacements: { s: T0 / SLOT + 2 } })
      const diffs = await rollup().reconcileSaleCost(store(), hour)

      expect(diffs.map(d => ({ slot: d.slot, kind: d.kind, level: d.level, stored: d.stored, direct: d.direct }))).toEqual(expect.arrayContaining([
        { slot: T0 / SLOT + 1, kind: 'SALE', level: 'slot', stored: { qty: 4, costMinor: 57n, unknownQty: 3 }, direct: { qty: 4, costMinor: 50n, unknownQty: 3 } },
        { slot: T0 / SLOT + 2, kind: 'SALE', level: 'detail', stored: { qty: 3, costMinor: 40n, unknownQty: 0 }, direct: { qty: 2, costMinor: 40n, unknownQty: 0 } }
      ]))
      expect(diffs).toHaveLength(2)
      // Y una reconstrucción lo repara.
      await rollup().rebuildSaleCostRollup(db(), STORE)
      expect(await rollup().reconcileSaleCost(store(), hour)).toEqual([])
    })

    it('la reconstrucción por lotes se interrumpe, las lecturas siguen exactas y se reanuda hasta cero pendientes', async () => {
      const first = await rollup().rebuildSaleCostRollup(db(), STORE, { batch: 1, maxBatches: 2 })

      expect(first.folded).toBe(2)
      expect(first.pending).toBeGreaterThan(0)
      expect(sorted(await rollup().rollupCostSlots(store(), hour)).find(s => s.slot === T0 / SLOT && s.kind === 'SALE')).toEqual({ slot: T0 / SLOT, kind: 'SALE', qty: 8, costMinor: 800n, unknownQty: 0 })
      const resumed = await rollup().rebuildSaleCostRollup(db(), STORE, { batch: 1, restart: false })

      expect(resumed.pending).toBe(0)
      expect(resumed.folded).toBe(first.pending)
      expect(await rollup().reconcileSaleCost(store(), { fromMs: ms('2026-01-01T00:00:00.000Z'), toMs: ms('2027-01-01T00:00:00.000Z') })).toEqual([])
      // Idempotente: otra pasada sin cambios no pliega nada.
      expect(await rollup().syncSaleCostRollup(db(), STORE)).toBe(0)
    })
  })

  it('dos comercios no se ven: sus particiones, resúmenes y totales son independientes', async () => {
    await sandbox.db.models.User.schema('public').create({ id: 'owner-cost-part-b', email: 'owner-b@test.local', name: 'owner-b' })
    await sandbox.db.models.Store.schema('public').create({ idStore: STORE_B, id: 'owner-cost-part-b', storeName: 'Tienda B', deliveryTimeMinutes: 30, emailStore: 'b@test.local', storePhone: '3000000001' })
    await (await sandbox.db.umzug.createUmzugMigrator(require('@shared/utils/tenant.utils').getTenantName(STORE_B))).up()
    const at = ms('2026-02-10T15:05:00.000Z')

    await inTx(STORE_B, async sql => {
      await writer().insertCostLines(sql, await writer().costTableFor(sql, '2026Q1'), [{ saleId: 'b-sale', saleRef: 'B-1', kind: 'SALE', docRef: null, unitType: 'PRODUCT', unitId: 'only-b', sourceUnitId: null, categoryId: null, qty: 9, costMinor: 9n, costSource: 'VALUED', createdAtMs: at, recognizedAtMs: at }])
    })
    const range = { fromMs: ms('2026-02-01T00:00:00.000Z'), toMs: ms('2026-03-01T00:00:00.000Z') }

    expect((await rollup().rollupCostByUnit(port(STORE_B), range)).map(r => r.unitId)).toEqual(['only-b'])
    expect((await rollup().rollupCostByUnit(port(STORE), range)).map(r => r.unitId)).not.toContain('only-b')
    expect((await costRows(STORE, '"unitId"=\'only-b\''))).toEqual([])
    expect((await costRows(STORE_B)).map(r => r.unitId)).toEqual(['only-b'])
  })
})
