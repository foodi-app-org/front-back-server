/**
 * @file list-metrics.integration.test.ts
 * @description Ejecuta el SQL REAL de `SequelizeProductRepository.getListMetrics`
 * (builders exportados) contra SQLite en memoria con tablas `"<tenant>.<tabla>"`,
 * y la detección de métricas pedidas en `productFoodsAll` sobre queries parseadas.
 */

import {
 FieldNode,FragmentDefinitionNode, GraphQLResolveInfo, Kind, OperationDefinitionNode, parse
} from 'graphql'
import { QueryTypes, Sequelize } from 'sequelize'

import { models } from '../../../shared/infrastructure/db/sequelize/orm/models'
import { EXTRA_PRODUCT_MODEL } from '../../product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import { PRODUCT_OPTIONAL_EXTRA_MODEL } from '../../product_optional_extra/infrastructure/db/sequelize/models/sequelize-product-optional-extra.model'
import { insertSales, saleHistorySchema } from '../../status_order/__tests__/support/sale-history-fixture'
import { salePartitionKeys, salePartitionTables } from '../../status_order/infrastructure/persistence/sale-history.views'
import { ORDER_STATUS_TYPE_MODEL } from '../../status_order_types/infrastructure/db/sequelize/models/sequelize-status_orders_types.model'
import {
  LIST_METRICS_REPLACEMENTS,
  listMetricsExtrasSql,
  listMetricsSoldSql,
  SequelizeProductRepository
} from '../infrastructure/repositories/sequelize.controller.repository'
import { requestedListMetrics } from '../interfaces/graphql/resolvers/products.resolver'

const T = 'tenant_test'
const tbl = (name: string) => `"${T}.${name}"`
const IDS = ['p1', 'p2', 'p3', 'p4']
let db: Sequelize
const toMap = (rows: Array<Record<string, unknown>>, key: string) =>
  Object.fromEntries(rows.map(row => [row.pId, Number(row[key])]))

beforeAll(async () => {
  db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  const ddl = [
    `CREATE TABLE ${tbl(ORDER_STATUS_TYPE_MODEL)} ("idStatus" TEXT PRIMARY KEY, "state" INTEGER)`,
    `CREATE TABLE ${tbl('sale_refunds')} ("id" TEXT PRIMARY KEY, "saleId" TEXT, "status" TEXT)`,
    `CREATE TABLE ${tbl('sale_refund_items')} ("id" TEXT PRIMARY KEY, "refundId" TEXT, "shoppingCartId" TEXT, "quantity" INTEGER)`,
    `CREATE TABLE ${tbl(EXTRA_PRODUCT_MODEL)} ("exPid" TEXT PRIMARY KEY, "pId" TEXT, "exState" INTEGER)`,
    `CREATE TABLE ${tbl(PRODUCT_OPTIONAL_EXTRA_MODEL)} ("opExPid" TEXT PRIMARY KEY, "pId" TEXT, "state" INTEGER)`
  ]

  for (const sql of ddl) await db.query(sql)

  const seed = [
    `INSERT INTO ${tbl(ORDER_STATUS_TYPE_MODEL)} VALUES ('st4', 4), ('st1', 1)`,
    // Devolución COMPLETED de 1 ud de p3; PENDING de 2 uds de p4 (no descuenta).
    `INSERT INTO ${tbl('sale_refunds')} VALUES ('r1', 'o1', 'COMPLETED'), ('r2', 'o1', 'PENDING')`,
    `INSERT INTO ${tbl('sale_refund_items')} VALUES ('i1', 'r1', 'c3', 1), ('i2', 'r2', 'c4', 2)`,
    `INSERT INTO ${tbl(EXTRA_PRODUCT_MODEL)} VALUES ('e1', 'p1', 1), ('e2', 'p1', 1), ('e3', 'p1', 0)`,
    `INSERT INTO ${tbl(PRODUCT_OPTIONAL_EXTRA_MODEL)} VALUES ('x1', 'p1', 1), ('x2', 'p2', 1), ('x3', 'p2', 0)`
  ]

  for (const sql of seed) await db.query(sql)
  // Historial ligero (ADR-P10): o1 concluido (state 4) con p1, p3 y p4; o2 no concluido con p2.
  await saleHistorySchema(db, T)
  await insertSales(db, T, [
    { id: 'o1', status: 'st4', createdAt: '2026-11-10 15:00:00.000 +00:00', netTotal: 0, lines: [
      { lineId: 'c1', productId: 'p1', quantity: 3 }, { lineId: 'c3', productId: 'p3', quantity: 3 }, { lineId: 'c4', productId: 'p4', quantity: 3 }] },
    { id: 'o2', status: 'st1', createdAt: '2026-11-11 15:00:00.000 +00:00', netTotal: 0, lines: [{ lineId: 'c2', productId: 'p2', quantity: 5 }] }
  ])
})

afterAll(async () => {
  await db.close()
})

describe('getListMetrics SQL (SQLite)', () => {
  it('vendidas: concluidos − devoluciones COMPLETED; ignora no concluidos y PENDING', async () => {
    const port = { query: async (sql: string, params?: Record<string, unknown>) => await db.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never[], table: tbl }
    const parts = await salePartitionTables(port, await salePartitionKeys(port, { all: true }))
    const rows = await db.query<Record<string, unknown>>(listMetricsSoldSql(T, parts), {
      type: QueryTypes.SELECT,
      replacements: { concluded: LIST_METRICS_REPLACEMENTS.concluded, ids: IDS }
    })

    expect(toMap(rows, 'units')).toEqual({ p1: 3, p3: 2, p4: 3 })
  })

  it('adicionales: extras exState=1 + opcionales state=1', async () => {
    const rows = await db.query<Record<string, unknown>>(listMetricsExtrasSql(T), {
      type: QueryTypes.SELECT,
      replacements: { active: LIST_METRICS_REPLACEMENTS.active, ids: IDS }
    })

    expect(toMap(rows, 'total')).toEqual({ p1: 3, p2: 1 })
  })
})

describe('SequelizeProductRepository.getListMetrics (selección e idStore)', () => {
  const setup = () => {
    const findAll = jest.fn().mockResolvedValue([{ pId: 'p1', dayAvailable: 1 }])
    const schema = jest.spyOn(models.AvailableProduct, 'schema').mockReturnValue({ findAll } as never)
    const query = jest.fn().mockResolvedValue([])
    const original = Object.getOwnPropertyDescriptor(models.Product, 'sequelize')

    Object.defineProperty(models.Product, 'sequelize', { value: { query }, configurable: true, writable: true })
    const restore = () => {
      schema.mockRestore()
      if (original) Object.defineProperty(models.Product, 'sequelize', original)
      else delete (models.Product as { sequelize?: unknown }).sequelize
    }

    return { findAll, query, restore }
  }

  it('sin métricas seleccionadas no consulta', async () => {
    const { findAll, query, restore } = setup()
    const result = await new SequelizeProductRepository(T)
      .getListMetrics(['p1'], { sold: false, extras: false, availability: false }, 'store-1')

    restore()
    expect(findAll).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
    expect(result.size).toBe(0)
  })

  it('solo disponibilidad: filtra por idStore y no lanza el SQL de vendidas/extras', async () => {
    const { findAll, query, restore } = setup()
    const result = await new SequelizeProductRepository(T)
      .getListMetrics(['p1'], { sold: false, extras: false, availability: true }, 'store-1')

    restore()
    expect(query).not.toHaveBeenCalled()
    expect(findAll.mock.calls[0][0].where).toMatchObject({ idStore: 'store-1' })
    expect(result.get('p1')?.availability).toEqual([{ pId: 'p1', dayAvailable: 1 }])
  })

  it('sin idStore no añade el filtro', async () => {
    const { findAll, restore } = setup()

    await new SequelizeProductRepository(T)
      .getListMetrics(['p1'], { sold: false, extras: false, availability: true })
    restore()
    expect(findAll.mock.calls[0][0].where).not.toHaveProperty('idStore')
  })
})

describe('requestedListMetrics (selección GraphQL de productFoodsAll)', () => {
  const infoFor = (query: string): GraphQLResolveInfo => {
    const doc = parse(query)
    const op = doc.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION) as OperationDefinitionNode
    const fragments = Object.fromEntries(
      doc.definitions
        .filter((d): d is FragmentDefinitionNode => d.kind === Kind.FRAGMENT_DEFINITION)
        .map(d => [d.name.value, d])
    )

    return { fieldNodes: [op.selectionSet.selections[0] as FieldNode], fragments } as unknown as GraphQLResolveInfo
  }

  it('sin métricas en data → ninguna', () => {
    expect(requestedListMetrics(infoFor('{ productFoodsAll { success data { pId pName } } }')))
      .toEqual({ sold: false, extras: false, availability: false })
  })

  it('solo las pedidas, con alias, fragment con nombre e inline', () => {
    const info = infoFor(`
      query { productFoodsAll { data { sold: totalSold ...F } } }
      fragment F on ProductFood { ... on ProductFood { getAllAvailableProduct { pId } } }
    `)

    expect(requestedListMetrics(info)).toEqual({ sold: true, extras: false, availability: true })
  })

  it('ignora campos homónimos fuera de data', () => {
    expect(requestedListMetrics(infoFor('{ productFoodsAll { extrasCount: success data { pId } } }')))
      .toEqual({ sold: false, extras: false, availability: false })
  })

  it('sin info → todas (default seguro)', () => {
    expect(requestedListMetrics(undefined)).toEqual({ sold: true, extras: true, availability: true })
  })
})
