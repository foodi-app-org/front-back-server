/** @jest-environment node */
import { type QueryInterface, Sequelize } from 'sequelize'

import { up as incResponsible } from './20261201141000-store-legal-inc-responsible'
import { up as vatResponsible } from './20261205100000-store-legal-vat-responsible'
import { up as exemptProducer } from './20261205110000-store-legal-exempt-producer'

/**
 * R2: las tres migraciones aditivas del perfil legal solo se saltan cuando la tabla no existe. Un error de
 * introspección se propaga para que Umzug no las registre como aplicadas sin la columna.
 */
const TABLE = '"public.store_legal_profiles"'
const migrations = [
  ['incResponsible', incResponsible],
  ['vatResponsible', vatResponsible],
  ['exemptProducer', exemptProducer]
] as const

describe.each(migrations)('migración store_legal_profiles.%s', (column, up) => {
  let db: Sequelize
  const columns = async () => (await db.query('SELECT name FROM pragma_table_info(\'public.store_legal_profiles\')') as [Array<{ name: string }>, unknown])[0].map(row => row.name)

  beforeEach(() => { db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false }) })
  afterEach(async () => { await db.close() })

  it('tabla ausente: no hace nada ni la crea', async () => {
    await up(db.getQueryInterface(), 'public')
    expect(await db.query('SELECT name FROM sqlite_master WHERE type=\'table\'')).toEqual([[], expect.anything()])
  })

  it('tabla sin la columna: la agrega (nullable, filas existentes en NULL) y repetirla es idempotente', async () => {
    await db.query(`CREATE TABLE ${TABLE} ("idStore" TEXT, "taxRegime" TEXT)`)
    await db.query(`INSERT INTO ${TABLE} VALUES ('s1','RESPONSABLE_IVA')`)
    await up(db.getQueryInterface(), 'public')
    expect(await columns()).toEqual(['idStore', 'taxRegime', column])
    await up(db.getQueryInterface(), 'public')
    expect(await columns()).toEqual(['idStore', 'taxRegime', column])
    const [rows] = await db.query(`SELECT * FROM ${TABLE}`)

    expect(rows).toEqual([{ idStore: 's1', taxRegime: 'RESPONSABLE_IVA', [column]: null }])
  })

  it('tabla que ya tiene la columna: no intenta agregarla', async () => {
    await db.query(`CREATE TABLE ${TABLE} ("idStore" TEXT, "${column}" TINYINT(1))`)
    const qi = db.getQueryInterface()
    const addColumn = jest.spyOn(qi, 'addColumn')

    await up(qi, 'public')
    expect(addColumn).not.toHaveBeenCalled()
  })

  it('error al comprobar la tabla o al describirla: se propaga y no agrega nada', async () => {
    const addColumn = jest.fn(async () => undefined)
    const failing = (query: () => Promise<unknown>, describeTable: () => Promise<unknown>) =>
      ({ sequelize: { getDialect: () => 'postgres', query }, describeTable, addColumn }) as unknown as QueryInterface

    await expect(up(failing(async () => { throw new Error('lock timeout') }, async () => ({})), 'public')).rejects.toThrow('lock timeout')
    await expect(up(failing(async () => [{ n: 1 }], async () => { throw new Error('permission denied') }), 'public')).rejects.toThrow('permission denied')
    expect(addColumn).not.toHaveBeenCalled()
  })
})
