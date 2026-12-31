/** @jest-environment node */
import type { CashRepository, TransactionPort } from '../../../cash_management/domain/repositories/cash.repository'
import type { SoldRefundLine } from '../../domain/repositories/sale-refunds.repository'
import { SequelizeSaleRefundsRepository } from './sequelize-sale-refunds.repository'

/** P3: el bloqueo previo al reintegro recorre productos y complementos por id, sea cual sea el orden de las líneas. */
const line = (lineId: string, product: string, extras: string[]): SoldRefundLine => ({ lineId, soldProductId: `s-${lineId}`, productName: lineId,
  catalogProductId: product, soldQuantity: 1, grossMinor: 100n, extras: extras.map(catalogExtraId => ({ catalogExtraId, soldQuantity: 1 })), tax: null })

async function lockOrder(lines: SoldRefundLine[]): Promise<string[]> {
  const locked: string[] = []
  const tx: TransactionPort = {
    table: (name: string) => name,
    query: async () => [],
    exec: async (sql: string, params?: Record<string, unknown>) => { locked.push(`${sql.includes('products_extras') ? 'E' : 'P'}:${String(params?.id)}`) }
  } as unknown as TransactionPort
  const cash = { idStore: 'store', transaction: async <T>(fn: (port: TransactionPort) => Promise<T>) => fn(tx), bind: () => tx } as unknown as CashRepository

  await new SequelizeSaleRefundsRepository('store', cash).transaction(work => work.lockInventory(lines))

  return locked
}

describe('lockInventory — orden determinista', () => {
  const a = line('l1', 'prod-b', ['ex-z', 'ex-a'])
  const b = line('l2', 'prod-a', ['ex-m', 'ex-a'])
  const expected = ['P:prod-a', 'P:prod-b', 'E:ex-a', 'E:ex-m', 'E:ex-z']

  it('mismo orden de bloqueo con las líneas en orden directo e inverso, sin repetir filas', async () => {
    expect(await lockOrder([a, b])).toEqual(expected)
    expect(await lockOrder([b, a])).toEqual(expected)
  })
})
