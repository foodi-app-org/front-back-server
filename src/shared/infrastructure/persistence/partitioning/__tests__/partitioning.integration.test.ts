/** @jest-environment node */
import { createTenantSandbox } from '../../../../../modules/cash_management/__tests__/support/tenant-sandbox'
// Solo tipos arriba: importar la capa de datos antes de createTenantSandbox la conectaría a la base real
// (sequelize.connect lee PATH_EXTERNAL_OS al cargarse). Los valores se cargan con require tras el sandbox.
import type { PartitionGroup, SqlPort } from '..'

/**
 * Infraestructura de particiones sobre un comercio real en SQLite: empieza con una sola partición,
 * crea las de período solo cuando hay un registro que las necesita, y pasar de una a varias no
 * mueve datos ni cambia a quien la usa.
 */
const STORE = 'store-partitioning-it'
const OTHER = 'store-partitioning-other'
const sandbox = createTenantSandbox(STORE, { id: 'owner-partitioning' })

jest.setTimeout(240_000)

const DEMO: PartitionGroup = {
  name: 'demo_sale',
  templateVersion: 1,
  tables: [
    {
      name: 'demo_sale',
      create: ({ self, index }) => [
        `CREATE TABLE IF NOT EXISTS ${self} ("saleNo" INTEGER PRIMARY KEY, "ref" VARCHAR(40) NOT NULL, "atUtc" VARCHAR(24) NOT NULL, "total" BIGINT NOT NULL)`,
        `CREATE UNIQUE INDEX IF NOT EXISTS "${index('ref')}" ON ${self} ("ref")`
      ]
    },
    {
      name: 'demo_sale_line',
      create: ({ self, sibling, index }) => [
        `CREATE TABLE IF NOT EXISTS ${self} ("lineNo" INTEGER PRIMARY KEY, "saleNo" INTEGER NOT NULL REFERENCES ${sibling('demo_sale')} ("saleNo"), "name" VARCHAR(80) NOT NULL, "amount" BIGINT NOT NULL)`,
        `CREATE INDEX IF NOT EXISTS "${index('sale')}" ON ${self} ("saleNo")`
      ]
    }
  ]
}

describe('particiones administradas — integración SQLite', () => {
  const { inPartitionTransaction, PartitionCatalog, PartitionHealthCheck, PartitionLifecycle, PartitionRegistry, PartitionRouter, PhysicalTable, quoteTenantTable } = require('..') as typeof import('..')
  const catalog = new PartitionCatalog([DEMO])
  const registry = new PartitionRegistry()
  const router = new PartitionRouter(catalog, registry)
  const lifecycle = new PartitionLifecycle(catalog, router, registry)
  const tenantTables = async (store = STORE): Promise<string[]> =>
    (await sandbox.db.connect().query('SELECT name FROM sqlite_master WHERE type = \'table\' AND name LIKE :like', { type: 'SELECT', replacements: { like: `tenant_${store}.%` } }) as Array<{ name: string }>)
      .map(row => row.name.slice(`tenant_${store}.`.length))
  const inTx = <T>(work: (sql: SqlPort) => Promise<T>, store = STORE): Promise<T> => inPartitionTransaction(store, sql => work(sql))
  const physical = async (store = STORE): Promise<string[]> =>
    (await sandbox.db.connect().query('SELECT name FROM sqlite_master WHERE type = \'table\' AND name LIKE :like ORDER BY name', {
      type: 'SELECT', replacements: { like: `tenant_${store}.demo_sale%` }
    }) as Array<{ name: string }>).map(row => row.name.slice(`tenant_${store}.`.length))
  /** Lo que haría un repositorio: pide las tablas al enrutador y escribe; nunca nombra una partición. */
  const sell = (ref: string, at: string, lines: Array<[string, number]>, store = STORE): Promise<string> => inTx(async sql => {
    const tables = await router.forWrite(sql, 'demo_sale', new Date(at))

    await sql.exec(`INSERT INTO ${tables.demo_sale} ("ref", "atUtc", "total") VALUES (:ref, :at, :total)`, { ref, at, total: lines.reduce((sum, [, amount]) => sum + amount, 0) })
    const [{ saleNo }] = await sql.query<{ saleNo: number }>(`SELECT "saleNo" FROM ${tables.demo_sale} WHERE "ref" = :ref`, { ref })

    for (const [name, amount] of lines) await sql.exec(`INSERT INTO ${tables.demo_sale_line} ("saleNo", "name", "amount") VALUES (:saleNo, :name, :amount)`, { saleNo, name, amount })

    return tables.partitionKey
  }, store)
  /** Lectura histórica transparente: suma por rango sin saber cuántas particiones hay. */
  const totalBetween = (from: string | null, to: string | null): Promise<{ total: number, partitions: string[] }> => inTx(async sql => {
    const tables = await router.forRange(sql, 'demo_sale', from ? new Date(from) : null, to ? new Date(to) : null)
    let total = 0

    for (const table of tables) {
      const [row] = await sql.query<{ total: number | null }>(
        `SELECT sum("total") AS "total" FROM ${table} WHERE (:from IS NULL OR "atUtc" >= :from) AND (:to IS NULL OR "atUtc" < :to)`, { from, to })

      total += Number(row.total ?? 0)
    }

    return { total, partitions: tables.map(table => table.partitionKey) }
  })

  beforeAll(async () => {
    await sandbox.setup()
    // Un usuario es dueño de un solo comercio: el segundo comercio necesita su propio dueño.
    await sandbox.db.models.User.schema('public').create({ id: 'owner-partitioning-2', email: 'owner-partitioning-2@test.local', name: 'owner-partitioning-2' })
    await sandbox.db.models.Store.schema('public').create({ idStore: OTHER, id: 'owner-partitioning-2', storeName: 'Otra', deliveryTimeMinutes: 30, emailStore: 'otra@test.local', storePhone: '3000000001' })
    await (await sandbox.db.umzug.createUmzugMigrator(`tenant_${OTHER}`)).up()
  })
  afterAll(() => sandbox.teardown())

  it('un comercio sin actividad no tiene ninguna partición', async () => {
    expect(await physical()).toEqual([])
    expect(await inTx(sql => router.forRange(sql, 'demo_sale', null, null))).toEqual([])
  })

  it('sin política todo va a una sola partición, creada con el primer registro', async () => {
    expect(await sell('T-1', '2027-01-10T15:00:00.000Z', [['Hamburguesa', 20000], ['Gaseosa', 5000]])).toBe('ALL')
    expect(await sell('T-2', '2027-05-20T15:00:00.000Z', [['Pizza', 30000]])).toBe('ALL')
    expect(await physical()).toEqual(['demo_sale_line_p_all', 'demo_sale_p_all'])
    expect(await totalBetween(null, null)).toEqual({ total: 55000, partitions: ['ALL'] })
  })

  it('si la transacción que estrena una partición falla, no queda tabla ni registro', async () => {
    await inTx(sql => registry.activate(sql, 'demo_sale', 'QUARTER', new Date('2027-07-01T05:00:00.000Z')))
    await expect(inTx(async sql => {
      const tables = await router.forWrite(sql, 'demo_sale', new Date('2027-08-01T15:00:00.000Z'))

      await sql.exec(`INSERT INTO ${tables.demo_sale} ("ref", "atUtc", "total") VALUES ('T-fallida', '2027-08-01T15:00:00.000Z', 1)`)
      throw new Error('fallo después de crear la partición')
    })).rejects.toThrow('fallo después de crear la partición')
    expect(await physical()).toEqual(['demo_sale_line_p_all', 'demo_sale_p_all'])
    expect(await inTx(sql => registry.find(sql, 'demo_sale', '2027Q3'))).toBeNull()
  })

  it('tras activar trimestres, lo anterior sigue en la partición única y lo nuevo estrena su período', async () => {
    // Venta fechada antes de la activación: sigue perteneciendo a la partición única.
    expect(await sell('T-3', '2027-06-30T23:00:00.000Z', [['Arepa', 4000]])).toBe('ALL')
    expect(await sell('T-4', '2027-07-01T05:00:00.000Z', [['Café', 3000]])).toBe('2027Q3')
    expect(await sell('T-5', '2027-12-31T20:00:00.000Z', [['Postre', 8000]])).toBe('2027Q4')
    // 2028Q1 no existe: nadie ha vendido en ese período.
    expect(await physical()).toEqual(['demo_sale_line_p_2027_q3', 'demo_sale_line_p_2027_q4', 'demo_sale_line_p_all', 'demo_sale_p_2027_q3', 'demo_sale_p_2027_q4', 'demo_sale_p_all'])
  })

  it('las consultas históricas ven solo las particiones de su rango y los totales cuadran', async () => {
    expect(await totalBetween(null, null)).toEqual({ total: 70000, partitions: ['2027Q4', '2027Q3', 'ALL'] })
    expect(await totalBetween('2027-07-01T05:00:00.000Z', '2027-10-01T05:00:00.000Z')).toEqual({ total: 3000, partitions: ['2027Q3'] })
    expect(await totalBetween('2027-01-01T05:00:00.000Z', '2027-07-01T05:00:00.000Z')).toEqual({ total: 59000, partitions: ['ALL'] })
    expect(await totalBetween('2027-06-01T05:00:00.000Z', '2027-08-01T05:00:00.000Z')).toEqual({ total: 7000, partitions: ['2027Q3', 'ALL'] })
    expect(await totalBetween('2028-01-01T05:00:00.000Z', null)).toEqual({ total: 0, partitions: [] })
  })

  it('una clave guardada localiza su partición, y una que no existe no se inventa', async () => {
    const [row] = await inTx(async sql => sql.query<{ ref: string }>(`SELECT "ref" FROM ${await router.forKey(sql, 'demo_sale', '2027Q4')}`))

    expect(row.ref).toBe('T-5')
    await expect(inTx(sql => router.forKey(sql, 'demo_sale', '2031Q1'))).rejects.toMatchObject({ code: 'PARTITION_NOT_FOUND' })
    await expect(inTx(sql => router.forKey(sql, 'demo_sale', '2027Q4" --'))).rejects.toMatchObject({ code: 'INVALID_KEY' })
  })

  it('la integridad referencial se mantiene dentro de cada partición', async () => {
    await expect(inTx(async sql => {
      const tables = await router.forWrite(sql, 'demo_sale', new Date('2027-08-15T15:00:00.000Z'))

      await sql.exec(`INSERT INTO ${tables.demo_sale_line} ("saleNo", "name", "amount") VALUES (999999, 'huérfana', 1)`)
    })).rejects.toThrow(/FOREIGN KEY/i)
    // La referencia es única dentro de su partición.
    await expect(sell('T-4', '2027-07-02T15:00:00.000Z', [['Café', 3000]])).rejects.toMatchObject({ name: 'SequelizeUniqueConstraintError' })
  })

  it('dos registros simultáneos que estrenan el mismo período crean la partición una sola vez', async () => {
    const keys = await Promise.all([
      sell('T-6', '2028-02-01T15:00:00.000Z', [['Combo', 15000]]),
      sell('T-7', '2028-02-02T15:00:00.000Z', [['Combo', 15000]]),
      sell('T-8', '2028-02-03T15:00:00.000Z', [['Combo', 15000]])
    ])

    expect(keys).toEqual(['2028Q1', '2028Q1', '2028Q1'])
    expect(await totalBetween('2028-01-01T05:00:00.000Z', '2028-04-01T05:00:00.000Z')).toEqual({ total: 45000, partitions: ['2028Q1'] })
    expect(await inTx(sql => registry.list(sql, 'demo_sale'))).toHaveLength(4)
  })

  it('cada comercio tiene su propio registro, su política y sus tablas', async () => {
    expect(await sell('T-1', '2027-09-01T15:00:00.000Z', [['Jugo', 6000]], OTHER)).toBe('ALL')
    expect(await physical(OTHER)).toEqual(['demo_sale_line_p_all', 'demo_sale_p_all'])
    expect(await inTx(sql => registry.policy(sql, 'demo_sale'), OTHER)).toEqual({ granularity: 'NONE', activeFrom: null })
    expect((await totalBetween(null, null)).total).toBe(115000)
    const other = await inTx(async sql => sql.query<{ n: number }>(`SELECT count(*) AS "n" FROM ${await router.forKey(sql, 'demo_sale', 'ALL')}`), OTHER)

    expect(Number(other[0].n)).toBe(1)
  })

  it('rechaza lo que no venga del catálogo o del registro', async () => {
    await expect(inTx(sql => router.forWrite(sql, 'orders_statuses; DROP TABLE x', new Date()))).rejects.toThrow('Grupo de partición desconocido')
    await expect(inTx(sql => router.forRange(sql, 'tabla_inexistente', null, null))).rejects.toThrow('Tabla lógica desconocida')
    expect(() => new PartitionCatalog([{ ...DEMO, name: 'Demo"; --' }])).toThrow('Grupo de partición inválido')
    expect(() => new PartitionCatalog([DEMO, DEMO])).toThrow('duplicado')
    // Una tabla física fabricada a mano no es interpolable.
    expect(() => String(new PhysicalTable('demo_sale', 'ALL', 'demo_sale_p_all', '"cualquier.cosa"'))).toThrow('no emitida por el enrutador')
    expect(() => new PhysicalTable('demo_sale', 'ALL', 'orders_statuses', '"x"')).toThrow('Nombre físico inválido')
    expect(() => quoteTenantTable(sandbox.db.connect(), 'tenant_x', 'a"; DROP TABLE b; --')).toThrow('Nombre de tabla inválido')
    expect(() => quoteTenantTable(sandbox.db.connect(), 'public"', 'a')).toThrow('Esquema de comercio inválido')
    await expect(inTx(sql => registry.activate(sql, 'demo_sale', 'YEAR', new Date('2029-01-01T05:00:00.000Z')))).rejects.toMatchObject({ code: 'POLICY_ALREADY_ACTIVE' })
  })

  describe('ciclo de vida', () => {
    it('sella solo los períodos cerrados hace más de la gracia; la partición única nunca', async () => {
      expect(await inTx(sql => lifecycle.sealClosedPeriods(sql, new Date('2027-10-05T12:00:00.000Z')))).toEqual([])
      const sealed = await inTx(sql => lifecycle.sealClosedPeriods(sql, new Date('2027-10-20T12:00:00.000Z')))

      expect(sealed.sort()).toEqual(['demo_sale@2027Q3', 'demo_sale_line@2027Q3'])
      const record = await inTx(sql => registry.find(sql, 'demo_sale', '2027Q3'))

      expect(record).toMatchObject({ state: 'SEALED', rowCount: 1 })
      expect(record?.contentHash).toMatch(/^[0-9a-f]{64}$/)
      // Repetir no cambia nada (idempotente, reanudable).
      expect(await inTx(sql => lifecycle.sealClosedPeriods(sql, new Date('2027-10-20T12:00:00.000Z')))).toEqual([])
      expect(await inTx(sql => lifecycle.verify(sql))).toEqual([])
    })

    it('una partición sellada se sigue leyendo y detecta cualquier cambio de contenido', async () => {
      expect((await totalBetween('2027-07-01T05:00:00.000Z', '2027-10-01T05:00:00.000Z')).total).toBe(3000)
      await sandbox.db.connect().query(`UPDATE "tenant_${STORE}.demo_sale_p_2027_q3" SET "total" = "total" + 1`)
      expect(await inTx(sql => lifecycle.verify(sql))).toEqual([expect.objectContaining({ logicalTable: 'demo_sale', partitionKey: '2027Q3', code: 'CONTENT_CHANGED' })])
      await sandbox.db.connect().query(`UPDATE "tenant_${STORE}.demo_sale_p_2027_q3" SET "total" = "total" - 1`)
      expect(await inTx(sql => lifecycle.verify(sql))).toEqual([])
    })

    it('un registro tardío no se bloquea: reabre la partición, que pierde el sello y lo informa la salud', async () => {
      expect(await sell('T-tarde', '2027-09-30T20:00:00.000Z', [['Café', 3000]])).toBe('2027Q3')
      expect(await inTx(sql => registry.find(sql, 'demo_sale', '2027Q3'))).toMatchObject({ state: 'OPEN', contentHash: null })
      const findings = await inTx(async sql => new PartitionHealthCheck(catalog, registry).check(sql, await tenantTables()))

      expect(findings.map(finding => `${finding.code}:${finding.logicalTable}@${finding.partitionKey}`).sort()).toEqual(['REOPENED:demo_sale@2027Q3', 'REOPENED:demo_sale_line@2027Q3'])
    })

    it('la salud detecta tablas sin registro y registros sin tabla', async () => {
      await sandbox.db.connect().query(`CREATE TABLE "tenant_${STORE}.demo_sale_p_2031_q1" ("x" INTEGER)`)
      await sandbox.db.connect().query(`ALTER TABLE "tenant_${STORE}.demo_sale_line_p_2027_q4" RENAME TO "demo_tmp_renamed"`)
      const codes = (await inTx(async sql => new PartitionHealthCheck(catalog, registry).check(sql, await tenantTables()))).map(finding => `${finding.code}:${finding.detail}`)

      expect(codes).toEqual(expect.arrayContaining(['UNREGISTERED_PARTITION:demo_sale_p_2031_q1', 'REGISTERED_TABLE_MISSING:demo_sale_line_p_2027_q4']))
      await sandbox.db.connect().query(`DROP TABLE "tenant_${STORE}.demo_sale_p_2031_q1"`)
      await sandbox.db.connect().query(`ALTER TABLE "demo_tmp_renamed" RENAME TO "tenant_${STORE}.demo_sale_line_p_2027_q4"`)
    })

    it('una plantilla nueva se aplica a todas las particiones existentes y a las futuras, y repetir no hace nada', async () => {
      const addColumn = (version: number) => ({ self }: { self: string }) => [`ALTER TABLE ${self} ADD COLUMN "channel${version}" INTEGER NOT NULL DEFAULT 0`]
      const v3: PartitionGroup = {
        ...DEMO,
        templateVersion: 3,
        tables: DEMO.tables.map(table => table.name === 'demo_sale'
          ? { ...table, create: names => [...table.create(names), ...addColumn(2)(names), ...addColumn(3)(names)], upgrades: { 2: addColumn(2), 3: addColumn(3) } }
          : { ...table, upgrades: { 2: () => [], 3: () => [] } })
      }
      const catalogV3 = new PartitionCatalog([v3])
      const routerV3 = new PartitionRouter(catalogV3, registry)
      const lifecycleV3 = new PartitionLifecycle(catalogV3, routerV3, registry)
      const upgraded = await inTx(sql => lifecycleV3.upgradeTemplates(sql))

      expect(upgraded.filter(entry => entry.logicalTable === 'demo_sale').map(entry => entry.partitionKey).sort()).toEqual(['2027Q3', '2027Q4', '2028Q1', 'ALL'])
      expect(await inTx(sql => lifecycleV3.upgradeTemplates(sql))).toEqual([])
      const columns = (await sandbox.db.connect().query(`SELECT name FROM pragma_table_info('tenant_${STORE}.demo_sale_p_2027_q3')`, { type: 'SELECT' }) as Array<{ name: string }>).map(row => row.name)

      expect(columns).toEqual(expect.arrayContaining(['channel2', 'channel3']))
      expect(await inTx(async sql => new PartitionHealthCheck(catalogV3, registry).check(sql, await tenantTables()))).toEqual(
        expect.not.arrayContaining([expect.objectContaining({ code: 'TEMPLATE_BEHIND' })]))
      // Una partición nueva nace directamente con la versión vigente.
      const fresh = await inTx(sql => routerV3.forWrite(sql, 'demo_sale', new Date('2028-05-10T15:00:00.000Z')))

      expect(fresh.partitionKey).toBe('2028Q2')
      expect(await inTx(sql => registry.find(sql, 'demo_sale', '2028Q2'))).toMatchObject({ templateVersion: 3 })
      const freshColumns = (await sandbox.db.connect().query(`SELECT name FROM pragma_table_info('tenant_${STORE}.demo_sale_p_2028_q2')`, { type: 'SELECT' }) as Array<{ name: string }>).map(row => row.name)

      expect(freshColumns).toEqual(expect.arrayContaining(['channel2', 'channel3']))
      expect(() => new PartitionCatalog([{ ...v3, name: 'otro_grupo', tables: [{ name: 'otra_tabla', create: () => [] }] }])).toThrow('falta el paso de plantilla a la versión 2')
    })
  })
})
