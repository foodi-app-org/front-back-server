/** @jest-environment node */
import { DataTypes, Sequelize } from 'sequelize'

import { settlementColumns, supplierPaymentColumns } from '../../models/sequelize-supplier-payment.models'
import { down, up } from './20261222210000-supplier-payment-settlement'

const SCHEMA = 'tenant_x'
const table = { tableName: 'supplier_payments', schema: SCHEMA }
const added = Object.keys(settlementColumns)

describe('Migración: rastro de la liquidación de pagos', () => {
  let db: Sequelize

  beforeEach(() => { db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false }) })
  afterEach(async () => { await db.close() })
  const qi = () => db.getQueryInterface()
  const columns = async () => Object.keys(await qi().describeTable(table))
  const previous = Object.fromEntries(Object.entries(supplierPaymentColumns).filter(([name]) => !added.includes(name)))

  it('completa un comercio existente sin tocar sus pagos, se puede repetir y se puede deshacer', async () => {
    await qi().createTable(table, previous)
    await qi().bulkInsert(table, [{ id: 'p1', idStore: 's', number: 1, thirdPartyId: 't', method: 'BANK', amountMinor: '100', appliedMinor: '60', accountingDate: '2026-12-01', status: 'POSTED', idempotencyKey: 'k', requestHash: 'h', createdBy: 'u', createdAt: new Date() }])
    await up(qi(), SCHEMA)
    await up(qi(), SCHEMA)
    expect(await columns()).toEqual(expect.arrayContaining(added))
    expect((await qi().showIndex(table) as Array<{ name: string }>).filter(index => index.name.endsWith('_sp_settle'))).toHaveLength(1)
    const [rows] = await db.query('SELECT "amountMinor", "appliedMinor", "resolution", "debtMinor", "advanceReason", "settlementId" FROM "tenant_x.supplier_payments"')

    expect(rows).toEqual([{ amountMinor: 100, appliedMinor: 60, resolution: null, debtMinor: null, advanceReason: null, settlementId: null }])
    await down(qi(), SCHEMA)
    expect((await columns()).filter(name => added.includes(name))).toEqual([])
    const [kept] = await db.query('SELECT "amountMinor", "status" FROM "tenant_x.supplier_payments"')

    expect(kept).toEqual([{ amountMinor: 100, status: 'POSTED' }])
  })

  it('termina una ejecución que se cortó a mitad y omite el esquema público y las tablas ausentes', async () => {
    await up(qi(), SCHEMA)
    await qi().createTable(table, previous)
    await qi().addColumn(table, 'settlementId', { type: DataTypes.STRING(36), allowNull: true })
    await up(qi(), 'public')
    expect(await columns()).not.toContain('debtMinor')
    await up(qi(), SCHEMA)
    expect(await columns()).toEqual(expect.arrayContaining(added))
  })
})
