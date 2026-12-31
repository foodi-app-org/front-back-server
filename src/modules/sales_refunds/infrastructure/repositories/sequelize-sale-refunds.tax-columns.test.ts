/** @jest-environment node */
import type { CashRepository, TransactionPort } from '../../../cash_management/domain/repositories/cash.repository'
import { SequelizeSaleRefundsRepository } from './sequelize-sale-refunds.repository'

let mockDialect = 'postgres'

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: () => ({ getDialect: () => mockDialect }) }))

/**
 * El reparto fiscal de `sale_refund_items` (migración 20261130150000) solo se nombra si el comercio tiene las
 * columnas: en Postgres nombrar una columna inexistente falla y aborta la transacción. Aquí se afirma el SQL emitido.
 */
const TAX = ['taxCode', 'taxRate', 'taxBaseMinor', 'taxAmountMinor']
const BASE = ['id', 'idStore', 'refundId', 'shoppingCartId', 'quantity', 'amountMinor', 'disposition']

function setup(store: string, dialect: string, columns: string[]) {
  mockDialect = dialect
  const probes: Array<{ sql: string, params: Record<string, unknown> }> = []
  const reads: string[] = []
  const item = { id: 'i1', idStore: store, refundId: 'r1', shoppingCartId: 'c1', quantity: '1', amountMinor: 1190000, disposition: 'NO_STOCK' }
  const tax = { taxCode: 'IVA_19', taxRate: '19.0000', taxBaseMinor: 1000000, taxAmountMinor: 190000 }
  const tx = {
    table: (name: string) => name,
    exec: async () => undefined,
    query: async (sql: string, params: Record<string, unknown>) => {
      if (/sale_refund_legs/.test(JSON.stringify([sql, params]))) return []
      if (/information_schema|pragma_table_info/.test(sql)) { probes.push({ sql, params })

 return columns.map(name => ({ name })) }
      if (/FROM sale_refund_items/.test(sql)) { reads.push(sql)

 return [TAX.every(column => sql.includes(`"${column}"`)) ? { ...item, ...tax } : item] }

      return [{ id: 'r1', idStore: store, amountMinor: '1190000', status: 'COMPLETED' }]
    }
  } as unknown as TransactionPort
  const cash = { idStore: store, transaction: async <T>(fn: (port: TransactionPort) => Promise<T>) => fn(tx) } as unknown as CashRepository
  const read = async () => (await new SequelizeSaleRefundsRepository(store, cash).transaction(work => work.getRefund('r1')))!.items[0]

  return { read, probes, reads }
}

describe('withItems — columnas fiscales según el esquema del comercio', () => {
  it.each(['postgres', 'sqlite'])('%s sin las columnas: no las nombra, el reparto sale null y no se recuerda la ausencia', async dialect => {
    const { read, probes, reads } = setup(`legacy-${dialect}`, dialect, BASE)
    const first = await read()

    expect(first).toMatchObject({ id: 'i1', quantity: 1, amountMinor: '1190000', taxCode: null, taxRate: null, taxBaseMinor: null, taxAmountMinor: null })
    for (const column of TAX) expect(reads[0]).not.toContain(column)
    for (const column of BASE) expect(reads[0]).toContain(`"${column}"`)
    await read()
    expect(probes).toHaveLength(2)
  })

  it('postgres: consulta el catálogo con esquema y tabla como parámetros', async () => {
    const { read, probes } = setup('catalog-pg', 'postgres', BASE)

    await read()
    expect(probes[0].sql).toMatch(/information_schema\.columns WHERE table_schema = :schema AND table_name = :table/)
    expect(probes[0].params).toEqual({ schema: expect.stringContaining('catalog-pg'), table: 'sale_refund_items' })
  })

  it('sqlite: consulta pragma_table_info de la tabla física del comercio', async () => {
    const { read, probes } = setup('catalog-lite', 'sqlite', BASE)

    await read()
    expect(probes[0].sql).toMatch(/pragma_table_info\(:physical\)/)
    expect(probes[0].params).toEqual({ physical: expect.stringMatching(/catalog-lite.*\.sale_refund_items$/) })
  })

  it.each(['postgres', 'sqlite'])('%s con las columnas: las nombra, devuelve el reparto como texto exacto y recuerda la presencia', async dialect => {
    const { read, probes, reads } = setup(`current-${dialect}`, dialect, [...BASE, ...TAX])
    const first = await read()

    expect(first).toMatchObject({ amountMinor: '1190000', taxCode: 'IVA_19', taxRate: '19.0000', taxBaseMinor: '1000000', taxAmountMinor: '190000' })
    for (const column of TAX) expect(reads[0]).toContain(`"${column}"`)
    await read()
    expect(probes).toHaveLength(1)
  })

  it('con solo parte de las columnas no nombra ninguna', async () => {
    const { read, reads } = setup('partial-pg', 'postgres', [...BASE, 'taxCode', 'taxRate'])

    expect(await read()).toMatchObject({ taxCode: null, taxRate: null, taxBaseMinor: null, taxAmountMinor: null })
    for (const column of TAX) expect(reads[0]).not.toContain(column)
  })
})
