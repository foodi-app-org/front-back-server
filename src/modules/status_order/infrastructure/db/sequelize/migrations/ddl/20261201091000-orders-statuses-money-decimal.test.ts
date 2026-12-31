/** @jest-environment node */
import type { QueryInterface } from 'sequelize'

import { down, up } from './20261201091000-orders-statuses-money-decimal'

const fakeQi = (dialect: string, tables: Record<string, Record<string, { type: string }>>) => {
  const query = jest.fn(async () => undefined)
  const describeTable = jest.fn(async ({ tableName }: { tableName: string }) => {
    if (!tables[tableName]) throw new Error(`No description found for "${tableName}" table`)

    return tables[tableName]
  })

  return { qi: { describeTable, sequelize: { getDialect: () => dialect, query } } as unknown as QueryInterface, query, describeTable }
}

describe('migración tip/valueDelivery/change a NUMERIC(14,2) (MON-8)', () => {
  it('Postgres: un solo ALTER con USING para las columnas INTEGER del tenant', async () => {
    const { qi, query } = fakeQi('postgres', { orders_statuses: { tip: { type: 'INTEGER' }, valueDelivery: { type: 'INTEGER' }, change: { type: 'INTEGER' } } })

    await up(qi, 'tenant_a')
    expect(query).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledWith('ALTER TABLE "tenant_a"."orders_statuses" ' +
      'ALTER COLUMN "tip" TYPE NUMERIC(14,2) USING "tip"::numeric(14,2), ' +
      'ALTER COLUMN "valueDelivery" TYPE NUMERIC(14,2) USING "valueDelivery"::numeric(14,2), ' +
      'ALTER COLUMN "change" TYPE NUMERIC(14,2) USING "change"::numeric(14,2)')
  })

  it('idempotente: solo altera lo que sigue INTEGER; nada si todo es NUMERIC', async () => {
    const partial = fakeQi('postgres', { orders_statuses: { tip: { type: 'NUMERIC(14,2)' }, valueDelivery: { type: 'INTEGER' }, change: { type: 'DECIMAL(14,2)' } } })

    await up(partial.qi, 'tenant_a')
    expect(partial.query).toHaveBeenCalledWith('ALTER TABLE "tenant_a"."orders_statuses" ALTER COLUMN "valueDelivery" TYPE NUMERIC(14,2) USING "valueDelivery"::numeric(14,2)')
    const done = fakeQi('postgres', { orders_statuses: { tip: { type: 'NUMERIC(14,2)' }, valueDelivery: { type: 'NUMERIC(14,2)' }, change: { type: 'NUMERIC(14,2)' } } })

    await up(done.qi, 'tenant_a')
    expect(done.query).not.toHaveBeenCalled()
  })

  it('public, tabla ausente y SQLite no se tocan; down no estrecha', async () => {
    const missing = fakeQi('postgres', {})

    await up(missing.qi, 'tenant_a')
    await up(missing.qi, 'public')
    expect(missing.query).not.toHaveBeenCalled()
    const sqlite = fakeQi('sqlite', { orders_statuses: { tip: { type: 'INTEGER' } } })

    await up(sqlite.qi, 'tenant_a')
    expect(sqlite.query).not.toHaveBeenCalled()
    expect(sqlite.describeTable).not.toHaveBeenCalled()
    await expect(down()).resolves.toBeUndefined()
  })
})
