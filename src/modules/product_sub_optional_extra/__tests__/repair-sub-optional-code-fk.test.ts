import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
 DataTypes, QueryTypes, Sequelize
} from 'sequelize'

import * as logger from '../../../shared/utils/logger.utils'
import { up } from '../infrastructure/db/sequelize/migrations/ddl/20261207160000-repair-sub-optional-code-fk'

const TENANT = 'tenant_test'
const BAD = (table: string): string => `CREATE TABLE \`${TENANT}.${table}\` (\`opSubExPid\` VARCHAR(36) NOT NULL PRIMARY KEY, \`opExPid\` VARCHAR(36) REFERENCES \`${TENANT}.products_optional_extras\` (\`opExPid\`), \`exCodeOptionExtra\` VARCHAR(255) NOT NULL REFERENCES \`public.products_optional_extras\` (\`code\`) ON DELETE CASCADE ON UPDATE CASCADE, \`state\` INTEGER NOT NULL DEFAULT 1)`

describe('repair-sub-optional-code-fk', () => {
  let sequelize: Sequelize

  beforeEach(async () => {
    sequelize = new Sequelize('sqlite::memory:', { logging: false })
    // Igual que en la base real: el padre público existe pero `code` no es PK ni UNIQUE.
    await sequelize.query('CREATE TABLE `public.products_optional_extras` (`opExPid` VARCHAR(36) NOT NULL PRIMARY KEY, `code` VARCHAR(255))')
    await sequelize.query(`CREATE TABLE \`${TENANT}.products_optional_extras\` (\`opExPid\` VARCHAR(36) NOT NULL PRIMARY KEY)`)
    for (const table of ['products_sub_optional_extras', 'products_sub_optional_extras_sold']) {
      await sequelize.query(BAD(table))
      await sequelize.query(`CREATE INDEX \`idx_${table}_state\` ON \`${TENANT}.${table}\` (\`state\`)`)
    }
    await sequelize.query('PRAGMA foreign_keys = OFF')
    await sequelize.query(`INSERT INTO \`${TENANT}.products_sub_optional_extras\` VALUES ('a', NULL, 'CODE-1', 1), ('b', NULL, 'CODE-2', 0)`)
    await sequelize.query('PRAGMA foreign_keys = ON')
  })
  afterEach(async () => { await sequelize.close() })

  const fks = async (table: string): Promise<string[]> => {
    const rows = await sequelize.query<{ table: string }>(`PRAGMA foreign_key_list('${TENANT}.${table}')`, { type: QueryTypes.SELECT })

    return rows.map(row => row.table)
  }

  it('quita la FK inválida, conserva filas, la FK válida y los índices', async () => {
    await up(sequelize.getQueryInterface(), TENANT)
    expect(await fks('products_sub_optional_extras')).toEqual([`${TENANT}.products_optional_extras`])
    expect(await fks('products_sub_optional_extras_sold')).toEqual([`${TENANT}.products_optional_extras`])
    const [rows] = await sequelize.query(`SELECT opSubExPid, exCodeOptionExtra FROM \`${TENANT}.products_sub_optional_extras\` ORDER BY opSubExPid`) as [Array<Record<string, string>>, unknown]

    expect(rows).toEqual([{ opSubExPid: 'a', exCodeOptionExtra: 'CODE-1' }, { opSubExPid: 'b', exCodeOptionExtra: 'CODE-2' }])
    const [idx] = await sequelize.query('SELECT name FROM sqlite_master WHERE type = \'index\' AND name LIKE \'idx_%\' ORDER BY name') as [Array<{ name: string }>, unknown]

    expect(idx.map(i => i.name)).toEqual(['idx_products_sub_optional_extras_sold_state', 'idx_products_sub_optional_extras_state'])
  })

  it('es idempotente y no deja tablas temporales', async () => {
    await up(sequelize.getQueryInterface(), TENANT)
    await up(sequelize.getQueryInterface(), TENANT)
    const [tables] = await sequelize.query('SELECT name FROM sqlite_master WHERE name LIKE \'%__repair\'') as [unknown[], unknown]

    expect(tables).toHaveLength(0)
    expect(await fks('products_sub_optional_extras')).toHaveLength(1)
  })

  it('antes de reparar, la escritura falla con "foreign key mismatch" (reproduce el bug)', async () => {
    await expect(sequelize.query(`INSERT INTO \`${TENANT}.products_sub_optional_extras\` VALUES ('c', NULL, 'CODE-3', 1)`)).rejects.toThrow(/foreign key mismatch/)
  })

  it('tras reparar, la escritura funciona con foreign_keys activo', async () => {
    await up(sequelize.getQueryInterface(), TENANT)
    await sequelize.query('PRAGMA foreign_keys = ON')
    await expect(sequelize.query(`INSERT INTO \`${TENANT}.products_sub_optional_extras\` VALUES ('c', NULL, 'CODE-3', 1)`)).resolves.toBeDefined()
  })
})

describe('repair-sub-optional-code-fk con SQLite de archivo y foreign_keys ON (como en producción)', () => {
  let dir: string
  let sequelize: Sequelize
  const sub = `\`${TENANT}.products_sub_optional_extras\``

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'repair-fk-'))
    sequelize = new Sequelize({ dialect: 'sqlite', storage: join(dir, 'tenant.sqlite'), logging: false })
    await sequelize.query('PRAGMA foreign_keys = ON')
    await sequelize.query('CREATE TABLE `public.products_optional_extras` (`opExPid` VARCHAR(36) NOT NULL PRIMARY KEY, `code` VARCHAR(255))')
    await sequelize.query(`CREATE TABLE \`${TENANT}.products_optional_extras\` (\`opExPid\` VARCHAR(36) NOT NULL PRIMARY KEY)`)
    await sequelize.query(`INSERT INTO \`${TENANT}.products_optional_extras\` VALUES ('op-1')`)
    for (const table of ['products_sub_optional_extras', 'products_sub_optional_extras_sold']) {
      await sequelize.query(BAD(table))
      await sequelize.query(`CREATE INDEX \`idx_${table}_state\` ON \`${TENANT}.${table}\` (\`state\`)`)
    }
  })
  afterEach(async () => { await sequelize.close(); rmSync(dir, { recursive: true, force: true }) })

  const fkTargets = async (table: string): Promise<string[]> =>
    (await sequelize.query<{ table: string }>(`PRAGMA foreign_key_list('${TENANT}.${table}')`, { type: QueryTypes.SELECT })).map(row => row.table)
  const count = async (): Promise<number> =>
    Number((await sequelize.query<{ n: number }>(`SELECT count(*) AS n FROM ${sub}`, { type: QueryTypes.SELECT }))[0].n)

  it('con filas válidas repara la tabla en la transacción y conserva los datos', async () => {
    // El padre válido existe: las filas con opExPid 'op-1' son legales con foreign_keys ON.
    await sequelize.query('PRAGMA foreign_keys = OFF')
    await sequelize.query(`INSERT INTO ${sub} VALUES ('a', 'op-1', 'CODE-1', 1), ('b', NULL, 'CODE-2', 0)`)
    await sequelize.query('PRAGMA foreign_keys = ON')
    await up(sequelize.getQueryInterface(), TENANT)
    expect(await fkTargets('products_sub_optional_extras')).toEqual([`${TENANT}.products_optional_extras`])
    expect(await count()).toBe(2)
    await expect(sequelize.query(`INSERT INTO ${sub} VALUES ('c', 'op-1', 'CODE-3', 1)`)).resolves.toBeDefined()
  })

  it('con una fila huérfana de la FK válida repara igual (FK diferidas en la transacción) y conserva la fila', async () => {
    await sequelize.query('PRAGMA foreign_keys = OFF')
    await sequelize.query(`INSERT INTO ${sub} VALUES ('a', 'op-1', 'CODE-1', 1), ('huerfana', 'no-existe', 'CODE-2', 1)`)
    await sequelize.query('PRAGMA foreign_keys = ON')
    const warn = jest.spyOn(logger, 'LogWarning').mockImplementation(() => undefined)

    try {
      await expect(up(sequelize.getQueryInterface(), TENANT)).resolves.toBeUndefined()
      expect(warn).not.toHaveBeenCalled()
    } finally { warn.mockRestore() }
    expect(await count()).toBe(2)
    expect(await fkTargets('products_sub_optional_extras')).toEqual([`${TENANT}.products_optional_extras`])
  })

  it('si la reparación falla no lanza: deja la tabla sin tocar y avisa en el log (best-effort)', async () => {
    await sequelize.query('PRAGMA foreign_keys = OFF')
    await sequelize.query(`INSERT INTO ${sub} VALUES ('a', 'op-1', 'CODE-1', 1)`)
    await sequelize.query('PRAGMA foreign_keys = ON')
    // Un objeto que no es tabla con el nombre temporal hace fallar el DROP TABLE IF EXISTS dentro de la transacción.
    await sequelize.query(`CREATE VIEW \`${TENANT}.products_sub_optional_extras__repair\` AS SELECT 1 AS x`)
    const warn = jest.spyOn(logger, 'LogWarning').mockImplementation(() => undefined)

    try {
      await expect(up(sequelize.getQueryInterface(), TENANT)).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('products_sub_optional_extras'))
    } finally { warn.mockRestore() }
    expect(await count()).toBe(1)
    expect(await fkTargets('products_sub_optional_extras')).toContain('public.products_optional_extras')
  })

  it('si el fallo ocurre DESPUÉS del DROP la transacción revierte: filas y definición originales intactas', async () => {
    await sequelize.query('PRAGMA foreign_keys = OFF')
    await sequelize.query(`INSERT INTO ${sub} VALUES ('a', 'op-1', 'CODE-1', 1), ('b', NULL, 'CODE-2', 0)`)
    await sequelize.query('PRAGMA foreign_keys = ON')
    // Una vista que depende de la tabla hace fallar el RENAME (re-parsea el esquema) cuando la tabla original ya fue eliminada.
    await sequelize.query(`CREATE VIEW \`v_sub\` AS SELECT * FROM ${sub}`)
    const [before] = await sequelize.query<{ sql: string }>('SELECT sql FROM sqlite_master WHERE name = :n', { replacements: { n: `${TENANT}.products_sub_optional_extras` }, type: QueryTypes.SELECT })
    const warn = jest.spyOn(logger, 'LogWarning').mockImplementation(() => undefined)

    try {
      await expect(up(sequelize.getQueryInterface(), TENANT)).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('products_sub_optional_extras'))
    } finally { warn.mockRestore() }
    expect(await count()).toBe(2)
    const [after] = await sequelize.query<{ sql: string }>('SELECT sql FROM sqlite_master WHERE name = :n', { replacements: { n: `${TENANT}.products_sub_optional_extras` }, type: QueryTypes.SELECT })

    expect(after.sql).toBe(before.sql)
    expect(await fkTargets('products_sub_optional_extras')).toContain('public.products_optional_extras')
    const [orphans] = await sequelize.query('SELECT name FROM sqlite_master WHERE name LIKE \'%__repair\'') as [unknown[], unknown]

    expect(orphans).toHaveLength(0)
  })

  it('con el DDL que genera Sequelize (createTable) y una asociación sin constraints:false reproduce y repara', async () => {
    const qi = sequelize.getQueryInterface()

    await qi.dropTable(`${TENANT}.products_sub_optional_extras`)
    await qi.createTable(`${TENANT}.products_sub_optional_extras`, {
      opSubExPid: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      exCodeOptionExtra: { type: DataTypes.STRING, allowNull: false, references: { model: 'public.products_optional_extras', key: 'code' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' }
    })
    const [row] = await sequelize.query<{ sql: string }>('SELECT sql FROM sqlite_master WHERE name = :n', { replacements: { n: `${TENANT}.products_sub_optional_extras` }, type: QueryTypes.SELECT })

    expect(row.sql).toMatch(/REFERENCES `public\.products_optional_extras` \(`code`\)/)
    await sequelize.query('PRAGMA foreign_keys = OFF')
    await sequelize.query(`INSERT INTO ${sub} VALUES ('a', 'CODE-1')`)
    await sequelize.query('PRAGMA foreign_keys = ON')
    await up(qi, TENANT)
    expect(await fkTargets('products_sub_optional_extras')).toEqual([])
    expect(await count()).toBe(1)
  })
})
