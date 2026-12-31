/** @jest-environment node */
import { Sequelize } from 'sequelize'

import { down, up } from './20261201160000-cash-movement-accounting-concept'

const SCHEMA = 'tenant_mig-acc'
const physical = `"${SCHEMA}.cash_movements"`

describe('migración cash_movements.accountingConcept (H4)', () => {
  const db = new Sequelize('sqlite::memory:', { logging: false })
  const q = db.getQueryInterface()
  const columns = async () => ((await db.query(`SELECT name FROM pragma_table_info('${SCHEMA}.cash_movements')`))[0] as Array<{ name: string }>).map(c => c.name)

  afterAll(() => db.close())

  it('sin tabla no hace nada; con tabla agrega la columna una sola vez y valida su CHECK', async () => {
    await up(q, SCHEMA)
    expect(await columns()).toEqual([])
    await db.query(`CREATE TABLE ${physical} ("id" VARCHAR(36) PRIMARY KEY NOT NULL, "type" VARCHAR(24) NOT NULL)`)
    await up(q, SCHEMA)
    await up(q, SCHEMA)
    expect(await columns()).toEqual(['id', 'type', 'accountingConcept'])
    await db.query(`INSERT INTO ${physical} ("id","type","accountingConcept") VALUES ('1','SUPPLIER_PAYMENT','SUPPLIER_ADVANCES'),('2','EXPENSE',NULL)`)
    await expect(db.query(`INSERT INTO ${physical} ("id","type","accountingConcept") VALUES ('3','SUPPLIER_PAYMENT','ACCOUNTS_PAYABLE')`)).rejects.toThrow()
    await db.query(`DELETE FROM ${physical}`)
    await down(q, SCHEMA)
    expect(await columns()).toEqual(['id', 'type'])
  })
})
