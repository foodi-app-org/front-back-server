/** @jest-environment node */
import { QueryTypes, type Sequelize } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { assertSandboxHost } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Búsqueda de catálogo en PostgreSQL (pg_trgm). Solo con `TEST_DB=postgres` y `DATABASE_URL`
 * (local); si no, se omite.
 *
 * Monta solo `product_models` (modelo real, `sync`) en una base desechable y corre ESTA migración:
 * la cadena completa de migraciones de comercio no corre hoy en PostgreSQL por fallos ajenos a
 * este módulo (ids de comercio no UUID en semillas, nombres de índice >63 caracteres truncados).
 */
const ENABLED = process.env.TEST_DB === 'postgres' && Boolean(process.env.DATABASE_URL)
const describePg = ENABLED ? describe : describe.skip

jest.setTimeout(180_000)

const STORE = 'a8d2f6c1-3e47-4b59-8c0d-1f2e3a4b5c6d'
const OWNER = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f'
const DATABASE = `foodi_it_search_${process.pid}_${Date.now().toString(36)}`
const NAMES = [
  'Café Sello Rojo 500 g', 'CAFÉ ÁGUILA ROJA', 'cafe sin tilde', 'Ñame espino', 'Arroz Diana 5 kg', 'ARROZ ROA',
  'Aceite 100% girasol', 'Jugo_natural mango', 'Galletas O\'Neil', 'Leche\\entera', 'Piña golden 🍍', 'Queso campesino'
]

describePg('búsqueda de catálogo — integración PostgreSQL (pg_trgm)', () => {
  let db: Sequelize
  let admin: Sequelize
  let tenant = ''
  const table = () => `"${tenant}"."product_models"`
  const rows = async <T = Record<string, unknown>>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> =>
    (await db.query(sql, { type: QueryTypes.SELECT, replacements })) as T[]
  const migration = () => require('../infrastructure/db/sequelize/migrations/ddl/20261212100000-product-catalog-search')
  const repository = () => {
    const { SequelizeProductRepository } = require('../infrastructure/repositories/sequelize.controller.repository')

    return new SequelizeProductRepository(tenant)
  }
  const search = async (term: string, filters?: Record<string, unknown>): Promise<string[]> => {
    const result = await repository().getAll(STORE, { page: 1, max: 1000 }, term, filters)

    return (result.data as Array<{ pName: string }>).map(row => row.pName).sort()
  }
  const reference = async (term: string): Promise<string[]> => {
    const t = term.replace(/\s+/g, ' ').trim()

    return (await rows<{ pName: string }>(
      `SELECT "pName" FROM ${table()} WHERE "pState" > 0 AND ("pName" LIKE :like OR "pId"::text = :t OR "pCode" = :t OR "ProBarCode" = :t)`,
      { like: `%${t}%`, t }
    )).map(row => row.pName).sort()
  }
  let sequence = 0
  const product = (pName: string, extra: Record<string, unknown> = {}) => {
    sequence += 1

    return {
      pId: uuidv4(), idStore: STORE, id: OWNER, pName, pCode: `SKU-${sequence}`, ProBarCode: `77000${String(sequence).padStart(8, '0')}`,
      ProPrice: 1000, vat: 0, ProDescuento: 0, ProUniDisponibles: 1, ProDescription: 'it', pState: 1, sTateLogistic: 1, ProProtegido: 0,
      ProStar: 0, ProWidth: 1, ProHeight: 1, free: 0, ProLength: '1', ProWeight: '1', ProQuantity: 1, ProOutstanding: 0, ProDelivery: 1,
      poPriority: 1, stock: 1, manageStock: true, previousStock: 0, valueDelivery: 0,
      createdAt: new Date(Date.UTC(2026, 0, 1) + sequence * 1000), updatedAt: new Date(), ...extra
    }
  }

  beforeAll(async () => {
    const url = new URL(String(process.env.DATABASE_URL))

    assertSandboxHost(url)
    const { Sequelize: SequelizeCtor } = require('sequelize') as typeof import('sequelize')

    admin = new SequelizeCtor(url.toString(), { dialect: 'postgres', logging: false })
    await admin.query(`CREATE DATABASE "${DATABASE}"`)
    Object.assign(process.env, {
      DIALECT_DB: 'postgres', HOST_DB: url.hostname, PORT_DB: url.port || '5432', NAME_DB: DATABASE, USE_SSL_CONNECTION: 'false',
      USER_DB: decodeURIComponent(url.username), PASS_DB: decodeURIComponent(url.password),
      // Base desechable creada arriba: la única que la guarda de aislamiento deja abrir.
      POS_DB_ISOLATION_PG_DATABASE: DATABASE
    })
    db = require('@shared/infrastructure/db/sequelize/sequelize.connect').default()
    const { models } = require('@shared/infrastructure/db/sequelize/orm/models')

    tenant = require('@shared/utils/tenant.utils').getTenantName(STORE)
    await db.getQueryInterface().createSchema(tenant)
    await models.Product.schema(tenant).sync()
    await models.Product.schema(tenant).bulkCreate([...NAMES.map(name => product(name)), product('Café archivado', { pState: -1 })])
    await migration().up(db.getQueryInterface(), tenant)
    await require('../infrastructure/db/sequelize/migrations/ddl/20261212120000-product-list-order-cover').up(db.getQueryInterface(), tenant)
  })

  afterAll(async () => {
    await db?.close()
    await admin?.query(`DROP DATABASE IF EXISTS "${DATABASE}"`)
    await admin?.close()
  })

  it('crea pg_trgm y el índice GIN (idempotente) y el LIKE parcial lo usa', async () => {
    const index = () => rows<{ indexdef: string }>('SELECT indexdef FROM pg_indexes WHERE schemaname = :s AND indexname LIKE :n', { s: tenant, n: 'pts_%_name_trgm' })

    expect((await index())[0]?.indexdef).toMatch(/USING gin \("pName" .*gin_trgm_ops\)/)
    const order = (await rows<{ indexname: string }>('SELECT indexname FROM pg_indexes WHERE schemaname = :s AND indexname LIKE \'pcs_%\'', { s: tenant })).map(r => r.indexname)

    expect(order.filter(n => n.endsWith('_created_state'))).toHaveLength(1)
    expect(order.filter(n => n.endsWith('_created'))).toHaveLength(0)
    await migration().up(db.getQueryInterface(), tenant)
    expect(await index()).toHaveLength(1)
    const plan = await db.transaction(async transaction => {
      await db.query('SET LOCAL enable_seqscan = off', { transaction })
      const result = await db.query(`EXPLAIN SELECT "pId" FROM ${table()} WHERE "pName" LIKE '%arroz%'`, { type: QueryTypes.SELECT, transaction })

      return (result as Array<Record<string, string>>).map(row => Object.values(row)[0]).join(' ; ')
    })

    expect(plan).toMatch(/Bitmap Index Scan on pts_\w+_name_trgm/)
  })

  it.each(['café', 'CAFÉ', 'cafe', 'Ñame', 'ARROZ', 'arroz diana', '100%', 'o_ne', 'O\'Neil', 'leche\\entera', '🍍', 'ro', 'a', 'sin coincidencia xyz'])(
    '"%s" devuelve lo mismo que el LIKE histórico', async term => {
      expect(await search(term)).toEqual(await reference(term))
    })

  it('códigos exactos y archivados', async () => {
    const [queso] = await rows<{ pCode: string, ProBarCode: string }>(`SELECT "pCode", "ProBarCode" FROM ${table()} WHERE "pName" = 'Queso campesino'`)

    expect(await search(queso.pCode)).toEqual(['Queso campesino'])
    expect(await search(queso.ProBarCode)).toEqual(['Queso campesino'])
    expect(await search('archivado')).toEqual([])
    expect(await search('archivado', { pState: -1 })).toEqual(['Café archivado'])
  })

  it('down quita el índice GIN (no la extensión) y la búsqueda sigue igual', async () => {
    await migration().down(db.getQueryInterface(), tenant)
    expect(await rows('SELECT 1 FROM pg_indexes WHERE schemaname = :s AND indexname LIKE :n', { s: tenant, n: 'pts_%_name_trgm' })).toEqual([])
    expect(await rows('SELECT 1 FROM pg_extension WHERE extname = \'pg_trgm\'')).toHaveLength(1)
    expect(await search('café')).toEqual(await reference('café'))
  })
})
