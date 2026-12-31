/** @jest-environment node */
import { randomUUID } from 'node:crypto'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import type { WalletCheckout } from '../domain/ports'

/**
 * Carreras del cobro contra PostgreSQL, donde las transacciones sí corren a la vez (SQLite serializa las escrituras).
 * Solo con `TEST_DB=postgres` y `DATABASE_URL`. Usa las migraciones propias del módulo y el servicio real; la venta oficial
 * se sustituye por el cierre del cobro, porque `sale-history-cutover` impide crear un comercio completo en PostgreSQL.
 */
const ENABLED = process.env.TEST_DB === 'postgres' && Boolean(process.env.DATABASE_URL)
const STORE = '3f6c1a52-7a0e-4c1b-9a51-0d1f6a7e0c03'
const sandbox = ENABLED ? createTenantSandbox(STORE, { id: 'owner-pg' }) : null

jest.setTimeout(120_000)

const suite = ENABLED ? describe : describe.skip

suite('cobro con QR — PostgreSQL', () => {
  const load = () => ({
    repository: new (require('../infrastructure/wallet.repository') as typeof import('../infrastructure/wallet.repository')).WalletRepository(STORE),
    Service: (require('../application/wallet-checkout.service') as typeof import('../application/wallet-checkout.service')).WalletCheckoutService,
    wallet: require('../infrastructure/db/sequelize/migrations/ddl/20261228200000-wallet-payments') as typeof import('../infrastructure/db/sequelize/migrations/ddl/20261228200000-wallet-payments'),
    legs: require('../../sales_refunds/infrastructure/db/sequelize/migrations/ddl/20261229090000-sale-refund-legs') as typeof import('../../sales_refunds/infrastructure/db/sequelize/migrations/ddl/20261229090000-sale-refund-legs')
  })
  let app: ReturnType<typeof load>
  let service: InstanceType<ReturnType<typeof load>['Service']>
  let sales: string[] = []
  const actor = { id: 'cashier-pg', canApprove: true }
  const messages = (results: Array<PromiseSettledResult<unknown>>): string[] => results.flatMap(result => result.status === 'rejected' ? [(result.reason as { code?: string }).code ?? String(result.reason)] : [])

  beforeAll(async () => {
    app = load()
    await sandbox!.setup(async ({ connect, tenant }) => {
      const qi = connect().getQueryInterface()

      // Solo las columnas que el cobro consulta; la tabla completa la crea una migración posterior a la que bloquea.
      await connect().query(`CREATE TABLE "${tenant}"."sale_payments" ("id" text, "payId" text, "externalReference" text, "direction" text, "status" text)`)
      for (let round = 0; round < 2; round++) {
        await app.wallet.up(qi, tenant)
        await app.legs.up(qi, tenant)
      }
    })
    const { repository } = app

    service = new app.Service({
      repository, environment: () => null, fingerprint: JSON.stringify, methodIsWallet: async () => true, accountUnchanged: async () => true, ownsOpenSession: async () => true, wake: () => undefined,
      gateway: null as never, vault: null as never,
      stock: { reserve: async () => undefined, release: async () => undefined } as never,
      advances: { receive: async () => undefined, close: async () => undefined },
      settler: {
        rehearse: async () => ({ ok: true, message: '' }),
        settle: async (checkout: WalletCheckout) => await repository.transaction(async transaction => {
          await repository.lockCheckout(checkout.id, transaction)
          if (!await repository.moveCheckout(checkout.id, 'OPEN', { status: 'COMPLETED', saleId: checkout.saleReference }, transaction)) return { ok: true as const, saleId: checkout.saleReference }
          await repository.moveReceipts({ checkoutId: checkout.id }, 'HELD', { status: 'APPLIED', saleId: checkout.saleReference }, Date.now(), transaction)
          sales.push(checkout.saleReference)

          return { ok: true as const, saleId: checkout.saleReference }
        })
      }
    } as never)
  })
  beforeEach(() => { sales = [] })
  afterAll(async () => { await sandbox?.teardown() })

  const open = async (totalMinor = 100_000n): Promise<WalletCheckout> => {
    const now = Date.now()
    const checkout: WalletCheckout = {
      id: randomUUID(), saleReference: randomUUID(), accountKey: null, mode: 'MANUAL', payId: 'pay-nequi', status: 'OPEN', commandHash: 'x', command: '{}', operator: '{}', openedBy: actor.id, operatorId: actor.id, sessionId: 's1',
      saleTotalMinor: totalMinor, walletTotalMinor: totalMinor, saleId: null, problem: null, settleFailures: 0, nextSettleAtMs: null, createdAtMs: now, updatedAtMs: now
    }

    await app.repository.transaction(async transaction => { await app.repository.insertCheckout(checkout, transaction) })

    return checkout
  }
  const confirm = async (id: string, reference: string, receivedMinor = 100_000n, confirmationId = randomUUID()) =>
    await service.confirmManual(id, actor, { confirmationId, receivedMinor, reference, sessionId: 's1' } as never)

  it('las migraciones se repiten sin error y el importe vuelve exacto', async () => {
    const huge = 9_007_199_254_740_993n
    const checkout = await open(huge)

    expect((await app.repository.checkout(checkout.id))?.walletTotalMinor).toBe(huge)
  })

  it('la misma referencia en diez ventas a la vez paga una sola', async () => {
    const checkouts = await Promise.all(Array.from({ length: 10 }, async () => await open()))
    const results = await Promise.allSettled(checkouts.map(async checkout => await confirm(checkout.id, 'M100001')))

    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(messages(results)).toEqual(Array.from({ length: 9 }, () => 'WALLET_REFERENCE_USED'))
    expect(sales).toHaveLength(1)
  })

  it('diez confirmaciones distintas de un mismo cobro acreditan una vez', async () => {
    const { id } = await open()
    const results = await Promise.allSettled(Array.from({ length: 10 }, async (_, at) => await confirm(id, `M20000${at}`)))

    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect((await app.repository.receipts([id])).map(receipt => [receipt.amountMinor, receipt.status])).toEqual([[100_000n, 'APPLIED']])
    expect(sales).toHaveLength(1)
  })

  it('la misma confirmación repetida a la vez es una sola', async () => {
    const { id } = await open()
    const confirmationId = randomUUID()

    await Promise.allSettled(Array.from({ length: 8 }, async () => await confirm(id, 'M300001', 100_000n, confirmationId)))
    expect(await app.repository.receipts([id])).toHaveLength(1)
    expect(sales).toHaveLength(1)
  })

  it('abonos a la vez nunca acreditan más que el total', async () => {
    const { id } = await open()

    await Promise.allSettled(Array.from({ length: 6 }, async (_, at) => await confirm(id, `M40000${at}`, 40_000n)))
    const receipts = await app.repository.receipts([id])

    expect(receipts.reduce((sum, receipt) => sum + receipt.amountMinor, 0n)).toBe(100_000n)
    expect(sales).toHaveLength(1)
  })

  it('confirmar y soltar a la vez: queda pagado o cancelado, nunca cancelado con dinero', async () => {
    for (let round = 0; round < 10; round++) {
      const { id } = await open()

      await Promise.allSettled([confirm(id, `M50000${round}`), service.release(id, actor.id)])
      const [checkout, receipts] = [await app.repository.checkout(id), await app.repository.receipts([id])]

      expect([['COMPLETED', 1], ['CANCELLED', 0], ['REVIEW', 1]]).toContainEqual([checkout?.status, receipts.length])
    }
  })
})
