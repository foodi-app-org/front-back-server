/** @jest-environment node */
import type { DomainSubscriber } from '@shared/domain/EventBus'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import type { CashManagementChangedEvent } from '../../cash_management/domain/events/cash-management-changed.event'
import {
 credit, debit, type EntryDraft
} from '../domain/journal'

/**
 * Todo asiento del libro diario avisa, después del commit, a las sesiones abiertas del comercio (tema ACCOUNTING de
 * la señal de caja). Antes solo caja, ventas y devoluciones avisaban: pagos y notas crédito de proveedor, facturas,
 * recepciones, gastos e importaciones contabilizaban sin que otra pestaña se enterara (reproducido en el navegador).
 */
const store = 'journal-signal'
const owner = { id: 'journal-signal-owner' }
const sandbox = createTenantSandbox(store, owner)
const load = () => ({
  repo: new (require('../../cash_management/infrastructure/repositories/sequelize-cash.repository') as typeof import('../../cash_management/infrastructure/repositories/sequelize-cash.repository')).SequelizeCashRepository(store),
  ledger: require('../application/ledger') as typeof import('../application/ledger'),
  bus: (require('@shared/infrastructure/event-bus') as typeof import('@shared/infrastructure/event-bus')).eventBus,
  event: (require('../../cash_management/domain/events/cash-management-changed.event') as typeof import('../../cash_management/domain/events/cash-management-changed.event')).CASH_MANAGEMENT_EVENT
})
let services: ReturnType<typeof load>

beforeAll(async () => {
  await sandbox.setup()
  services = load()
}, 120_000)
afterAll(() => sandbox.teardown())

const draft = (sourceId: string): EntryDraft => ({
  sourceType: 'SALE_PAYMENT', sourceId, accountingDate: '2026-04-02', description: 'Asiento de prueba', createdBy: owner.id,
  lines: [debit('COLLECTION_CASH', 1000n), credit('SALES_REVENUE', 1000n)]
})
const listen = () => {
  const received: Array<{ storeId: string, topics: string[], kind: string }> = []
  const subscriber: DomainSubscriber<CashManagementChangedEvent> = { eventName: services.event as CashManagementChangedEvent['name'], handler: async event => { received.push(event.payload) } }
  const off = services.bus.subscribe(subscriber)

  return { received, off }
}
const settle = async (): Promise<void> => { await new Promise(resolve => setTimeout(resolve, 50)) }

it('un asiento confirmado emite ACCOUNTING una vez después del commit, solo para su comercio', async () => {
  const { received, off } = listen()

  try {
    let duringTransaction = -1

    await services.repo.transaction(async tx => {
      await services.ledger.postEntry(tx, store, draft('signal-1'))
      await services.ledger.postEntry(tx, store, draft('signal-2'))
      duringTransaction = received.length
    })
    await settle()
    expect(duringTransaction).toBe(0)
    const accounting = received.filter(event => event.topics.includes('ACCOUNTING'))

    expect(accounting).toHaveLength(1)
    expect(accounting[0]).toMatchObject({ storeId: store, kind: 'CHANGE' })
  } finally { off?.() }
})

it('un asiento revertido por rollback no emite nada', async () => {
  const { received, off } = listen()

  try {
    await expect(services.repo.transaction(async tx => {
      await services.ledger.postEntry(tx, store, draft('signal-rollback'))
      throw new Error('falla después de contabilizar')
    })).rejects.toThrow('falla después de contabilizar')
    await settle()
    expect(received.filter(event => event.topics.includes('ACCOUNTING'))).toHaveLength(0)
  } finally { off?.() }
})

it('un reintento idempotente (asiento ya existente) no vuelve a avisar', async () => {
  const { received, off } = listen()

  try {
    await services.repo.transaction(async tx => { await services.ledger.postEntry(tx, store, draft('signal-1')) })
    await settle()
    expect(received.filter(event => event.topics.includes('ACCOUNTING'))).toHaveLength(0)
  } finally { off?.() }
})
