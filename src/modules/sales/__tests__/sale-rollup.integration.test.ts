/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Sale rollup (sale-rollup.ts) on a real tenant (SQLite, tenant migrations): the sale_index
 * triggers mark the changed slots, reads are exact before and after the refresh (dirty slots and
 * partial edges are computed live) and each sale's net is split among its categories to the cent.
 */
const STORE = 'store-sale-rollup-it'
const sandbox = createTenantSandbox(STORE, { id: 'cashier-1' })

jest.setTimeout(120_000)

const SLOT = 15 * 60 * 1000
// Slot-aligned base one hour ago: the sales fall in the current quarter.
const BASE = Math.floor((Date.now() - 3_600_000) / SLOT) * SLOT

describe('Totales precalculados de ventas (SQLite)', () => {
  const lazy = () => ({
    seed: require('../../status_order/__tests__/support/seed-sale') as typeof import('../../status_order/__tests__/support/seed-sale'),
    rollup: require('../infrastructure/persistence/sale-rollup') as typeof import('../infrastructure/persistence/sale-rollup'),
    ports: require('@shared/infrastructure/persistence/partitioning') as typeof import('@shared/infrastructure/persistence/partitioning')
  })
  const db = () => sandbox.db.connect()
  const port = () => lazy().ports.sequelizeSqlPort(STORE, null, db())
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const dirtySlots = async (): Promise<number[]> =>
    (await port().query<{ slot: number }>(`SELECT "slot" FROM ${table('sale_rollup_dirty')} ORDER BY 1`)).map(r => Number(r.slot))
  let done = ''
  let other = ''

  beforeAll(async () => {
    await sandbox.setup()
    const states = await port().query<{ idStatus: string, state: number }>(`SELECT "idStatus", "state" FROM ${table('order_status_types')}`)

    done = states.find(s => Number(s.state) === 4)!.idStatus
    other = states.find(s => Number(s.state) !== 4)!.idStatus
    const { seedSale } = lazy().seed

    // R1: 3 categorías de 10,00 con neto 20,00 → 666,67 c/u: el reparto en centavos da 667/667/666.
    await seedSale(STORE, {
      pCodeRef: 'RU-1', idStatus: done, createdAt: new Date(BASE + 60_000), totalProductsPrice: 30, discountAmount: 10, netTotal: 20,
      taxIncludedTotal: 1.5, tip: 2, valueDelivery: 3,
      lines: [
        { productId: 'p1', categoryId: 'cat-x', unitPrice: 10, quantity: 1 },
        { productId: 'p2', categoryId: 'cat-y', unitPrice: 10, quantity: 1 },
        { productId: 'p3', categoryId: 'cat-z', unitPrice: 10, quantity: 1 }
      ]
    })
    // R2: misma franja, otra categoría con complemento; IVA excluido fuera de la mercancía (neto 11,90 − 1,90).
    await seedSale(STORE, {
      pCodeRef: 'RU-2', idStatus: done, createdAt: new Date(BASE + 120_000), totalProductsPrice: 10, netTotal: 11.9, taxAddedTotal: 1.9,
      lines: [{ productId: 'p4', categoryId: 'cat-x', unitPrice: 8, quantity: 1, extras: [{ extraId: 'e1', unitPrice: 2 }] }]
    })
    // R3: franja siguiente, sin categoría, venta legacy sin netTotal (bruto − descuento).
    await seedSale(STORE, {
      pCodeRef: 'RU-3', idStatus: done, createdAt: new Date(BASE + SLOT + 60_000), totalProductsPrice: 50, netTotal: null, discountAmount: 5,
      lines: [{ productId: 'p5', unitPrice: 25, quantity: 2 }]
    })
  })
  afterAll(async () => { await sandbox.teardown() })

  const range = (extra: Partial<{ fromMs: number, toMs: number, statusIds: string[] }> = {}) =>
    ({ fromMs: BASE, toMs: BASE + 4 * SLOT, statusIds: [done], ...extra })
  const total = (rows: Array<{ sales: number, originalMinor: bigint, units: number }>) => ({
    sales: rows.reduce((a, r) => a + r.sales, 0),
    originalMinor: rows.reduce((a, r) => a + r.originalMinor, 0n),
    units: rows.reduce((a, r) => a + r.units, 0)
  })

  it('el trigger marca la franja de cada venta registrada', async () => {
    expect(await dirtySlots()).toEqual(expect.arrayContaining([BASE / SLOT, BASE / SLOT + 1]))
  })

  it('lee exacto antes y después de recalcular, y limpia las franjas pendientes', async () => {
    const { rollupSlots, syncSaleRollup } = lazy().rollup
    const before = await rollupSlots(port(), range())

    expect(await syncSaleRollup(db(), STORE)).toBeGreaterThan(0)
    expect(await dirtySlots()).toEqual([])
    const after = await rollupSlots(port(), range())
    const sort = (rows: typeof after) => [...rows].sort((a, b) => a.slot - b.slot)

    expect(sort(after)).toEqual(sort(before))

    const first = after.find(r => r.slot === BASE / SLOT)!

    expect(first).toMatchObject({ sales: 2, originalMinor: 2000n + 1190n, discountMinor: 1000n, taxMinor: 150n + 190n, tipMinor: 200n, deliveryMinor: 300n, units: 4 })
    expect(after.find(r => r.slot === BASE / SLOT + 1)).toMatchObject({ sales: 1, originalMinor: 4500n, units: 2 })
  })

  it('un rango que no empieza en franja exacta toma los bordes en vivo', async () => {
    const { rollupSlots } = lazy().rollup
    // Desde el minuto 1,5 de la primera franja: excluye RU-1 (minuto 1) e incluye RU-2 (minuto 2).
    const rows = await rollupSlots(port(), range({ fromMs: BASE + 90_000 }))

    expect(total(rows)).toEqual({ sales: 2, originalMinor: 1190n + 4500n, units: 3 })
    // Hasta el minuto 1 de la segunda franja (exclusivo): RU-3 (minuto 1) queda fuera.
    expect(total(await rollupSlots(port(), range({ toMs: BASE + SLOT + 60_000 })))).toEqual({ sales: 2, originalMinor: 3190n, units: 4 })
  })

  it('cambiar el estado de una venta la saca de inmediato, sin esperar el recálculo', async () => {
    const { rollupSlots, syncSaleRollup } = lazy().rollup

    await db().query(`UPDATE ${table('sale_index')} SET "idStatus" = :other WHERE "pCodeRef" = 'RU-3'`, { replacements: { other } })
    expect(await dirtySlots()).toEqual([BASE / SLOT + 1])
    expect(total(await rollupSlots(port(), range()))).toEqual({ sales: 2, originalMinor: 3190n, units: 4 })
    expect(total(await rollupSlots(port(), range({ statusIds: [other] })))).toEqual({ sales: 1, originalMinor: 4500n, units: 2 })
    await syncSaleRollup(db(), STORE)
    expect(total(await rollupSlots(port(), range()))).toEqual({ sales: 2, originalMinor: 3190n, units: 4 })
    await db().query(`UPDATE ${table('sale_index')} SET "idStatus" = :done WHERE "pCodeRef" = 'RU-3'`, { replacements: { done } })
  })

  it('una venta que llega mientras se recalcula no se pierde: la franja queda pendiente', async () => {
    const { rollupSlots, saleRollupSteps, syncSaleRollup } = lazy().rollup

    await syncSaleRollup(db(), STORE)
    await db().query(`UPDATE ${table('sale_index')} SET "idStatus" = "idStatus" WHERE "pCodeRef" = 'RU-1'`)
    // Totales calculados fuera del bloqueo con la revisión leída antes...
    const pending = await saleRollupSteps.pendingSlots(port(), 100)

    expect(pending.map(p => p.slot)).toEqual([BASE / SLOT])
    const computed = await saleRollupSteps.computeSlots(port(), pending.map(p => p.slot))

    // ...y antes de aplicarlos se registra otra venta en la misma franja.
    await lazy().seed.seedSale(STORE, { pCodeRef: 'RU-4', idStatus: done, createdAt: new Date(BASE + 300_000), totalProductsPrice: 7, lines: [{ productId: 'p6', unitPrice: 7 }] })
    const applied = await db().transaction(async t => await saleRollupSteps.applySlots(lazy().ports.sequelizeSqlPort(STORE, t, db()), pending, computed))

    expect(applied).toBe(0)
    expect(await dirtySlots()).toEqual([BASE / SLOT])
    expect(total(await rollupSlots(port(), range({ toMs: BASE + SLOT })))).toEqual({ sales: 3, originalMinor: 3190n + 700n, units: 5 })
    await syncSaleRollup(db(), STORE)
    expect(await dirtySlots()).toEqual([])
    expect(total(await rollupSlots(port(), range({ toMs: BASE + SLOT })))).toEqual({ sales: 3, originalMinor: 3190n + 700n, units: 5 })
    await db().query(`DELETE FROM ${table('sale_index')} WHERE "pCodeRef" = 'RU-4'`)
    await syncSaleRollup(db(), STORE)
  })

  it('por categoría: el neto de cada venta se reparte al centavo', async () => {
    const { rollupCategories, syncSaleRollup } = lazy().rollup
    const read = async () => Object.fromEntries((await rollupCategories(port(), range()))
      .map(r => [r.categoryId, { netMinor: r.netMinor, units: r.units }]))
    const live = await read()

    await syncSaleRollup(db(), STORE)
    const stored = await read()

    expect(stored).toEqual(live)
    expect(stored).toEqual({
      // R1 (667, empate al índice menor) + R2 completo (línea 8,00 + complemento 2,00 = 10,00).
      'cat-x': { netMinor: 667n + 1000n, units: 2 },
      'cat-y': { netMinor: 667n, units: 1 },
      'cat-z': { netMinor: 666n, units: 1 },
      '': { netMinor: 4500n, units: 2 }
    })
    const sum = Object.values(stored).reduce((a, r) => a + r.netMinor, 0n)

    expect(sum).toBe(2000n + 1000n + 4500n)
  })

  it('por producto con productId: solo ese producto, idéntico a su fila sin filtro (en vivo y almacenado)', async () => {
    const { rollupProducts, syncSaleRollup } = lazy().rollup
    const row = async (productId?: string) => (await rollupProducts(port(), { ...range(), productId })).filter(r => !productId || r.productId === productId)
    const pick = async (id: string) => (await row()).find(r => r.productId === id)
    const live = await row('p4')

    expect(live).toEqual([await pick('p4')])
    await syncSaleRollup(db(), STORE)
    const stored = await row('p4')

    expect(stored).toEqual(live)
    expect(await rollupProducts(port(), { ...range(), productId: 'p4' })).toEqual([{ productId: 'p4', netMinor: 1000n, units: 1 }])
  })

  it('actualiza una instalación v1 (sin revisión) sin perder las franjas pendientes', async () => {
    const { installSaleRollup } = lazy().rollup
    const prefix = `srl_${`${sandbox.db.tenant}.sale_index`.replace(/[^a-zA-Z0-9]/g, '').slice(-24)}`

    for (const suffix of ['ins', 'upd', 'del']) await db().query(`DROP TRIGGER IF EXISTS "${prefix}_${suffix}"`)
    await db().query(`DROP TABLE ${table('sale_rollup_dirty')}`)
    await db().query(`CREATE TABLE ${table('sale_rollup_dirty')} ("slot" INTEGER NOT NULL PRIMARY KEY)`)
    await db().query(`INSERT INTO ${table('sale_rollup_dirty')} ("slot") VALUES (${BASE / SLOT + 1})`)
    // v1 tampoco tenía los totales acumulados ni las medidas nuevas.
    await db().query(`DROP TABLE ${table('sale_rollup_total')}`)
    await db().transaction(async t => { await installSaleRollup(lazy().ports.sequelizeSqlPort(STORE, t, db())) })
    // Al actualizar se reinicia: todas las franjas con ventas quedan pendientes de recálculo.
    expect(await port().query(`SELECT "slot", "rev" FROM ${table('sale_rollup_dirty')} WHERE "slot" = ${BASE / SLOT + 1}`)).toEqual([{ slot: BASE / SLOT + 1, rev: 1 }])
    expect(await dirtySlots()).toEqual([BASE / SLOT, BASE / SLOT + 1])
    expect(await port().query(`SELECT COUNT(*) AS "n" FROM ${table('sale_rollup_slot')}`)).toEqual([{ n: 0 }])
    await db().query(`UPDATE ${table('sale_index')} SET "idStatus" = "idStatus" WHERE "pCodeRef" = 'RU-3'`)
    expect(await port().query(`SELECT "slot", "rev" FROM ${table('sale_rollup_dirty')} WHERE "slot" = ${BASE / SLOT + 1}`)).toEqual([{ slot: BASE / SLOT + 1, rev: 3 }])
    await lazy().rollup.syncSaleRollup(db(), STORE)
    expect(await dirtySlots()).toEqual([])
  })

  it('total histórico: contador por estado, exacto con franjas pendientes y tras recalcular', async () => {
    const { rollupGrandTotals, syncSaleRollup } = lazy().rollup
    const pick = async () => {
      const [row] = await rollupGrandTotals(port(), [done])

      return { sales: row.sales, grossMinor: row.grossMinor, discountRawMinor: row.discountRawMinor, headerNetMinor: row.headerNetMinor, originalMinor: row.originalMinor }
    }

    await syncSaleRollup(db(), STORE)
    // RU-1 + RU-2 + RU-3: bruto 30 + 10 + 50; descuento 10 + 0 + 5; neto de cabecera 20 + 11,90 + (sin neto → bruto 50).
    const expected = { sales: 3, grossMinor: 9000n, discountRawMinor: 1500n, headerNetMinor: 2000n + 1190n + 5000n, originalMinor: 2000n + 1190n + 4500n }

    expect(await pick()).toEqual(expected)
    const totals = await port().query(`SELECT * FROM ${table('sale_rollup_total')} WHERE "idStatus" = :done`, { done })

    expect(totals).toHaveLength(1)
    // Venta nueva: se suma de inmediato (franja pendiente en vivo) y sigue igual tras recalcular.
    await lazy().seed.seedSale(STORE, { pCodeRef: 'RU-5', idStatus: done, createdAt: new Date(BASE + 2 * SLOT + 1000), totalProductsPrice: 12, lines: [{ productId: 'p7', unitPrice: 12 }] })
    const plus = { ...expected, sales: 4, grossMinor: 10200n, headerNetMinor: expected.headerNetMinor + 1200n, originalMinor: expected.originalMinor + 1200n }

    expect(await pick()).toEqual(plus)
    await syncSaleRollup(db(), STORE)
    expect(await pick()).toEqual(plus)
    // Cambio de estado: sale del total concluido, en vivo y tras recalcular (el contador resta por diferencia).
    await db().query(`UPDATE ${table('sale_index')} SET "idStatus" = :other WHERE "pCodeRef" = 'RU-5'`, { replacements: { other } })
    expect(await pick()).toEqual(expected)
    await syncSaleRollup(db(), STORE)
    expect(await pick()).toEqual(expected)
    await db().query(`DELETE FROM ${table('sale_index')} WHERE "pCodeRef" = 'RU-5'`)
    await syncSaleRollup(db(), STORE)
    expect(await pick()).toEqual(expected)
  })

  it('la migración es idempotente y reconstruye lo mismo', async () => {
    const { rollupSlots } = lazy().rollup
    const before = await rollupSlots(port(), range())
    const migration = require('../infrastructure/db/sequelize/migrations/dml/20261208150000-sale-rollup') as typeof import('../infrastructure/db/sequelize/migrations/dml/20261208150000-sale-rollup')

    await migration.up(db().getQueryInterface(), sandbox.db.tenant)
    expect(await dirtySlots()).toEqual([])
    expect(await rollupSlots(port(), range())).toEqual(expect.arrayContaining(before))
  })
})
