/** @jest-environment node */
import {
 DataTypes, QueryTypes, Sequelize
} from 'sequelize'

const mockDb = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
const mockProduct = mockDb.define('Product', {
  pId: { type: DataTypes.STRING, primaryKey: true },
  pName: DataTypes.STRING,
  pCode: DataTypes.STRING,
  pState: DataTypes.INTEGER,
  taxCode: { type: DataTypes.STRING, allowNull: true },
  priceIncludesTax: { type: DataTypes.BOOLEAN, allowNull: true }
}, { tableName: 'product_models' })

jest.mock('../../../shared/infrastructure/db/sequelize/orm/models', () => ({ models: { Product: mockProduct } }))

import { up } from '../infrastructure/db/sequelize/migrations/ddl/20261201100000-create-product-tax-changes'
import { SequelizeProductRepository } from '../infrastructure/repositories/sequelize.controller.repository'

/**
 * R2.07 (DAT-9): producto e historial fiscal en la MISMA transacción (SQLite real). Si el historial
 * no se puede escribir, el producto tampoco se guarda. R4.01: filtro taxUnclassified y listUnclassified.
 */
const T = 'tenant_tax'
const repo = new SequelizeProductRepository(T)
const audit = (actorId: string) => ({
  actorId,
  source: 'CREATE' as const,
  changes: [{ field: 'taxCode' as const, previousValue: null, nextValue: 'INC_8' }]
})
const count = async (table: string) =>
  Number((await mockDb.query<{ n: number }>(`SELECT COUNT(*) AS n FROM "${T}.${table}"`, { type: QueryTypes.SELECT }))[0].n)

beforeAll(async () => {
  await mockProduct.schema(T).sync()
})
afterAll(async () => { await mockDb.close() })

describe('product_tax_changes: atomicidad con el producto', () => {
  it('sin tabla de historial, el producto con fiscalidad NO se guarda', async () => {
    await expect(repo.create({ pId: 'p-fail', pName: 'Falla', taxCode: 'INC_8' } as never, audit('owner-1'))).rejects.toThrow()
    expect(await count('product_models')).toBe(0)
  })

  it('crear y editar escriben producto e historial juntos, con actor', async () => {
    await up(mockDb.getQueryInterface(), T)
    await repo.create({ pId: 'p-1', pName: 'Arepa', taxCode: 'INC_8' } as never, audit('owner-1'))
    await repo.update('p-1', { taxCode: 'IVA_19' } as never, {
      actorId: 'owner-2', source: 'EDIT', changes: [{ field: 'taxCode', previousValue: 'INC_8', nextValue: 'IVA_19' }]
    })
    const { total, rows } = await repo.listTaxChanges('p-1', { page: 1, max: 10 })

    expect(total).toBe(2)
    expect(rows.map(r => [r.source, r.actorId, r.previousValue, r.nextValue]).sort()).toEqual([
      ['CREATE', 'owner-1', null, 'INC_8'],
      ['EDIT', 'owner-2', 'INC_8', 'IVA_19']
    ])
  })

  it('si el historial falla al editar, el producto conserva su fiscalidad', async () => {
    await mockDb.query(`DROP TABLE "${T}.product_tax_changes"`)
    await expect(repo.update('p-1', { taxCode: 'NO_GRAVADO' } as never, {
      actorId: 'owner-2', source: 'EDIT', changes: [{ field: 'taxCode', previousValue: 'IVA_19', nextValue: 'NO_GRAVADO' }]
    })).rejects.toThrow()
    expect((await repo.findById('p-1'))?.taxCode).toBe('IVA_19')
    await up(mockDb.getQueryInterface(), T)
  })

  it('la escritura del producto usa la MISMA transacción que el historial (SQLite comparte conexión)', async () => {
    const scoped = mockProduct.schema(T)
    const createSpy = jest.spyOn(scoped, 'create')
    const updateSpy = jest.spyOn(scoped, 'update')
    const schemaSpy = jest.spyOn(mockProduct, 'schema').mockReturnValue(scoped as never)

    try {
      await repo.create({ pId: 'p-tx', pName: 'Tx', taxCode: 'INC_8' } as never, audit('owner-1'))
      await repo.update('p-tx', { taxCode: 'IVA_19' } as never, {
        actorId: 'owner-1', source: 'EDIT', changes: [{ field: 'taxCode', previousValue: 'INC_8', nextValue: 'IVA_19' }]
      })
      expect((createSpy.mock.calls[0][1] as { transaction?: unknown })?.transaction).toBeTruthy()
      expect((updateSpy.mock.calls[0][1] as { transaction?: unknown })?.transaction).toBeTruthy()
    } finally {
      schemaSpy.mockRestore()
      await mockDb.query(`DELETE FROM "${T}.product_models" WHERE "pId" = 'p-tx'`)
      await mockDb.query(`DELETE FROM "${T}.product_tax_changes" WHERE "pId" = 'p-tx'`)
    }
  })

  it('R4.01: listUnclassified devuelve los productos sin taxCode y excluye archivados', async () => {
    await repo.create({ pId: 'p-2', pName: 'Bebida' } as never)
    await repo.create({ pId: 'p-3', pName: 'Archivado', pState: -1 } as never)
    const { total, rows } = await repo.listUnclassified({ page: 1, max: 10 })

    expect(total).toBe(1)
    expect(rows.map(r => r.pId)).toEqual(['p-2'])
  })
})
