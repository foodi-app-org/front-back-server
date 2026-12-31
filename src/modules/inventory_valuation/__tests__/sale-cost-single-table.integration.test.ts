/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = '5d1c7a50-3b0e-4c7e-9a52-2f0a6b8e1c01'
const actor = { id: '9b2e4c11-7f6d-4a35-8c90-1d3e5f7a9b02', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const purchases = () => require('@modules/purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })
const SLOT = 900_000

/** Contrato del adaptador de tabla única (SQLite y PostgreSQL): mismos importes y totales que el particionado. */
describe('Costo de ventas — adaptador de tabla única', () => {
  const db = () => sandbox.db.connect()
  const t = (name: string) => db().getDialect() === 'postgres' ? `"${sandbox.db.tenant}"."${name}"` : `\`${sandbox.db.tenant}.${name}\``
  const product = () => sandbox.db.models.Product.schema(sandbox.db.tenant)
  const cash = () => new (require('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)
  const store = (transaction: unknown) => new (require('../infrastructure/persistence/single-table-sale-cost-store').SingleTableSaleCostStore)(STORE, transaction)
  const costing = (transaction: unknown, now: number) => new (require('../application/sale-costing').SaleCosting)(STORE, transaction, { now: () => new Date(now), store: store(transaction) })
  const entry = async (sourceType: string, sourceId: string) => await db().query(
    `SELECT a."code" AS "account", l."debitMinor" AS "debit", l."creditMinor" AS "credit" FROM ${t('journal_entry_lines')} l
     JOIN ${t('journal_entries')} e ON e."id"=l."entryId" JOIN ${t('accounting_accounts')} a ON a."id"=l."accountId"
     WHERE e."sourceType"=:sourceType AND e."sourceId"=:sourceId ORDER BY l."lineNo"`, { replacements: { sourceType, sourceId }, type: 'SELECT' })
  const SALE_AT = Date.parse('2026-04-10T15:00:00.000Z')
  const RETURN_AT = Date.parse('2026-11-02T09:00:00.000Z')
  let known: string
  let unknown: string

  beforeAll(async () => {
    await sandbox.setup()
    if (db().getDialect() === 'sqlite') {
      // La migración de particiones elimina la tabla única en SQLite; este contrato la necesita.
      await db().query(`DROP TABLE IF EXISTS ${t('sale_cost_lines')}`)
      await db().getQueryInterface().createTable({ tableName: 'sale_cost_lines', schema: sandbox.db.tenant }, require('../infrastructure/db/sequelize/models/sequelize-cost-layer.model').saleCostLineColumns)
    }
    known = String((await product().create({ pName: 'Conocido', pCode: 'K', ProPrice: 1000, pState: 1, idStore: STORE, manageStock: true, stock: 9 })).get('pId'))
    unknown = String((await product().create({ pName: 'Sin costo', pCode: 'S', ProPrice: 1000, pState: 1, idStore: STORE, manageStock: true, stock: 4 })).get('pId'))
    await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: 'single-open', lines: [{ unitType: 'PRODUCT', unitId: known, unitCost: '1' }] }, context())
    await db().query(`UPDATE ${t('inventory_cost_layers')} SET "valueMinor"=9000 WHERE "unitId"=:id`, { replacements: { id: known } })
  })
  afterAll(async () => { await sandbox.teardown() })

  it('venta, devoluciones sucesivas, exceso y totales por periodo con importes exactos', async () => {
    await cash().transaction(async (tx: unknown, transaction: unknown) => {
      for (const [id, qty] of [[known, 6], [unknown, 3]] as Array<[string, number]>) {
        const row = await product().findOne({ attributes: ['stock'], where: { pId: id }, raw: true, transaction }) as { stock: number }

        await product().update({ stock: Number(row.stock) - qty }, { where: { pId: id }, transaction })
        await costing(transaction, SALE_AT).issue({ unitType: 'PRODUCT', unitId: id }, qty, 'SINGLE-1')
      }
      await costing(transaction, SALE_AT).post(tx, { saleRef: 'SINGLE-1', saleId: 'single-sale', actorId: actor.id, accountingDate: '2026-12-09' })
    })
    expect(await entry('SALE_COST', 'SINGLE-1')).toEqual([{ account: '6135', debit: 6000, credit: 0 }, { account: '1435', debit: 0, credit: 6000 }])
    for (const [id, qty, doc] of [[known, 4, 'r1'], [known, 2, 'r2'], [unknown, 1, 'r3']] as Array<[string, number, string]>) {
      await cash().transaction(async (tx: unknown, transaction: unknown) => {
        const row = await product().findOne({ attributes: ['stock'], where: { pId: id }, raw: true, transaction }) as { stock: number }

        await product().update({ stock: Number(row.stock) + qty }, { where: { pId: id }, transaction })
        await costing(transaction, RETURN_AT).restore(tx, { saleId: 'single-sale', unit: { unitType: 'PRODUCT', unitId: id }, qty, docRef: doc, actorId: actor.id, accountingDate: '2026-12-09' })
      })
    }
    expect(await entry('REFUND_COST', `refund-cost:r1:${known}`)).toEqual([{ account: '1435', debit: 4000, credit: 0 }, { account: '6135', debit: 0, credit: 4000 }])
    await expect(cash().transaction(async (tx: unknown, transaction: unknown) => {
      await costing(transaction, RETURN_AT).restore(tx, { saleId: 'single-sale', unit: { unitType: 'PRODUCT', unitId: known }, qty: 1, docRef: 'r9', actorId: actor.id, accountingDate: '2026-12-09' })
    })).rejects.toMatchObject({ code: 'VALUATION_RETURN_EXCEEDS_SALE' })
    const range = { fromMs: SALE_AT - 3_600_000, toMs: RETURN_AT + 3_600_000 }
    const units = (await store(null).unitTotals(range)).sort((a: { unitId: string, kind: string }, b: { unitId: string, kind: string }) => `${a.unitId}${a.kind}`.localeCompare(`${b.unitId}${b.kind}`))
    const totals = (id: string) => units.filter((row: { unitId: string }) => row.unitId === id).map((row: { kind: string, qty: number, costMinor: bigint, unknownQty: number }) => [row.kind, row.qty, row.costMinor, row.unknownQty])

    expect(totals(known)).toEqual([['RETURN', 6, 6000n, 0], ['SALE', 6, 6000n, 0]])
    expect(totals(unknown)).toEqual([['RETURN', 1, 0n, 1], ['SALE', 3, 0n, 3]])
    expect(await store(null).slotTotals(range)).toEqual([
      { slot: Math.floor(SALE_AT / SLOT), kind: 'SALE', qty: 9, costMinor: 6000n, unknownQty: 3 },
      { slot: Math.floor(RETURN_AT / SLOT), kind: 'RETURN', qty: 7, costMinor: 6000n, unknownQty: 1 }
    ])
    expect(await store(null).categoryTotals(range)).toEqual(expect.arrayContaining([{ categoryId: '', kind: 'SALE', qty: 9, costMinor: 6000n, unknownQty: 3, extraQty: 0 }]))
    // Un periodo sin movimientos no devuelve nada.
    expect(await store(null).unitTotals({ fromMs: SALE_AT - 86_400_000 * 30, toMs: SALE_AT - 86_400_000 })).toEqual([])
  })

  it('la línea cuenta en la franja de su venta aunque el costo se haya calculado en la anterior', async () => {
    const issuedAt = Date.parse('2026-06-10T15:14:59.900Z')
    const soldAt = Date.parse('2026-06-10T15:15:00.100Z')
    const slot = (at: number) => ({ fromMs: Math.floor(at / SLOT) * SLOT, toMs: (Math.floor(at / SLOT) + 1) * SLOT })

    await cash().transaction(async (tx: unknown, transaction: unknown) => {
      await product().update({ stock: 1 }, { where: { pId: unknown }, transaction })
      await costing(transaction, issuedAt).issue({ unitType: 'PRODUCT', unitId: unknown }, 1, 'SINGLE-SLOT')
      await db().query(`INSERT INTO ${t('sale_index')} ("saleId","saleNo","pCodeRef","partitionKey","createdAtMs","idStatus","pSState","updatedAtMs") VALUES ('slot-sale',9001,'SINGLE-SLOT','2026Q2',:soldAt,'st','1',:soldAt)`, { replacements: { soldAt }, transaction: transaction as never })
      await costing(transaction, issuedAt).post(tx, { saleRef: 'SINGLE-SLOT', saleId: 'slot-sale', actorId: actor.id, accountingDate: '2026-06-10' })
    })
    expect(await store(null).slotTotals(slot(soldAt))).toEqual([{ slot: Math.floor(soldAt / SLOT), kind: 'SALE', qty: 1, costMinor: 0n, unknownQty: 1 }])
    expect(await store(null).slotTotals(slot(issuedAt))).toEqual([])
  })
})
