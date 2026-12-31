/** @jest-environment node */
import { Sequelize } from 'sequelize'

import { cashDDL } from '../cash-schema'
import { up } from './20261204140000-cash-movement-tip-payout'

const SCHEMA = 'tenant_mig-tip'
const t = (name: string) => `"${SCHEMA}.${name}"`
const NOW = '2026-12-04T00:00:00.000Z'

describe('migración cash_movements.type admite TIP_PAYOUT (checklist 1.1)', () => {
  const db = new Sequelize('sqlite::memory:', { logging: false })
  const q = db.getQueryInterface()
  const exec = (sql: string) => db.query(sql)
  const rows = async (sql: string) => (await db.query(sql))[0] as Array<Record<string, unknown>>

  afterAll(() => db.close())

  beforeAll(async () => {
    await exec('PRAGMA foreign_keys = ON')
    // Tablas externas que cashDDL referencia en SQLite.
    await exec(`CREATE TABLE ${t('orders_statuses')} ("stPId" VARCHAR(36) PRIMARY KEY)`)
    await exec(`CREATE TABLE ${t('payment_methods')} ("payId" VARCHAR(36) PRIMARY KEY)`)
    await exec(`CREATE TABLE ${t('sale_deliveries')} ("id" VARCHAR(36) PRIMARY KEY)`)
    // Esquema previo: el mismo DDL sin TIP_PAYOUT.
    for (const sql of cashDDL('sqlite', SCHEMA)) {
      if (/^(CREATE|ALTER)/.test(sql)) await exec(sql.replace('\'TIP_PAYOUT\',', ''))
    }
    await exec(`INSERT INTO ${t('cash_registers')} VALUES ('r1','s1','CAJA','Caja',NULL,'COP',0,0,0,0,1,1,1,'${NOW}','${NOW}')`)
  })

  it('reconstruye la tabla conservando filas, FKs e índice; es idempotente', async () => {
    const [{ sql: before }] = await rows(`SELECT sql FROM sqlite_master WHERE name='${SCHEMA}.cash_movements'`)

    expect(String(before)).not.toContain('TIP_PAYOUT')
    // Fila mínima de sesión válida para la FK de movimientos.
    await exec(`INSERT INTO ${t('cash_sessions')} ("id","idStore","registerId","currency","status","openedBy","openedAt","businessDate","openingMinor","openingSource","expectedBalanceMinor","movementSequence","version","policySnapshot","openingKey","openingHash")
      VALUES ('ses1','s1','r1','COP','OPEN','u1','${NOW}','2026-12-04',0,'TREASURY',1000,2,1,'{}','ok1','h')`)
    const mov = (id: string, seq: number, type: string, original: string | null) =>
      exec(`INSERT INTO ${t('cash_movements')} ("id","idStore","sessionId","sequence","type","direction","amountMinor","currency","originalMovementId","idempotencyKey","requestHash","reason","actorId","createdAt")
        VALUES ('${id}','s1','ses1',${seq},'${type}','OUT',500,'COP',${original ? `'${original}'` : 'NULL'},'k-${id}','h','r','u1','${NOW}')`)

    await mov('m1', 1, 'MANUAL_OUT', null)
    await mov('m2', 2, 'REVERSAL', 'm1')
    await expect(mov('m3', 3, 'TIP_PAYOUT', null)).rejects.toThrow()

    await up(q, SCHEMA)
    await up(q, SCHEMA)

    const [{ sql: after }] = await rows(`SELECT sql FROM sqlite_master WHERE name='${SCHEMA}.cash_movements'`)

    expect(String(after)).toContain('\'TIP_PAYOUT\'')
    expect((await rows(`SELECT "id","originalMovementId" FROM ${t('cash_movements')} ORDER BY "sequence"`)))
      .toEqual([{ id: 'm1', originalMovementId: null }, { id: 'm2', originalMovementId: 'm1' }])
    expect(await rows('SELECT name FROM sqlite_master WHERE name LIKE \'%pre_tip_payout%\'')).toEqual([])
    expect((await rows(`SELECT name FROM sqlite_master WHERE type='index' AND name='${SCHEMA}.cash_movement_delivery'`)).length).toBe(1)
    // La FK propia sigue apuntando a la tabla nueva y los CHECK siguen activos.
    expect((await rows(`SELECT "table" FROM pragma_foreign_key_list('${SCHEMA}.cash_movements')`)).map(fk => fk.table)).toContain(`${SCHEMA}.cash_movements`)
    await mov('m3', 3, 'TIP_PAYOUT', null)
    await expect(mov('m4', 4, 'REVERSAL', 'no-existe')).rejects.toThrow()
    await expect(mov('m5', 5, 'OTRO', null)).rejects.toThrow()
    expect(await rows(`SELECT * FROM pragma_foreign_key_check('${SCHEMA}.cash_movements')`)).toEqual([])
  })

  it('sin tabla no hace nada', async () => {
    await expect(up(q, 'tenant_mig-none')).resolves.toBeUndefined()
  })
})
