/** @jest-environment node */
import { Sequelize } from 'sequelize'

const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
jest.mock('@shared/infrastructure/db/sequelize/orm/models', () => ({ models: { Product: { get sequelize () { return db } } } }))
jest.mock('../../../../shared/infrastructure/db/sequelize/orm/models', () => ({ models: { Product: { get sequelize () { return db } } } }))

import { SequelizeDashboardCommercialRepository } from './sequelize.dashboard.repository'
import { revenueExcludingTaxMinor, toMinor } from '../../application/kpi.math'

/**
 * R3.02 (ACC-1): "Ingresos sin impuestos" = neto cobrado − impuesto recaudado neto del periodo.
 * SQL real sobre SQLite; las ventas sin versión fiscal (columnas NULL) aportan 0 de impuesto.
 */
describe('Dashboard: ingreso sin impuestos (ACC-1)', () => {
  const T = 'store_x'
  const range = { startAt: '2026-11-01T05:00:00.000Z', endAt: '2026-12-01T05:00:00.000Z' }

  beforeAll(async () => {
    await db.query(`CREATE TABLE "${T}.orders_statuses" ("stPId" TEXT, "idStatus" TEXT, "createdAt" TEXT,
      "taxIncludedTotal" DECIMAL(14,2), "taxAddedTotal" DECIMAL(14,2), "taxDeliveryTotal" DECIMAL(14,2))`)
    await db.query(`CREATE TABLE "${T}.order_status_types" ("idStatus" TEXT, "state" INTEGER)`)
    await db.query(`CREATE TABLE "${T}.sale_refunds" ("id" TEXT, "saleId" TEXT, "status" TEXT, "confirmedAt" TEXT)`)
    await db.query(`CREATE TABLE "${T}.sale_refund_items" ("id" TEXT, "refundId" TEXT, "taxAmountMinor" BIGINT)`)
    await db.query(`INSERT INTO "${T}.order_status_types" VALUES ('done', 4), ('open', 1)`)
    await db.query(`INSERT INTO "${T}.orders_statuses" VALUES
      ('s-inc', 'done', '2026-11-10 15:00:00.000 +00:00', 66.59, NULL, NULL),
      ('s-iva', 'done', '2026-11-11 15:00:00.000 +00:00', 0, 1900, 95),
      ('s-legacy', 'done', '2026-11-12 15:00:00.000 +00:00', NULL, NULL, NULL),
      ('s-open', 'open', '2026-11-12 16:00:00.000 +00:00', 500, 0, 0),
      ('s-out', 'done', '2026-10-30 15:00:00.000 +00:00', 700, 0, 0)`)
    await db.query(`INSERT INTO "${T}.sale_refunds" VALUES
      ('r1', 's-iva', 'COMPLETED', '2026-11-20T15:00:00.000Z'),
      ('r2', 's-iva', 'PENDING_EXTERNAL', NULL)`)
    await db.query(`INSERT INTO "${T}.sale_refund_items" VALUES ('i1', 'r1', 31900), ('i2', 'r2', 99999)`)
  })
  afterAll(async () => { await db.close() })

  it('venta INC $899 sin otras ventas → ingreso 832,41', () => {
    expect(revenueExcludingTaxMinor(89900n, 6659n)).toBe(83241n)
  })

  it('impuesto del periodo = Σ snapshot de ventas concluidas − impuesto devuelto confirmado', async () => {
    const repo = new SequelizeDashboardCommercialRepository(T)
    // 6.659 + 190.000 − 31.900 = 164.759 centavos; s-open, s-out, r2 y la venta legacy no suman, y el
    // IVA del domicilio de s-iva (95) tampoco: el neto (netTotal) no incluye el domicilio.
    await expect(repo.taxCollectedMinor(range.startAt, range.endAt)).resolves.toBe(164759n)
  })

  it('D3: domicilio gravado no reduce el ingreso de la mercancía', async () => {
    const repo = new SequelizeDashboardCommercialRepository(T)
    const deliveryRange = { startAt: '2026-12-10T05:00:00.000Z', endAt: '2026-12-11T05:00:00.000Z' }
    // Mercancía INC $10.800 (impuesto 800) + domicilio $5.950 con IVA 950 (va fuera de netTotal).
    await db.query(`INSERT INTO "${T}.orders_statuses" VALUES ('s-dom', 'done', '2026-12-10 15:00:00.000 +00:00', 800, 0, 950)`)
    const tax = await repo.taxCollectedMinor(deliveryRange.startAt, deliveryRange.endAt)
    expect(tax).toBe(80000n)
    expect(revenueExcludingTaxMinor(1080000n, tax)).toBe(1000000n)
  })

  it('toMinor normaliza SUM de SQL', () => {
    expect(toMinor(null)).toBe(0n)
    expect(toMinor('174259')).toBe(174259n)
    expect(toMinor(66)).toBe(66n)
  })
})
