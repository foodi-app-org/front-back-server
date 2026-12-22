/** @jest-environment node */
import { QueryTypes } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import { type InventoryStatusFilter,resolveSellableStatus } from '../domain/services/inventory-summary.service'

/**
 * Indicadores del catálogo (`getInventorySummary`) y filtro de estado de `productFoodsAll` sobre una
 * base migrada con las migraciones REALES: deben coincidir fila a fila con la regla del dominio
 * (vendible = físico − reservas ACTIVAS), con archivados, sin control, máximos, mínimos propios,
 * reservas que cambian el estado y los mismos filtros que el listado.
 */
const STORE = '7c2e1d4b-3a59-4f61-8b0c-1d2e3f4a5b6c'
const OWNER = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d'
const sandbox = createTenantSandbox(STORE, { id: OWNER })

jest.setTimeout(180_000)

jest.mock('../infrastructure/low-stock-threshold.reader', () => ({
  loadLowStockThreshold: jest.fn(async () => 5),
  clearLowStockThresholdCache: jest.fn()
}))

type Row = Record<string, unknown>
const tenant = () => sandbox.db.tenant
const CAT_A = uuidv4()
const CAT_B = uuidv4()
let sequence = 0
const product = (extra: Row): Row => {
  sequence += 1

  return {
    pId: uuidv4(), idStore: STORE, id: OWNER, pName: `Producto ${sequence}`, pCode: `SKU-${sequence}`, ProBarCode: `78000${String(sequence).padStart(8, '0')}`,
    ProPrice: 1000.5, vat: 0, ProDescuento: 0, ProUniDisponibles: 1, ProDescription: 'it', pState: 1, sTateLogistic: 1, ProProtegido: 0,
    ProStar: 0, ProWidth: 1, ProHeight: 1, free: 0, ProLength: '1', ProWeight: '1', ProQuantity: 1, ProOutstanding: 0, ProDelivery: 1,
    poPriority: 1, stock: 10, manageStock: true, minStock: 0, maxStock: null, previousStock: 0, valueDelivery: 0, carProId: CAT_A, taxCode: 'IVA19',
    createdAt: new Date(Date.UTC(2026, 0, 1) + sequence * 1000), updatedAt: new Date(),
    ...extra
  }
}
const repository = () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- el sandbox fija la base antes de cargar el repositorio
  const { SequelizeProductRepository } = require('../infrastructure/repositories/sequelize.controller.repository') as typeof import('../infrastructure/repositories/sequelize.controller.repository')

  return new SequelizeProductRepository(tenant())
}

describe('indicadores y filtro de inventario del catálogo — integración SQLite', () => {
  const reserved = new Map<string, number>()
  let all: Row[] = []

  beforeAll(async () => {
    await sandbox.setup()
    all = [
      product({ stock: 0 }), product({ stock: 3 }), product({ stock: 5 }), product({ stock: 6 }), product({ stock: 9, minStock: 10 }),
      product({ stock: 200, maxStock: 100 }), product({ stock: 50, maxStock: 100 }), product({ manageStock: false, stock: 0 }),
      product({ manageStock: false, stock: 40, carProId: CAT_B }), product({ stock: 30, pState: 0 }), // archivado: fuera de todo
      product({ stock: 10, carProId: CAT_B, taxCode: null }), product({ stock: 10, taxCode: null, pName: 'Arroz Diana' }),
      product({ stock: 10 }), product({ stock: 8 }), product({ stock: 300, maxStock: 100 }), product({ stock: null })
    ]
    await sandbox.db.models.Product.schema(tenant()).bulkCreate(all)
    // Reservas ACTIVAS (cambian el estado vendible) e históricas (no cuentan).
    const reservations = [
      [all[12].pId, 10, 'ACTIVE'], [all[13].pId, 4, 'ACTIVE'], [all[14].pId, 250, 'ACTIVE'], [all[6].pId, 1, 'ACTIVE'],
      [all[3].pId, 6, 'CONSUMED'], [all[11].pId, 9, 'RELEASED']
    ] as const
    const db = sandbox.db.connect()

    for (const [unitId, quantity, status] of reservations) {
      await db.query(`INSERT INTO "${tenant()}.inventory_reservations" ("reservationId","idStore","unitType","unitId","sourceType","sourceId","sessionId","tableId","quantity","consumedQty","releasedQty","status","createdBy","createdAt","updatedAt")
        VALUES (:id, :store, 'PRODUCT', :unitId, 'TAB_LINE', :source, :session, :table, :quantity, :consumed, 0, :status, :owner, :now, :now)`, {
        type: QueryTypes.INSERT,
        replacements: { id: uuidv4(), store: STORE, unitId, source: uuidv4(), session: uuidv4(), table: uuidv4(), quantity, consumed: status === 'CONSUMED' ? quantity : 0, status, owner: OWNER, now: new Date().toISOString() }
      })
      if (status === 'ACTIVE') reserved.set(String(unitId), quantity)
    }
  })

  afterAll(async () => { await sandbox.teardown() })

  const expected = (rows: Row[]) => {
    const summary = { total: 0, managed: 0, unmanaged: 0, available: 0, lowStock: 0, outOfStock: 0, overStock: 0, stockValue: 0 }
    const key = { AVAILABLE: 'available', LOW_STOCK: 'lowStock', OUT_OF_STOCK: 'outOfStock', OVERSTOCK: 'overStock' } as const
    const byStatus = new Map<string, string[]>()

    for (const row of rows.filter(r => Number(r.pState) > 0)) {
      const status = resolveSellableStatus(row as never, reserved.get(String(row.pId)) ?? 0, 5)

      byStatus.set(status, [...(byStatus.get(status) ?? []), String(row.pId)])
      summary.total += 1
      if (status === 'UNMANAGED') { summary.unmanaged += 1; continue }
      summary.managed += 1
      summary[key[status]] += 1
      if (Number(row.stock) > 0) summary.stockValue += Number(row.ProPrice) * Number(row.stock)
    }
    summary.stockValue = Math.round(summary.stockValue * 100) / 100

    return { summary, byStatus }
  }

  it.each([
    ['sin filtros', undefined, {}, (r: Row) => Boolean(r)],
    ['categoría', undefined, { categories: [CAT_B] }, (r: Row) => r.carProId === CAT_B],
    ['sin categoría fiscal', undefined, { taxUnclassified: true }, (r: Row) => r.taxCode === null],
    ['búsqueda', 'arroz', {}, (r: Row) => String(r.pName).toLowerCase().includes('arroz')]
  ])('indicadores = regla fila a fila (%s)', async (_label, search, filters, keep) => {
    const { summary } = expected(all.filter(keep))

    expect(await repository().getInventorySummary(STORE, search, filters)).toEqual(summary)
  })

  it('las reservas activas cambian el estado y las históricas no', async () => {
    const result = await repository().getInventorySummary(STORE)
    const { summary } = expected(all)

    expect(result).toEqual(summary)
    expect(result.outOfStock).toBeGreaterThanOrEqual(2) // físico 0 + reservado por completo
  })

  it.each(['MANAGED', 'UNMANAGED', 'OUT_OF_STOCK', 'LOW_STOCK', 'AVAILABLE', 'OVERSTOCK'] as InventoryStatusFilter[])(
    'filtro %s en el servidor devuelve exactamente esas filas y su conteo', async filter => {
      const { byStatus } = expected(all)
      const ids = filter === 'MANAGED'
        ? [...byStatus.entries()].filter(([status]) => status !== 'UNMANAGED').flatMap(([, list]) => list)
        : byStatus.get(filter) ?? []
      const result = await repository().getAll(STORE, { page: 1, max: 100 }, undefined, { stockStatus: filter })
      const got = ((result.data ?? []) as unknown as Row[]).map(row => String((row as { dataValues?: Row }).dataValues?.pId ?? row.pId)).sort()

      expect(got).toEqual([...ids].sort())
      expect(result.pagination?.totalRecords).toBe(ids.length)
    })

  it('el total de los indicadores coincide con el del listado para los mismos filtros', async () => {
    for (const filters of [{}, { categories: [CAT_A] }, { taxUnclassified: true }]) {
      const list = await repository().getAll(STORE, { page: 1, max: 1 }, undefined, filters)

      expect((await repository().getInventorySummary(STORE, undefined, filters)).total).toBe(list.pagination?.totalRecords)
    }
  })
})
