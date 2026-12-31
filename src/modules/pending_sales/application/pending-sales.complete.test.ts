/** @jest-environment node */
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'

import { PendingSaleError } from '../domain/pending-sale'
import { PendingSalesService } from './pending-sales.service'

/**
 * R2.02 — compare-and-set de `complete`. En Postgres dos transacciones leen la orden PENDING;
 * la segunda espera el bloqueo del UPDATE y, al reevaluar el WHERE, no actualiza ninguna fila.
 * SQLite serializa las transacciones y no reproduce esa carrera: aquí se simula con un puerto
 * cuyo UPDATE no aplica porque otra venta ya la cerró.
 */
const row = (status: string, saleReference: string | null, over: Record<string, unknown> = {}) => ({
  id: 'order-1', idStore: 'store-1', ticket: 'ESP-1', status, reference: null, customerName: null, customerPhone: null,
  customerDocument: null, itemsSummary: '', itemCount: 1, total: '1000', snapshot: '{}', version: 2, createdBy: 'a',
  updatedBy: 'a', claimedBy: null, saleReference, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', completedAt: null, ...over
})
const port = (reads: Array<ReturnType<typeof row>>): TransactionPort & { exec: jest.Mock } => ({
  query: jest.fn(async () => { const next = reads.shift()

 return next ? [next] : [] }) as never,
  exec: jest.fn(async () => undefined),
  table: (name: string) => name
})

describe('PendingSalesService.complete — compare-and-set', () => {
  it('el UPDATE no aplicó (otra venta la cobró entre la lectura y la escritura) → ALREADY_CHARGED con su referencia, sin consumir la reserva', async () => {
    const tx = port([row('IN_PROGRESS', null), row('COMPLETED', 'SALE-OTHER')])
    const error = await PendingSalesService.complete(tx, { id: 'order-1', storeId: 'store-1', saleReference: 'SALE-ME', actorId: 'a' })
      .then(() => null, (e: unknown) => e)

    expect(error).toBeInstanceOf(PendingSaleError)
    expect(error).toMatchObject({ code: 'ALREADY_CHARGED', saleReference: 'SALE-OTHER' })
    // Bloqueo de fila + UPDATE condicionado; la reserva (consumeSession) no se tocó.
    expect(tx.exec).toHaveBeenCalledTimes(2)
    expect(tx.exec.mock.calls[1][0]).toContain('WHERE "id"=:id AND "status" IN (\'PENDING\',\'IN_PROGRESS\')')
  })
})

describe('PendingSalesService.complete — apertura de la orden (gracia de la licencia)', () => {
  const opened = { createdAt: '2026-11-30T08:00:00.000Z', updatedAt: '2026-12-01T09:00:00.000Z' }

  it('devuelve la creación de la orden, al cobrarla y en el reintento idempotente', async () => {
    const charged = await PendingSalesService.complete(port([row('PENDING', null, opened), row('COMPLETED', 'SALE-ME', opened)]),
      { id: 'order-1', storeId: 'store-1', saleReference: 'SALE-ME', actorId: 'a' })

    expect(charged).toEqual({ discountSavedBy: null, openedAt: opened.createdAt })
    const replay = await PendingSalesService.complete(port([row('COMPLETED', 'SALE-ME', opened)]),
      { id: 'order-1', storeId: 'store-1', saleReference: 'SALE-ME', actorId: 'a' })

    expect(replay).toEqual({ discountSavedBy: null, openedAt: opened.createdAt })
  })
})

describe('PendingSalesService — escritura versionada (D1)', () => {
  const NOW = new Date('2026-12-01T10:00:00.000Z')
  const service = (tx: TransactionPort) => new PendingSalesService('store-1', { transaction: async work => await work(tx), read: async work => await work(tx) }, () => NOW)

  it('la fila se bloquea antes de leer: guardar sobre una orden ya cobrada falla CLOSED sin reservar stock', async () => {
    const tx = port([row('COMPLETED', 'SALE-1', { version: 4 })])
    const error = await service(tx).save({ id: 'order-1', ticket: 'ESP-1', itemCount: 1, total: '1000', snapshot: '{"products":[],"values":{}}' } as never, 'a')
      .then(() => null, (e: unknown) => e)

    expect((error as PendingSaleError).code).toBe('CLOSED')
    expect(tx.exec).toHaveBeenCalledTimes(1)
    expect(tx.exec.mock.calls[0][0]).toContain('SET "version"="version" WHERE "id"=:id')
  })

  it('v+1 escrito por OTRO (el UPDATE propio no aplicó) es conflicto, no éxito', async () => {
    const theirs = row('IN_PROGRESS', null, { version: 3, claimedBy: 'b', updatedBy: 'b', updatedAt: '2026-12-01T09:59:59.000Z' })
    const tx = port([row('PENDING', null), theirs])
    const error = await service(tx).claim('order-1', 'a').then(() => null, (e: unknown) => e)

    expect((error as PendingSaleError).code).toBe('CONFLICT')
  })

  it('v+1 con el marcador propio (autor + instante) es éxito', async () => {
    const mine = row('IN_PROGRESS', null, { version: 3, claimedBy: 'a', updatedBy: 'a', updatedAt: NOW.toISOString() })
    const tx = port([row('PENDING', null), mine])

    await expect(service(tx).claim('order-1', 'a')).resolves.toMatchObject({ status: 'IN_PROGRESS', version: 3 })
  })
})
