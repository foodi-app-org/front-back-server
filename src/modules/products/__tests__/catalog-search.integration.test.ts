/** @jest-environment node */
// SQLite. PostgreSQL (pg_trgm): catalog-search.postgres.integration.test.ts.
import { QueryTypes } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import { planProductSearch } from '../domain/services/product-search.service'

/**
 * Búsqueda híbrida del catálogo (`productFoodsAll` → repositorio `getAll`) sobre una base
 * migrada con las migraciones REALES: índice FTS5 trigram con contenido externo, triggers,
 * carga inicial, índice `(createdAt, pId)`, y equivalencia de resultados con el `LIKE`
 * histórico (acentos, mayúsculas, caracteres especiales, archivados, importación masiva).
 */
const STORE = '5b1f0c3e-7a51-4c2a-9d0b-c47a1e5e2f10'
const OWNER = '0e6f3d1a-2b4c-4e8f-a1d2-6c3b9e7f5a40'
const sandbox = createTenantSandbox(STORE, { id: OWNER })

jest.setTimeout(180_000)

type Row = Record<string, unknown>
const db = () => sandbox.db.connect()
const tenant = () => sandbox.db.tenant
const table = (name: string): string => `"${tenant()}.${name}"`
const fts = (): string => table('product_name_fts')
const rows = async <T = Row>(sql: string, replacements: Row = {}): Promise<T[]> =>
  (await db().query(sql, { type: QueryTypes.SELECT, replacements })) as T[]
let sequence = 0
const product = (pName: string, extra: Row = {}): Row => {
  sequence += 1
  const id = uuidv4()

  return {
    pId: id, idStore: STORE, id: OWNER, pName, pCode: `SKU-${sequence}`, ProBarCode: `77000${String(sequence).padStart(8, '0')}`,
    ProPrice: 1000, vat: 0, ProDescuento: 0, ProUniDisponibles: 1, ProDescription: 'it', pState: 1, sTateLogistic: 1, ProProtegido: 0,
    ProStar: 0, ProWidth: 1, ProHeight: 1, free: 0, ProLength: '1', ProWeight: '1', ProQuantity: 1, ProOutstanding: 0, ProDelivery: 1,
    poPriority: 1, stock: 1, manageStock: true, previousStock: 0, valueDelivery: 0,
    createdAt: new Date(Date.UTC(2026, 0, 1) + sequence * 1000), updatedAt: new Date(),
    ...extra
  }
}
const NAMES = [
  'Café Sello Rojo 500 g', 'CAFÉ ÁGUILA ROJA', 'cafe sin tilde', 'Ñame espino', 'ñame pelado', 'Azúcar Manuelita 1 kg',
  'Arroz Diana 5 kg', 'ARROZ ROA', 'Aceite 100% girasol', 'Jugo_natural mango', 'Galletas O\'Neil', 'Pan "artesanal"',
  'Leche\\entera', 'Piña golden 🍍', 'Agua cristal 600 ml', 'Queso campesino'
]
const repository = async () => {
  const { SequelizeProductRepository } = require('../infrastructure/repositories/sequelize.controller.repository') as typeof import('../infrastructure/repositories/sequelize.controller.repository')

  return new SequelizeProductRepository(tenant())
}
const search = async (term: string, filters?: Row): Promise<string[]> => {
  const result = await (await repository()).getAll(STORE, { page: 1, max: 1000 }, term, filters as never)

  return ((result.data ?? []) as unknown as Row[]).map(row => String((row as { dataValues?: Row }).dataValues?.pName ?? row.pName)).sort()
}
/** Resultado de referencia: el `LIKE` histórico sobre el nombre + códigos exactos, activos. */
const reference = async (term: string): Promise<string[]> => {
  const t = term.replace(/\s+/g, ' ').trim()

  return (await rows<{ pName: string }>(
    `SELECT "pName" FROM ${table('product_models')} WHERE "pState" > 0 AND ("pName" LIKE :like OR "pId" = :t OR "pCode" = :t OR "ProBarCode" = :t)`,
    { like: `%${t}%`, t }
  )).map(row => row.pName).sort()
}

describe('búsqueda de catálogo — integración SQLite', () => {
  let archivedName = ''

  beforeAll(async () => {
    await sandbox.setup()
    const model = sandbox.db.models.Product.schema(tenant())
    // Productos ANTES de instalar el índice para comprobar la carga inicial: se quita y se reinstala.
    const migration = require('../infrastructure/db/sequelize/migrations/ddl/20261212100000-product-catalog-search')

    await migration.down(db().getQueryInterface(), tenant())
    await model.bulkCreate(NAMES.map(name => product(name)))
    archivedName = 'Café archivado'
    await model.bulkCreate([product(archivedName, { pState: -1 })])
    await migration.up(db().getQueryInterface(), tenant())
    // Orden real: la cobertura (createdAt, pId, pState) llega después y retira el índice anterior.
    await require('../infrastructure/db/sequelize/migrations/ddl/20261212120000-product-list-order-cover').up(db().getQueryInterface(), tenant())
  })
  afterAll(() => sandbox.teardown())

  it('la migración crea el índice FTS5, sus triggers y el índice (createdAt, pId)', async () => {
    const objects = await rows<{ type: string, name: string }>(
      'SELECT type, name FROM sqlite_master WHERE name LIKE :prefix ORDER BY type, name', { prefix: `${tenant()}.product_name_fts%` })

    expect(objects.filter(o => o.type === 'trigger').map(o => o.name.split('_').pop())).toEqual(['ad', 'ai', 'au'])
    expect(objects.some(o => o.type === 'table' && o.name === `${tenant()}.product_name_fts`)).toBe(true)
    const indexes = (await rows<{ name: string }>('SELECT name FROM sqlite_master WHERE type = \'index\' AND tbl_name = :t AND name LIKE \'pcs_%\'', { t: `${tenant()}.product_models` })).map(i => i.name)

    // 20261212120000 reemplaza (createdAt, pId) por (createdAt, pId, pState).
    expect(indexes.some(name => name.endsWith('_created_state'))).toBe(true)
    expect(indexes.some(name => name.endsWith('_created'))).toBe(false)
  })

  it('carga inicial: los productos existentes quedan indexados e íntegros', async () => {
    const [{ n }] = await rows<{ n: number }>(`SELECT count(*) AS n FROM ${fts()} WHERE "pName" LIKE '%Diana%'`)

    expect(Number(n)).toBe(1)
    await expect(db().query(`INSERT INTO ${fts()}(${fts()}, rank) VALUES ('integrity-check', 1)`)).resolves.toBeDefined()
  })

  it('volver a migrar no cambia nada (idempotente)', async () => {
    const before = await rows('SELECT name FROM sqlite_master WHERE name LIKE :p ORDER BY name', { p: `${tenant()}.product_name_fts%` })

    await require('../infrastructure/db/sequelize/migrations/ddl/20261212100000-product-catalog-search').up(db().getQueryInterface(), tenant())
    expect(await rows('SELECT name FROM sqlite_master WHERE name LIKE :p ORDER BY name', { p: `${tenant()}.product_name_fts%` })).toEqual(before)
  })

  it.each([
    'café', 'CAFÉ', 'Café', 'cafe', 'CAFE', 'ñame', 'ÑAME', 'arroz', 'ARROZ diana', 'azúcar', 'AZÚCAR',
    '100%', 'o_ne', 'Jugo_natural', 'O\'Neil', '"artesanal"', 'leche\\entera', '🍍', 'piña golden 🍍',
    'ro', 'a', 'Ñ', 'zz', 'sin coincidencia xyz', '  arroz   diana  '
  ])('"%s" devuelve lo mismo que el LIKE histórico', async term => {
    expect(await search(term)).toEqual(await reference(term))
  })

  it('códigos exactos: pId, SKU y código de barras', async () => {
    const [first] = await rows<{ pId: string, pCode: string, ProBarCode: string, pName: string }>(
      `SELECT "pId", "pCode", "ProBarCode", "pName" FROM ${table('product_models')} WHERE "pName" = 'Queso campesino'`)

    for (const code of [first.pId, first.pCode, first.ProBarCode]) expect(await search(code)).toEqual(['Queso campesino'])
  })

  it('archivados: fuera por defecto, presentes si el filtro pide su estado', async () => {
    expect(await search('archivado')).toEqual([])
    expect(await search('archivado', { pState: -1 })).toEqual([archivedName])
  })

  it('triggers: alta, renombre, cambio de stock y baja mantienen el índice sincronizado', async () => {
    const model = sandbox.db.models.Product.schema(tenant())
    const created = product('Mazorca dulce')

    await model.create(created)
    expect(await search('mazorca')).toEqual(['Mazorca dulce'])
    await model.update({ pName: 'Mazorca desgranada' }, { where: { pId: created.pId } })
    expect(await search('dulce')).toEqual([])
    expect(await search('desgranada')).toEqual(['Mazorca desgranada'])
    await model.update({ stock: 99 }, { where: { pId: created.pId } })
    await model.destroy({ where: { pId: created.pId } })
    expect(await search('mazorca')).toEqual([])
    await expect(db().query(`INSERT INTO ${fts()}(${fts()}, rank) VALUES ('integrity-check', 1)`)).resolves.toBeDefined()
  })

  it('una escritura revertida no deja rastro en el índice (misma transacción)', async () => {
    const model = sandbox.db.models.Product.schema(tenant())

    await expect(db().transaction(async transaction => {
      await model.create(product('Producto revertido'), { transaction })
      throw new Error('rollback')
    })).rejects.toThrow('rollback')
    const [{ n }] = await rows<{ n: number }>(`SELECT count(*) AS n FROM ${fts()} WHERE "pName" LIKE '%revertido%'`)

    expect(Number(n)).toBe(0)
  })

  it('importación masiva: 3.000 productos en bloque quedan buscables e íntegros', async () => {
    const model = sandbox.db.models.Product.schema(tenant())

    await model.bulkCreate(Array.from({ length: 3000 }, (_, i) => product(`Importado lote ${i} galleta`)))
    const result = await (await repository()).getAll(STORE, { page: 1, max: 10 }, 'lote 2999', undefined)

    expect(((result.data ?? []) as unknown as Row[]).map(r => String((r as { dataValues?: Row }).dataValues?.pName ?? r.pName))).toEqual(['Importado lote 2999 galleta'])
    const paged = await (await repository()).getAll(STORE, { page: 2, max: 100 }, 'importado lote', undefined)

    expect(paged.pagination?.totalRecords).toBe(3000)
    expect(paged.data).toHaveLength(100)
    await expect(db().query(`INSERT INTO ${fts()}(${fts()}, rank) VALUES ('integrity-check', 1)`)).resolves.toBeDefined()
  })

  it('término frecuente (6.000 coincidencias): páginas iguales a la referencia en orden y total', async () => {
    const model = sandbox.db.models.Product.schema(tenant())

    await model.bulkCreate(Array.from({ length: 3000 }, (_, i) => product(`Importado extra ${i} galleta`)))
    const page = async (n: number) => {
      const result = await (await repository()).getAll(STORE, { page: n, max: 100 }, 'importado', undefined)

      return { total: result.pagination?.totalRecords, ids: ((result.data ?? []) as unknown as Row[]).map(r => String((r as { dataValues?: Row }).dataValues?.pId ?? r.pId)) }
    }
    const expected = async (n: number) => (await rows<{ pId: string }>(
      `SELECT "pId" FROM ${table('product_models')} WHERE "pState" > 0 AND "pName" LIKE '%importado%' ORDER BY "createdAt" DESC, "pId" DESC LIMIT 100 OFFSET ${(n - 1) * 100}`)).map(r => r.pId)

    for (const n of [1, 7, 60]) {
      const got = await page(n)

      expect(got.total).toBe(6000)
      expect(got.ids).toEqual(await expected(n))
    }
  })

  it('planes de consulta: búsqueda parcial por el índice FTS; listado por (createdAt, pId) sin ordenar en memoria', async () => {
    const captured: string[] = []
    const original = db().options.logging

    db().options.logging = (sql: string) => { captured.push(sql) }
    try {
      await search('galleta')
      await (await repository()).getAll(STORE, { page: 1, max: 50 }, undefined, undefined)
    } finally {
      db().options.logging = original
    }
    const selects = captured.map(sql => sql.replace(/^Executing \([^)]*\): /, '')).filter(sql => /^SELECT .* FROM .*product_models/.test(sql) && !/count\(/i.test(sql))
    const plan = async (sql: string) => (await rows<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)).map(r => r.detail).join(' ; ')
    const searchPlan = await plan(selects[0])

    expect(searchPlan).toMatch(/VIRTUAL TABLE INDEX/)
    expect(searchPlan).not.toMatch(new RegExp(`SCAN ${tenant()}\\.product_models(?! USING)`))
    const listPlan = await plan(selects[selects.length - 1])

    expect(listPlan).toMatch(/USING INDEX pcs_\w+_created/)
    expect(listPlan).not.toMatch(/TEMP B-TREE/)
  })

  it('página profunda: offset, orden y estado dentro del índice (con y sin estado explícito)', async () => {
    const captured: string[] = []
    const original = db().options.logging

    db().options.logging = (sql: string) => { captured.push(sql) }
    try {
      await (await repository()).getAll(STORE, { page: 50, max: 40 }, undefined, undefined)
      await (await repository()).getAll(STORE, { page: 50, max: 40 }, undefined, { pState: 1 } as never)
    } finally {
      db().options.logging = original
    }
    const selects = captured.map(sql => sql.replace(/^Executing \([^)]*\): /, '')).filter(sql => /^SELECT .* FROM .*product_models/.test(sql) && !/count\(/i.test(sql))

    expect(selects).toHaveLength(2)
    for (const select of selects) {
      const plan = (await rows<{ detail: string }>(`EXPLAIN QUERY PLAN ${select}`)).map(r => r.detail).join(' ; ')

      expect(plan).toMatch(/USING (COVERING )?INDEX pcs_\w+_created_state/)
      expect(plan).not.toMatch(/TEMP B-TREE/)
    }
    const expected = async (where: string) => (await rows<{ pId: string }>(
      `SELECT "pId" FROM ${table('product_models')} WHERE ${where} ORDER BY "createdAt" DESC, "pId" DESC LIMIT 40 OFFSET 1960`)).map(r => r.pId)
    const ids = async (filters?: Row) => (((await (await repository()).getAll(STORE, { page: 50, max: 40 }, undefined, filters as never)).data ?? []) as unknown as Row[])
      .map(r => String((r as { dataValues?: Row }).dataValues?.pId ?? r.pId))

    expect(await ids()).toEqual(await expected('"pState" > 0'))
    expect(await ids({ pState: 1 })).toEqual(await expected('"pState" = 1'))
  })

  it('desfase del índice: check lo detecta, rebuild lo repara (CLI y función)', async () => {
    const { checkProductSearchIndex, rebuildProductSearchIndex } = require('../infrastructure/db/sequelize/product-search-index')
    const [row] = await rows<{ rowid: number, pName: string }>(`SELECT rowid, "pName" FROM ${table('product_models')} WHERE "pName" = 'Queso campesino'`)

    // Simula un rowid desfasado: la entrada del índice desaparece sin que cambie la fila.
    await db().query(`INSERT INTO ${fts()}(${fts()}, rowid, "pName") VALUES ('delete', :rowid, :name)`, { replacements: { rowid: row.rowid, name: row.pName } })
    expect(await search('campesino')).toEqual([])
    expect((await checkProductSearchIndex(db(), tenant())).ok).toBe(false)
    const { runProductSearchIndexCli } = require('../infrastructure/cli/product-search-index.cli')
    const close = jest.spyOn(db(), 'close').mockResolvedValue(undefined as never)

    try {
      expect(await runProductSearchIndexCli(['check', STORE])).toBe(1)
      expect(await runProductSearchIndexCli(['rebuild', STORE])).toBe(0)
      expect(await runProductSearchIndexCli(['check', STORE])).toBe(0)
    } finally {
      close.mockRestore()
    }
    expect(await search('campesino')).toEqual(['Queso campesino'])
    expect(await rebuildProductSearchIndex(db(), tenant())).toBe(true)
    expect((await checkProductSearchIndex(db(), tenant())).ok).toBe(true)
  })

  it('PRODUCT_SEARCH_FTS=false vuelve al LIKE sin cambiar resultados', async () => {
    const captured: string[] = []
    const original = db().options.logging

    db().options.logging = (sql: string) => { captured.push(sql) }
    process.env.PRODUCT_SEARCH_FTS = 'false'
    try {
      expect(await search('arroz diana')).toEqual(await reference('arroz diana'))
    } finally {
      delete process.env.PRODUCT_SEARCH_FTS
      db().options.logging = original
    }
    expect(captured.some(sql => sql.includes('product_name_fts'))).toBe(false)
  })

  it('down quita índice y triggers; la búsqueda sigue funcionando con LIKE', async () => {
    const migration = require('../infrastructure/db/sequelize/migrations/ddl/20261212100000-product-catalog-search')

    await migration.down(db().getQueryInterface(), tenant())
    expect(await rows('SELECT name FROM sqlite_master WHERE name LIKE :p', { p: `${tenant()}.product_name_fts%` })).toEqual([])
    expect(await search('café')).toEqual(await reference('café'))
    await migration.up(db().getQueryInterface(), tenant())
    expect(await search('café')).toEqual(await reference('café'))
  })
})

describe('planProductSearch', () => {
  it.each([
    ['', null], ['   ', null], ['ab', 'short'], ['ñá', 'short'], ['abc', 'partial'], ['🍍🍍', 'short'], ['🍍🍍🍍', 'partial'],
    ['100%', 'short'], ['a_b', 'short'], ['  arroz   diana ', 'partial']
  ])('%p → %p', (term, kind) => {
    expect(planProductSearch(term)?.kind ?? null).toBe(kind)
  })
  it('normaliza espacios', () => expect(planProductSearch('  arroz   diana ')?.term).toBe('arroz diana'))
})
